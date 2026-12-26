import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, onTestFinished, test } from 'vitest'
import { createRestoreService } from '../src/main/restore'
import { createSnapshotStore } from '../src/main/storage'

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'contextos-location-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const folder = join(root, '实验 资料')
  const path = join(folder, '记录.txt')
  await mkdir(folder)
  await writeFile(path, '原件')
  const store = createSnapshotStore(root)
  const snapshot = await store.saveSnapshot({
    name: '追踪验证',
    resources: [
      { kind: 'file', label: '记录.txt', path },
      { kind: 'folder', label: '自定义名称', path: folder }
    ]
  })
  const opened: string[] = []
  const service = createRestoreService(createSnapshotStore(root), {
    openExternal: async () => { throw Error('不应打开网页') },
    openPath: async target => { opened.push(target); return '' }
  })
  return {
    root, folder, path, snapshot, service, opened, store,
    id: snapshot.id, fileId: snapshot.resources[0].id, folderId: snapshot.resources[1].id
  }
}

describe.runIf(process.platform === 'darwin')('macOS 原件定位', () => {
  test('父目录和文件改名，旧位置被同名资料占用，重启后仍定位原件，预览不修改快照', async () => {
    const { root, folder, path, service, opened, store, id, fileId, folderId } = await setup()
    const before = await readFile(store.storePath, 'utf8')
    const archive = join(root, '归档 目录')
    const moved = join(archive, '新记录.txt')
    await rename(folder, archive)
    await rename(join(archive, '记录.txt'), moved)
    await mkdir(folder)
    await writeFile(path, '冒名')
    const preview = await service.previewRestore(id)
    expect(preview.items).toMatchObject([
      { resource: { id: fileId, path: moved, label: '新记录.txt' }, originalPath: path, status: 'ready', defaultChecked: true },
      { resource: { id: folderId, path: archive, label: '自定义名称' }, originalPath: folder, status: 'ready' }
    ])
    expect(opened).toEqual([])
    expect(await readFile(store.storePath, 'utf8')).toBe(before)

    const again = join(root, '再次移动.txt')
    await rename(moved, again)
    expect((await service.restoreSelected(id, [fileId, folderId])).openedCount).toBe(2)
    expect(opened).toEqual([again, archive])
  })

  test('移动后修改仍要求单独确认，确认后再次更名须重新核对', async () => {
    const { root, path, service, opened, id, fileId } = await setup()
    const moved = join(root, '新地址.txt')
    await rename(path, moved)
    await writeFile(moved, '修改后的内容')
    const [item] = (await service.previewRestore(id)).items
    expect(item).toMatchObject({ originalPath: path, status: 'modified', defaultChecked: false })
    expect((await service.restoreSelected(id, [fileId])).failedCount).toBe(1)
    const again = join(root, '另一个地址.txt')
    await rename(moved, again)
    const result = await service.restoreSelected(id, [fileId], { [fileId]: item.modifiedVersion })
    expect(opened).toEqual([])
    const latest = result.failedItems[0].changedItem!
    expect(latest.resource).toMatchObject({ path: again })
    await service.restoreSelected(id, [fileId], { [fileId]: latest.modifiedVersion })
    expect(opened).toEqual([again])
  })

  test('删除后同名替换不自动打开，文件夹不可替代', async () => {
    const { folder, path, service, opened, id, fileId, folderId } = await setup()
    await rm(folder, { recursive: true })
    await mkdir(folder)
    await writeFile(path, '替代')
    const preview = await service.previewRestore(id)
    expect(preview.items).toMatchObject([
      { status: 'modified', statusText: '可能已替换', defaultChecked: false },
      { status: 'unavailable', selectable: false }
    ])
    expect((await service.restoreSelected(id, [fileId, folderId])).failedCount).toBe(2)
    expect(opened).toEqual([])
  })

  test('移动后重新检查扩展名、应用程序包及废纸篓', async () => {
    const { root, path, service, opened, id, fileId } = await setup()
    let current = path
    for (const relative of ['记录.command', '测试.app/记录.txt', '.Trash/记录.txt']) {
      const target = join(root, relative)
      await mkdir(join(target, '..'), { recursive: true })
      await rename(current, target)
      current = target
      const [item] = (await service.previewRestore(id)).items
      expect(item).toMatchObject({ status: 'unavailable', selectable: false, originalPath: path })
      expect((await service.restoreSelected(id, [fileId])).failedCount).toBe(1)
    }
    expect(opened).toEqual([])
  })
})

test('没有文件标识的旧快照仍能按原路径恢复，不猜测移动位置', async () => {
  const { root, path, snapshot, service, store, opened, id, fileId } = await setup()
  for (const item of snapshot.resources) {
    if (item.kind !== 'web') delete item.identity
  }
  await writeFile(store.storePath, JSON.stringify({ version: 1, snapshots: [snapshot] }))
  await service.restoreSelected(id, [fileId])
  expect(opened).toEqual([path])
  await rename(path, join(root, '记录.txt'))
  expect((await service.previewRestore(id)).items[0].status).toBe('unavailable')
})
