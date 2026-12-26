import { chmod, mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, onTestFinished, test } from 'vitest'
import { createRestoreService } from '../src/main/restore'
import { createSnapshotStore } from '../src/main/storage'

describe('恢复只读预览与变化检测 (T04)', () => {
  test('保留、修改、删除三份资料文件后预览：状态准确，预览不触发打开，变化项默认不选，缺失项禁用', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-restore-store-'))
    const workDir = await mkdtemp(join(tmpdir(), 'contextos-restore-work-'))
    onTestFinished(async () => {
      await rm(dataDir, { recursive: true, force: true })
      await rm(workDir, { recursive: true, force: true })
    })

    const labDir = join(workDir, '网络实验')
    await mkdir(labDir)
    const keepTxt = join(labDir, '记录.txt')
    const csvPath = join(labDir, 'latency.csv')
    const missingTxt = join(labDir, '补充说明.txt')

    await writeFile(keepTxt, '待核对第 3 组单位\n', 'utf8')
    await writeFile(csvPath, 'group,latency,unit\n1,30,ms\n2,45,ms\n3,0.08,s\n', 'utf8')
    await writeFile(missingTxt, '测试截图替代说明\n', 'utf8')

    const store1 = createSnapshotStore(dataDir)
    const saved = await store1.saveSnapshot({
      name: '网络实验报告',
      nextStep: '核对 latency.csv 第 3 组的时间单位',
      resources: [
        { kind: 'web', label: '参考网页 1', url: 'https://example.com/' },
        { kind: 'web', label: '参考网页 2', url: 'https://example.org/' },
        { kind: 'folder', label: '网络实验', path: labDir },
        { kind: 'file', label: '记录.txt', path: keepTxt },
        { kind: 'file', label: 'latency.csv', path: csvPath },
        { kind: 'file', label: '补充说明.txt', path: missingTxt }
      ]
    })

    // 修改 CSV 内容，并删除补充说明
    await writeFile(csvPath, 'group,latency,unit\n1,30,ms\n2,45,ms\n3,80,ms\n', 'utf8')
    await rm(missingTxt)

    const openedUrls: string[] = []
    const openedPaths: string[] = []
    // 模拟退出重启后通过新实例加载并预览
    const storeAfterRestart = createSnapshotStore(dataDir)
    const restorer = createRestoreService(storeAfterRestart, {
      openExternal: async url => {
        openedUrls.push(url)
      },
      openPath: async target => {
        openedPaths.push(target)
        return ''
      }
    })

    const preview = await restorer.previewRestore(saved.id)

    // 预览阶段绝不启动外部程序或打开网页
    expect(openedUrls).toEqual([])
    expect(openedPaths).toEqual([])

    const byLabel = new Map(preview.items.map(item => [item.resource.label, item]))

    expect(byLabel.get('参考网页 1')).toMatchObject({
      status: 'ready',
      selectable: true,
      defaultChecked: true
    })
    expect(byLabel.get('网络实验')).toMatchObject({
      status: 'ready',
      selectable: true,
      defaultChecked: true
    })
    expect(byLabel.get('记录.txt')).toMatchObject({
      status: 'ready',
      statusText: '未发现变化',
      selectable: true,
      defaultChecked: true
    })
    expect(byLabel.get('latency.csv')).toMatchObject({
      status: 'modified',
      statusText: '可能已修改',
      selectable: true,
      defaultChecked: false
    })
    expect(byLabel.get('补充说明.txt')).toMatchObject({
      status: 'unavailable',
      statusText: '无法访问',
      reason: '文件不存在或已被移走',
      selectable: false,
      defaultChecked: false
    })
  })

  test('检测仅修改时间变化、文件变为可执行以及目录缺失场景', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-meta-store-'))
    const workDir = await mkdtemp(join(tmpdir(), 'contextos-meta-work-'))
    onTestFinished(async () => {
      await rm(dataDir, { recursive: true, force: true })
      await rm(workDir, { recursive: true, force: true })
    })

    const subDir = join(workDir, '临时目录')
    await mkdir(subDir)
    const sameSizeFile = join(workDir, 'same-size.txt')
    const execLaterFile = join(workDir, 'later-exec.txt')
    await writeFile(sameSizeFile, 'ABCD', 'utf8')
    await writeFile(execLaterFile, '1234', 'utf8')

    const store = createSnapshotStore(dataDir)
    const saved = await store.saveSnapshot({
      name: '边界状态检查',
      nextStep: '',
      resources: [
        { kind: 'folder', label: '临时目录', path: subDir },
        { kind: 'file', label: 'same-size.txt', path: sameSizeFile },
        { kind: 'file', label: 'later-exec.txt', path: execLaterFile }
      ]
    })

    // 字节数不变，仅修改时间戳向后拨动 10 秒
    const future = new Date(Date.now() + 10_000)
    await utimes(sameSizeFile, future, future)
    // 文件被赋予可执行权限
    await chmod(execLaterFile, 0o755)
    // 目录被移除
    await rm(subDir, { recursive: true, force: true })

    const restorer = createRestoreService(store, {
      openExternal: async () => undefined,
      openPath: async () => ''
    })
    const preview = await restorer.previewRestore(saved.id)
    const byLabel = new Map(preview.items.map(item => [item.resource.label, item]))

    expect(byLabel.get('same-size.txt')?.status).toBe('modified')
    expect(byLabel.get('later-exec.txt')).toMatchObject({
      status: 'unavailable',
      selectable: false
    })
    expect(byLabel.get('临时目录')).toMatchObject({
      status: 'unavailable',
      reason: '目录不存在或已被移走',
      selectable: false
    })
  })
})

