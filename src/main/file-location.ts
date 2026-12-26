import { execFile } from 'node:child_process'
import type { BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { FileIdentity } from '../shared/api'

const run = promisify(execFile)
const executable = process.versions.electron && !process.defaultApp
  ? join(process.resourcesPath, 'file-location')
  : join(__dirname, '../../build/file-location')
const options = { timeout: 3000, maxBuffer: 16384 }
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

export function isFileIdentity(value: unknown): value is FileIdentity {
  if (!value || typeof value !== 'object') return false
  const id = value as Partial<FileIdentity>
  return typeof id.volume === 'string' && uuid.test(id.volume) &&
    typeof id.device === 'string' && /^-?\d{1,10}$/.test(id.device) &&
    typeof id.inode === 'string' && /^[1-9]\d{0,19}$/.test(id.inode) &&
    typeof id.birthtimeNs === 'string' && /^-?\d{1,20}$/.test(id.birthtimeNs)
}

// Keep the same fractional milliseconds as fs.Stats, even with bigint inode numbers.
export function modificationMs({ mtimeNs }: BigIntStats): number {
  return Number(mtimeNs / 1_000_000_000n) * 1000 + Number(mtimeNs % 1_000_000_000n) / 1e6
}

export async function identifyFile(info: BigIntStats): Promise<FileIdentity | undefined> {
  if (process.platform !== 'darwin' || !info.ino) return undefined
  const device = String(info.dev)
  try {
    const { stdout: volume } = await run(executable, ['volume', device], options)
    if (!uuid.test(volume)) return undefined
    return { volume, device, inode: String(info.ino), birthtimeNs: String(info.birthtimeNs) }
  } catch {
    // Network mounts and some filesystems do not expose a local volume UUID.
    return undefined
  }
}

function matches(info: BigIntStats, id: FileIdentity, device: string): boolean {
  return String(info.dev) === device && String(info.ino) === id.inode &&
    String(info.birthtimeNs) === id.birthtimeNs
}

export async function locateFile(path: string, id?: FileIdentity) {
  const original = resolve(path)
  let current: BigIntStats | undefined
  let originalError: unknown
  try {
    current = await lstat(original, { bigint: true })
    if (!id || matches(current, id, id.device)) {
      return { path: original, info: current, replaced: false }
    }
  } catch (error) {
    originalError = error
  }

  if (id && process.platform === 'darwin') {
    try {
      const { stdout } = await run(executable, ['locate', id.volume, id.inode], options)
      const separator = stdout.indexOf('\n')
      const device = stdout.slice(0, separator)
      const found = stdout.slice(separator + 1)
      if (separator > 0 && isAbsolute(found)) {
        const info = await lstat(found, { bigint: true })
        if (matches(info, id, device)) return { path: found, info, replaced: false }
      }
    } catch {
      // Keep the original access error if the volume is offline or lookup fails.
    }
  }

  if (current) return { path: original, info: current, replaced: true }
  throw originalError
}
