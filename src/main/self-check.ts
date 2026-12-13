import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export async function selfCheck(resources: string) {
  const script = join(resources, 'scripts', 'check.applescript')
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', [script], { timeout: 10000 })
  if (stdout.trim() !== 'ContextOS OK') throw new Error('内置脚本返回异常')
  console.log('通过：内置 AppleScript 可读取并执行')

  const dir = await mkdtemp(join(tmpdir(), 'contextos-'))
  try {
    const file = join(dir, '网络 实验.txt')
    const sample = '第 3 组'
    await writeFile(file, sample, { flag: 'wx' })
    if (await readFile(file, 'utf8') !== sample) throw new Error('临时文件读回内容不一致')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  console.log('通过：临时目录中文空格路径写入、读回和清理')
}
