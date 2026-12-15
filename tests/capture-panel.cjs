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
  await win.webContents.executeJavaScript(`(${exerciseRestorePanel})()`)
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

async function exerciseRestorePanel() {
  const flush = () =>
    new Promise(resolve =>
      setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 10)
    )
  const click = async el => {
    if (!el) throw Error('恢复面板测试中未找到目标元素')
    el.click()
    await flush()
  }
  const findDialogBtn = text =>
    [...document.querySelectorAll('dialog button')].find(btn => btn.textContent.includes(text))

  const restoreCalls = []
  const confirmations = []
  let failCsvOnce = true

  const snapshot = {
    id: 'snap-restore-1',
    name: '网络实验报告（已改名）',
    nextStep: '已核对为 80 ms',
    createdAt: '2026-12-13T14:30:00.000Z',
    updatedAt: '2026-12-13T14:35:00.000Z',
    resources: [
      { id: 'r-web', kind: 'web', label: '示例文档', url: 'https://example.com/' },
      { id: 'r-dir', kind: 'folder', label: '实验目录', path: '/tmp/lab' },
      { id: 'r-mod', kind: 'file', label: 'latency.csv', path: '/tmp/lab/latency.csv', size: 40, mtimeMs: 100 },
      { id: 'r-miss', kind: 'file', label: '补充说明.txt', path: '/tmp/lab/补充说明.txt', size: 20, mtimeMs: 100 }
    ]
  }

  const prevApi = window.contextOS
  window.contextOS = {
    ...prevApi,
    async previewRestore() {
      return {
        snapshot,
        items: [
          {
            resource: snapshot.resources[0],
            status: 'ready',
            statusText: '合法网页',
            selectable: true,
            defaultChecked: true
          },
          {
            resource: snapshot.resources[1],
            status: 'ready',
            statusText: '可用文件夹',
            selectable: true,
            defaultChecked: true
          },
          {
            resource: snapshot.resources[2],
            status: 'modified',
            modifiedVersion: '41:101',
            statusText: '可能已修改',
            reason: '文件大小与保存时不同，勾选后将打开当前版本',
            selectable: true,
            defaultChecked: false
          },
          {
            resource: snapshot.resources[3],
            status: 'unavailable',
            statusText: '无法访问',
            reason: '文件不存在或已被移走',
            selectable: false,
            defaultChecked: false
          }
        ]
      }
    },
    async restoreSelected(_id, resourceIds, versions) {
      restoreCalls.push([...resourceIds])
      confirmations.push(versions)
      await new Promise(resolve => setTimeout(resolve, 25))
      if (restoreCalls.length === 3) {
        const changedItem = (await window.contextOS.previewRestore()).items[2]
        changedItem.modifiedVersion = '42:102'
        return {
          snapshotId: snapshot.id, openedCount: 0, skippedCount: 3, failedCount: 1,
          openedIds: [], failedItems: [{
            resourceId: 'r-mod', kind: 'file', label: 'latency.csv', target: '/tmp/lab/latency.csv',
            reason: '文件已变化，未打开。请重新勾选以确认当前版本。', changedItem
          }]
        }
      }
      if (failCsvOnce && resourceIds.includes('r-mod')) {
        failCsvOnce = false
        return {
          snapshotId: snapshot.id,
          openedCount: resourceIds.length - 1,
          skippedCount: 4 - resourceIds.length,
          failedCount: 1,
          openedIds: resourceIds.filter(id => id !== 'r-mod'),
          failedItems: [
            {
              resourceId: 'r-mod',
              kind: 'file',
              label: 'latency.csv',
              target: '/tmp/lab/latency.csv',
              reason: '文件在预览后被移走'
            }
          ]
        }
      }
      return {
        snapshotId: snapshot.id,
        openedCount: resourceIds.length,
        skippedCount: 4 - resourceIds.length,
        failedCount: 0,
        openedIds: [...resourceIds],
        failedItems: []
      }
    }
  }

  // 点击首页卡片上的“恢复”按钮
  const cardRestoreBtn = [...document.querySelectorAll('[aria-label="快照列表"] button')].find(
    btn => btn.textContent.includes('恢复')
  )
  await click(cardRestoreBtn)

  const dialog = document.querySelector('dialog')
  if (!dialog.textContent.includes('已核对为 80 ms')) {
    throw Error('恢复面板顶部未突出展示下一步')
  }

  const webBox = document.querySelector('[aria-label="选择恢复 示例文档"]')
  const modBox = document.querySelector('[aria-label="选择恢复 latency.csv"]')
  const missBox = document.querySelector('[aria-label="选择恢复 补充说明.txt"]')

  if (!webBox.checked || modBox.checked || !missBox.disabled) {
    throw Error('恢复预览默认勾选或禁用状态不符合约定')
  }

  // 清空选择后主按钮应禁用；点击“全选可用项”应只选上 ready 项而不自动勾选 modified 项
  await click(findDialogBtn('清空选择'))
  if (!findDialogBtn('恢复所选（0）')?.disabled) {
    throw Error('无可选项选中时恢复主按钮应禁用')
  }

  await click(findDialogBtn('全选可用项'))
  if (!webBox.checked || modBox.checked) {
    throw Error('全选可用项不应绕过确认自动勾选可能已修改的文件')
  }

  // 单独勾选确认 modified 文件
  await click(modBox)
  if (!dialog.textContent.includes('已确认打开当前版本')) {
    throw Error('勾选已修改文件后未显示确认提示')
  }

  // 双击“恢复所选（3）”，验证仅发起一次执行且正确展示部分失败结果
  const execBtn = findDialogBtn('恢复所选（3）')
  execBtn.click()
  execBtn.click()
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()

  if (restoreCalls.length !== 1) {
    throw Error('恢复按钮双击防重未生效')
  }
  if (!dialog.textContent.includes('已请求打开 2 项 · 跳过 1 项 · 失败 1 项')) {
    throw Error('恢复结果统计不正确')
  }

  // 点击“只重试失败项（1）”，验证仅发送失败项 ID，不重复打开已成功项
  await click(findDialogBtn('只重试失败项（1）'))
  await new Promise(resolve => setTimeout(resolve, 50))
  await flush()

  if (restoreCalls.length !== 2 || restoreCalls[1].join(',') !== 'r-mod') {
    throw Error('重试失败项传递的资源列表不正确')
  }
  if (!dialog.textContent.includes('失败 0 项')) {
    throw Error('重试失败项成功后结果未更新')
  }
  if (confirmations.some(v => v['r-mod'] !== '41:101' || Object.keys(v).length !== 1)) {
    throw Error('手动确认的版本未正确传递')
  }

  await click(modBox)
  await click(findDialogBtn('恢复所选（1）'))
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()
  if (modBox.checked || !findDialogBtn('只重试失败项（0）')?.disabled ||
      !dialog.textContent.includes('请重新勾选')) {
    throw Error('预览后发生变化的文件必须取消勾选，禁止直接重试')
  }
  await click(modBox)
  await click(findDialogBtn('只重试失败项（1）'))
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()
  if (confirmations[3]?.['r-mod'] !== '42:102' || restoreCalls[3].join() !== 'r-mod') {
    throw Error('再次确认时应仅重试新版本')
  }

  await click(document.querySelector('[aria-label="关闭面板"]'))
}

app.whenReady().then(checkPanel).then(() => {
  console.log('通过：单来源采集、保存校验、搜索编辑删除及恢复面板状态与重试交互')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
