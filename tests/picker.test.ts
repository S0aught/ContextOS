import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { pickResources } from '../src/main/picker'

test('保留系统对话框所选文件的中文名称和空格路径并去重', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), '网络 实验-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '第 3 组.CSV')
  await writeFile(path, '3,0.08,s')
  const files = await pickResources('file', async () => ({
    canceled: false,
    filePaths: [path, path]
  }))
  expect(files).toEqual([{ kind: 'file', label: '第 3 组.CSV', path }])
})

test('支持选择含中文与空格的本地文件夹并规范化末尾斜杠', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), '实验 根目录-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const sub = join(root, '网络 实验 资料')
  await mkdir(sub)
  const folders = await pickResources('folder', async () => ({
    canceled: false,
    filePaths: [`${sub}/`, sub]
  }))
  expect(folders).toEqual([
    { kind: 'folder', label: basename(sub), path: sub }
  ])
})

test('取消系统对话框时不返回资源', async () => {
  const files = await pickResources('file', async () => ({ canceled: true, filePaths: ['/a.csv'] }))
  const folders = await pickResources('folder', async () => ({ canceled: true, filePaths: ['/a'] }))
  expect(files).toEqual([])
  expect(folders).toEqual([])
})

test.each([
  ['脚本', '运行.sh', 0o600],
  ['可执行文件', '运行.txt', 0o700],
  ['伪装成文件的目录', '目录.csv', null],
  ['已移走的文件', '缺失.txt', undefined]
])('文件选择拒绝%s', async (_reason, name, mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'picker-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, name)
  if (mode === null) await mkdir(path)
  else if (mode) await writeFile(path, '', { mode })
  await expect(pickResources('file', async () => ({ canceled: false, filePaths: [path] })))
    .rejects.toThrow('请选择可读取的普通资料文件')
})

test('拒绝将 macOS 应用程序包作为普通目录或包内文件添加', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'bundle-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const appBundle = join(dir, 'Demo.app')
  await mkdir(appBundle)
  const bundledCsv = join(appBundle, 'data.csv')
  await writeFile(bundledCsv, '1,2,3')

  await expect(
    pickResources('folder', async () => ({ canceled: false, filePaths: [appBundle] }))
  ).rejects.toThrow('请选择可访问的普通文件夹')

  await expect(
    pickResources('file', async () => ({ canceled: false, filePaths: [bundledCsv] }))
  ).rejects.toThrow('请选择可读取的普通资料文件')
})
