import type { CandidateFile, CandidateFolder } from '../shared/api'
import { dedupeResources } from '../shared/resources'
import { inspectFile, inspectFolder } from './capture'

export type ChoosePaths = () => Promise<{ canceled: boolean; filePaths: string[] }>

async function checkFile(rawPath: string): Promise<CandidateFile> {
  const file = await inspectFile(rawPath)
  if (!file) throw new Error('请选择可读取的普通资料文件')
  return file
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
