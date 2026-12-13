import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertCircle,
  CheckCircle2,
  Compass,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Globe,
  History,
  Info,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  X
} from 'lucide-react'
import {
  extensions,
  type CandidateResource,
  type CaptureSource,
  type ContextAPI,
  type PickKind,
  type SourceCaptureResult
} from '../shared/api'
import {
  mergeCandidates,
  parseWebCandidate,
  removeCandidate,
  setAllChecked,
  setGroupChecked,
  toggleCandidate,
  type CandidateOrigin,
  type SelectableCandidate
} from '../shared/resources'
import logo from './logo.svg'
import folderIllustration from './folder.svg'
import './style.css'

declare global {
  interface Window {
    contextOS: ContextAPI
  }
}

type Panel = 'save' | 'restore'

type SourceState =
  | { phase: 'awaiting_consent' }
  | { phase: 'loading' }
  | { phase: 'done'; result: SourceCaptureResult }

// 旧标记也可能由单独采集写入，不能作为双来源自动采集的依据。
const CAPTURE_NOTICE_KEY = 'contextos.autoCaptureBoth'

function readCaptureNoticeAck(): boolean {
  try {
    return window.localStorage.getItem(CAPTURE_NOTICE_KEY) === '1'
  } catch {
    return false
  }
}

function writeCaptureNoticeAck(): void {
  try {
    window.localStorage.setItem(CAPTURE_NOTICE_KEY, '1')
  } catch {
    // Ignore storage write failure in restricted environments
  }
}

function originBadgeText(origin: CandidateOrigin): string {
  if (origin === 'chrome') return 'Chrome'
  if (origin === 'finder') return 'Finder'
  return '手动添加'
}

function describeSourceState(source: CaptureSource, state: SourceState): {
  tone: 'neutral' | 'ok' | 'warn' | 'error'
  summary: string
  detail?: string
} {
  const appName = source === 'chrome' ? 'Google Chrome' : 'Finder'
  if (state.phase === 'awaiting_consent') {
    return {
      tone: 'neutral',
      summary: '待确认后采集',
      detail: source === 'chrome' ? '仅读取普通窗口网页标题与地址' : '仅读取窗口当前本地目录路径'
    }
  }
  if (state.phase === 'loading') {
    return {
      tone: 'neutral',
      summary: '正在采集…',
      detail: '首次系统授权可能需要数秒确认'
    }
  }

  const { result } = state
  switch (result.status) {
    case 'ok':
      return {
        tone: 'ok',
        summary: `已采集 ${result.items.length} 项`
      }
    case 'empty':
      return {
        tone: 'neutral',
        summary: '成功但无可用条目',
        detail:
          source === 'chrome'
            ? '未发现普通窗口中的 http/https 网页（隐身窗口与内部页已跳过）'
            : '未发现指向普通本地目录的 Finder 窗口'
      }
    case 'not_running':
      return {
        tone: 'neutral',
        summary: '应用未运行',
        detail: `${appName} 当前未运行，应用不会自动启动它`
      }
    case 'denied':
      return {
        tone: 'warn',
        summary: '自动化权限被拒绝',
        detail: `请在“系统设置 → 隐私与安全性 → 自动化”中允许 ContextOS 控制 ${appName}，再手动重试；也可直接手动添加。`
      }
    case 'error':
    default:
      return {
        tone: 'error',
        summary: result.reason === 'timeout' ? '采集超时' : '采集异常',
        detail:
          result.reason === 'timeout'
            ? '等待响应超时。若刚完成系统授权，可点击右侧重试，或直接手动补充资料。'
            : '未能读取当前窗口信息，另一来源和手动添加仍可继续使用。'
      }
  }
}

const GROUPS: Array<{
  kind: CandidateResource['kind']
  title: string
  emptyHint: string
}> = [
  {
    kind: 'web',
    title: '网页',
    emptyHint: '暂无网页候选项，可从 Chrome 普通窗口采集或在上方手动添加 http/https 网址。'
  },
  {
    kind: 'folder',
    title: '文件夹',
    emptyHint: '暂无文件夹候选项，可从 Finder 窗口采集或点击“添加文件夹”。'
  },
  {
    kind: 'file',
    title: '文件',
    emptyHint: `暂无本地文件，可点击“添加文件”（支持 ${extensions.join('、').toUpperCase()}）。`
  }
]

