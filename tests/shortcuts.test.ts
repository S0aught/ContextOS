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

describe('macOS 快捷键占用检查', () => {
  test('即使 Electron 会接受同键，遇到独占注册也跳过保存键，恢复键仍启用', () => {
    const mock = createMockShortcutAdapter()
    const manager = createShortcutManager(mock.adapter, () => {}, {
      save: 'occupied', 'restore-latest': 'clear'
    })
    const [save, restore] = manager.registerAll()
    expect(save.registered).toBe(false)
    expect(save.error).toContain('占用')
    expect(restore.registered).toBe(true)
    expect(mock.registerHistory).toEqual([RESTORE_SHORTCUT_ACCELERATOR])
  })

  test('系统保留键和检测异常分别提示，不误报可用', () => {
    const mock = createMockShortcutAdapter()
    const manager = createShortcutManager(mock.adapter, () => {}, {
      save: 'system', 'restore-latest': 'unknown'
    })
    const [save, restore] = manager.registerAll()
    expect(save.error).toContain('系统')
    expect(restore.error).toContain('无法检查')
    expect(mock.registerHistory).toEqual([])
  })

  test('注册后复核失败时立即释放本次登记，不注销原有登记', () => {
    const mock = createMockShortcutAdapter({failAccelerators: new Set([RESTORE_SHORTCUT_ACCELERATOR])})
    mock.adapter.isRegistered = () => false
    const manager = createShortcutManager(mock.adapter, () => {})
    expect(manager.registerAll().every(item => !item.registered)).toBe(true)
    expect(mock.callbacks.size).toBe(0)
    expect(mock.unregisterHistory).toEqual([SAVE_SHORTCUT_ACCELERATOR])
  })
})

describe('运行中重新检测快捷键', () => {
  const clear = { save: 'clear', 'restore-latest': 'clear' } as const

  test('解除占用后只补注册缺失键，保留正常键及其回调', () => {
    const mock = createMockShortcutAdapter()
    const actions: ShortcutAction[] = []
    const manager = createShortcutManager(mock.adapter, a => actions.push(a), { ...clear, save: 'occupied' })
    manager.registerAll()
    const restore = mock.callbacks.get(RESTORE_SHORTCUT_ACCELERATOR)
    expect(manager.recheck(clear).every(b => b.registered)).toBe(true)
    manager.recheck(clear)
    expect(mock.callbacks.get(RESTORE_SHORTCUT_ACCELERATOR)).toBe(restore)
    expect(mock.registerHistory).toEqual([RESTORE_SHORTCUT_ACCELERATOR, SAVE_SHORTCUT_ACCELERATOR])
    expect(mock.unregisterHistory).toEqual([])
    mock.trigger(SAVE_SHORTCUT_ACCELERATOR)
    mock.trigger(RESTORE_SHORTCUT_ACCELERATOR)
    expect(actions).toEqual(['save', 'restore-latest'])
  })

  test('发现新占用仅停用冲突键，探测异常时不误注销正常键', () => {
    const mock = createMockShortcutAdapter()
    const manager = createShortcutManager(mock.adapter, () => {})
    manager.registerAll()
    const [save, restore] = manager.recheck({ save: 'system', 'restore-latest': 'unknown' })
    expect(save.registered).toBe(false)
    expect(restore.registered).toBe(true)
    expect(restore.checkUnavailable).toBe(true)
    expect(mock.unregisterHistory).toEqual([SAVE_SHORTCUT_ACCELERATOR])
    expect(manager.recheck({ save: 'unknown', 'restore-latest': 'clear' })[0].error).toContain('无法检查')
    manager.unregisterAll()
    expect(mock.callbacks.size).toBe(0)
  })

  test('本地注册丢失时重新注册，不重复占用正常键', () => {
    const mock = createMockShortcutAdapter()
    const manager = createShortcutManager(mock.adapter, () => {})
    manager.registerAll()
    mock.callbacks.delete(SAVE_SHORTCUT_ACCELERATOR)
    expect(manager.recheck(clear).every(b => b.registered)).toBe(true)
    expect(mock.registerHistory).toEqual([SAVE_SHORTCUT_ACCELERATOR, RESTORE_SHORTCUT_ACCELERATOR, SAVE_SHORTCUT_ACCELERATOR])
  })
})
