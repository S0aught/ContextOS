import type {
  CandidateResource,
  CandidateWeb,
  CaptureSource,
  Resource,
  RestorePreviewItem,
  Snapshot
} from './api'

export type CandidateOrigin = CaptureSource | 'manual'

export interface SelectableCandidate {
  key: string
  resource: CandidateResource
  origin: CandidateOrigin
  checked: boolean
}

export type ParseWebResult =
  | { ok: true; resource: CandidateWeb }
  | { ok: false; error: string }

export function cleanTitle(rawTitle: string | undefined, fallback: string): string {
  if (typeof rawTitle !== 'string') return fallback
  const cleaned = rawTitle.replace(/[\r\n\t]+/g, ' ').trim()
  return cleaned || fallback
}

export function normalizeNextStep(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\r\n\t]+/g, ' ').trim()
}

export function validateSnapshotName(
  raw: unknown
): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: '快照名称不能为空' }
  }
  const name = raw.replace(/[\r\n\t]+/g, ' ').trim()
  if (!name) {
    return { ok: false, error: '快照名称不能为空' }
  }
  return { ok: true, name }
}

export function formatDefaultSnapshotName(date: Date = new Date()): string {
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month} 月 ${day} 日 ${hours}:${minutes}`
}

export function formatSnapshotTime(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return isoString
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

export function countSnapshotResources(resources: readonly Resource[]): {
  web: number
  folder: number
  file: number
} {
  let web = 0
  let folder = 0
  let file = 0
  for (const item of resources) {
    if (item.kind === 'web') web += 1
    else if (item.kind === 'folder') folder += 1
    else if (item.kind === 'file') file += 1
  }
  return { web, folder, file }
}

export function sortSnapshotsDesc(snapshots: readonly Snapshot[]): Snapshot[] {
  return [...snapshots].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
}

export function filterSnapshots(snapshots: readonly Snapshot[], query: string): Snapshot[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return [...snapshots]
  const keywords = trimmed.split(/\s+/).filter(Boolean)
  return snapshots.filter(snapshot => {
    const haystack = `${snapshot.name}\n${snapshot.nextStep}`.toLowerCase()
    return keywords.every(keyword => haystack.includes(keyword))
  })
}

export function parseWebCandidate(rawUrl: unknown, rawTitle?: unknown): ParseWebResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: '请输入网页地址' }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return { ok: false, error: '请输入完整的 http 或 https 网址' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持 http 和 https 网页地址' }
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: '不支持包含用户名或密码的网址' }
  }

  if (!parsed.hostname) {
    return { ok: false, error: '网址缺少有效主机名' }
  }

  const url = parsed.href
  const label = cleanTitle(typeof rawTitle === 'string' ? rawTitle : undefined, url)
  return {
    ok: true,
    resource: { kind: 'web', label, url }
  }
}

export function resourceKey(resource: CandidateResource | Resource): string {
  return resource.kind === 'web'
    ? `web:${resource.url}`
    : `${resource.kind}:${resource.path}`
}

export function dedupeResources<T extends CandidateResource | Resource>(items: readonly T[]): T[] {
  const seen = new Set<string>()
  const unique: T[] = []
  for (const item of items) {
    const key = resourceKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(item)
  }
  return unique
}

export function mergeCandidates(
  existing: readonly SelectableCandidate[],
  incoming: readonly CandidateResource[],
  origin: CandidateOrigin,
  dismissedKeys?: ReadonlySet<string>
): { next: SelectableCandidate[]; addedCount: number; duplicateCount: number } {
  const dedupedIncoming = dedupeResources(incoming)
  const existingKeys = new Set(existing.map(item => item.key))
  const additions: SelectableCandidate[] = []
  let duplicateCount = 0

  for (const resource of dedupedIncoming) {
    const key = resourceKey(resource)
    if (existingKeys.has(key)) {
      duplicateCount += 1
      continue
    }
    if (dismissedKeys?.has(key)) {
      continue
    }
    existingKeys.add(key)
    additions.push({ key, resource, origin, checked: true })
  }

  if (additions.length === 0) {
    return { next: [...existing], addedCount: 0, duplicateCount }
  }

  return {
    next: [...existing, ...additions],
    addedCount: additions.length,
    duplicateCount
  }
}

export function toggleCandidate(
  list: readonly SelectableCandidate[],
  key: string,
  checked?: boolean
): SelectableCandidate[] {
  return list.map(item =>
    item.key === key
      ? { ...item, checked: checked ?? !item.checked }
      : item
  )
}

export function setGroupChecked(
  list: readonly SelectableCandidate[],
  kind: CandidateResource['kind'],
  checked: boolean
): SelectableCandidate[] {
  return list.map(item =>
    item.resource.kind === kind
      ? { ...item, checked }
      : item
  )
}

export function setAllChecked(
  list: readonly SelectableCandidate[],
  checked: boolean
): SelectableCandidate[] {
  return list.map(item => ({ ...item, checked }))
}

export function removeCandidate(
  list: readonly SelectableCandidate[],
  key: string
): SelectableCandidate[] {
  return list.filter(item => item.key !== key)
}

export function initialRestoreSelection(items: readonly RestorePreviewItem[]): Set<string> {
  const selected = new Set<string>()
  for (const item of items) {
    if (item.selectable && item.defaultChecked) {
      selected.add(item.resource.id)
    }
  }
  return selected
}

export function selectReadyRestoreItems(
  items: readonly RestorePreviewItem[],
  currentSelected?: ReadonlySet<string>
): Set<string> {
  const selected = new Set<string>()
  for (const item of items) {
    if (!item.selectable) continue
    if (item.status === 'ready') {
      selected.add(item.resource.id)
    } else if (item.status === 'modified' && currentSelected?.has(item.resource.id)) {
      // 已修改项仅保留用户此前已单独勾选确认的状态，不会被批量全选自动勾上
      selected.add(item.resource.id)
    }
  }
  return selected
}

export function reconcileRestoreSelection(
  prevItems: readonly RestorePreviewItem[],
  prevSelected: ReadonlySet<string>,
  nextItems: readonly RestorePreviewItem[]
): Set<string> {
  const prevById = new Map(prevItems.map(item => [item.resource.id, item]))
  const nextSelected = new Set<string>()

  for (const item of nextItems) {
    if (!item.selectable) continue
    const id = item.resource.id
    const prev = prevById.get(id)
    if (!prev) {
      if (item.defaultChecked) nextSelected.add(id)
      continue
    }
    if (prev.status === 'unavailable') {
      if (item.status === 'ready') nextSelected.add(id)
      continue
    }
    if (
      item.status === 'modified' &&
      (prev.status !== 'modified' || !item.modifiedVersion || prev.modifiedVersion !== item.modifiedVersion)
    ) {
      // 仅保留对同一版本的单独确认。
      continue
    }
    if (prevSelected.has(id)) {
      nextSelected.add(id)
    }
  }

  return nextSelected
}