describe('选择性批量恢复、失败隔离、防双击与仅重试失败项 (T05)', () => {
  test('预览后变化的文件须单独确认，修改时间再次变化时旧确认和重试均不能打开', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'contextos-confirm-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, '记录.txt')
    await writeFile(path, 'A')
    const store = createSnapshotStore(dir)
    const saved = await store.saveSnapshot({
      name: '确认当前版本',
      resources: [
        { kind: 'file', label: '记录.txt', path },
        { kind: 'folder', label: '目录', path: dir }
      ]
    })
    const opened: string[] = []
    const service = createRestoreService(store, {
      openExternal: async () => undefined,
      openPath: async target => { opened.push(target); return '' }
    })
    const preview = await service.previewRestore(saved.id)
    const ids = preview.items.filter(i => i.defaultChecked).map(i => i.resource.id)
    const id = ids[0]
    await writeFile(path, 'BC')
    const first = await service.restoreSelected(saved.id, ids)
    expect(opened).toEqual([dir])
    expect(first).toMatchObject({ openedCount: 1, failedCount: 1, failedItems: [
      { resourceId: id, changedItem: { status: 'modified', defaultChecked: false } }
    ] })
    const version = first.failedItems[0].changedItem!.modifiedVersion!
    expect(version).toBeTruthy()
    expect((await service.restoreSelected(saved.id, [id])).failedCount).toBe(1)
    const future = new Date(Date.now() + 10000)
    await utimes(path, future, future)
    const stale = await service.restoreSelected(saved.id, [id], { [id]: version })
    expect(stale.failedCount).toBe(1)
    expect(opened).toEqual([dir])
    const latest = (await service.previewRestore(saved.id)).items[0].modifiedVersion!
    expect(latest).not.toBe(version)
    const confirmed = await service.restoreSelected(saved.id, [id], { [id]: latest })
    expect(confirmed.openedCount).toBe(1)
    expect(opened).toEqual([dir, path])
  })

  test('旧快照勾选多项后在执行前移走一项、双击并发调用、openPath 返回错误文字及仅重试失败项', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'contextos-exec-store-'))
    const workDir = await mkdtemp(join(tmpdir(), 'contextos-exec-work-'))
    onTestFinished(async () => {
      await rm(dataDir, { recursive: true, force: true })
      await rm(workDir, { recursive: true, force: true })
    })

    const labDir = join(workDir, '网络实验')
    await mkdir(labDir)
    const csvPath = join(labDir, 'latency.csv')
    const vanishAfterPreviewTxt = join(labDir, '记录.txt')
    const openErrTxt = join(labDir, '被占用.txt')
    const unselectedTxt = join(labDir, '补充说明.txt')

    await writeFile(csvPath, '3,80,ms\n', 'utf8')
    await writeFile(vanishAfterPreviewTxt, '实验记录\n', 'utf8')
    await writeFile(openErrTxt, '模拟打开报错\n', 'utf8')
    await writeFile(unselectedTxt, '未勾选项\n', 'utf8')

    const store = createSnapshotStore(dataDir)
    const saved = await store.saveSnapshot({
      name: '恢复执行测试',
      nextStep: '验证部分失败与重试',
      resources: [
        { kind: 'web', label: '参考页 A', url: 'https://example.com/' },
        { kind: 'folder', label: '网络实验', path: labDir },
        { kind: 'file', label: 'latency.csv', path: csvPath },
        { kind: 'file', label: '记录.txt', path: vanishAfterPreviewTxt },
        { kind: 'file', label: '被占用.txt', path: openErrTxt },
        { kind: 'file', label: '补充说明.txt', path: unselectedTxt }
      ]
    })

    // 无定位标识的旧快照仍按路径恢复，原件放回后应能重试。
    for (const resource of saved.resources) {
      if (resource.kind !== 'web') delete resource.identity
    }
    await writeFile(store.storePath, JSON.stringify({ version: 1, snapshots: [saved] }))

    const preview = await createRestoreService(store, {
      openExternal: async () => undefined,
      openPath: async () => ''
    }).previewRestore(saved.id)

    // 用户勾选前 5 项，不勾选最后 1 项（补充说明.txt）
    const selectedIds = preview.items
      .filter(item => item.resource.label !== '补充说明.txt')
      .map(item => item.resource.id)

    // 预览完成后、点击执行前，移走 记录.txt
    const parkedPath = join(workDir, '暂存记录.txt')
    await rename(vanishAfterPreviewTxt, parkedPath)

    const openedUrls: string[] = []
    const openedPaths: string[] = []
    let failOpenErrTxt = true

    const restorer = createRestoreService(store, {
      openExternal: async url => {
        await new Promise(resolve => setTimeout(resolve, 15))
        openedUrls.push(url)
      },
      openPath: async target => {
        await new Promise(resolve => setTimeout(resolve, 10))
        if (target === openErrTxt && failOpenErrTxt) {
          return '系统无法找到默认关联应用'
        }
        openedPaths.push(target)
        return ''
      }
    })

    // 模拟双击并发调用：第二次应被立即拦截，不重复打开任何资源
    const firstCall = restorer.restoreSelected(saved.id, selectedIds)
    const secondCall = restorer.restoreSelected(saved.id, selectedIds)

    await expect(secondCall).rejects.toThrow('正在执行恢复操作，请勿重复点击')
    const firstResult = await firstCall

    expect(openedUrls).toEqual(['https://example.com/'])
    expect(openedPaths).toEqual([labDir, csvPath])
    expect(firstResult.openedCount).toBe(3)
    expect(firstResult.skippedCount).toBe(1) // 未勾选的 补充说明.txt
    expect(firstResult.failedCount).toBe(2)
    expect(firstResult.failedItems.map(f => ({ label: f.label, reason: f.reason }))).toEqual([
      { label: '记录.txt', reason: '文件不存在或已被移走' },
      { label: '被占用.txt', reason: '系统无法找到默认关联应用' }
    ])

    // 放回 记录.txt 并解除 openPath 错误后，仅重试失败项
    await rename(parkedPath, vanishAfterPreviewTxt)
    failOpenErrTxt = false

    const retryIds = firstResult.failedItems.map(item => item.resourceId)
    const retryResult = await restorer.restoreSelected(saved.id, retryIds)

    // 先前已成功打开的网页、目录与 latency.csv 绝不重复请求打开
    expect(openedUrls).toEqual(['https://example.com/'])
    expect(openedPaths).toEqual([labDir, csvPath, vanishAfterPreviewTxt, openErrTxt])
    expect(retryResult.openedCount).toBe(2)
    expect(retryResult.failedCount).toBe(0)
    expect(retryResult.skippedCount).toBe(4)

    // 拒绝不属于该快照的伪造资源标识
    await expect(restorer.restoreSelected(saved.id, ['forged-resource-id'])).rejects.toThrow(
      '包含不属于该快照的资源标识'
    )
  })
})
