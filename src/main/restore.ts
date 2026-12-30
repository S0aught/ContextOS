import type { BigIntStats } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import {
  extensions,
  type DocumentApp,
  type FileResource,
  type FolderResource,
  type Resource,
  type RestoreExecutionResult,
  type RestoreFailedItem,
  type RestorePreview,
  type RestorePreviewItem,
  type Snapshot,
  type WebResource
} from '../shared/api'
import { parseWebCandidate } from '../shared/resources'
import { isBundlePath, supportsDocument } from './capture'
import { locateFile, modificationMs } from './file-location'
import type { SnapshotStore } from './storage'

export interface RestoreOpeners {
  openExternal: (url: string) => Promise<void>
  openPath: (targetPath: string, sourceApp?: DocumentApp) => Promise<string>
}

export interface RestoreService {
  previewRestore(snapshotId: unknown): Promise<RestorePreview>
  restoreSelected(
    snapshotId: unknown,
    resourceIds: unknown,
    confirmedVersions?: unknown
  ): Promise<RestoreExecutionResult>
}

function describeFsError(error: unknown, kindLabel: '文件' | '目录'): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return `${kindLabel}不存在或已被移走`
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return `权限不足，无法访问该${kindLabel}`
  }
  return `无法读取${kindLabel}状态`
}

function canonicalPreviewKey(resource: Resource): string {
  if (resource.kind === 'web') {
    const parsed = parseWebCandidate(resource.url, resource.label)
    return parsed.ok ? `web:${parsed.resource.url}` : `web-invalid:${resource.id}`
  }
  const normalized = isAbsolute(resource.path) ? resolve(resource.path) : resource.path
  return `${resource.kind}:${normalized}`
}

function dedupeSnapshotResources(resources: readonly Resource[]): Resource[] {
  const seen = new Set<string>()
  const unique: Resource[] = []
  for (const item of resources) {
    const key = canonicalPreviewKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(item)
  }
  return unique
}

function inspectWebResource(resource: WebResource): RestorePreviewItem {
  const parsed = parseWebCandidate(resource.url, resource.label)
  if (!parsed.ok) {
    return {
      resource,
      status: 'unavailable',
      statusText: '无法访问',
      reason: `网址不可用：${parsed.error}`,
      selectable: false,
      defaultChecked: false
    }
  }
  return {
    resource: { ...resource, url: parsed.resource.url },
    status: 'ready',
    statusText: '合法网页',
    selectable: true,
    defaultChecked: true
  }
}

function unavailable(resource: Resource, reason: string): RestorePreviewItem {
  return {
    resource,
    status: 'unavailable',
    statusText: '无法访问',
    reason,
    selectable: false,
    defaultChecked: false
  }
}

