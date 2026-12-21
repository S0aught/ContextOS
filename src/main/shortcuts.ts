import type { ShortcutChecks } from './shortcut-check'
import type { ShortcutAction, ShortcutBindingStatus } from '../shared/api'

export const SAVE_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+S'
export const RESTORE_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+R'

export interface GlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean
  isRegistered(accelerator: string): boolean
  unregister(accelerator: string): void
  unregisterAll(): void
}

export interface ShortcutManager {
  registerAll(): ShortcutBindingStatus[]
  recheck(checks: ShortcutChecks): ShortcutBindingStatus[]
  getBindings(): ShortcutBindingStatus[]
  unregisterAll(): void
}

const SHORTCUT_SPECS: ReadonlyArray<{
  action: ShortcutAction
  accelerator: string
  display: string
  label: string
}> = [
  {
    action: 'save',
    accelerator: SAVE_SHORTCUT_ACCELERATOR,
    display: '⌘⇧S',
    label: '打开保存面板'
  },
  {
    action: 'restore-latest',
    accelerator: RESTORE_SHORTCUT_ACCELERATOR,
    display: '⌘⇧R',
    label: '恢复最近快照预览'
  }
]

export function createShortcutManager(
  adapter: GlobalShortcutAdapter,
  onTrigger: (action: ShortcutAction) => void,
  checks: ShortcutChecks = { save: 'clear', 'restore-latest': 'clear' }
): ShortcutManager {
  const reasons = {
    system: '与 macOS 系统快捷键冲突',
    occupied: '已被其他应用占用',
    unknown: '无法检查系统占用情况，已暂停注册',
    clear: '未能注册，可能已被其他应用占用'
  }
  const ownedAccelerators = new Set<string>()
  let bindings: ShortcutBindingStatus[] | null = null

  function release(accelerator: string) {
    if (!ownedAccelerators.delete(accelerator)) return
    try {
      adapter.unregister(accelerator)
    } catch {
      // 已禁用本地回调，不让单个键的注销失败影响另一键。
    }
  }

  function getBindings(): ShortcutBindingStatus[] {
    return bindings?.map(item => ({ ...item })) ??
      SHORTCUT_SPECS.map(spec => ({ ...spec, registered: false }))
  }

  function recheck(results: ShortcutChecks): ShortcutBindingStatus[] {
    bindings = SHORTCUT_SPECS.map(spec => {
      const { action, accelerator } = spec
      const check = results[action]
      try {
        if (check === 'system' || check === 'occupied') {
          release(accelerator)
        } else {
          // 临时探测失败不影响已确认仍在本进程注册的键。
          if (ownedAccelerators.has(accelerator)) {
            if (adapter.isRegistered(accelerator)) {
              return { ...spec, registered: true, checkUnavailable: check === 'unknown' }
            }
            ownedAccelerators.delete(accelerator)
          }
          if (check === 'clear' && adapter.register(accelerator, () => {
            if (ownedAccelerators.has(accelerator)) onTrigger(action)
          })) {
            ownedAccelerators.add(accelerator)
            if (adapter.isRegistered(accelerator)) return { ...spec, registered: true }
            release(accelerator)
          }
        }
      } catch {
        release(accelerator)
      }
      return {
        ...spec,
        registered: false,
        error: `${spec.display}（${spec.label}）${reasons[check]}，请使用窗口内按钮。`
      }
    })
    return getBindings()
  }

  return {
    registerAll: () => bindings ? getBindings() : recheck(checks),
    recheck,
    getBindings,
    unregisterAll() {
      for (const accelerator of ownedAccelerators) release(accelerator)
      bindings = null
    }
  }
}
