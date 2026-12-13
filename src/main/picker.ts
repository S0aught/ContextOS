import { access, constants, lstat } from 'node:fs/promises'
import { basename, extname, isAbsolute } from 'node:path'
import { extensions, type SelectedFile } from '../shared/api'

type ChooseFiles = () => Promise<{ canceled: boolean; filePaths: string[] }>

async function checkFile(path: string): Promise<SelectedFile> {
  const invalid = new Error('请选择可读取的普通资料文件')
  if (!isAbsolute(path) || !extensions.includes(extname(path).slice(1).toLowerCase())) {
    throw invalid
  }
  try {
    const info = await lstat(path)
    if (!info.isFile() || (info.mode & 0o111) !== 0) throw invalid
    await access(path, constants.R_OK)
  } catch {
    throw invalid
  }
  return { kind: 'file', label: basename(path), path }
}

export async function pickResources(kind: unknown, choose: ChooseFiles): Promise<SelectedFile[]> {
  if (kind !== 'file') throw new Error('不支持的选择类型')
  const result = await choose()
  if (result.canceled) return []
  return Promise.all(result.filePaths.map(checkFile))
}
