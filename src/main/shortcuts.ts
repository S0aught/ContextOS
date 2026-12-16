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
  onTrigger: (action: ShortcutAction) => void
): ShortcutManager {
  const ownedAccelerators = new Set<string>()
  let hasAttemptedRegistration = false
  let bindings: ShortcutBindingStatus[] = SHORTCUT_SPECS.map(spec => ({
    action: spec.action,
    accelerator: spec.accelerator,
    display: spec.display,
    label: spec.label,
    registered: false
  }))

  return {
    registerAll(): ShortcutBindingStatus[] {
      // 防止重复注册同一组全局快捷键
      if (hasAttemptedRegistration) {
        return bindings.map(item => ({ ...item }))
      }
      hasAttemptedRegistration = true

      bindings = SHORTCUT_SPECS.map(spec => {
        let ok = false
        try {
          ok = adapter.register(spec.accelerator, () => {
            onTrigger(spec.action)
          })
          if (ok && !adapter.isRegistered(spec.accelerator)) {
            ok = false
          }
        } catch {
          ok = false
        }

        if (ok) {
          ownedAccelerators.add(spec.accelerator)
          return {
            action: spec.action,
            accelerator: spec.accelerator,
            display: spec.display,
            label: spec.label,
            registered: true
          }
        }

        return {
          action: spec.action,
          accelerator: spec.accelerator,
          display: spec.display,
          label: spec.label,
          registered: false,
          error: `${spec.display}（${spec.label}）未能注册，可能已被其他应用占用，可直接使用窗口内按钮。`
        }
      })

      return bindings.map(item => ({ ...item }))
    },

    getBindings(): ShortcutBindingStatus[] {
      return bindings.map(item => ({ ...item }))
    },

    unregisterAll(): void {
      for (const accelerator of ownedAccelerators) {
        try {
          adapter.unregister(accelerator)
        } catch {
          // Ignore teardown errors during shutdown
        }
      }
      ownedAccelerators.clear()
      hasAttemptedRegistration = false
      bindings = SHORTCUT_SPECS.map(spec => ({
        action: spec.action,
        accelerator: spec.accelerator,
        display: spec.display,
        label: spec.label,
        registered: false
      }))
    }
  }
}
