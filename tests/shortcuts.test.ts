import { describe, expect, test } from 'vitest'
import type { ShortcutAction } from '../src/shared/api'
import {
  createShortcutManager,
  RESTORE_SHORTCUT_ACCELERATOR,
  SAVE_SHORTCUT_ACCELERATOR,
  type GlobalShortcutAdapter
} from '../src/main/shortcuts'

function createMockShortcutAdapter(options?: {
  failAccelerators?: ReadonlySet<string>
  throwAccelerators?: ReadonlySet<string>
}) {
  const callbacks = new Map<string, () => void>()
  const registerHistory: string[] = []
  const unregisterHistory: string[] = []

  const adapter: GlobalShortcutAdapter = {
    register(accelerator, callback) {
      registerHistory.push(accelerator)
      if (options?.throwAccelerators?.has(accelerator)) {
        throw new Error(`系统快捷键服务异常: ${accelerator}`)
      }
      if (options?.failAccelerators?.has(accelerator)) {
        return false
      }
      callbacks.set(accelerator, callback)
      return true
    },
    isRegistered(accelerator) {
      return callbacks.has(accelerator)
    },
    unregister(accelerator) {
      unregisterHistory.push(accelerator)
      callbacks.delete(accelerator)
    },
    unregisterAll() {
      for (const key of callbacks.keys()) {
        unregisterHistory.push(key)
      }
      callbacks.clear()
    }
  }

  return {
    adapter,
    callbacks,
    registerHistory,
    unregisterHistory,
    trigger(accelerator: string) {
      const fn = callbacks.get(accelerator)
      if (!fn) throw new Error(`快捷键未注册: ${accelerator}`)
      fn()
    }
  }
}

describe('全局快捷键注册、冲突降级、防重复注册与退出注销 (T08)', () => {
  test('正常注册两组快捷键并正确分发 save 与 restore-latest 动作，重复调用不重复注册', () => {
    const mock = createMockShortcutAdapter()
    const triggered: ShortcutAction[] = []
    const manager = createShortcutManager(mock.adapter, action => {
      triggered.push(action)
    })

    const firstBindings = manager.registerAll()
    expect(firstBindings).toEqual([
      {
        action: 'save',
        accelerator: SAVE_SHORTCUT_ACCELERATOR,
        display: '⌘⇧S',
        label: '打开保存面板',
        registered: true
      },
      {
        action: 'restore-latest',
        accelerator: RESTORE_SHORTCUT_ACCELERATOR,
        display: '⌘⇧R',
        label: '恢复最近快照预览',
        registered: true
      }
    ])

    // 再次调用 registerAll 不应重复向系统注册
    const secondBindings = manager.registerAll()
    expect(secondBindings).toEqual(firstBindings)
    expect(mock.registerHistory).toEqual([
      SAVE_SHORTCUT_ACCELERATOR,
      RESTORE_SHORTCUT_ACCELERATOR
    ])

    mock.trigger(SAVE_SHORTCUT_ACCELERATOR)
    mock.trigger(RESTORE_SHORTCUT_ACCELERATOR)
    expect(triggered).toEqual(['save', 'restore-latest'])
  })

  test('单个或全部快捷键冲突／异常时返回明确降级原因，不影响已成功注册的另一快捷键', () => {
    const mock = createMockShortcutAdapter({
      failAccelerators: new Set([SAVE_SHORTCUT_ACCELERATOR])
    })
    const triggered: ShortcutAction[] = []
    const manager = createShortcutManager(mock.adapter, action => {
      triggered.push(action)
    })

    const bindings = manager.registerAll()
    expect(bindings[0]?.registered).toBe(false)
    expect(bindings[0]?.error).toContain('⌘⇧S')
    expect(bindings[1]?.registered).toBe(true)

    mock.trigger(RESTORE_SHORTCUT_ACCELERATOR)
    expect(triggered).toEqual(['restore-latest'])

    // 模拟底层抛出异常也不崩溃
    const throwingMock = createMockShortcutAdapter({
      throwAccelerators: new Set([SAVE_SHORTCUT_ACCELERATOR, RESTORE_SHORTCUT_ACCELERATOR])
    })
    const throwingManager = createShortcutManager(throwingMock.adapter, () => undefined)
    const failedAll = throwingManager.registerAll()
    expect(failedAll.every(item => !item.registered && Boolean(item.error))).toBe(true)
  })

  test('应用退出时注销全部已注册快捷键，重新启动后可再次干净注册', () => {
    const mock = createMockShortcutAdapter()
    const manager = createShortcutManager(mock.adapter, () => undefined)

    manager.registerAll()
    expect(mock.callbacks.size).toBe(2)

    manager.unregisterAll()
    expect(mock.callbacks.size).toBe(0)
    expect(mock.unregisterHistory).toEqual([
      SAVE_SHORTCUT_ACCELERATOR,
      RESTORE_SHORTCUT_ACCELERATOR
    ])
    expect(manager.getBindings().every(item => !item.registered)).toBe(true)

    // 模拟下次启动重新注册
    const reRegistered = manager.registerAll()
    expect(reRegistered.every(item => item.registered)).toBe(true)
    expect(mock.callbacks.size).toBe(2)
  })
})
