import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, onTestFinished, test } from 'vitest'
import { createSnapshotStore } from '../src/main/storage'

describe('快照 JSON 存储与元数据采集 (T03 / T07)', () => {
  test('首次启动无文件时初始化为空列表并写入合法空存储结构', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'contextos-init-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))

    const store = createSnapshotStore(dir)
    const initial = await store.listSnapshots()
    expect(initial).toEqual([])

    const raw = JSON.parse(await readFile(store.storePath, 'utf8'))
    expect(raw).toEqual({ version: 1, snapshots: [] })
  })

  test('两次保存、重启读回、倒序排列、文件元数据采集、独立编辑与删除不伤源文件', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-store-'))
    const workDir = await mkdtemp(join(tmpdir(), '网络实验-'))
    onTestFinished(async () => {
      await rm(dataDir, { recursive: true, force: true })
      await rm(workDir, { recursive: true, force: true })
    })

    const subFolder = join(workDir, '实验目录')
    await mkdir(subFolder)
    const csvPath = join(subFolder, 'latency.csv')
    const txtPath = join(subFolder, '补充说明.txt')
    await writeFile(csvPath, 'group,latency,unit\n1,30,ms\n2,45,ms\n3,0.08,s\n', 'utf8')
    await writeFile(txtPath, '测试记录说明', 'utf8')
    const csvStatBefore = await lstat(csvPath)

    let tick = Date.parse('2026-12-13T14:30:00.000Z')
    const store1 = createSnapshotStore(dataDir, {
      now: () => {
        const d = new Date(tick)
        tick += 60_000
        return d
      }
    })

    const first = await store1.saveSnapshot({
      name: '  网络实验初稿  ',
      nextStep: '',
      resources: [
        { kind: 'web', label: '示例参考页', url: 'https://example.com/' },
        { kind: 'file', label: '补充说明.txt', path: txtPath }
      ]
    })

    expect(first.name).toBe('网络实验初稿')
    expect(first.nextStep).toBe('')
    expect(first.resources).toHaveLength(2)

    const second = await store1.saveSnapshot({
      name: '网络实验报告',
      nextStep: '  核对 latency.csv 第 3 组的时间单位\n',
      resources: [
        { kind: 'web', label: '参考网页 A', url: 'https://example.com/' },
        { kind: 'web', label: '参考网页 B', url: 'https://example.org/' },
        { kind: 'folder', label: '实验目录', path: `${subFolder}/` },
        { kind: 'file', label: 'latency.csv', path: csvPath }
      ]
    })

    const savedFile = second.resources.find(item => item.kind === 'file')
    expect(savedFile).toBeDefined()
    if (savedFile?.kind === 'file') {
      expect(savedFile.size).toBe(csvStatBefore.size)
      expect(savedFile.mtimeMs).toBe(csvStatBefore.mtimeMs)
    }

    // 模拟退出并重新启动：使用新的 store 实例从同一目录读回
    const storeAfterRestart = createSnapshotStore(dataDir, {
      now: () => new Date('2026-12-13T16:00:00.000Z')
    })
    const loaded = await storeAfterRestart.listSnapshots()
    expect(loaded.map(item => item.name)).toEqual(['网络实验报告', '网络实验初稿'])
    expect(loaded[0]?.nextStep).toBe('核对 latency.csv 第 3 组的时间单位')
    expect(loaded[0]?.resources).toEqual(second.resources)

    // 修改其中一份的名称与下一步：不改变其原始资源与文件元数据，也不影响另一份快照
    const updatedSecond = await storeAfterRestart.updateNote(
      second.id,
      '网络实验报告（终稿）',
      '整理第 3 组图表单位'
    )
    expect(updatedSecond.name).toBe('网络实验报告（终稿）')
    expect(updatedSecond.nextStep).toBe('整理第 3 组图表单位')
    expect(updatedSecond.createdAt).toBe(second.createdAt)
    expect(updatedSecond.resources).toEqual(second.resources)

    const afterEdit = await storeAfterRestart.listSnapshots()
    expect(afterEdit[1]).toEqual(first)

    // 删除快照只删除本地记录，磁盘源文件与目录完整保留
    await storeAfterRestart.deleteSnapshot(first.id)
    const afterDelete = await storeAfterRestart.listSnapshots()
    expect(afterDelete.map(item => item.id)).toEqual([second.id])
    expect(await readFile(txtPath, 'utf8')).toBe('测试记录说明')
    expect(await readFile(csvPath, 'utf8')).toContain('3,0.08,s')
  })

  test('校验空白名称、空资源列表以及保存前文件已移走的异常提示', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-validate-'))
    const workDir = await mkdtemp(join(tmpdir(), 'contextos-missing-'))
    onTestFinished(async () => {
      await rm(dataDir, { recursive: true, force: true })
      await rm(workDir, { recursive: true, force: true })
    })

    const store = createSnapshotStore(dataDir)

    await expect(
      store.saveSnapshot({
        name: '   ',
        nextStep: '备注',
        resources: [{ kind: 'web', label: 'Example', url: 'https://example.com/' }]
      })
    ).rejects.toThrow('快照名称不能为空')

    await expect(
      store.saveSnapshot({
        name: '测试快照',
        nextStep: '',
        resources: []
      })
    ).rejects.toThrow('请至少选择一项有效资源')

    const missingCsv = join(workDir, '已移走.csv')
    await expect(
      store.saveSnapshot({
        name: '含缺失文件快照',
        nextStep: '',
        resources: [
          { kind: 'web', label: 'Example', url: 'https://example.com/' },
          { kind: 'file', label: '已移走.csv', path: missingCsv }
        ]
      })
    ).rejects.toThrow('以下资料当前不可访问，请取消勾选或重新选择后再保存：已移走.csv')
  })

  test('损坏 JSON 与结构异常保护：保留原文件不自动清空，并提示具体路径 (T07)', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-corrupt-'))
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }))

    const store = createSnapshotStore(dataDir)
    const brokenContent = '{ "version": 1, "snapshots": [ broken '
    await writeFile(store.storePath, brokenContent, 'utf8')

    await expect(store.listSnapshots()).rejects.toThrow(store.storePath)
    await expect(
      store.saveSnapshot({
        name: '新快照',
        nextStep: '',
        resources: [{ kind: 'web', label: 'Example', url: 'https://example.com/' }]
      })
    ).rejects.toThrow(store.storePath)

    // 原损坏文件字节未被覆盖或清空
    expect(await readFile(store.storePath, 'utf8')).toBe(brokenContent)

    const badSchemaContent = JSON.stringify({ version: 2, snapshots: 'invalid' })
    await writeFile(store.storePath, badSchemaContent, 'utf8')
    await expect(store.listSnapshots()).rejects.toThrow(store.storePath)
    expect(await readFile(store.storePath, 'utf8')).toBe(badSchemaContent)
  })

  test('模拟写入与原子替换失败时保护已有快照并清理临时文件 (T07)', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-writefail-'))
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }))

    const normalStore = createSnapshotStore(dataDir)
    await normalStore.saveSnapshot({
      name: '既有可靠快照',
      nextStep: '保留原数据',
      resources: [{ kind: 'web', label: 'Example', url: 'https://example.com/' }]
    })
    const originalRaw = await readFile(normalStore.storePath, 'utf8')

    const failingWriteStore = createSnapshotStore(dataDir, {
      fsOps: {
        writeFile: async () => {
          throw new Error('模拟磁盘空间不足')
        }
      }
    })

    await expect(
      failingWriteStore.saveSnapshot({
        name: '将失败的快照',
        nextStep: '',
        resources: [{ kind: 'web', label: 'Org', url: 'https://example.org/' }]
      })
    ).rejects.toThrow('写入快照文件失败，原始数据未被覆盖')

    expect(await readFile(normalStore.storePath, 'utf8')).toBe(originalRaw)

    const failingRenameStore = createSnapshotStore(dataDir, {
      fsOps: {
        rename: async () => {
          throw new Error('模拟重命名中断')
        }
      }
    })

    await expect(
      failingRenameStore.saveSnapshot({
        name: '重命名失败快照',
        nextStep: '',
        resources: [{ kind: 'web', label: 'Org', url: 'https://example.org/' }]
      })
    ).rejects.toThrow('写入快照文件失败，原始数据未被覆盖')

    expect(await readFile(normalStore.storePath, 'utf8')).toBe(originalRaw)
    const entries = await readdir(dataDir)
    expect(entries).toEqual(['snapshots.json'])
  })
})
