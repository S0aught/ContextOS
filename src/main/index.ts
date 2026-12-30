import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  automationSettingsChannel,
  captureSourceChannel,
  captureSourcesChannel,
  deleteSnapshotChannel,
  extensions,
  listSnapshotsChannel,
  pickChannel,
  previewRestoreChannel,
  restoreSelectedChannel,
  saveSnapshotChannel,
  shortcutRecheckChannel,
  shortcutStateChannel,
  shortcutTriggerChannel,
  updateNoteChannel,
  isCaptureSource,
  type ShortcutAction,
  type ShortcutState
} from '../shared/api'
import { captureSource, captureSources } from './capture'
import { openDocument } from './open-document'
import { pickResources } from './picker'
import { createRestoreService } from './restore'
import { selfCheck } from './self-check'
import { checkMacShortcuts } from './shortcut-check'
import { createShortcutManager } from './shortcuts'
import { createSnapshotStore } from './storage'

const devURL = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
const home = new URL(devURL || pathToFileURL(join(__dirname, '../renderer/index.html'))).href
const scriptsDir = app.isPackaged
  ? join(process.resourcesPath, 'scripts')
  : join(__dirname, '../../resources/scripts')

let mainWindow: BrowserWindow | null = null
let rendererReady = false
let pendingShortcutAction: ShortcutState['pendingAction'] = null

function assertTrustedSender(event: IpcMainInvokeEvent): BrowserWindow {
  const win = mainWindow
  if (
    !win ||
    event.sender !== win.webContents ||
    event.senderFrame !== win.webContents.mainFrame ||
    event.senderFrame.url !== home
  ) {
    throw new Error('无效的请求来源')
  }
  return win
}

function bringWindowToFront(win: BrowserWindow) {
  if (win.isDestroyed()) return
  if (process.platform === 'darwin') {
    app.show()
  }
  if (win.isMinimized()) {
    win.restore()
  }
  if (!win.isVisible()) {
    win.show()
  }
  app.focus({ steal: true })
  win.focus()
}

function createWindow(stealFocusOnShow = false) {
  rendererReady = false
  const win = new BrowserWindow({
    title: 'ContextOS',
    width: 1050,
    height: 720,
    minWidth: 800,
    minHeight: 560,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 20, y: 29 },
    backgroundColor: '#fafafd',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.once('ready-to-show', () => {
    if (stealFocusOnShow) {
      bringWindowToFront(win)
    } else {
      win.show()
    }
  })
  win.on('closed', () => {
    mainWindow = null
    rendererReady = false
    pendingShortcutAction = null
  })
  void win.loadURL(home)
}

function dispatchShortcutAction(action: ShortcutAction, fromHotkey = false) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingShortcutAction = { action, fromHotkey }
    createWindow(true)
    return
  }

  bringWindowToFront(mainWindow)
  if (rendererReady) {
    mainWindow.webContents.send(shortcutTriggerChannel, action, fromHotkey)
  } else {
    pendingShortcutAction = { action, fromHotkey }
  }
}

