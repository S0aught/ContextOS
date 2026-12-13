import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, onTestFinished, test } from 'vitest'
import {
  captureSource,
  captureSources,
  classifyScriptError,
  parseChromeOutput,
  parseFinderOutput
} from '../src/main/capture'

const execFileAsync = promisify(execFile)
const scriptsDir = resolve(__dirname, '../resources/scripts')

describe('内置 AppleScript 采集脚本校验', () => {
  test('chrome.applescript 与 finder.applescript 均能通过 osacompile 语法编译且包含安全边界', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'compile-check-'))
    onTestFinished(() => rm(outDir, { recursive: true, force: true }))

    for (const name of ['chrome.applescript', 'finder.applescript']) {
      const scriptPath = join(scriptsDir, name)
      await execFileAsync('/usr/bin/osacompile', ['-o', join(outDir, `${name}.scpt`), scriptPath])
    }

    const chromeScript = await readFile(join(scriptsDir, 'chrome.applescript'), 'utf8')
    expect(chromeScript).toContain('runningApplicationsWithBundleIdentifier:"com.google.Chrome"')
    expect(chromeScript).toContain('if winMode is "normal" then')

    const finderScript = await readFile(join(scriptsDir, 'finder.applescript'), 'utf8')
    expect(finderScript).toContain('runningApplicationsWithBundleIdentifier:"com.apple.finder"')
    expect(finderScript).toContain('if (class of win) is Finder window then')
  })
})

describe('Chrome 采集输出解析与脱敏样例校验', () => {
  test('保留带引号、逗号、中文、换行和特殊字符的标题，过滤非网页协议与内嵌凭据并按完整 URL 去重', () => {
    const sample = JSON.stringify({
      status: 'ok',
      items: [
        {
          title: '网络实验："第 3 组", 延迟 & 抖动（ms/s）\n参考表 #1',
          url: 'https://EXAMPLE.com:443/lab/report?group=3&unit=ms#table-1'
        },
        {
          title: '重复标签页（应保留首次出现）',
          url: 'https://example.com/lab/report?group=3&unit=ms#table-1'
        },
        {
          title: '查询参数不同（应作为不同网页保留）',
          url: 'https://example.com/lab/report?group=2&unit=ms#table-1'
        },
        {
          title: '内部设置页',
          url: 'chrome://settings/privacy'
        },
        {
          title: '空白页',
          url: 'about:blank'
        },
        {
          title: '本地文件协议',
          url: 'file:///Users/demo/secret.txt'
        },
        {
          title: '带内嵌账号密码的地址',
          url: 'https://student:secret123@example.org/private'
        },
        {
          title: '   ',
          url: 'https://example.org/docs'
        }
      ]
    })

    const result = parseChromeOutput(sample)
    expect(result.status).toBe('ok')
    expect(result.items).toEqual([
      {
        kind: 'web',
        label: '网络实验："第 3 组", 延迟 & 抖动（ms/s） 参考表 #1',
        url: 'https://example.com/lab/report?group=3&unit=ms#table-1'
      },
      {
        kind: 'web',
        label: '查询参数不同（应作为不同网页保留）',
        url: 'https://example.com/lab/report?group=2&unit=ms#table-1'
      },
      {
        kind: 'web',
        label: 'https://example.org/docs',
        url: 'https://example.org/docs'
      }
    ])
  })

  test('仅存在内部页或无窗口时返回 empty（成功但无条目）', () => {
    const onlyInternal = JSON.stringify({
      status: 'ok',
      items: [{ title: 'New Tab', url: 'chrome://newtab/' }]
    })
    expect(parseChromeOutput(onlyInternal)).toEqual({
      source: 'chrome',
      status: 'empty',
      items: []
    })
  })

  test('正确区分未运行、权限被拒与损坏输出', () => {
    expect(parseChromeOutput('{"status":"not_running","items":[]}')).toEqual({
      source: 'chrome',
      status: 'not_running',
      items: []
    })
    expect(parseChromeOutput('{"status":"denied","items":[]}')).toEqual({
      source: 'chrome',
      status: 'denied',
      items: []
    })
    expect(parseChromeOutput('not-json')).toEqual({
      source: 'chrome',
      status: 'error',
      items: [],
      reason: 'invalid_output'
    })
  })
})

describe('Finder 采集输出解析与目录校验', () => {
  test('保留真实可访问目录并去重（保留大小写），跳过缺失路径、普通文件和应用程序包', async () => {
    const base = await mkdtemp(join(tmpdir(), 'finder-capture-'))
    onTestFinished(() => rm(base, { recursive: true, force: true }))

    const labDir = join(base, '网络 实验')
    const secondDir = join(base, 'DataSet_A')
    const fakeApp = join(base, 'Helper.app')
    const plainFile = join(base, 'notes.txt')
    await mkdir(labDir)
    await mkdir(secondDir)
    await mkdir(fakeApp)
    await writeFile(plainFile, 'hello')

    const stdout = JSON.stringify({
      status: 'ok',
      items: [
        { path: `${labDir}/` },
        { path: labDir },
        { path: join(base, '不存在的虚拟目录') },
        { path: fakeApp },
        { path: plainFile },
        { path: secondDir }
      ]
    })

    const result = await parseFinderOutput(stdout)
    expect(result.status).toBe('ok')
    expect(result.items).toEqual([
      { kind: 'folder', label: '网络 实验', path: labDir },
      { kind: 'folder', label: 'DataSet_A', path: secondDir }
    ])
  })
})

describe('独立降级与脚本执行错误分类', () => {
  test('分类权限拒绝 (-1743)、未运行 (-600) 与超时错误', () => {
    expect(
      classifyScriptError({
        stderr: 'execution error: Not authorized to send Apple events to Google Chrome. (-1743)'
      })
    ).toEqual({ status: 'denied' })

    expect(
      classifyScriptError({
        stderr: "execution error: Application isn't running. (-600)"
      })
    ).toEqual({ status: 'not_running' })

    expect(
      classifyScriptError({
        killed: true,
        signal: 'SIGTERM',
        message: 'Command timed out'
      })
    ).toEqual({ status: 'error', reason: 'timeout' })
  })

  test('Chrome 权限被拒时 Finder 采集仍独立成功，反之亦然', async () => {
    const base = await mkdtemp(join(tmpdir(), 'isolated-capture-'))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    const labDir = join(base, '实验目录')
    await mkdir(labDir)

    const combined = await captureSources('/mock/scripts', {
      runScript: async scriptPath => {
        if (scriptPath.endsWith('chrome.applescript')) {
          const err = new Error('Not authorized (-1743)') as Error & { stderr: string }
          err.stderr = 'Not authorized to send Apple events to Google Chrome. (-1743)'
          throw err
        }
        return {
          stdout: JSON.stringify({ status: 'ok', items: [{ path: labDir }] }),
          stderr: ''
        }
      }
    })

    expect(combined.chrome).toEqual({ source: 'chrome', status: 'denied', items: [] })
    expect(combined.finder).toEqual({
      source: 'finder',
      status: 'ok',
      items: [{ kind: 'folder', label: '实验目录', path: labDir }]
    })

    const finderTimeout = await captureSource('finder', '/mock/scripts', {
      runScript: async () => {
        const err = new Error('Timed out') as Error & { killed: boolean }
        err.killed = true
        throw err
      }
    })
    expect(finderTimeout).toEqual({
      source: 'finder',
      status: 'error',
      items: [],
      reason: 'timeout'
    })
  })
})
