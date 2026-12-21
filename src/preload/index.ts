import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  automationSettingsChannel,
  captureSourceChannel,
  captureSourcesChannel,
  deleteSnapshotChannel,
  listSnapshotsChannel,
  pickChannel,
  previewRestoreChannel,
  restoreSelectedChannel,
  saveSnapshotChannel,
  shortcutRecheckChannel,
  shortcutStateChannel,
  shortcutTriggerChannel,
  updateNoteChannel,
  type CaptureSource,
  type ContextAPI,
  type PickKind,
  type SaveSnapshotInput,
  type ShortcutAction
} from '../shared/api'

async function invokeClean<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const cleaned = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
    throw new Error(cleaned || '操作未能完成')
  }
}

const api: ContextAPI = {
  captureSources: () => invokeClean(captureSourcesChannel),
  captureSource: ((source: CaptureSource) =>
    invokeClean(captureSourceChannel, source)) as ContextAPI['captureSource'],
  pickResources: ((kind: PickKind) =>
    invokeClean(pickChannel, kind)) as ContextAPI['pickResources'],
  listSnapshots: () => invokeClean(listSnapshotsChannel),
  saveSnapshot: (input: SaveSnapshotInput) => invokeClean(saveSnapshotChannel, input),
  updateNote: (id: string, name: string, nextStep: string) =>
    invokeClean(updateNoteChannel, id, name, nextStep),
  deleteSnapshot: (id: string) => invokeClean(deleteSnapshotChannel, id),
  previewRestore: (id: string) => invokeClean(previewRestoreChannel, id),
  restoreSelected: (id, resourceIds, confirmedVersions) =>
    invokeClean(restoreSelectedChannel, id, resourceIds, confirmedVersions),
  openAutomationSettings: () => invokeClean(automationSettingsChannel),
  recheckShortcuts: () => invokeClean(shortcutRecheckChannel),
  getShortcutState: () => invokeClean(shortcutStateChannel),
  onShortcutAction: listener => {
    const handler = (_event: IpcRendererEvent, action: unknown, fromHotkey: unknown) => {
      if (action === 'save' || action === 'restore-latest') {
        listener(action as ShortcutAction, fromHotkey === true)
      }
    }
    ipcRenderer.on(shortcutTriggerChannel, handler)
    return () => {
      ipcRenderer.removeListener(shortcutTriggerChannel, handler)
    }
  }
}

contextBridge.exposeInMainWorld('contextOS', api)