async function start() {
  const executable = app.isPackaged
    ? join(process.resourcesPath, 'shortcut-check')
    : join(__dirname, '../../build/shortcut-check')
  const checks = await checkMacShortcuts(executable)
  const store = createSnapshotStore(app.getPath('userData'))
  const restorer = createRestoreService(store, {
    openExternal: url => shell.openExternal(url),
    openPath: (path, sourceApp) => sourceApp ? openDocument(path, sourceApp) : shell.openPath(path)
  })
  const shortcuts = createShortcutManager(globalShortcut, action => dispatchShortcutAction(action, true), checks)
  shortcuts.registerAll()

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'ContextOS',
        submenu: [
          { label: '保存快照…', click: () => dispatchShortcutAction('save') },
          { label: '恢复最近快照…', click: () => dispatchShortcutAction('restore-latest') },
          { type: 'separator' },
          { label: '隐藏 ContextOS', role: 'hide' },
          { label: '隐藏其他', role: 'hideOthers' },
          { label: '全部显示', role: 'unhide' },
          { type: 'separator' },
          { label: '退出 ContextOS', role: 'quit' }
        ]
      },
      {
        label: '编辑',
        submenu: [
          { label: '撤销', role: 'undo' },
          { label: '重做', role: 'redo' },
          { type: 'separator' },
          { label: '剪切', role: 'cut' },
          { label: '复制', role: 'copy' },
          { label: '粘贴', role: 'paste' },
          { label: '全选', role: 'selectAll' }
        ]
      },
      {
        label: '窗口',
        submenu: [
          { label: '最小化', role: 'minimize' },
          { label: '关闭窗口', role: 'close' }
        ]
      }
    ])
  )

  ipcMain.handle(captureSourcesChannel, event => {
    assertTrustedSender(event)
    return captureSources(scriptsDir)
  })

  ipcMain.handle(captureSourceChannel, (event, source: unknown) => {
    assertTrustedSender(event)
    if (!isCaptureSource(source)) {
      throw new Error('不支持的采集来源')
    }
    return captureSource(source, scriptsDir)
  })

  ipcMain.handle(pickChannel, (event, kind: unknown) => {
    const win = assertTrustedSender(event)
    if (kind === 'folder') {
      return pickResources('folder', () =>
        dialog.showOpenDialog(win, {
          title: '选择本地文件夹',
          buttonLabel: '添加',
          properties: ['openDirectory', 'multiSelections']
        })
      )
    }
    return pickResources(kind, () =>
      dialog.showOpenDialog(win, {
        title: '选择本地文件',
        buttonLabel: '添加',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '资料文件', extensions }]
      })
    )
  })

  ipcMain.handle(listSnapshotsChannel, event => {
    assertTrustedSender(event)
    return store.listSnapshots()
  })

  ipcMain.handle(saveSnapshotChannel, (event, input: unknown) => {
    assertTrustedSender(event)
    return store.saveSnapshot(input)
  })

  ipcMain.handle(updateNoteChannel, (event, id: unknown, name: unknown, nextStep: unknown) => {
    assertTrustedSender(event)
    return store.updateNote(id, name, nextStep)
  })

  ipcMain.handle(deleteSnapshotChannel, (event, id: unknown) => {
    assertTrustedSender(event)
    return store.deleteSnapshot(id)
  })

  ipcMain.handle(previewRestoreChannel, (event, id: unknown) => {
    assertTrustedSender(event)
    return restorer.previewRestore(id)
  })

  ipcMain.handle(
    restoreSelectedChannel,
    (event, id: unknown, resourceIds: unknown, versions: unknown) => {
      assertTrustedSender(event)
      return restorer.restoreSelected(id, resourceIds, versions)
    }
  )

  ipcMain.handle(automationSettingsChannel, event => {
    assertTrustedSender(event)
    return shell.openExternal(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Automation'
    )
  })

  let rechecking: Promise<ShortcutState['bindings']> | null = null
  let quitting = false
  ipcMain.handle(shortcutRecheckChannel, event => {
    assertTrustedSender(event)
    rechecking ??= checkMacShortcuts(executable)
      .then(result => quitting ? shortcuts.getBindings() : shortcuts.recheck(result))
      .finally(() => { rechecking = null })
    return rechecking
  })

  ipcMain.handle(shortcutStateChannel, async (event): Promise<ShortcutState> => {
    if (rechecking) await rechecking
    assertTrustedSender(event)
    rendererReady = true
    const pendingAction = pendingShortcutAction
    pendingShortcutAction = null
    return {
      bindings: shortcuts.getBindings(),
      pendingAction
    }
  })

  createWindow(false)

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow(true)
    } else {
      bringWindowToFront(mainWindow)
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('will-quit', () => {
    quitting = true
    shortcuts.unregisterAll()
  })
}

app
  .whenReady()
  .then(async () => {
    if (process.argv.includes('--self-check')) {
      await selfCheck(process.resourcesPath)
      app.exit(0)
    } else {
      await start()
    }
  })
  .catch(error => {
    console.error(error)
    app.exit(1)
  })
