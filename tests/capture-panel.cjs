const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')

async function checkPanel() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'capture-test', backgroundThrottling: false }
  })
  await win.loadFile(join(__dirname, '../out/renderer/index.html'))
  await win.webContents.executeJavaScript(`(${exercisePanel})()`)
}

async function exercisePanel() {
  const calls = []
  window.contextOS = {
    async captureSource(source) {
      calls.push(source)
      return { source, status: 'empty', items: [] }
    }
  }
  const click = async button => {
    button.click()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }
  const open = () => click(document.querySelector('header .primary'))
  const close = () => click(document.querySelector('[aria-label="关闭面板"]'))
  const confirm = () => document.querySelector('[aria-label="自动采集说明"] button')
  const expectCalls = (...expected) => {
    if (calls.splice(0).join() !== expected.join()) throw Error('采集来源与本次选择不符')
  }

  for (const [index, source] of ['chrome', 'finder'].entries()) {
    await open()
    expectCalls()
    await click(document.querySelectorAll('[aria-label="自动采集状态"] button')[index])
    expectCalls(source)
    if (!confirm()) throw Error('单独采集后应保留双来源确认入口')
    await close()
  }

  // 旧版本的标记可能由单独采集写入，不能据此启动两个来源。
  localStorage.setItem('contextos.captureNoticeAck', '1')
  await open()
  expectCalls()
  await click(confirm())
  expectCalls('chrome', 'finder')
  await close()
  await open()
  expectCalls('chrome', 'finder')
}

app.whenReady().then(checkPanel).then(() => {
  console.log('通过：单来源采集、旧版标记和双来源确认后重开面板')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
