if (process.type === 'renderer') {
  const listeners = new Set()
  const state = {
    snapshots: [],
    restoreCalls: 0,
    previewedIds: []
  }

  window.__shortcutTestHarness = {
    state,
    emit(action, fromHotkey = true) {
      for (const fn of listeners) fn(action, fromHotkey)
    }
  }

  window.contextOS = {
    async captureSource(source) {
      if (source === 'chrome') {
        return {
          source: 'chrome',
          status: 'ok',
          items: [
            { kind: 'web', label: '参考网页 A', url: 'https://example.com/' },
            { kind: 'web', label: '参考网页 B', url: 'https://example.org/' }
          ]
        }
      }
      return { source: 'finder', status: 'empty', items: [] }
    },
    async listSnapshots() {
      return [...state.snapshots]
    },
    async recheckShortcuts() {
      const { bindings } = await window.contextOS.getShortcutState()
      return bindings.map(({ error, ...spec }) => ({ ...spec, registered: true }))
    },
    async getShortcutState() {
      return {
        bindings: [
          {
            action: 'save',
            accelerator: 'CommandOrControl+Shift+S',
            display: '⌘⇧S',
            label: '打开保存面板',
            registered: false,
            error: '⌘⇧S（打开保存面板）未能注册，可能已被其他应用占用，可直接使用窗口内按钮。'
          },
          {
            action: 'restore-latest',
            accelerator: 'CommandOrControl+Shift+R',
            display: '⌘⇧R',
            label: '恢复最近快照预览',
            registered: true
          }
        ],
        pendingAction: JSON.parse(sessionStorage.getItem('pendingAction') || 'null')
      }
    },
    onShortcutAction(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async previewRestore(id) {
      state.previewedIds.push(id)
      const found = state.snapshots.find(item => item.id === id)
      if (!found) throw new Error('未找到快照')
      return {
        snapshot: found,
        items: found.resources.map(resource => ({
          resource,
          status: 'ready',
          statusText: resource.kind === 'web' ? '合法网页' : '未发现变化',
          selectable: true,
          defaultChecked: true
        }))
      }
    },
    async restoreSelected() {
      state.restoreCalls += 1
      return {
        snapshotId: 'any',
        openedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        openedIds: [],
        failedItems: []
      }
    }
  }
  return
}

const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')

app.on('window-all-closed', () => {
  // Prevent default quit when switching test windows
})

async function checkPanel() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'capture-test', backgroundThrottling: false }
  })
  await win.loadFile(join(__dirname, '../out/renderer/index.html'))
  await win.webContents.executeJavaScript(`(${exercisePanel})()`)
  await win.webContents.executeJavaScript(`(${exerciseSnapshotManagement})()`)
  await win.webContents.executeJavaScript(`(${exerciseRestorePanel})()`)
  win.destroy()

  const shortcutWin = new BrowserWindow({
    width: 800,
    height: 560,
    useContentSize: true,
    show: false,
    webPreferences: {
      partition: 'shortcut-layout-test',
      preload: __filename,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  await shortcutWin.loadFile(join(__dirname, '../out/renderer/index.html'))
  await shortcutWin.webContents.executeJavaScript(`(${exerciseShortcutsAndMinSize})()`)
  for (const fromHotkey of [true, false]) {
    const action = { action: 'restore-latest', fromHotkey }
    await shortcutWin.webContents.executeJavaScript(
      `sessionStorage.setItem('pendingAction', JSON.stringify(${JSON.stringify(action)}))`
    )
    await shortcutWin.loadFile(join(__dirname, '../out/renderer/index.html'))
    await shortcutWin.webContents.executeJavaScript(`(${exercisePendingAction})(${fromHotkey})`)
  }
  shortcutWin.destroy()
}

async function exercisePendingAction(fromHotkey) {
  for (let frame = 0; frame < 60; frame++) {
    await new Promise(resolve => requestAnimationFrame(resolve))
    const footer = document.querySelector('footer')?.textContent || ''
    if (footer.includes(fromHotkey ? '已响应' : '待验证')) return
  }
  throw Error('窗口重建后应区分菜单操作和实际快捷键响应')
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

  for (const [index, source] of ['chrome', 'finder', 'word', 'excel', 'powerpoint', 'preview'].entries()) {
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

  const field = label => document.querySelector(`[aria-label="${label}"]`)
  localStorage.removeItem('contextos.autoSources')
  localStorage.setItem('contextos.autoCaptureBoth', '1')
  await open()
  expectCalls('chrome', 'finder')
  const toggle = name => click(field('自动采集 ' + name))
  for (const name of ['Word', 'Excel', 'PowerPoint', '预览']) {
    if (field('自动采集 ' + name).checked) throw Error('旧版授权不能覆盖新增来源')
    await toggle(name)
  }
  await toggle('Chrome')
  await toggle('Finder')
  expectCalls()
  let deniedWord = true
  window.contextOS.captureSource = async source => {
    calls.push(source)
    if (deniedWord && source === 'word') return { source, status: 'denied', items: [] }
    return { source, status: 'ok', items: [{
      kind: 'file', label: source, path: '/tmp/' + source, sourceApp: source
    }] }
  }
  await click(confirm())
  expectCalls('word', 'excel', 'powerpoint', 'preview')
  const wordButton = label => [...field('自动采集状态').children[2].querySelectorAll('button')]
    .find(b => b.textContent === label)
  await click(wordButton('手动添加'))
  if (document.activeElement.textContent !== '添加文件') throw Error('应聚焦添加文件按钮')
  await click(field('选择 excel'))
  deniedWord = false
  await click(wordButton('重新检测'))
  expectCalls('word')
  if (field('选择 excel').checked || !field('选择 word')) throw Error('重试应保留其他来源勾选状态')
  await close()
  await open()
  expectCalls('word', 'excel', 'powerpoint', 'preview')
  for (const name of ['Word', 'Excel', 'PowerPoint', '预览']) await toggle(name)
  await click(confirm())
  await close()
  await open()
  expectCalls()
  if (field('自动采集状态').querySelector('input:checked')) throw Error('应能关闭所有自动来源')
  await toggle('Chrome')
  await toggle('Finder')
  await click(confirm())
  expectCalls('chrome', 'finder')
  await close()

  const setInput = (label, value) => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  for (const [index, denied] of ['chrome', 'finder'].entries()) {
    let allowed = false
    let attempts = 0
    window.contextOS.openAutomationSettings = async () => {
      if (++attempts === 1) throw Error('无法打开')
    }
    window.contextOS.captureSource = async source => {
      calls.push(source)
      if (source === denied && !allowed) return { source, status: 'denied', items: [] }
      const item = source === 'chrome'
        ? { kind: 'web', label: '参考网页', url: 'https://example.org/' }
        : { kind: 'folder', label: '参考目录', path: '/tmp/example' }
      return { source, status: 'ok', items: [item] }
    }
    await open()
    expectCalls('chrome', 'finder')
    const card = field('自动采集状态').children[index]
    const button = text => [...card.querySelectorAll('button')].find(b => b.textContent === text)
    if (attempts || !button('重新检测')) throw Error('拒绝后应等待用户操作')
    setInput('快照名称', '保留草稿')
    setInput('下一步备注', '接着做')
    const other = denied === 'chrome' ? '选择 参考目录' : '选择 参考网页'
    await click(field(other))
    await click(button('手动添加'))
    if (denied === 'chrome' ? document.activeElement !== field('网页地址')
      : document.activeElement.textContent !== '添加文件夹') throw Error('手动添加焦点错误')
    setInput('网页地址', 'https://example.com/draft')
    await click(button('打开系统设置'))
    if (!document.body.textContent.includes('无法打开系统设置')) throw Error('缺少手动设置路径')
    await click(button('打开系统设置'))
    if (attempts !== 2 || document.body.textContent.includes('无法打开系统设置')) throw Error('设置重试失败')
    expectCalls()
    allowed = true
    await click(button('重新检测'))
    expectCalls(denied)
    if (button('打开系统设置') || !field('选择 参考网页') || !field('选择 参考目录') ||
      field(other).checked || field('快照名称').value !== '保留草稿' ||
      field('下一步备注').value !== '接着做' || field('网页地址').value !== 'https://example.com/draft') {
      throw Error('权限恢复后应补充候选并保留原有选择与输入')
    }
    await close()
  }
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
      { id: 'r-mod', kind: 'file', label: 'latency.csv', sourceApp: 'excel', path: '/tmp/lab/latency.csv', size: 40, mtimeMs: 100 },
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
            resource: { ...snapshot.resources[2], path: '/tmp/归档/latency.csv' },
            originalPath: snapshot.resources[2].path,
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

  if (!dialog.textContent.includes('由 Excel 打开')) throw Error('未展示来源应用')
  if (!dialog.textContent.includes('已定位新路径') ||
      !dialog.textContent.includes('当前位置：/tmp/归档/latency.csv') ||
      !dialog.textContent.includes('保存时：/tmp/lab/latency.csv')) {
    throw Error('已移动的资料未展示新旧路径')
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

async function exerciseShortcutsAndMinSize() {
  const flush = () =>
    new Promise(resolve =>
      setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 15)
    )
  await flush()

  const harness = window.__shortcutTestHarness
  const dialog = document.querySelector('dialog')

  // 1. 验证快捷键冲突提示横幅与底栏状态文字，且界面按钮仍可正常打开面板
  const conflictBanner = document.querySelector('[aria-label="快捷键冲突提示"]')
  if (!conflictBanner || !conflictBanner.textContent.includes('⌘⇧S')) {
    throw Error('未展示快捷键冲突降级提示')
  }
  if (!document.querySelector('footer')?.textContent.includes('未启用，请用按钮')) {
    throw Error('底栏未以文字明确标注冲突快捷键状态')
  }

  const checkButton = () => document.querySelector('[aria-label="验证全局快捷键"]')
  const footer = () => document.querySelector('footer').textContent
  if (!checkButton() || !footer().includes('待验证')) throw Error('注册成功不能当作已收到按键')
  harness.emit('restore-latest', false)
  await flush()
  if (!footer().includes('待验证')) throw Error('菜单点击不应验证快捷键')
  checkButton().click()
  await flush()
  document.querySelector('[aria-label="结束快捷键验证"]').click()
  await flush()
  if (!footer().includes('未收到')) throw Error('未收到按键时应提示检查占用')
  checkButton().click()
  await flush()
  harness.emit('restore-latest')
  await flush()
  if (!footer().includes('已响应') || dialog.open) throw Error('验证只记录响应，不切换面板')
  document.querySelector('[aria-label="结束快捷键验证"]').click()
  await flush()

  const recheck = () => document.querySelector('[aria-label="重新检测快捷键"]')
  if (!conflictBanner.contains(recheck())) throw Error('冲突时应提供重新检测')
  document.querySelector('[aria-label="关闭快捷键提示"]').click()
  await flush()
  recheck().click()
  await flush()
  if (document.querySelector('[aria-label="快捷键冲突提示"]') ||
    !footer().includes('待验证') || !footer().includes('已响应') || footer().includes('未启用')) {
    throw Error('重检应恢复冲突键，并保留另一键的响应状态')
  }

  // 2. 无快照时触发 restore-latest 快捷键：保持空首页，不弹出恢复面板、不执行恢复
  harness.emit('restore-latest')
  await flush()
  if (dialog.open || !document.body.textContent.includes('还没有快照')) {
    throw Error('无快照时触发恢复快捷键应停留在空首页')
  }

  // 3. 触发 save 快捷键呼出保存面板，修改草稿后重复触发 save 和 restore-latest 均不得覆盖草稿
  localStorage.setItem('contextos.autoCaptureBoth', '1')
  harness.emit('save')
  await flush()
  if (!dialog.open) throw Error('保存快捷键未能打开保存面板')

  const nameInput = document.querySelector('[aria-label="快照名称"]')
  const nextInput = document.querySelector('[aria-label="下一步备注"]')
  const setInput = async (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }

  await setInput(nameInput, '后台唤起草稿保护测试')
  await setInput(nextInput, '不应被重复快捷键清空')
  const firstCandidateBox = document.querySelector('[aria-label="选择 参考网页 A"]')
  firstCandidateBox.click()
  await flush()

  // 重复触发 ⌘⇧S：仅聚焦，不重置草稿或勾选
  harness.emit('save')
  await flush()
  if (
    nameInput.value !== '后台唤起草稿保护测试' ||
    nextInput.value !== '不应被重复快捷键清空' ||
    firstCandidateBox.checked
  ) {
    throw Error('重复触发保存快捷键覆盖了现有草稿')
  }

  // 保存草稿未完成时误触 ⌘⇧R：保护草稿并给出提示
  harness.emit('restore-latest')
  await flush()
  if (
    nameInput.value !== '后台唤起草稿保护测试' ||
    !dialog.textContent.includes('未自动切换到恢复预览以免丢失草稿')
  ) {
    throw Error('保存面板有草稿时触发恢复快捷键未保护草稿')
  }

  // 关闭保存草稿
  document.querySelector('[aria-label="关闭面板"]').click()
  await flush()

  // 4. 注入两份快照（含超长标题、长路径与多项资料），触发 ⌘⇧R 打开最近一份快照的只读预览
  const longTitle = '超长标题稳定性检查_'.repeat(12) + '最新快照'
  const longPath =
    '/Users/demo/课程实验与报告归档目录/' + '子目录层级含有较长中文与空格名称/'.repeat(6) + 'latency.csv'
  const manyResources = Array.from({ length: 12 }, (_, idx) => ({
    id: `res-long-${idx}`,
    kind: idx === 0 ? 'web' : 'file',
    label: idx === 0 ? '公开实验参考页' : `实验数据记录_${idx}_${'长文件名片段'.repeat(4)}.csv`,
    ...(idx === 0
      ? { url: 'https://example.com/experiment/reference?section=' + 'long_query_param_'.repeat(5) }
      : { path: `${longPath}_${idx}.csv`, size: 128, mtimeMs: 1000 })
  }))

  harness.state.snapshots = [
    {
      id: 'snap-old',
      name: '较早的快照',
      nextStep: '旧备注',
      createdAt: '2026-12-14T10:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      resources: [{ id: 'r-old', kind: 'web', label: 'Old', url: 'https://example.org/' }]
    },
    {
      id: 'snap-latest',
      name: longTitle,
      nextStep: '在 800x560 最小窗口下检查长标题、长路径滚动与底部按钮可达性',
      createdAt: '2026-12-15T12:00:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
      resources: manyResources
    }
  ]

  harness.emit('restore-latest')
  await flush()
  await flush()

  if (!dialog.open || harness.state.previewedIds.join(',') !== 'snap-latest') {
    throw Error('恢复快捷键未打开最近一份快照的恢复预览')
  }
  if (harness.state.restoreCalls !== 0) {
    throw Error('恢复快捷键绝不能直接执行批量打开')
  }

  // 重复按 ⌘⇧R 不重置用户在恢复预览中的勾选修改
  const firstRestoreBox = document.querySelector('[aria-label="选择恢复 公开实验参考页"]')
  firstRestoreBox.click()
  await flush()
  harness.emit('restore-latest')
  await flush()
  if (firstRestoreBox.checked || harness.state.previewedIds.length !== 1) {
    throw Error('已处于最近快照恢复预览时重复按快捷键不应重置勾选状态')
  }

  // 5. 验证 800 × 560 最小窗口下无横向溢出、内容区可纵向滚动、底部主操作按钮完整可见
  if (document.documentElement.scrollWidth > window.innerWidth + 1) {
    throw Error(`最小尺寸下出现横向溢出: ${document.documentElement.scrollWidth} > ${window.innerWidth}`)
  }
  const restoreBtn = [...dialog.querySelectorAll('button')].find(btn =>
    btn.textContent.includes('恢复所选')
  )
  const closeBtn = dialog.querySelector('[aria-label="关闭面板"]')
  const btnRect = restoreBtn.getBoundingClientRect()
  const closeRect = closeBtn.getBoundingClientRect()
  if (
    btnRect.bottom > window.innerHeight ||
    btnRect.top < 0 ||
    closeRect.right > window.innerWidth
  ) {
    throw Error('800x560 最小窗口下长标题挤出关闭按钮或底部恢复按钮不可见')
  }
}

app.whenReady().then(checkPanel).then(() => {
  console.log('通过：六来源独立选择与授权迁移、单来源采集、权限引导与重检、保存校验、搜索编辑删除、恢复确认重试、快捷键冲突恢复与 800x560 布局检查')
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
