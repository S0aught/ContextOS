import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ShortcutAction } from '../shared/api'

const run = promisify(execFile)
type CheckResult = 'clear' | 'occupied' | 'system' | 'unknown'
export type ShortcutChecks = Record<ShortcutAction, CheckResult>

function parseResult(value: string): CheckResult {
  return value === 'clear' || value === 'occupied' || value === 'system' ? value : 'unknown'
}

export async function checkMacShortcuts(executable: string): Promise<ShortcutChecks> {
  try {
    const { stdout } = await run(executable, [], { timeout: 3000, maxBuffer: 4096 })
    const [save, restore] = stdout.trim().split(/\s+/)
    return { save: parseResult(save), 'restore-latest': parseResult(restore) }
  } catch {
    return { save: 'unknown', 'restore-latest': 'unknown' }
  }
}