function App() {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [noticeAck, setNoticeAck] = useState<boolean>(readCaptureNoticeAck)
  const [chromeState, setChromeState] = useState<SourceState>({ phase: 'awaiting_consent' })
  const [finderState, setFinderState] = useState<SourceState>({ phase: 'awaiting_consent' })
  const [candidates, setCandidates] = useState<SelectableCandidate[]>([])
  const [pickingKind, setPickingKind] = useState<PickKind | null>(null)
  const [pickerFeedback, setPickerFeedback] = useState<string | null>(null)
  const [urlInput, setUrlInput] = useState('')
  const [urlTitleInput, setUrlTitleInput] = useState('')
  const [urlFeedback, setUrlFeedback] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)

  const modalRef = useRef<HTMLDialogElement>(null)
  const sessionRef = useRef(0)
  const requestRef = useRef<{ chrome: number; finder: number }>({ chrome: 0, finder: 0 })
  const dismissedKeysRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const dialogEl = modalRef.current
    if (!panel || !dialogEl) return
    if (!dialogEl.open) {
      dialogEl.showModal()
    }
  }, [panel])

  async function runSourceCapture(source: CaptureSource, session: number) {
    const reqId = ++requestRef.current[source]
    const setSourceState = source === 'chrome' ? setChromeState : setFinderState
    setSourceState({ phase: 'loading' })

    try {
      const result = await window.contextOS.captureSource(source)
      if (sessionRef.current !== session || requestRef.current[source] !== reqId) {
        return
      }
      setSourceState({ phase: 'done', result })
      if (result.items.length > 0) {
        setCandidates(prev =>
          mergeCandidates(prev, result.items, source, dismissedKeysRef.current).next
        )
      }
    } catch {
      if (sessionRef.current !== session || requestRef.current[source] !== reqId) {
        return
      }
      setSourceState({
        phase: 'done',
        result: { source, status: 'error', items: [], reason: 'execution' }
      })
    }
  }

  function startBothCaptures(session: number) {
    void runSourceCapture('chrome', session)
    void runSourceCapture('finder', session)
  }

  function openSavePanel() {
    if (panel === 'save') {
      modalRef.current?.focus()
      return
    }
    const session = ++sessionRef.current
    dismissedKeysRef.current = new Set()
    setCandidates([])
    setPickingKind(null)
    setPickerFeedback(null)
    setUrlInput('')
    setUrlTitleInput('')
    setUrlFeedback(null)

    const acknowledged = readCaptureNoticeAck()
    setNoticeAck(acknowledged)
    if (acknowledged) {
      setChromeState({ phase: 'loading' })
      setFinderState({ phase: 'loading' })
      setPanel('save')
      startBothCaptures(session)
    } else {
      setChromeState({ phase: 'awaiting_consent' })
      setFinderState({ phase: 'awaiting_consent' })
      setPanel('save')
    }
  }

  function openRestorePanel() {
    if (panel === 'restore') {
      modalRef.current?.focus()
      return
    }
    ++sessionRef.current
    setPanel('restore')
  }

  function closePanel() {
    if (pickingKind !== null) return
    ++sessionRef.current
    requestRef.current = {
      chrome: requestRef.current.chrome + 1,
      finder: requestRef.current.finder + 1
    }
    dismissedKeysRef.current = new Set()
    modalRef.current?.close()
    setPanel(null)
    setCandidates([])
    setPickerFeedback(null)
    setUrlInput('')
    setUrlTitleInput('')
    setUrlFeedback(null)
  }

  function handleConfirmNoticeAndCapture() {
    writeCaptureNoticeAck()
    setNoticeAck(true)
    startBothCaptures(sessionRef.current)
  }

  function handleRetrySource(source: CaptureSource) {
    void runSourceCapture(source, sessionRef.current)
  }

  async function handlePickLocal(kind: PickKind) {
    if (pickingKind !== null) return
    const session = sessionRef.current
    setPickingKind(kind)
    setPickerFeedback(null)

    try {
      const chosen = await window.contextOS.pickResources(kind)
      if (sessionRef.current !== session) return
      if (chosen.length === 0) return

      setCandidates(prev => {
        const merged = mergeCandidates(prev, chosen, 'manual')
        if (merged.addedCount === 0 && merged.duplicateCount > 0) {
          setPickerFeedback('所选路径已在候选列表中，未重复添加。')
        }
        return merged.next
      })
    } catch {
      if (sessionRef.current !== session) return
      setPickerFeedback(
        kind === 'folder'
          ? '未能添加文件夹，请选择可访问的普通本地目录（不支持应用程序包）。'
          : '未能添加文件，请选择可读取、不可执行的普通资料文件。'
      )
    } finally {
      if (sessionRef.current === session) {
        setPickingKind(null)
      }
    }
  }

  function handleAddWebUrl(event: FormEvent) {
    event.preventDefault()
    setUrlFeedback(null)
    const parsed = parseWebCandidate(urlInput, urlTitleInput)
    if (!parsed.ok) {
      setUrlFeedback({ tone: 'error', text: parsed.error })
      return
    }

    const merged = mergeCandidates(candidates, [parsed.resource], 'manual')
    if (merged.addedCount === 0) {
      setUrlFeedback({ tone: 'info', text: '该网址已在候选列表中，未重复添加。' })
      return
    }

    setCandidates(merged.next)
    setUrlInput('')
    setUrlTitleInput('')
  }

  function handleRemoveCandidate(key: string) {
    dismissedKeysRef.current.add(key)
    setCandidates(prev => removeCandidate(prev, key))
  }

  const selectedCount = candidates.filter(item => item.checked).length

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 items-center gap-3">
        <img src={logo} width="32" alt="" />
        <span className="mr-auto text-[20px] font-semibold tracking-tight">ContextOS</span>
        <button className="secondary" onClick={openRestorePanel}>
          <History />恢复快照
        </button>
        <button className="primary" onClick={openSavePanel}>
          <Plus />保存快照
        </button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col overflow-auto text-center">
        <div className="m-auto flex flex-col items-center px-6 py-5">
          <img src={folderIllustration} alt="" className="illustration" />
          <h1 className="mt-4 text-[26px] font-semibold tracking-tight">还没有快照</h1>
          <p className="mt-2 mb-6 max-w-md text-[15px] leading-6 text-slate-500">
            打开保存面板采集 Chrome 普通窗口网页与 Finder 文件夹，或手动补充网址、目录和本地资料文件。
          </p>
          <button className="primary large" onClick={openSavePanel}>
            <Plus />保存快照
          </button>
        </div>
      </main>

      <footer className="flex shrink-0 items-center justify-center gap-1.5 pb-6 text-[13px] text-slate-500">
        <ShieldCheck size={16} />候选项仅在内存预览，关闭面板后会清空草稿，原资料不会被修改
      </footer>

      <dialog
        ref={modalRef}
        aria-labelledby="panel-heading"
        onCancel={event => {
          event.preventDefault()
          closePanel()
        }}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 id="panel-heading" className="text-lg font-semibold">
              {panel === 'save' ? '保存快照 · 候选资料预览' : '恢复快照'}
            </h2>
            {panel === 'save' && (
              <p className="mt-0.5 text-xs text-slate-500">
                候选项仅在内存展示，请留意排除含私人参数的链接
              </p>
            )}
          </div>
          <button
            className="icon"
            aria-label="关闭面板"
            disabled={pickingKind !== null}
            onClick={closePanel}
          >
            <X />
          </button>
        </div>

        {panel === 'save' ? (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
            {!noticeAck && (
              <section
                aria-label="自动采集说明"
                className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 text-left"
              >
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 shrink-0 text-indigo-600" size={18} />
                  <div className="min-w-0 flex-1 text-xs leading-5 text-slate-700">
                    <p className="font-semibold text-slate-900">首次自动采集说明</p>
                    <p className="mt-1">
                      单独点击下方的「采集」仅本次读取对应来源。点击「开始自动采集」后，本次及以后每次打开保存面板，ContextOS 都会读取运行中 Google Chrome 普通窗口的网页标题与地址，以及 Finder 窗口指向的本地文件夹路径。不会启动未运行的应用，也不读取隐身窗口、网页正文、表单、Cookie 或剪贴板。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="primary small shrink-0"
                    disabled={chromeState.phase === 'loading' || finderState.phase === 'loading'}
                    onClick={handleConfirmNoticeAndCapture}
                  >
                    开始自动采集
                  </button>
                </div>
              </section>
            )}

            <section aria-label="自动采集状态" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(['chrome', 'finder'] as const).map(source => {
                const state = source === 'chrome' ? chromeState : finderState
                const info = describeSourceState(source, state)
                const isLoading = state.phase === 'loading'
                const title = source === 'chrome' ? 'Google Chrome' : 'Finder'
                return (
                  <div
                    key={source}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
                        {source === 'chrome' ? (
                          <Compass className="text-indigo-500" size={16} />
                        ) : (
                          <Folder className="text-indigo-500" size={16} />
                        )}
                        <span>{title}</span>
                      </div>
                      <button
                        type="button"
                        className="ghost"
                        disabled={isLoading}
                        onClick={() => handleRetrySource(source)}
                      >
                        <RefreshCw className={isLoading ? 'animate-spin' : ''} size={13} />
                        {state.phase === 'awaiting_consent' ? '采集' : '重试'}
                      </button>
                    </div>
                    <div className="mt-1.5 flex items-start gap-1.5 text-xs leading-5">
                      {isLoading ? (
                        <Loader2 className="mt-0.5 shrink-0 animate-spin text-indigo-500" size={14} />
                      ) : info.tone === 'ok' ? (
                        <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600" size={14} />
                      ) : info.tone === 'warn' || info.tone === 'error' ? (
                        <AlertCircle className="mt-0.5 shrink-0 text-amber-600" size={14} />
                      ) : (
                        <Info className="mt-0.5 shrink-0 text-slate-400" size={14} />
                      )}
                      <div className="min-w-0">
                        <p className="font-medium text-slate-700">{info.summary}</p>
                        {info.detail && <p className="text-slate-500">{info.detail}</p>}
                      </div>
                    </div>
                  </div>
                )
              })}
            </section>

            <section
              aria-label="手动补充资料"
              className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">手动添加资料</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="secondary small"
                    disabled={pickingKind !== null}
                    onClick={() => handlePickLocal('folder')}
                  >
                    <FolderPlus />
                    {pickingKind === 'folder' ? '选择目录中…' : '添加文件夹'}
                  </button>
                  <button
                    type="button"
                    className="secondary small"
                    disabled={pickingKind !== null}
                    onClick={() => handlePickLocal('file')}
                  >
                    <FilePlus2 />
                    {pickingKind === 'file' ? '选择文件中…' : '添加文件'}
                  </button>
                </div>
              </div>

              <form className="flex flex-wrap gap-2" onSubmit={handleAddWebUrl}>
                <input
                  type="text"
                  aria-label="网页地址"
                  placeholder="https://example.com/参考网页"
                  value={urlInput}
                  onChange={event => {
                    setUrlInput(event.target.value)
                    if (urlFeedback) setUrlFeedback(null)
                  }}
                  className="min-w-[200px] flex-2"
                />
                <input
                  type="text"
                  aria-label="网页标题（可选）"
                  placeholder="可选标题"
                  value={urlTitleInput}
                  onChange={event => setUrlTitleInput(event.target.value)}
                  className="min-w-[120px] flex-1"
                />
                <button type="submit" className="secondary small !h-[36px] !px-3">
                  <Link2 />添加网址
                </button>
              </form>

              {urlFeedback && (
                <p
                  role={urlFeedback.tone === 'error' ? 'alert' : 'status'}
                  className={`text-xs ${
                    urlFeedback.tone === 'error' ? 'text-red-700' : 'text-slate-600'
                  }`}
                >
                  {urlFeedback.text}
                </p>
              )}
              {pickerFeedback && (
                <p role="alert" className="text-xs text-red-700">
                  {pickerFeedback}
                </p>
              )}
            </section>

            <div className="flex items-center justify-between pt-1">
              <p className="text-xs font-medium text-slate-600" aria-live="polite">
                已选 {selectedCount} 项（共 {candidates.length} 项候选资源）
              </p>
              {candidates.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="ghost"
                    disabled={selectedCount === candidates.length}
                    onClick={() => setCandidates(prev => setAllChecked(prev, true))}
                  >
                    全部全选
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={selectedCount === 0}
                    onClick={() => setCandidates(prev => setAllChecked(prev, false))}
                  >
                    全部取消
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-3.5">
              {GROUPS.map(group => {
                const groupItems = candidates.filter(item => item.resource.kind === group.kind)
                const groupChecked = groupItems.filter(item => item.checked).length
                return (
                  <section
                    key={group.kind}
                    aria-label={`${group.title}分组`}
                    className="rounded-xl border border-slate-200"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3.5 py-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        {group.kind === 'web' && <Globe className="text-indigo-500" size={15} />}
                        {group.kind === 'folder' && <Folder className="text-indigo-500" size={15} />}
                        {group.kind === 'file' && <FileText className="text-indigo-500" size={15} />}
                        <span>
                          {group.title}（已选 {groupChecked} / {groupItems.length}）
                        </span>
                      </div>
                      {groupItems.length > 0 && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className="ghost"
                            disabled={groupChecked === groupItems.length}
                            onClick={() =>
                              setCandidates(prev => setGroupChecked(prev, group.kind, true))
                            }
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            disabled={groupChecked === 0}
                            onClick={() =>
                              setCandidates(prev => setGroupChecked(prev, group.kind, false))
                            }
                          >
                            取消全选
                          </button>
                        </div>
                      )}
                    </div>

                    {groupItems.length > 0 ? (
                      <ul className="divide-y divide-slate-100">
                        {groupItems.map(item => {
                          const target =
                            item.resource.kind === 'web' ? item.resource.url : item.resource.path
                          return (
                            <li
                              key={item.key}
                              className={`flex items-start gap-3 px-3.5 py-2.5 ${
                                item.checked ? 'bg-white' : 'bg-slate-50/70 opacity-70'
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="mt-1 shrink-0"
                                aria-label={`选择 ${item.resource.label}`}
                                checked={item.checked}
                                onChange={event =>
                                  setCandidates(prev =>
                                    toggleCandidate(prev, item.key, event.target.checked)
                                  )
                                }
                              />
                              <div className="min-w-0 flex-1 wrap-anywhere">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-medium text-slate-800">
                                    {item.resource.label}
                                  </span>
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                    {originBadgeText(item.origin)}
                                  </span>
                                  {!item.checked && (
                                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-700">
                                      已排除
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 select-text text-xs leading-5 text-slate-500">
                                  {target}
                                </p>
                              </div>
                              <button
                                type="button"
                                className="icon shrink-0"
                                aria-label={`移除 ${item.resource.label}`}
                                onClick={() => handleRemoveCandidate(item.key)}
                              >
                                <X />
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <p className="px-3.5 py-3 text-xs text-slate-500">{group.emptyHint}</p>
                    )}
                  </section>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center overflow-y-auto px-6 py-10">
            <History className="mb-4 text-indigo-500" size={40} strokeWidth={1.5} />
            <h3 className="font-semibold">暂无可恢复的快照</h3>
            <p className="mt-2 text-sm text-slate-500">
              当前可在保存面板中采集与整理网页、目录和本地文件候选项。
            </p>
          </div>
        )}

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-6 py-3.5">
          <span className="text-xs text-slate-500">
            {panel === 'save' ? '关闭面板将清空本次候选列表，不会改动原资料。' : ''}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={pickingKind !== null}
            onClick={closePanel}
          >
            关闭
          </button>
        </div>
      </dialog>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
