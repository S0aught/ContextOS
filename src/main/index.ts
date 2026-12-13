import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extensions, pickChannel } from '../shared/api'
import { pickResources } from './picker'
import { selfCheck } from './self-check'

const devURL = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
const home = new URL(devURL || pathToFileURL(join(__dirname, '../renderer/index.html'))).href
let mainWindow: BrowserWindow | null = null

function createWindow() {
  const win = new BrowserWindow({
    title: 'ContextOS',
    width: 1050, height: 720, minWidth: 800, minHeight: 560,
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
  win.on('closed', () => { mainWindow = null })
  void win.loadURL(home)
}

function start() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'ContextOS', submenu: [{ label: '退出 ContextOS', role: 'quit' }] },
    { label: '窗口', submenu: [
      { label: '最小化', role: 'minimize' },
      { label: '关闭窗口', role: 'close' }
    ] }
  ]))

  ipcMain.handle(pickChannel, (event, kind: unknown) => {
    const win = mainWindow
    if (!win || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== home) {
      throw new Error('无效的请求来源')
    }
    return pickResources(kind, () => dialog.showOpenDialog(win, {
      title: '选择本地文件',
      buttonLabel: '添加',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '资料文件', extensions }]
    }))
  })
  createWindow()
  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else mainWindow.show()
  })
  app.on('window-all-closed', () => app.quit())
}

app.whenReady().then(async () => {
  if (process.argv.includes('--self-check')) {
    await selfCheck(process.resourcesPath)
    app.exit(0)
  } else {
    start()
  }
}).catch(error => {
  console.error(error)
  app.exit(1)
})
