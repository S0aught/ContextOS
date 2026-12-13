import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { pickResources } from '../src/main/picker'

test('保留系统对话框所选文件的中文名称和空格路径', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), '网络 实验-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '第 3 组.CSV')
  await writeFile(path, '3,0.08,s')
  const files = await pickResources('file', async () => ({ canceled: false, filePaths: [path] }))
  expect(files).toEqual([{ kind: 'file', label: '第 3 组.CSV', path }])
})

test('取消系统对话框时不返回文件', async () => {
  const files = await pickResources('file', async () => ({ canceled: true, filePaths: ['/a.csv'] }))
  expect(files).toEqual([])
})

test.each([
  ['脚本', '运行.sh', 0o600],
  ['可执行文件', '运行.txt', 0o700],
  ['伪装成文件的目录', '目录.csv', null],
  ['已移走的文件', '缺失.txt', undefined]
])('拒绝%s', async (_reason, name, mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'picker-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, name)
  if (mode === null) await mkdir(path)
  else if (mode) await writeFile(path, '', { mode })
  await expect(pickResources('file', async () => ({ canceled: false, filePaths: [path] })))
    .rejects.toThrow('请选择可读取的普通资料文件')
})
