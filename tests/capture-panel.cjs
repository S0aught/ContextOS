const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')

async function checkPanel() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'capture-test', backgroundThrottling: false }
  })
  await win.loadFile(join(__dirname, '../out/renderer/index.html'))
  await win.webContents.executeJavaScript(`(${exercisePanel})()`)
  await win.webContents.executeJavaScript(`(${exerciseSnapshotManagement})()`)
}

async function exercisePanel() {
  localStorage.clear()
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
  await close()
}

async function exerciseSnapshotManagement() {
  let savedRecords = []
  let failNextSave = false
  let idSeq = 1

  const flush = () =>
    new Promise(resolve =>
      setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 0)
    )
  const click = async el => {
    if (!el) throw Error('未找到目标按钮')
    el.click()
    await flush()
  }
  const setInput = async (input, value) => {
    if (!input) throw Error('未找到目标输入框')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }

  window.contextOS = {
    async captureSource(source) {
      if (source === 'chrome') {
        return {
          source: 'chrome',
          status: 'ok',
          items: [{ kind: 'web', label: '示例文档', url: 'https://example.com/' }]
        }
      }
      return {
        source: 'finder',
        status: 'ok',
        items: [{ kind: 'folder', label: '实验目录', path: '/tmp/lab' }]
      }
    },
    async listSnapshots() {
      return [...savedRecords]
    },
    async saveSnapshot(input) {
      if (failNextSave) {
        failNextSave = false
        throw new Error('模拟磁盘写入失败，请保留草稿')
      }
      const now = new Date(Date.UTC(2026, 11, 13, 14, idSeq)).toISOString()
      const record = {
        id: `snap-${idSeq++}`,
        name: input.name.trim(),
        nextStep: (input.nextStep || '').trim(),
        createdAt: now,
        updatedAt: now,
        resources: input.resources.map((res, idx) => ({ id: `res-${idx}`, ...res }))
      }
      savedRecords = [record, ...savedRecords]
      return record
    },
    async updateNote(id, name, nextStep) {
      const idx = savedRecords.findIndex(item => item.id === id)
      if (idx === -1) throw new Error('未找到快照')
      const updated = {
        ...savedRecords[idx],
        name: name.trim(),
        nextStep: nextStep.trim(),
        updatedAt: new Date().toISOString()
      }
      savedRecords[idx] = updated
      return updated
    },
    async deleteSnapshot(id) {
      savedRecords = savedRecords.filter(item => item.id !== id)
    }
  }

  // 1. 打开保存面板：验证默认名称、空白名称反馈、无选中资源反馈、保存失败保留草稿
  await click(document.querySelector('header .primary'))
  const nameInput = document.querySelector('[aria-label="快照名称"]')
  const nextInput = document.querySelector('[aria-label="下一步备注"]')
  if (!nameInput.value.includes('月')) throw Error('未自动填充默认快照名称')

  const findButtonByText = text =>
    [...document.querySelectorAll('dialog button')].find(btn => btn.textContent.includes(text))

  await setInput(nameInput, '   ')
  await click(findButtonByText('确认保存'))
  if (!document.body.textContent.includes('快照名称不能为空')) {
    throw Error('空白名称未给出明确提示')
  }

  await setInput(nameInput, '草稿保留测试')
  await setInput(nextInput, '核对第 3 组单位')
  await click(findButtonByText('全部取消'))
  await click(findButtonByText('确认保存'))
  if (!document.body.textContent.includes('请至少勾选一项有效资源')) {
    throw Error('无选中资源时未给出明确提示')
  }

  await click(findButtonByText('全部全选'))
  failNextSave = true
  await click(findButtonByText('确认保存'))
  if (!document.body.textContent.includes('模拟磁盘写入失败')) {
    throw Error('保存失败未展示错误原因')
  }
  if (nameInput.value !== '草稿保留测试' || nextInput.value !== '核对第 3 组单位') {
    throw Error('保存失败后未保留用户草稿输入')
  }

  // 2. 重试保存第一份快照，再保存第二份快照，另打开一次并取消验证取消不落盘
  await click(findButtonByText('确认保存'))
  await click(document.querySelector('header .primary'))
  await setInput(document.querySelector('[aria-label="快照名称"]'), '网络实验报告')
  await setInput(document.querySelector('[aria-label="下一步备注"]'), '检查 latency.csv 单位')
  await click(findButtonByText('确认保存'))

  await click(document.querySelector('header .primary'))
  await setInput(document.querySelector('[aria-label="快照名称"]'), '已取消草稿')
  await click(findButtonByText('取消'))
  if (savedRecords.length !== 2) throw Error('取消面板不应写入快照')

  // 3. 验证倒序列表、搜索与清空搜索
  const cards = () => [...document.querySelectorAll('[aria-label="快照列表"] > li')]
  if (cards().length !== 2 || !cards()[0].textContent.includes('网络实验报告')) {
    throw Error('首页卡片未按创建时间倒序展示')
  }

  const searchInput = document.querySelector('[aria-label="搜索快照"]')
  await setInput(searchInput, 'latency.csv')
  if (cards().length !== 1) throw Error('按下一步搜索结果不正确')

  await setInput(searchInput, '不存在的搜索词')
  const clearBtn = [...document.querySelectorAll('main button')].find(btn =>
    btn.textContent.includes('清空搜索')
  )
  if (!clearBtn) throw Error('无搜索结果时未提供清空搜索按钮')
  await click(clearBtn)
  if (cards().length !== 2) throw Error('清空搜索后未恢复完整列表')

  // 4. 更多菜单改名、修改下一步，不影响另一份快照；二次确认删除
  await click(document.querySelector('[aria-label="更多操作：网络实验报告"]'))
  const renameMenu = [...document.querySelectorAll('[role="menuitem"]')].find(btn =>
    btn.textContent.includes('改名')
  )
  await click(renameMenu)
  await setInput(document.querySelector('[aria-label="编辑快照名称"]'), '网络实验报告（已改名）')
  await setInput(document.querySelector('[aria-label="编辑下一步备注"]'), '已核对为 80 ms')
  await click(findButtonByText('保存修改'))

  if (
    !cards()[0].textContent.includes('网络实验报告（已改名）') ||
    !cards()[0].textContent.includes('已核对为 80 ms') ||
    !cards()[1].textContent.includes('草稿保留测试')
  ) {
    throw Error('修改快照信息结果异常或影响了另一份快照')
  }

  await click(document.querySelector('[aria-label="更多操作：草稿保留测试"]'))
  const deleteMenu = [...document.querySelectorAll('[role="menuitem"]')].find(btn =>
    btn.textContent.includes('删除')
  )
  await click(deleteMenu)
  await click(findButtonByText('确认删除'))
  if (cards().length !== 1 || !cards()[0].textContent.includes('网络实验报告（已改名）')) {
    throw Error('删除快照后列表状态不正确')
  }
}

app.whenReady().then(checkPanel).then(() => {
  console.log('通过：单来源采集、旧版标记、保存校验、失败保留草稿、搜索、编辑与删除交互')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
