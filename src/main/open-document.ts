import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { documentApps, type DocumentApp } from '../shared/api'
import { supportsDocument } from './capture'

const run = promisify(execFile)

export async function openDocument(
  path: string,
  sourceApp: DocumentApp,
  execute: (file: string, args: string[], options: { timeout: number }) => Promise<unknown> = run
): Promise<string> {
  if (!path.startsWith('/') || !supportsDocument(sourceApp, path)) return '文件与来源应用不匹配'
  const { bundleId, label } = documentApps[sourceApp]
  try {
    await execute('/usr/bin/open', ['-b', bundleId, path], { timeout: 15000 })
    return ''
  } catch {
    return `无法使用${label}打开文件，请检查应用是否已安装，或在访达中手动打开。`
  }
}
