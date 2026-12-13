import type { CandidateResource, CandidateWeb } from './api'

export type CandidateOrigin = 'chrome' | 'finder' | 'manual'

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

export function resourceKey(resource: CandidateResource): string {
  return resource.kind === 'web'
    ? `web:${resource.url}`
    : `${resource.kind}:${resource.path}`
}

export function dedupeResources<T extends CandidateResource>(items: readonly T[]): T[] {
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