async function inspectLocalResource(
  resource: FileResource | FolderResource,
  info: BigIntStats,
  replaced: boolean
): Promise<RestorePreviewItem> {
  const folder = resource.kind === 'folder'
  if (isBundlePath(resource.path)) {
    return unavailable(resource, folder ? '不支持将应用程序包作为普通文件夹打开' : '不支持打开应用程序包内文件')
  }
  if (resource.path.split('/').some(part => part === '.Trash' || part === '.Trashes')) {
    return unavailable(resource, '资料位于废纸篓，请先移出后重新检查')
  }

  if (folder) {
    if (!info.isDirectory()) return unavailable(resource, '目标路径已不是普通文件夹')
    if (replaced) return unavailable(resource, '原路径已被其他文件夹占用，未找到原文件夹')
  } else {
    if (!extensions.includes(extname(resource.path).slice(1).toLowerCase())) {
      return unavailable(resource, '不支持打开该类型的文件')
    }
    if (!info.isFile()) return unavailable(resource, '目标路径已不是普通文件')
    if ((info.mode & 0o111n) !== 0n) return unavailable(resource, '拒绝打开含可执行权限的文件')
  }

  try {
    await access(resource.path, folder ? constants.R_OK | constants.X_OK : constants.R_OK)
  } catch (error) {
    return unavailable(resource, describeFsError(error, folder ? '目录' : '文件'))
  }

  if (!folder) {
    const sizeChanged = Number(info.size) !== resource.size
    const mtimeChanged = modificationMs(info) !== resource.mtimeMs
    const insufficient = !Number.isFinite(resource.size) || resource.size < 0 ||
      !Number.isFinite(resource.mtimeMs) || resource.mtimeMs <= 0
    if (replaced || insufficient || sizeChanged || mtimeChanged) {
      let detail = '文件修改时间与保存时不同'
      if (replaced) detail = '未找到原文件，原路径的文件可能已被替换'
      else if (insufficient) detail = '比较信息不足'
      else if (sizeChanged && mtimeChanged) detail = '文件大小与修改时间均与保存时不同'
      else if (sizeChanged) detail = '文件大小与保存时不同'
      return {
        resource,
        status: 'modified',
        modifiedVersion: [info.dev, info.ino, info.birthtimeNs, info.size, info.mtimeNs, resource.path].join(':'),
        statusText: replaced ? '可能已替换' : '可能已修改',
        reason: `${detail}，勾选后将打开当前版本`,
        selectable: true,
        defaultChecked: false
      }
    }
  }

  return {
    resource,
    status: 'ready',
    statusText: folder ? '可用文件夹' : '未发现变化',
    selectable: true,
    defaultChecked: true
  }
}

export async function inspectResourceForRestore(resource: Resource): Promise<RestorePreviewItem> {
  if (resource.kind === 'web') return inspectWebResource(resource)
  const kind = resource.kind === 'folder' ? '目录' : '文件'
  if (typeof resource.path !== 'string' || !isAbsolute(resource.path)) {
    return unavailable(resource, `${kind}路径格式无效`)
  }
  try {
    const { path, info, replaced } = await locateFile(resource.path, resource.identity)
    const moved = path !== resolve(resource.path)
    const current = { ...resource, path }
    if (moved && resource.label === basename(resource.path)) current.label = basename(path)
    if (current.kind === 'file' && current.sourceApp && !supportsDocument(current.sourceApp, path)) {
      return unavailable(current, '文件扩展名已变化，原应用不支持该格式，请重新添加文件')
    }
    const item = await inspectLocalResource(current, info, replaced)
    if (moved) item.originalPath = resource.path
    return item
  } catch (error) {
    return unavailable(resource, describeFsError(error, kind))
  }
}

async function findSnapshotOrThrow(store: SnapshotStore, rawId: unknown): Promise<Snapshot> {
  if (typeof rawId !== 'string' || !rawId.trim()) {
    throw new Error('快照标识无效')
  }
  const snapshots = await store.listSnapshots()
  const found = snapshots.find(item => item.id === rawId)
  if (!found) {
    throw new Error('未找到对应的快照记录')
  }
  return found
}

