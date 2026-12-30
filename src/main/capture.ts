import { execFile } from 'node:child_process'
import { access, constants, lstat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  CandidateFile,
  DocumentApp,
  CandidateFolder,
  CandidateWeb,
  CaptureErrorReason,
  CaptureSource,
  CaptureSourcesResult,
  SourceCaptureResult
} from '../shared/api'
import { documentApps, extensions, isCaptureSource, isDocumentApp } from '../shared/api'
import { dedupeResources, parseWebCandidate } from '../shared/resources'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

const BUNDLE_SUFFIXES = [
  '.app',
  '.pkg',
  '.bundle',
  '.framework',
  '.plugin',
  '.kext',
  '.prefpane',
  '.qlgenerator',
  '.saver',
  '.xpc'
]

export type RunScript = (
  scriptPath: string,
  timeoutMs: number,
  bundleId?: string
) => Promise<{ stdout: string; stderr: string }>

export type ValidateFolder = (rawPath: string) => Promise<CandidateFolder | null>

export interface CaptureOptions {
  runScript?: RunScript
  timeoutMs?: number
  validateFolder?: ValidateFolder
}

export function isBundlePath(targetPath: string): boolean {
  return targetPath
    .split('/')
    .some(segment => {
      const lower = segment.toLowerCase()
      return BUNDLE_SUFFIXES.some(suffix => lower.endsWith(suffix) && lower.length > suffix.length)
    })
}

export function supportsDocument(app: unknown, path: string): app is DocumentApp {
  return isDocumentApp(app) && documentApps[app].formats.includes(extname(path).slice(1).toLowerCase())
}

export async function inspectFile(
  rawPath: unknown,
  sourceApp?: DocumentApp
): Promise<CandidateFile | null> {
  if (typeof rawPath !== 'string' || !isAbsolute(rawPath)) {
    return null
  }
  const normalized = resolve(rawPath)
  if (
    isBundlePath(normalized) ||
    (sourceApp && !supportsDocument(sourceApp, normalized)) ||
    !extensions.includes(extname(normalized).slice(1).toLowerCase())
  ) {
    return null
  }
  try {
    const info = await lstat(normalized)
    if (!info.isFile() || (info.mode & 0o111) !== 0) return null
    await access(normalized, constants.R_OK)
  } catch {
    return null
  }
  return {
    kind: 'file', label: basename(normalized), path: normalized,
    ...(sourceApp && { sourceApp })
  }
}

export async function inspectFolder(rawPath: string): Promise<CandidateFolder | null> {
  if (typeof rawPath !== 'string' || !rawPath.trim() || !isAbsolute(rawPath)) {
    return null
  }
  const normalized = resolve(rawPath)
  if (isBundlePath(normalized)) {
    return null
  }
  try {
    const info = await lstat(normalized)
    if (!info.isDirectory()) return null
    await access(normalized, constants.R_OK | constants.X_OK)
  } catch {
    return null
  }
  return {
    kind: 'folder',
    label: basename(normalized) || normalized,
    path: normalized
  }
}

const defaultRunScript: RunScript = async (scriptPath, timeoutMs, bundleId) => {
  const args = bundleId ? [scriptPath, bundleId] : [scriptPath]
  const { stdout, stderr } = await execFileAsync('/usr/bin/osascript', args, {
    timeout: timeoutMs,
    maxBuffer: MAX_OUTPUT_BYTES
  })
  return { stdout, stderr }
}

export function classifyScriptError(
  error: unknown
): { status: 'not_running' | 'denied' | 'error'; reason?: CaptureErrorReason } {
  const err = error as {
    killed?: boolean
    code?: string | number
    signal?: string
    message?: string
    stderr?: string
  } | null

  const detail = `${err?.stderr ?? ''}\n${err?.message ?? ''}`

  if (
    err?.killed === true ||
    err?.code === 'ETIMEDOUT' ||
    err?.signal === 'SIGTERM' ||
    detail.includes('(-1712)')
  ) {
    return { status: 'error', reason: 'timeout' }
  }

  if (
    detail.includes('(-1743)') ||
    detail.includes('(-1744)') ||
    /not authorized to send apple events/i.test(detail)
  ) {
    return { status: 'denied' }
  }

  if (detail.includes('(-600)') || /application isn't running/i.test(detail)) {
    return { status: 'not_running' }
  }

  return { status: 'error', reason: 'execution' }
}

interface RawScriptPayload {
  status?: unknown
  items?: unknown
}

function readScriptJson(stdout: string): RawScriptPayload | null {
  try {
    const parsed: unknown = JSON.parse(stdout.trim())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as RawScriptPayload
  } catch {
    return null
  }
}

