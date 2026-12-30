import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, onTestFinished, test, vi } from 'vitest'
import { captureSource } from '../src/main/capture'
import { openDocument } from '../src/main/open-document'
import { createRestoreService } from '../src/main/restore'
import { createSnapshotStore } from '../src/main/storage'
import type { CaptureSource, DocumentApp } from '../src/shared/api'

async function tempDir() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'contextos-docs-')))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('隔离执行路径转换和 JSON 序列化，不运行任何应用采集代码', async () => {
  const source = await readFile(join(__dirname, '../resources/scripts/documents.applescript'), 'utf8')
  const helpers = source.slice(source.indexOf('on localPath('), source.indexOf('on run argv'))
  expect(helpers).not.toMatch(/tell application|documentPaths/)
  const script = join(await tempDir(), 'paths.applescript')
  await writeFile(script, `use framework "Foundation"
${helpers}
return my encodePaths({"/tmp/样例 1.docx", "file:///tmp/%E5%9B%BE%201.png", ((POSIX file "/private/tmp/表格.xlsx") as text), "https://example.org/file.pptx", missing value, "Book1"})`)
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', [script])
  expect(JSON.parse(stdout)).toEqual({
    status: 'ok',
    items: [{ path: '/tmp/样例 1.docx' }, { path: '/tmp/图 1.png' }, { path: '/private/tmp/表格.xlsx' }]
  })
})

test.each([
  ['word', 'DOCX', 'com.microsoft.Word'],
  ['excel', 'xlsx', 'com.microsoft.Excel'],
  ['powerpoint', 'pptx', 'com.microsoft.Powerpoint'],
  ['preview', 'pdf', 'com.apple.Preview']
] as const)('%s 独立采集、筛选、保存、重读并通过原应用打开移动后的文件', async (source, ext, id) => {
  const dir = await tempDir()
  const label = `中文 报告 "1".${ext}`
  const path = join(dir, label)
  const bad = join(dir, '运行.' + ext)
  const folder = join(dir, '目录.' + ext)
  const other = join(dir, '不匹配.' + (ext === 'pdf' ? 'docx' : 'pdf'))
  await writeFile(path, 'sample')
  await writeFile(bad, 'sample', { mode: 0o700 })
  await writeFile(other, 'sample')
  await mkdir(folder)
  const runScript = vi.fn(async () => ({
    stdout: JSON.stringify({
      status: 'ok',
      items: [path, path, bad, folder, other, '未命名', 'https://example.org/1.docx', null].map(path => ({ path }))
    }),
    stderr: ''
  }))
  const result = await captureSource(source, dir, { runScript })
  expect(runScript).toHaveBeenCalledWith(join(dir, 'documents.applescript'), 30000, id)
  expect(result.items).toEqual([{ kind: 'file', label, sourceApp: source, path }])
  const snapshot = await createSnapshotStore(dir).saveSnapshot({ name: '记录', resources: result.items })
  const moved = join(dir, '改名.' + ext)
  await rename(path, moved)
  await writeFile(path, 'replacement')
  const execute = vi.fn(async () => undefined)
  const service = createRestoreService(createSnapshotStore(dir), {
    openExternal: async () => { throw Error('unexpected') },
    openPath: (path, app) => {
      if (!app) throw Error('丢失来源')
      return openDocument(path, app, execute)
    }
  })
  const [item] = (await service.previewRestore(snapshot.id)).items
  expect(item.resource).toMatchObject({ sourceApp: source, path: moved })
  expect(execute).not.toHaveBeenCalled()
  expect((await service.restoreSelected(snapshot.id, [item.resource.id])).openedCount).toBe(1)
  expect(execute).toHaveBeenCalledWith('/usr/bin/open', ['-b', id, moved], { timeout: 15000 })
  await writeFile(moved, 'changed content')
  expect((await service.restoreSelected(snapshot.id, [item.resource.id])).failedCount).toBe(1)
  expect(execute).toHaveBeenCalledTimes(1)
  await rename(moved, join(dir, '格式变化.' + (ext === 'pdf' ? 'docx' : 'pdf')))
  const [unsupported] = (await service.previewRestore(snapshot.id)).items
  expect(unsupported.selectable).toBe(false)
  expect(unsupported.reason).toContain('扩展名已变化')
})

test('拒绝未知来源、伪造的应用和错误格式，应用不可用时报告失败', async () => {
  const dir = await tempDir()
  const path = join(dir, '示例.pdf')
  await writeFile(path, 'sample')
  const runScript = vi.fn()
  await expect(captureSource('../test' as CaptureSource, dir, { runScript })).rejects.toThrow()
  expect(runScript).not.toHaveBeenCalled()
  const execute = vi.fn(async () => { throw Error('模拟应用未安装') })
  for (const sourceApp of ['word', '__proto__', 'com.example.app']) {
    const store = createSnapshotStore(dir)
    await expect(store.saveSnapshot({
      name: '无效', resources: [{ kind: 'file', label: '示例', path, sourceApp }]
    })).rejects.toThrow('不支持')
    expect(await openDocument(path, sourceApp as DocumentApp, execute)).toContain('不匹配')
  }
  expect(execute).not.toHaveBeenCalled()
  expect(await openDocument(path, 'preview', execute)).toContain('无法使用预览')
  expect(execute).toHaveBeenCalledTimes(1)
})

test('各文档来源分别处理权限、未运行、超时和异常输出', async () => {
  const results = await Promise.all((['word', 'excel', 'powerpoint', 'preview'] as const).map(source =>
    captureSource(source, '/mock', {
      runScript: async () => {
        if (source === 'word') throw Error('(-1743)')
        if (source === 'powerpoint') throw Error('(-1712)')
        return { stdout: source === 'excel' ? '{"status":"not_running"}' : 'bad', stderr: '' }
      }
    })
  ))
  expect(results.map(r => r.reason ?? r.status)).toEqual(['denied', 'not_running', 'timeout', 'invalid_output'])
  expect(results.every(r => !r.items.length)).toBe(true)
})
