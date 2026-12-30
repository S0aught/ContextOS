import { randomUUID } from 'node:crypto'
import {
  access,
  constants,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import {
  extensions,
  type CandidateResource,
  type Resource,
  type SaveSnapshotInput,
  type Snapshot,
  type Store
} from '../shared/api'
import {
  cleanTitle,
  dedupeResources,
  normalizeNextStep,
  parseWebCandidate,
  resourceKey,
  sortSnapshotsDesc,
  validateSnapshotName
} from '../shared/resources'
import { isBundlePath, supportsDocument } from './capture'
import { identifyFile, isFileIdentity, modificationMs } from './file-location'

export interface StoreFsOps {
  mkdir: typeof mkdir
  readFile: typeof readFile
  writeFile: typeof writeFile
  rename: typeof rename
  rm: typeof rm
}

export interface SnapshotStoreOptions {
  fsOps?: Partial<StoreFsOps>
  now?: () => Date
}

export interface SnapshotStore {
  readonly storePath: string
  listSnapshots(): Promise<Snapshot[]>
  saveSnapshot(input: unknown): Promise<Snapshot>
  updateNote(id: unknown, name: unknown, nextStep: unknown): Promise<Snapshot>
  deleteSnapshot(id: unknown): Promise<void>
}

const defaultFsOps: StoreFsOps = {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value))
}

function isValidStoredResource(value: unknown): value is Resource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !record.id.trim()) return false
  if (typeof record.label !== 'string' || !record.label.trim()) return false

  if (record.kind === 'web') {
    const check = parseWebCandidate(record.url, record.label)
    return check.ok
  }

  if (record.identity !== undefined && !isFileIdentity(record.identity)) return false
  if (record.kind === 'folder') {
    return typeof record.path === 'string' && isAbsolute(record.path)
  }

  if (record.kind === 'file') {
    return (
      typeof record.path === 'string' &&
      isAbsolute(record.path) &&
      (record.sourceApp === undefined || supportsDocument(record.sourceApp, record.path)) &&
      typeof record.size === 'number' &&
      Number.isFinite(record.size) &&
      record.size >= 0 &&
      typeof record.mtimeMs === 'number' &&
      Number.isFinite(record.mtimeMs)
    )
  }

  return false
}

function isValidSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !record.id.trim()) return false
  if (typeof record.name !== 'string' || !record.name.trim()) return false
  if (typeof record.nextStep !== 'string') return false
  if (!isValidIsoTimestamp(record.createdAt) || !isValidIsoTimestamp(record.updatedAt)) {
    return false
  }
  if (!Array.isArray(record.resources)) return false
  return record.resources.every(isValidStoredResource)
}

export function isValidStore(value: unknown): value is Store {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record.version !== 1 || !Array.isArray(record.snapshots)) return false
  return record.snapshots.every(isValidSnapshot)
}

type ResolvedCandidate =
  | { ok: true; resource: Resource }
  | { ok: false; unavailableLabel: string }

