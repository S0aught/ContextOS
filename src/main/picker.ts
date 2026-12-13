import { access, constants, lstat } from 'node:fs/promises'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import {
  extensions,
  type CandidateFile,
  type CandidateFolder
} from '../shared/api'
import { dedupeResources } from '../shared/resources'
import { inspectFolder, isBundlePath } from './capture'

export type ChoosePaths = () => Promise<{ canceled: boolean; filePaths: string[] }>

async function checkFile(rawPath: string): Promise<CandidateFile> {
  const invalid = new Error('请选择可读取的普通资料文件')
  if (typeof rawPath !== 'string' || !isAbsolute(rawPath)) {
    throw invalid
  }
  const normalized = resolve(rawPath)
  if (
    isBundlePath(normalized) ||
    !extensions.includes(extname(normalized).slice(1).toLowerCase())
  ) {
    throw invalid
  }
  try {
    const info = await lstat(normalized)
    if (!info.isFile() || (info.mode & 0o111) !== 0) throw invalid
    await access(normalized, constants.R_OK)
  } catch {
    throw invalid
  }
  return { kind: 'file', label: basename(normalized), path: normalized }
}

async function checkFolder(rawPath: string): Promise<CandidateFolder> {
  const folder = await inspectFolder(rawPath)
  if (!folder) {
    throw new Error('请选择可访问的普通文件夹')
  }
  return folder
}

export async function pickResources(
  kind: 'file',
  choose: ChoosePaths
): Promise<CandidateFile[]>
export async function pickResources(
  kind: 'folder',
  choose: ChoosePaths
): Promise<CandidateFolder[]>
export async function pickResources(
  kind: unknown,
  choose: ChoosePaths
): Promise<Array<CandidateFile | CandidateFolder>>
export async function pickResources(
  kind: unknown,
  choose: ChoosePaths
): Promise<Array<CandidateFile | CandidateFolder>> {
  if (kind !== 'file' && kind !== 'folder') {
    throw new Error('不支持的选择类型')
  }
  const result = await choose()
  if (result.canceled) return []

  if (kind === 'file') {
    const files = await Promise.all(result.filePaths.map(checkFile))
    return dedupeResources(files)
  }

  const folders = await Promise.all(result.filePaths.map(checkFolder))
  return dedupeResources(folders)
}
