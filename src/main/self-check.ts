import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { createRestoreService } from './restore'
import { createSnapshotStore } from './storage'
import { checkMacShortcuts } from './shortcut-check'

const execFileAsync = promisify(execFile)

export async function selfCheck(resources: string) {
  const checks = await checkMacShortcuts(join(resources, 'shortcut-check'))
  if (Object.values(checks).includes('unknown')) throw new Error('无法检查 macOS 快捷键')
  console.log('通过：macOS 快捷键检测工具可执行')
  const scriptsDir = join(resources, 'scripts')
  const scripts = ['chrome.applescript', 'finder.applescript', 'documents.applescript']
  const checkScript = join(scriptsDir, 'check.applescript')
  const { stdout } = await execFileAsync('/usr/bin/osascript', [checkScript], { timeout: 10000 })
  if (stdout.trim() !== 'ContextOS OK') throw new Error('内置脚本返回异常')

  for (const name of scripts) {
    const content = await readFile(join(scriptsDir, name), 'utf8')
    if (!content.includes('NSJSONSerialization')) {
      throw new Error(`内置采集脚本内容异常: ${name}`)
    }
  }
  console.log('通过：内置 AppleScript 及采集脚本均可读取')

  const dir = await mkdtemp(join(tmpdir(), 'contextos-'))
  try {
    for (const name of scripts) {
      await execFileAsync(
        '/usr/bin/osacompile',
        ['-o', join(dir, `${name}.scpt`), join(scriptsDir, name)],
        { timeout: 10000 }
      )
    }
    const file = join(dir, '网络 实验.txt')
    const sample = '第 3 组'
    await writeFile(file, sample, { flag: 'wx' })
    if ((await readFile(file, 'utf8')) !== sample) throw new Error('临时文件读回内容不一致')

    const saved = await createSnapshotStore(dir).saveSnapshot({
      name: '路径追踪自检',
      resources: [{ kind: 'file', label: '网络 实验.txt', path: file }]
    })
    const moved = join(await realpath(dir), '已改名.txt')
    await rename(file, moved)
    await writeFile(file, '同名占位', { flag: 'wx' })
    const restore = createRestoreService(createSnapshotStore(dir), {
      openExternal: async () => { throw new Error('自检不应打开网页') },
      openPath: async target => target === moved ? '' : '未定位原件'
    })
    const [item] = (await restore.previewRestore(saved.id)).items
    if (item.originalPath !== file || item.status !== 'ready' ||
        (await restore.restoreSelected(saved.id, [item.resource.id])).openedCount !== 1) {
      throw new Error('改名后未定位到原件')
    }
    console.log('通过：临时文件改名后，预览和模拟打开均定位原件')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  console.log('通过：采集脚本编译检查及临时目录中文空格路径读写清理')
}