async function resolveCandidateForSave(raw: unknown): Promise<ResolvedCandidate> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('候选资源格式无效')
  }
  const candidate = raw as Partial<CandidateResource>

  if (candidate.kind === 'web') {
    const parsed = parseWebCandidate(candidate.url, candidate.label)
    if (!parsed.ok) {
      throw new Error(`网页地址无效：${parsed.error}`)
    }
    return {
      ok: true,
      resource: {
        id: randomUUID(),
        kind: 'web',
        label: parsed.resource.label,
        url: parsed.resource.url
      }
    }
  }

  if (candidate.kind === 'folder') {
    if (typeof candidate.path !== 'string' || !isAbsolute(candidate.path)) {
      throw new Error('文件夹路径无效')
    }
    const normalized = resolve(candidate.path)
    if (isBundlePath(normalized)) {
      throw new Error(`不支持将应用程序包作为普通文件夹保存：${basename(normalized)}`)
    }
    const fallbackLabel = cleanTitle(candidate.label, basename(normalized) || normalized)
    try {
      const info = await lstat(normalized, { bigint: true })
      if (!info.isDirectory()) return { ok: false, unavailableLabel: fallbackLabel }
      await access(normalized, constants.R_OK | constants.X_OK)
      return {
        ok: true,
        resource: {
          id: randomUUID(),
          kind: 'folder',
          label: fallbackLabel,
          path: normalized,
          identity: await identifyFile(info)
        }
      }
    } catch {
      return { ok: false, unavailableLabel: fallbackLabel }
    }
  }

  if (candidate.kind === 'file') {
    if (typeof candidate.path !== 'string' || !isAbsolute(candidate.path)) {
      throw new Error('文件路径无效')
    }
    const normalized = resolve(candidate.path)
    const fileLabel = cleanTitle(candidate.label, basename(normalized))
    if (
      isBundlePath(normalized) ||
      (candidate.sourceApp !== undefined && !supportsDocument(candidate.sourceApp, normalized)) ||
      !extensions.includes(extname(normalized).slice(1).toLowerCase())
    ) {
      throw new Error(`不支持保存该类型文件：${fileLabel}`)
    }
    try {
      const info = await lstat(normalized, { bigint: true })
      if (!info.isFile() || (info.mode & 0o111n) !== 0n) {
        return { ok: false, unavailableLabel: fileLabel }
      }
      await access(normalized, constants.R_OK)
      return {
        ok: true,
        resource: {
          id: randomUUID(),
          kind: 'file',
          ...(candidate.sourceApp && { sourceApp: candidate.sourceApp }),
          label: fileLabel,
          path: normalized,
          identity: await identifyFile(info),
          size: Number(info.size),
          mtimeMs: modificationMs(info)
        }
      }
    } catch {
      return { ok: false, unavailableLabel: fileLabel }
    }
  }

  throw new Error('不支持的资源类型')
}