export function createRestoreService(
  store: SnapshotStore,
  openers: RestoreOpeners
): RestoreService {
  let executing = false

  return {
    async previewRestore(rawSnapshotId: unknown): Promise<RestorePreview> {
      const snapshot = await findSnapshotOrThrow(store, rawSnapshotId)
      const uniqueResources = dedupeSnapshotResources(snapshot.resources)
      const items = await Promise.all(uniqueResources.map(inspectResourceForRestore))
      return {
        snapshot: { ...snapshot, resources: uniqueResources },
        items
      }
    },

    async restoreSelected(
      rawSnapshotId: unknown,
      rawResourceIds: unknown,
      rawVersions: unknown = {}
    ): Promise<RestoreExecutionResult> {
      if (executing) {
        throw new Error('正在执行恢复操作，请勿重复点击')
      }
      if (!Array.isArray(rawResourceIds)) {
        throw new Error('待恢复资源列表格式无效')
      }

      const requestedIds = new Set<string>()
      for (const id of rawResourceIds) {
        if (typeof id !== 'string' || !id.trim()) {
          throw new Error('包含无效的资源标识')
        }
        requestedIds.add(id)
      }

      if (requestedIds.size === 0) {
        throw new Error('请至少选择一项要恢复的资源')
      }
      if (!rawVersions || typeof rawVersions !== 'object' || Array.isArray(rawVersions)) {
        throw new Error('文件版本确认格式无效')
      }
      const confirmedVersions = new Map<string, string>()
      for (const [id, version] of Object.entries(rawVersions)) {
        if (!requestedIds.has(id) || typeof version !== 'string') {
          throw new Error('文件版本确认无效')
        }
        confirmedVersions.set(id, version)
      }

      executing = true
      try {
        const snapshot = await findSnapshotOrThrow(store, rawSnapshotId)
        const knownIds = new Set(snapshot.resources.map(item => item.id))
        for (const id of requestedIds) {
          if (!knownIds.has(id)) {
            throw new Error('包含不属于该快照的资源标识')
          }
        }

        const executedTargets = new Set<string>()
        const openedIds: string[] = []
        const failedItems: RestoreFailedItem[] = []
        let skippedCount = 0

        for (const resource of snapshot.resources) {
          if (!requestedIds.has(resource.id)) {
            skippedCount += 1
            continue
          }

          const inspected = await inspectResourceForRestore(resource)
          const targetKey = canonicalPreviewKey(inspected.resource)
          if (!targetKey.startsWith('web-invalid:')) {
            if (executedTargets.has(targetKey)) {
              skippedCount += 1
              continue
            }
            executedTargets.add(targetKey)
          }

          const displayTarget =
            inspected.resource.kind === 'web'
              ? inspected.resource.url
              : inspected.resource.path

          if (inspected.status === 'unavailable') {
            failedItems.push({
              resourceId: resource.id,
              kind: resource.kind,
              label: resource.label,
              target: displayTarget,
              reason: inspected.reason ?? '目标当前无法访问'
            })
            continue
          }

          if (
            inspected.status === 'modified' &&
            (!inspected.modifiedVersion || confirmedVersions.get(resource.id) !== inspected.modifiedVersion)
          ) {
            failedItems.push({
              resourceId: resource.id,
              kind: resource.kind,
              label: resource.label,
              target: displayTarget,
              reason: '文件已变化，未打开。请重新勾选以确认当前版本。',
              changedItem: inspected
            })
            continue
          }

          if (inspected.resource.kind === 'web') {
            try {
              await openers.openExternal(inspected.resource.url)
              openedIds.push(resource.id)
            } catch (error) {
              const reason =
                error instanceof Error && error.message.trim()
                  ? error.message.trim()
                  : '请求默认浏览器打开网页失败'
              failedItems.push({
                resourceId: resource.id,
                kind: 'web',
                label: resource.label,
                target: inspected.resource.url,
                reason
              })
            }
          } else {
            try {
              const target = inspected.resource
              const errText = target.kind === 'file' && target.sourceApp
                ? await openers.openPath(target.path, target.sourceApp)
                : await openers.openPath(target.path)
              if (typeof errText === 'string' && errText.trim().length > 0) {
                failedItems.push({
                  resourceId: resource.id,
                  kind: inspected.resource.kind,
                  label: resource.label,
                  target: inspected.resource.path,
                  reason: errText.trim()
                })
              } else {
                openedIds.push(resource.id)
              }
            } catch (error) {
              const reason =
                error instanceof Error && error.message.trim()
                  ? error.message.trim()
                  : '系统未能打开该路径'
              failedItems.push({
                resourceId: resource.id,
                kind: inspected.resource.kind,
                label: resource.label,
                target: inspected.resource.path,
                reason
              })
            }
          }
        }

        return {
          snapshotId: snapshot.id,
          openedCount: openedIds.length,
          skippedCount,
          failedCount: failedItems.length,
          openedIds,
          failedItems
        }
      } finally {
        executing = false
      }
    }
  }
}