export function parseChromeOutput(stdout: string): SourceCaptureResult<CandidateWeb> {
  const payload = readScriptJson(stdout)
  if (!payload || typeof payload.status !== 'string') {
    return { source: 'chrome', status: 'error', items: [], reason: 'invalid_output' }
  }

  if (payload.status === 'not_running') {
    return { source: 'chrome', status: 'not_running', items: [] }
  }
  if (payload.status === 'denied') {
    return { source: 'chrome', status: 'denied', items: [] }
  }
  if (payload.status !== 'ok' || !Array.isArray(payload.items)) {
    return { source: 'chrome', status: 'error', items: [], reason: 'invalid_output' }
  }

  const collected: CandidateWeb[] = []
  for (const entry of payload.items) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as { title?: unknown; url?: unknown }
    const parsed = parseWebCandidate(record.url, record.title)
    if (parsed.ok) {
      collected.push(parsed.resource)
    }
  }

  const items = dedupeResources(collected)
  return {
    source: 'chrome',
    status: items.length > 0 ? 'ok' : 'empty',
    items
  }
}

async function parseLocalOutput<T extends CandidateFolder | CandidateFile>(
  source: 'finder' | DocumentApp,
  stdout: string,
  validate: (rawPath: string) => Promise<T | null>
): Promise<SourceCaptureResult<T>> {
  const payload = readScriptJson(stdout)
  if (!payload || typeof payload.status !== 'string') {
    return { source, status: 'error', items: [], reason: 'invalid_output' }
  }

  if (payload.status === 'not_running') {
    return { source, status: 'not_running', items: [] }
  }
  if (payload.status === 'denied') {
    return { source, status: 'denied', items: [] }
  }
  if (payload.status !== 'ok' || !Array.isArray(payload.items)) {
    return { source, status: 'error', items: [], reason: 'invalid_output' }
  }

  const collected: T[] = []
  for (const entry of payload.items) {
    if (!entry || typeof entry !== 'object') continue
    const rawPath = (entry as { path?: unknown }).path
    if (typeof rawPath !== 'string') continue
    const item = await validate(rawPath)
    if (item) collected.push(item)
  }

  const items = dedupeResources(collected)
  return {
    source,
    status: items.length > 0 ? 'ok' : 'empty',
    items
  }
}

export function parseFinderOutput(stdout: string, validateFolder: ValidateFolder = inspectFolder) {
  return parseLocalOutput('finder', stdout, validateFolder)
}

export async function captureSource(
  source: DocumentApp,
  scriptsDir: string,
  options?: CaptureOptions
): Promise<SourceCaptureResult<CandidateFile>>
export async function captureSource(
  source: 'chrome',
  scriptsDir: string,
  options?: CaptureOptions
): Promise<SourceCaptureResult<CandidateWeb>>
export async function captureSource(
  source: 'finder',
  scriptsDir: string,
  options?: CaptureOptions
): Promise<SourceCaptureResult<CandidateFolder>>
export async function captureSource(
  source: CaptureSource,
  scriptsDir: string,
  options?: CaptureOptions
): Promise<SourceCaptureResult>
export async function captureSource(
  source: CaptureSource,
  scriptsDir: string,
  options: CaptureOptions = {}
): Promise<SourceCaptureResult> {
  if (!isCaptureSource(source)) {
    throw new Error('不支持的采集来源')
  }

  const runScript = options.runScript ?? defaultRunScript
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const app = isDocumentApp(source) ? documentApps[source] : undefined
  const scriptFile = app ? 'documents.applescript' : `${source}.applescript`
  const scriptPath = join(scriptsDir, scriptFile)

  let stdout: string
  try {
    const output = await runScript(scriptPath, timeoutMs, app?.bundleId)
    stdout = output.stdout
  } catch (error) {
    const classified = classifyScriptError(error)
    return {
      source,
      status: classified.status,
      items: [],
      ...(classified.reason ? { reason: classified.reason } : {})
    }
  }

  if (source === 'chrome') {
    return parseChromeOutput(stdout)
  }
  if (source === 'finder') return parseFinderOutput(stdout, options.validateFolder)
  return parseLocalOutput(source, stdout, path => inspectFile(path, source))
}

export async function captureSources(
  scriptsDir: string,
  options: CaptureOptions = {}
): Promise<CaptureSourcesResult> {
  const [chrome, finder] = await Promise.all([
    captureSource('chrome', scriptsDir, options),
    captureSource('finder', scriptsDir, options)
  ])
  return { chrome, finder }
}