export function createSnapshotStore(
  dataDir: string,
  options: SnapshotStoreOptions = {}
): SnapshotStore {
  const fsOps: StoreFsOps = { ...defaultFsOps, ...options.fsOps }
  const now = options.now ?? (() => new Date())
  const storePath = join(dataDir, 'snapshots.json')

  let queue: Promise<void> = Promise.resolve()

  function runSerial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation, operation)
    queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async function writeStoreAtomically(store: Store): Promise<void> {
    await fsOps.mkdir(dataDir, { recursive: true })
    const tempPath = join(dataDir, `.snapshots.json.${process.pid}.${randomUUID()}.tmp`)
    const serialized = `${JSON.stringify(store, null, 2)}\n`
    try {
      await fsOps.writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600 })
      await fsOps.rename(tempPath, storePath)
    } catch (error) {
      await fsOps.rm(tempPath, { force: true }).catch(() => undefined)
      const reason = error instanceof Error && error.message ? `（${error.message}）` : ''
      throw new Error(`写入快照文件失败，原始数据未被覆盖${reason}`)
    }
  }

  async function readExistingOrInit(initializeFileOnMissing: boolean): Promise<Store> {
    let rawText: string
    try {
      rawText = await fsOps.readFile(storePath, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT') {
        const emptyStore: Store = { version: 1, snapshots: [] }
        if (initializeFileOnMissing) {
          await writeStoreAtomically(emptyStore)
        }
        return emptyStore
      }
      throw new Error(`读取快照文件失败：${storePath}`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw new Error(`快照数据文件格式已损坏，已保留原文件未自动清空：${storePath}`)
    }

    if (!isValidStore(parsed)) {
      throw new Error(`快照数据文件结构已损坏，已保留原文件未自动清空：${storePath}`)
    }

    return parsed
  }

  return {
    storePath,

    listSnapshots(): Promise<Snapshot[]> {
      return runSerial(async () => {
        const store = await readExistingOrInit(true)
        return sortSnapshotsDesc(store.snapshots)
      })
    },

    saveSnapshot(rawInput: unknown): Promise<Snapshot> {
      return runSerial(async () => {
        if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
          throw new Error('保存参数无效')
        }
        const input = rawInput as Partial<SaveSnapshotInput>
        const nameCheck = validateSnapshotName(input.name)
        if (!nameCheck.ok) {
          throw new Error(nameCheck.error)
        }
        if (input.nextStep !== undefined && typeof input.nextStep !== 'string') {
          throw new Error('下一步备注格式无效')
        }
        if (!Array.isArray(input.resources) || input.resources.length === 0) {
          throw new Error('请至少选择一项有效资源')
        }

        // 先读取现有存储，若 snapshots.json 已损坏则直接中止并保留原文件
        const currentStore = await readExistingOrInit(false)

        const seenKeys = new Set<string>()
        const resolvedResources: Resource[] = []
        const unavailableLabels: string[] = []

        for (const item of input.resources) {
          const resolved = await resolveCandidateForSave(item)
          if (!resolved.ok) {
            unavailableLabels.push(resolved.unavailableLabel)
            continue
          }
          const key = resourceKey(resolved.resource)
          if (seenKeys.has(key)) continue
          seenKeys.add(key)
          resolvedResources.push(resolved.resource)
        }

        if (unavailableLabels.length > 0) {
          const uniqueNames = [...new Set(unavailableLabels)]
          throw new Error(
            `以下资料当前不可访问，请取消勾选或重新选择后再保存：${uniqueNames.join('、')}`
          )
        }

        const uniqueResources = dedupeResources(resolvedResources)
        if (uniqueResources.length === 0) {
          throw new Error('请至少选择一项有效资源')
        }

        const timestamp = now().toISOString()
        const snapshot: Snapshot = {
          id: randomUUID(),
          name: nameCheck.name,
          nextStep: normalizeNextStep(input.nextStep),
          createdAt: timestamp,
          updatedAt: timestamp,
          resources: uniqueResources
        }

        const nextStore: Store = {
          version: 1,
          snapshots: sortSnapshotsDesc([snapshot, ...currentStore.snapshots])
        }
        await writeStoreAtomically(nextStore)
        return snapshot
      })
    },

    updateNote(rawId: unknown, rawName: unknown, rawNextStep: unknown): Promise<Snapshot> {
      return runSerial(async () => {
        if (typeof rawId !== 'string' || !rawId.trim()) {
          throw new Error('快照标识无效')
        }
        const nameCheck = validateSnapshotName(rawName)
        if (!nameCheck.ok) {
          throw new Error(nameCheck.error)
        }
        if (rawNextStep !== undefined && typeof rawNextStep !== 'string') {
          throw new Error('下一步备注格式无效')
        }

        const currentStore = await readExistingOrInit(false)
        const index = currentStore.snapshots.findIndex(item => item.id === rawId)
        if (index === -1) {
          throw new Error('未找到对应的快照记录')
        }

        const target = currentStore.snapshots[index]!
        const updated: Snapshot = {
          ...target,
          name: nameCheck.name,
          nextStep: normalizeNextStep(rawNextStep),
          updatedAt: now().toISOString()
        }

        const nextSnapshots = [...currentStore.snapshots]
        nextSnapshots[index] = updated
        await writeStoreAtomically({ version: 1, snapshots: sortSnapshotsDesc(nextSnapshots) })
        return updated
      })
    },

    deleteSnapshot(rawId: unknown): Promise<void> {
      return runSerial(async () => {
        if (typeof rawId !== 'string' || !rawId.trim()) {
          throw new Error('快照标识无效')
        }
        const currentStore = await readExistingOrInit(false)
        const exists = currentStore.snapshots.some(item => item.id === rawId)
        if (!exists) {
          throw new Error('未找到对应的快照记录')
        }

        const remaining = currentStore.snapshots.filter(item => item.id !== rawId)
        await writeStoreAtomically({ version: 1, snapshots: sortSnapshotsDesc(remaining) })
      })
    }
  }
}
