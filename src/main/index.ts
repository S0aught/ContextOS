import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  captureSourceChannel,
  captureSourcesChannel,
  deleteSnapshotChannel,
  extensions,
  listSnapshotsChannel,
  pickChannel,
  previewRestoreChannel,
  restoreSelectedChannel,
  saveSnapshotChannel,
  updateNoteChannel,
  type CaptureSource
} from '../shared/api'
import { captureSource, captureSources } from './capture'
import { pickResources } from './picker'
import { createRestoreService } from './restore'
import { selfCheck } from './self-check'
import { createSnapshotStore } from './storage'

const devURL = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
const home = new URL(devURL || pathToFileURL(join(__dirname, '../renderer/index.html'))).href
const scriptsDir = app.isPackaged
  ? join(process.resourcesPath, 'scripts')
  : join(__dirname, '../../resources/scripts')

let mainWindow: BrowserWindow | null = null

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

function createWindow() {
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
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    mainWindow = null
  })
  void win.loadURL(home)
}

function start() {
  const store = createSnapshotStore(app.getPath('userData'))
  const restorer = createRestoreService(store, {
    openExternal: url => shell.openExternal(url),
    openPath: targetPath => shell.openPath(targetPath)
  })

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'ContextOS', submenu: [{ label: '退出 ContextOS', role: 'quit' }] },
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
    if (source !== 'chrome' && source !== 'finder') {
      throw new Error('不支持的采集来源')
    }
    return captureSource(source as CaptureSource, scriptsDir)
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

  ipcMain.handle(restoreSelectedChannel, (event, id: unknown, resourceIds: unknown, versions: unknown) => {
    assertTrustedSender(event)
    return restorer.restoreSelected(id, resourceIds, versions)
  })

  createWindow()
  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else mainWindow.show()
  })
  app.on('window-all-closed', () => app.quit())
}

app
  .whenReady()
  .then(async () => {
    if (process.argv.includes('--self-check')) {
      await selfCheck(process.resourcesPath)
      app.exit(0)
    } else {
      start()
    }
  })
  .catch(error => {
    console.error(error)
    app.exit(1)
  })
