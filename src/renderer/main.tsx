import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Globe,
  Info,
  Keyboard,
  Link2,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import {
  captureSourcesList,
  documentApps,
  extensions,
  isCaptureSource,
  type CandidateResource,
  type CaptureSource,
  type ContextAPI,
  type PickKind,
  type RestoreExecutionResult,
  type RestorePreview,
  type ShortcutAction,
  type ShortcutBindingStatus,
  type Snapshot,
  type SourceCaptureResult
} from '../shared/api'
import {
  countSnapshotResources,
  filterSnapshots,
  formatDefaultSnapshotName,
  formatSnapshotTime,
  initialRestoreSelection,
  mergeCandidates,
  parseWebCandidate,
  reconcileRestoreSelection,
  removeCandidate,
  selectReadyRestoreItems,
  setAllChecked,
  setGroupChecked,
  sortSnapshotsDesc,
  toggleCandidate,
  validateSnapshotName,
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

type ModalMode =
  | { kind: 'save' }
  | { kind: 'restore'; snapshot: Snapshot }
  | { kind: 'edit'; snapshot: Snapshot; focusField: 'name' | 'nextStep' }
  | { kind: 'delete'; snapshot: Snapshot }

type SourceState =
  | { phase: 'awaiting_consent' }
  | { phase: 'loading' }
  | { phase: 'done'; result: SourceCaptureResult }

const AUTO_SOURCES_KEY = 'contextos.autoSources'
const legacySources: CaptureSource[] = ['chrome', 'finder']

function readAutoSources(): CaptureSource[] | null {
  try {
    const raw = window.localStorage.getItem(AUTO_SOURCES_KEY)
    if (raw === null) {
      // 旧版的双来源确认仅覆盖 Chrome 和 Finder。
      return window.localStorage.getItem('contextos.autoCaptureBoth') === '1' ? legacySources : null
    }
    const stored: unknown = JSON.parse(raw)
    if (!Array.isArray(stored) || !stored.every(isCaptureSource)) return null
    return captureSourcesList.filter(source => stored.includes(source))
  } catch {
    return null
  }
}

function originBadgeText(origin: CandidateOrigin): string {
  if (origin === 'manual') return '手动添加'
  if (origin === 'chrome') return 'Chrome'
  if (origin === 'finder') return 'Finder'
  return documentApps[origin].label
}

function describeSourceState(source: CaptureSource, state: SourceState): {
  tone: 'neutral' | 'ok' | 'warn' | 'error'
  summary: string
  detail?: string
} {
  const appName = originBadgeText(source)
  if (state.phase === 'awaiting_consent') {
    return {
      tone: 'neutral',
      summary: source === 'chrome' ? '普通窗口的网页标题和地址'
        : source === 'finder' ? '窗口中的本地文件夹路径'
        : documentApps[source].formats.join(' · ').toUpperCase()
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
            : source === 'finder' ? '未发现指向普通本地目录的 Finder 窗口'
            : '请先将支持的文件保存到本地，再重试。'
      }
    case 'not_running':
      return {
        tone: 'neutral',
        summary: '应用未运行'
      }
    case 'denied':
      return {
        tone: 'warn',
        summary: '自动化权限被拒绝',
        detail: `请在“系统设置 → 隐私与安全性 → 自动化”中允许 ContextOS 控制 ${appName}，返回后点击「重新检测」采集该来源。`
      }
    case 'error':
    default:
      return {
        tone: 'error',
        summary: result.reason === 'timeout' ? '采集超时' : '采集异常',
        detail:
          result.reason === 'timeout'
            ? '等待响应超时。若刚完成系统授权，可点击右侧重试，或直接手动补充资料。'
            : '未能读取当前窗口信息，其他来源和手动添加仍可继续使用。'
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

function extractMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim()
  }
  return fallback
}

function App() {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([])
  const [loadingSnapshots, setLoadingSnapshots] = useState<boolean>(true)
  const [storeError, setStoreError] = useState<string | null>(null)
  const [bannerNotice, setBannerNotice] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)

  const [shortcutBindings, setShortcutBindings] = useState<ShortcutBindingStatus[]>([])
  const [shortcutWarningDismissed, setShortcutWarningDismissed] = useState<boolean>(false)
  const [checkingKeys, setCheckingKeys] = useState(false)
  const [receivedKeys, setReceivedKeys] = useState<ShortcutAction[]>([])
  const [missedKeys, setMissedKeys] = useState<ShortcutAction[]>([])
  const [rechecking, setRechecking] = useState(false)
  const [recheckMessage, setRecheckMessage] = useState('')
  const [draftProtectedNotice, setDraftProtectedNotice] = useState<string | null>(null)

  const [modal, setModal] = useState<ModalMode | null>(null)

  // 保存面板草稿状态
  const [autoSources, setAutoSources] = useState<CaptureSource[] | null>(null)
  const [pendingSources, setPendingSources] = useState<CaptureSource[]>([])
  const [preferenceError, setPreferenceError] = useState(false)
  const sourcesChanged = !autoSources || captureSourcesList.some(
    source => autoSources.includes(source) !== pendingSources.includes(source)
  )
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsFailed, setSettingsFailed] = useState(false)
  const manualUrlRef = useRef<HTMLInputElement>(null)
  const manualFolderRef = useRef<HTMLButtonElement>(null)
  const manualFileRef = useRef<HTMLButtonElement>(null)
  const [sourceStates, setSourceStates] = useState<Partial<Record<CaptureSource, SourceState>>>({})
  const [snapshotName, setSnapshotName] = useState<string>('')
  const [nameTouched, setNameTouched] = useState<boolean>(false)
  const [nextStepInput, setNextStepInput] = useState<string>('')
  const [candidates, setCandidates] = useState<SelectableCandidate[]>([])
  const [pickingKind, setPickingKind] = useState<PickKind | null>(null)
  const [pickerFeedback, setPickerFeedback] = useState<string | null>(null)
  const [urlInput, setUrlInput] = useState('')
  const [urlTitleInput, setUrlTitleInput] = useState('')
  const [urlFeedback, setUrlFeedback] = useState<{ tone: 'error' | 'info'; text: string } | null>(
    null
  )
  const [isSaving, setIsSaving] = useState<boolean>(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // 恢复面板状态
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null)
  const [restoreLoading, setRestoreLoading] = useState<boolean>(false)
  const [restoreSelectedIds, setRestoreSelectedIds] = useState<Set<string>>(() => new Set())
  const [restoreBusy, setRestoreBusy] = useState<boolean>(false)
  const [retryingFailed, setRetryingFailed] = useState<boolean>(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [restoreResult, setRestoreResult] = useState<RestoreExecutionResult | null>(null)

  // 编辑与删除对话框状态
  const [editName, setEditName] = useState<string>('')
  const [editNextStep, setEditNextStep] = useState<string>('')
  const [editError, setEditError] = useState<string | null>(null)
  const [editBusy, setEditBusy] = useState<boolean>(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState<boolean>(false)

  const modalRef = useRef<HTMLDialogElement>(null)
  const restoreBodyRef = useRef<HTMLDivElement>(null)
  const headerSaveBtnRef = useRef<HTMLButtonElement>(null)
  const saveNameInputRef = useRef<HTMLInputElement>(null)
  const editNameInputRef = useRef<HTMLInputElement>(null)
  const editNextStepInputRef = useRef<HTMLInputElement>(null)
  const restoreCloseBtnRef = useRef<HTMLButtonElement>(null)

  const sessionRef = useRef(0)
  const requestRef = useRef<Partial<Record<CaptureSource, number>>>({})
  const dismissedKeysRef = useRef<Set<string>>(new Set())
  const savingLockRef = useRef(false)
  const editLockRef = useRef(false)
  const deleteLockRef = useRef(false)
  const restoreLockRef = useRef(false)
  const shortcutActionRef = useRef<(action: ShortcutAction, knownList?: Snapshot[]) => Promise<void>>(
    async () => undefined
  )

  async function refreshSnapshots(): Promise<Snapshot[]> {
    if (!window.contextOS?.listSnapshots) {
      setLoadingSnapshots(false)
      return []
    }
    setLoadingSnapshots(true)
    try {
      const list = sortSnapshotsDesc(await window.contextOS.listSnapshots())
      setSnapshots(list)
      setStoreError(null)
      return list
    } catch (error) {
      setStoreError(extractMessage(error, '读取本地快照文件失败'))
      return []
    } finally {
      setLoadingSnapshots(false)
    }
  }

  function hasActiveLock(): boolean {
    return (
      pickingKind !== null ||
      savingLockRef.current ||
      editLockRef.current ||
      deleteLockRef.current ||
      restoreLockRef.current
    )
  }

  async function runSourceCapture(source: CaptureSource, session: number) {
    const reqId = (requestRef.current[source] ?? 0) + 1
    requestRef.current[source] = reqId
    setSettingsFailed(false)
    const setSourceState = (state: SourceState) =>
      setSourceStates(prev => ({ ...prev, [source]: state }))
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

  function openSavePanel() {
    setOpenMenuId(null)
    if (modal?.kind === 'save') {
      setDraftProtectedNotice(null)
      saveNameInputRef.current?.focus()
      return
    }
    if (hasActiveLock()) return

    const session = ++sessionRef.current
    dismissedKeysRef.current = new Set()
    setDraftProtectedNotice(null)
    setSettingsBusy(false)
    setSettingsFailed(false)
    setSnapshotName(formatDefaultSnapshotName(new Date()))
    setNameTouched(false)
    setNextStepInput('')
    setCandidates([])
    setPickingKind(null)
    setPickerFeedback(null)
    setUrlInput('')
    setUrlTitleInput('')
    setUrlFeedback(null)
    setIsSaving(false)
    setSaveError(null)

    const enabled = readAutoSources()
    setAutoSources(enabled)
    setPendingSources(enabled ?? legacySources)
    setPreferenceError(false)
    setSourceStates({})
    setModal({ kind: 'save' })
    for (const source of enabled ?? []) void runSourceCapture(source, session)
  }

  async function loadRestorePreview(
    snapshotId: string,
    session: number,
    preserveSelection: boolean
  ) {
    setRestoreLoading(true)
    setRestoreError(null)
    try {
      const nextPreview = await window.contextOS.previewRestore(snapshotId)
      if (sessionRef.current !== session) return
      setRestorePreview(prev => {
        if (preserveSelection && prev) {
          setRestoreSelectedIds(currentSelected =>
            reconcileRestoreSelection(prev.items, currentSelected, nextPreview.items)
          )
        } else {
          setRestoreSelectedIds(initialRestoreSelection(nextPreview.items))
        }
        return nextPreview
      })
    } catch (error) {
      if (sessionRef.current !== session) return
      setRestoreError(extractMessage(error, '读取恢复预览失败'))
    } finally {
      if (sessionRef.current === session) {
        setRestoreLoading(false)
      }
    }
  }

  function openRestorePreview(snapshot: Snapshot) {
    setOpenMenuId(null)
    if (hasActiveLock()) return
    const session = ++sessionRef.current
    setDraftProtectedNotice(null)
    setRestorePreview(null)
    setRestoreSelectedIds(new Set())
    setRestoreBusy(false)
    setRetryingFailed(false)
    setRestoreError(null)
    setRestoreResult(null)
    setModal({ kind: 'restore', snapshot })
    void loadRestorePreview(snapshot.id, session, false)
  }

  async function handleShortcutTrigger(action: ShortcutAction, knownList?: Snapshot[]) {
    if (hasActiveLock()) return
    setOpenMenuId(null)

    if (action === 'save') {
      if (modal?.kind === 'save') {
        // 保存面板已打开时再次按快捷键只聚焦，绝不覆盖已有草稿
        saveNameInputRef.current?.focus()
        return
      }
      if (modal?.kind === 'edit' || modal?.kind === 'delete') {
        setDraftProtectedNotice('当前有尚未完成的编辑或删除确认，请先保存修改或取消后再新建快照。')
        if (modal.kind === 'edit') editNameInputRef.current?.focus()
        else modalRef.current?.focus()
        return
      }
      openSavePanel()
      return
    }

    // action === 'restore-latest'
    if (modal?.kind === 'save' || modal?.kind === 'edit' || modal?.kind === 'delete') {
      // 保护当前打开的保存草稿或编辑草稿，不被快捷键意外覆盖
      setDraftProtectedNotice(
        modal.kind === 'save'
          ? '当前正在编辑保存草稿，未自动切换到恢复预览以免丢失草稿；请先保存或取消。'
          : '当前有尚未完成的编辑或删除确认，请先处理或取消后再打开恢复预览。'
      )
      if (modal.kind === 'save') saveNameInputRef.current?.focus()
      else if (modal.kind === 'edit') editNameInputRef.current?.focus()
      else modalRef.current?.focus()
      return
    }

    let latestSnapshots = knownList
    if (!latestSnapshots) {
      if (window.contextOS?.listSnapshots) {
        try {
          latestSnapshots = sortSnapshotsDesc(await window.contextOS.listSnapshots())
          setSnapshots(latestSnapshots)
          setStoreError(null)
        } catch (error) {
          setStoreError(extractMessage(error, '读取本地快照文件失败'))
          latestSnapshots = snapshots
        }
      } else {
        latestSnapshots = snapshots
      }
    }

    const sorted = sortSnapshotsDesc(latestSnapshots)
    if (sorted.length === 0) {
      // 没有快照时显示空首页，不直接执行任何打开操作
      if (modal !== null) {
        closeModal()
      }
      setSearchQuery('')
      headerSaveBtnRef.current?.focus()
      return
    }

    const latest = sorted[0]!
    if (modal?.kind === 'restore' && modal.snapshot.id === latest.id) {
      // 已处于最近快照的恢复预览时重复触发仅聚焦，不重置勾选状态且不自动批量打开
      restoreCloseBtnRef.current?.focus()
      return
    }

    openRestorePreview(latest)
  }

  shortcutActionRef.current = handleShortcutTrigger

  function keyStatus(binding: ShortcutBindingStatus | undefined) {
    if (!binding) return ''
    if (!binding.registered) return '（未启用，请用按钮）'
    if (receivedKeys.includes(binding.action)) return '（已响应）'
    if (checkingKeys) return '（等待按键）'
    return missedKeys.includes(binding.action) ? '（未收到，请检查占用）' : '（待验证）'
  }

  async function recheckShortcuts() {
    if (checkingKeys || rechecking) return
    setRechecking(true)
    setRecheckMessage('')
    try {
      const bindings = await window.contextOS.recheckShortcuts()
      setShortcutBindings(bindings)
      setShortcutWarningDismissed(false)
      setReceivedKeys(keys => keys.filter(key => bindings.some(b => b.action === key && b.registered)))
      setMissedKeys([])
      if (bindings.some(b => b.checkUnavailable)) {
        setRecheckMessage('本次未能检查全部键位，已保留仍注册的快捷键。')
      } else if (bindings.every(b => b.registered)) {
        setRecheckMessage('两组快捷键均已注册，可通过「验证按键」检查响应。')
      }
    } catch {
      setRecheckMessage('无法重新检测，请稍后再试。')
    } finally {
      setRechecking(false)
    }
  }

  useEffect(() => {
    if (!recheckMessage) return
    const timer = window.setTimeout(() => setRecheckMessage(''), 5000)
    return () => window.clearTimeout(timer)
  }, [recheckMessage])

  function markReceived(action: ShortcutAction) {
    setReceivedKeys(keys => keys.includes(action) ? keys : [...keys, action])
  }

  useEffect(() => {
    return window.contextOS?.onShortcutAction?.((action, fromHotkey) => {
      if (fromHotkey) {
        markReceived(action)
        if (checkingKeys) return
      }
      setCheckingKeys(false)
      void shortcutActionRef.current(action)
    })
  }, [checkingKeys])

  useEffect(() => {
    void (async () => {
      const loaded = await refreshSnapshots()
      if (!window.contextOS?.getShortcutState) return
      try {
        const state = await window.contextOS.getShortcutState()
        setShortcutBindings(state.bindings)
        setShortcutWarningDismissed(false)
        if (state.pendingAction) {
          const { action, fromHotkey } = state.pendingAction
          if (fromHotkey) markReceived(action)
          await shortcutActionRef.current(action, loaded)
        }
      } catch {
        // Ignore shortcut state query errors in partial test environments
      }
    })()
  }, [])

  useEffect(() => {
    if (!openMenuId) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-card-menu]')) return
      setOpenMenuId(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const menuTrigger = document.querySelector<HTMLButtonElement>(
          `[data-menu-trigger="${openMenuId}"]`
        )
        setOpenMenuId(null)
        menuTrigger?.focus()
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [openMenuId])

  useEffect(() => {
    const dialogEl = modalRef.current
    if (!modal || !dialogEl) return
    if (!dialogEl.open) {
      dialogEl.showModal()
    }
    requestAnimationFrame(() => {
      if (modal.kind === 'save') {
        saveNameInputRef.current?.focus()
      } else if (modal.kind === 'edit') {
        if (modal.focusField === 'name') {
          editNameInputRef.current?.focus()
          editNameInputRef.current?.select()
        } else {
          editNextStepInputRef.current?.focus()
        }
      } else if (modal.kind === 'restore') {
        restoreCloseBtnRef.current?.focus()
      }
    })
  }, [modal])

  function handleRecheckRestore() {
    if (!modal || modal.kind !== 'restore' || restoreLockRef.current || restoreLoading) return
    setRestoreResult(null)
    void loadRestorePreview(modal.snapshot.id, sessionRef.current, true)
  }

  function toggleRestoreItem(resourceId: string, checked: boolean) {
    if (restoreLockRef.current) return
    setRestoreSelectedIds(prev => {
      const next = new Set(prev)
      if (checked) next.add(resourceId)
      else next.delete(resourceId)
      return next
    })
  }

  async function executeRestoreBatch(resourceIds: string[], isRetryOnly: boolean) {
    if (!modal || modal.kind !== 'restore' || restoreLockRef.current) return
    if (resourceIds.length === 0) return

    const session = sessionRef.current
    const snapshotId = modal.snapshot.id
    restoreLockRef.current = true
    setRestoreBusy(true)
    setRetryingFailed(isRetryOnly)
    setRestoreError(null)

    try {
      const confirmedVersions: Record<string, string> = {}
      const requested = new Set(resourceIds)
      for (const { resource, status, modifiedVersion } of previewItems) {
        if (
          status === 'modified' &&
          modifiedVersion &&
          requested.has(resource.id) &&
          restoreSelectedIds.has(resource.id)
        ) {
          confirmedVersions[resource.id] = modifiedVersion
        }
      }
      const result = await window.contextOS.restoreSelected(
        snapshotId,
        resourceIds,
        confirmedVersions
      )
      if (sessionRef.current !== session) return
      const changed = new Map(
        result.failedItems.flatMap(item =>
          item.changedItem ? [[item.resourceId, item.changedItem] as const] : []
        )
      )
      if (changed.size > 0 && restorePreview) {
        setRestorePreview({
          ...restorePreview,
          items: previewItems.map(item => changed.get(item.resource.id) ?? item)
        })
      }
      setRestoreSelectedIds(current => {
        const next = new Set(current)
        for (const id of result.openedIds) next.delete(id)
        for (const id of changed.keys()) next.delete(id)
        return next
      })
      setRestoreResult(result)
      restoreBodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (error) {
      if (sessionRef.current !== session) return
      setRestoreError(extractMessage(error, '执行恢复失败，请重试'))
    } finally {
      restoreLockRef.current = false
      if (sessionRef.current === session) {
        setRestoreBusy(false)
        setRetryingFailed(false)
      }
    }
  }

  function openEditModal(snapshot: Snapshot, focusField: 'name' | 'nextStep') {
    setOpenMenuId(null)
    if (hasActiveLock()) return
    ++sessionRef.current
    setDraftProtectedNotice(null)
    setEditName(snapshot.name)
    setEditNextStep(snapshot.nextStep)
    setEditError(null)
    setEditBusy(false)
    setModal({ kind: 'edit', snapshot, focusField })
  }

  function openDeleteModal(snapshot: Snapshot) {
    setOpenMenuId(null)
    if (hasActiveLock()) return
    ++sessionRef.current
    setDraftProtectedNotice(null)
    setDeleteError(null)
    setDeleteBusy(false)
    setModal({ kind: 'delete', snapshot })
  }

  function closeModal() {
    if (hasActiveLock()) return
    ++sessionRef.current
    requestRef.current = {}
    dismissedKeysRef.current = new Set()
    modalRef.current?.close()
    setModal(null)
    setDraftProtectedNotice(null)
    setCandidates([])
    setSnapshotName('')
    setNameTouched(false)
    setNextStepInput('')
    setPickerFeedback(null)
    setUrlInput('')
    setUrlTitleInput('')
    setUrlFeedback(null)
    setSaveError(null)
    setRestorePreview(null)
    setRestoreSelectedIds(new Set())
    setRestoreError(null)
    setRestoreResult(null)
    setEditError(null)
    setDeleteError(null)
  }

  function applyAutoSources() {
    try {
      window.localStorage.setItem(AUTO_SOURCES_KEY, JSON.stringify(pendingSources))
      setPreferenceError(false)
    } catch {
      setPreferenceError(true)
      return
    }
    setAutoSources(pendingSources)
    for (const source of pendingSources) {
      if (!autoSources?.includes(source) && sourceStates[source]?.phase !== 'loading') {
        void runSourceCapture(source, sessionRef.current)
      }
    }
  }

  async function openAutomationSettings() {
    const session = sessionRef.current
    setSettingsBusy(true)
    setSettingsFailed(false)
    try {
      await window.contextOS.openAutomationSettings()
    } catch {
      if (session === sessionRef.current) setSettingsFailed(true)
    } finally {
      if (session === sessionRef.current) setSettingsBusy(false)
    }
  }

  function handleRetrySource(source: CaptureSource) {
    void runSourceCapture(source, sessionRef.current)
  }

  async function handlePickLocal(kind: PickKind) {
    if (pickingKind !== null || savingLockRef.current) return
    const session = sessionRef.current
    setPickingKind(kind)
    setPickerFeedback(null)
    setSaveError(null)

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
    if (savingLockRef.current) return
    setUrlFeedback(null)
    setSaveError(null)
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
    if (savingLockRef.current) return
    dismissedKeysRef.current.add(key)
    setSaveError(null)
    setCandidates(prev => removeCandidate(prev, key))
  }

  async function handleSaveSnapshot() {
    if (savingLockRef.current || pickingKind !== null) return
    setNameTouched(true)
    setSaveError(null)

    const nameCheck = validateSnapshotName(snapshotName)
    if (!nameCheck.ok) {
      setSaveError('快照名称不能为空，请输入名称后再保存。')
      saveNameInputRef.current?.focus()
      return
    }

    const selectedResources = candidates.filter(item => item.checked).map(item => item.resource)
    if (selectedResources.length === 0) {
      setSaveError('请至少勾选一项有效资源后再保存。')
      return
    }

    savingLockRef.current = true
    setIsSaving(true)
    try {
      const saved = await window.contextOS.saveSnapshot({
        name: nameCheck.name,
        nextStep: nextStepInput,
        resources: selectedResources
      })
      savingLockRef.current = false
      setIsSaving(false)
      setSnapshots(prev => sortSnapshotsDesc([saved, ...prev.filter(item => item.id !== saved.id)]))
      setStoreError(null)
      setBannerNotice(`已保存快照“${saved.name}”（共 ${saved.resources.length} 项资料）`)
      closeModal()
    } catch (error) {
      savingLockRef.current = false
      setIsSaving(false)
      setSaveError(extractMessage(error, '保存快照失败，请检查资料状态后重试'))
    }
  }

  async function handleSubmitEdit(event: FormEvent) {
    event.preventDefault()
    if (!modal || modal.kind !== 'edit' || editLockRef.current) return
    setEditError(null)

    const nameCheck = validateSnapshotName(editName)
    if (!nameCheck.ok) {
      setEditError('快照名称不能为空，请输入有效名称。')
      editNameInputRef.current?.focus()
      return
    }

    editLockRef.current = true
    setEditBusy(true)
    try {
      const updated = await window.contextOS.updateNote(
        modal.snapshot.id,
        nameCheck.name,
        editNextStep
      )
      editLockRef.current = false
      setEditBusy(false)
      setSnapshots(prev =>
        sortSnapshotsDesc(prev.map(item => (item.id === updated.id ? updated : item)))
      )
      setStoreError(null)
      setBannerNotice(`已更新快照“${updated.name}”`)
      closeModal()
    } catch (error) {
      editLockRef.current = false
      setEditBusy(false)
      setEditError(extractMessage(error, '更新快照失败，请稍后重试'))
    }
  }

  async function handleConfirmDelete() {
    if (!modal || modal.kind !== 'delete' || deleteLockRef.current) return
    setDeleteError(null)

    deleteLockRef.current = true
    setDeleteBusy(true)
    const target = modal.snapshot
    try {
      await window.contextOS.deleteSnapshot(target.id)
      deleteLockRef.current = false
      setDeleteBusy(false)
      setSnapshots(prev => prev.filter(item => item.id !== target.id))
      setStoreError(null)
      setBannerNotice(`已删除本地快照“${target.name}”，原始文件未受影响`)
      closeModal()
    } catch (error) {
      deleteLockRef.current = false
      setDeleteBusy(false)
      setDeleteError(extractMessage(error, '删除快照失败，请稍后重试'))
    }
  }

  const selectedCount = candidates.filter(item => item.checked).length
  const filteredSnapshots = filterSnapshots(snapshots, searchQuery)
  const isModalBusy = pickingKind !== null || isSaving || editBusy || deleteBusy || restoreBusy
  const nameInvalidLive = nameTouched && !validateSnapshotName(snapshotName).ok

  const failedShortcutBindings = shortcutBindings.filter(binding => !binding.registered)
  const showShortcutWarning = failedShortcutBindings.length > 0 && !shortcutWarningDismissed
  const recheckButton = (
    <button
      type="button"
      className="ghost small"
      aria-label="重新检测快捷键"
      disabled={rechecking}
      onClick={() => void recheckShortcuts()}
    >
      <RefreshCw className={rechecking ? 'animate-spin' : ''} />
      {rechecking ? '检测中…' : '重新检测'}
    </button>
  )
  const saveBinding = shortcutBindings.find(binding => binding.action === 'save')
  const restoreBinding = shortcutBindings.find(binding => binding.action === 'restore-latest')

  const previewItems = restorePreview?.items ?? []
  const readyPreviewItems = previewItems.filter(item => item.status === 'ready')
  const modifiedPreviewItems = previewItems.filter(item => item.status === 'modified')
  const unavailablePreviewItems = previewItems.filter(item => item.status === 'unavailable')
  const selectableRestoreCount = previewItems.filter(item => item.selectable).length
  const allReadySelected =
    readyPreviewItems.length > 0 &&
    readyPreviewItems.every(item => restoreSelectedIds.has(item.resource.id))
  const failedReasonById = new Map(
    (restoreResult?.failedItems ?? []).map(item => [item.resourceId, item.reason])
  )
  const retryIds = (restoreResult?.failedItems ?? [])
    .map(item => item.resourceId)
    .filter(id => restoreSelectedIds.has(id))

  return (
    <div className="flex h-dvh flex-col">
      <header inert={checkingKeys} className="flex shrink-0 items-center gap-3">
        <img src={logo} width="30" alt="" />
        <span className="mr-auto text-[20px] font-semibold tracking-tight">ContextOS</span>

        <div className="no-drag relative flex items-center">
          <Search
            size={15}
            className="pointer-events-none absolute left-3 text-slate-400"
          />
          <input
            type="text"
            aria-label="搜索快照"
            placeholder="搜索快照名称或下一步…"
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            className="w-48 !pl-8 !pr-7 sm:w-68"
          />
          {searchQuery && (
            <button
              type="button"
              className="icon !absolute right-1 !h-6 !w-6"
              aria-label="清空搜索词"
              onClick={() => setSearchQuery('')}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <button
          ref={headerSaveBtnRef}
          type="button"
          className="primary"
          title={saveBinding?.registered ? '保存快照（⌘⇧S）' : '保存快照'}
          onClick={openSavePanel}
        >
          <Plus />保存快照
        </button>
      </header>

      <main inert={checkingKeys} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5">
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col">
          {showShortcutWarning && (
            <div
              role="status"
              aria-label="快捷键冲突提示"
              className="mb-3.5 flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-2.5 text-left text-xs leading-5 text-amber-950"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="mt-0.5 shrink-0 text-amber-600" size={15} />
                <div className="wrap-anywhere">
                  <p className="font-semibold">全局快捷键冲突或不可用（已自动降级为界面按钮操作）</p>
                  <ul className="mt-0.5 space-y-0.5 text-amber-900">
                    {failedShortcutBindings.map(item => (
                      <li key={item.action}>
                        {item.error ??
                          `${item.display}（${item.label}）未能启用，请使用窗口内按钮操作。`}
                      </li>
                    ))}
                  </ul>
                  {recheckButton}
                </div>
              </div>
              <button
                type="button"
                className="icon !h-6 !w-6 shrink-0"
                aria-label="关闭快捷键提示"
                onClick={() => setShortcutWarningDismissed(true)}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {storeError && (
            <div
              role="alert"
              className="mb-3.5 flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50/90 px-4 py-3 text-left text-xs leading-5 text-red-800"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="mt-0.5 shrink-0 text-red-600" size={16} />
                <div className="wrap-anywhere">
                  <p className="font-semibold">未能读取本地快照存储</p>
                  <p className="mt-0.5 select-text">{storeError}</p>
                </div>
              </div>
              <button
                type="button"
                className="secondary small shrink-0"
                onClick={() => void refreshSnapshots()}
              >
                <RefreshCw size={13} />重新加载
              </button>
            </div>
          )}

          {bannerNotice && (
            <div
              role="status"
              className="mb-3.5 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-2.5 text-left text-xs leading-5 text-emerald-950"
            >
              <div className="flex min-w-0 items-start gap-2">
                <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600" size={15} />
                <span className="wrap-anywhere font-medium">{bannerNotice}</span>
              </div>
              <button
                type="button"
                className="icon !h-6 !w-6 shrink-0"
                aria-label="关闭提示"
                onClick={() => setBannerNotice(null)}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {loadingSnapshots ? (
            <div className="m-auto flex items-center gap-2 py-12 text-sm text-slate-500">
              <Loader2 className="animate-spin text-indigo-500" size={18} />
              <span>正在加载快照列表…</span>
            </div>
          ) : snapshots.length === 0 ? (
            <div className="m-auto flex flex-col items-center py-5 text-center">
              <img src={folderIllustration} alt="" className="illustration" />
              <h1 className="mt-4 text-[25px] font-semibold tracking-tight">还没有快照</h1>
              <p className="mt-2 mb-6 max-w-md text-[14.5px] leading-6 text-slate-500">
                保存当前打开的网页、文件夹和文档，记下下一步，稍后从这里继续。
              </p>
              <button type="button" className="primary large" onClick={openSavePanel}>
                <Plus />保存快照
              </button>
            </div>
          ) : filteredSnapshots.length === 0 ? (
            <div className="m-auto flex flex-col items-center py-12 text-center">
              <Search className="text-slate-400" size={38} strokeWidth={1.5} />
              <h2 className="mt-3 wrap-anywhere max-w-lg text-lg font-semibold text-slate-800">
                未找到匹配“{searchQuery.trim()}”的快照
              </h2>
              <p className="mt-1.5 mb-5 text-sm text-slate-500">
                支持按快照名称或下一步备注中的关键字查找。
              </p>
              <button
                type="button"
                className="secondary"
                onClick={() => setSearchQuery('')}
              >
                清空搜索
              </button>
            </div>
          ) : (
            <div className="space-y-3 pb-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  {searchQuery.trim()
                    ? `找到 ${filteredSnapshots.length} / ${snapshots.length} 份快照`
                    : `共 ${snapshots.length} 份本地快照（按创建时间倒序）`}
                </span>
                {searchQuery.trim() && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setSearchQuery('')}
                  >
                    清空搜索
                  </button>
                )}
              </div>

              <ul className="space-y-3" aria-label="快照列表">
                {filteredSnapshots.map(snapshot => {
                  const counts = countSnapshotResources(snapshot.resources)
                  const menuOpen = openMenuId === snapshot.id
                  return (
                    <li
                      key={snapshot.id}
                      className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs transition-shadow hover:shadow-sm"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 text-left">
                          <h2 className="wrap-anywhere text-base font-semibold text-slate-900">
                            {snapshot.name}
                          </h2>
                          <p
                            className={`mt-1.5 wrap-anywhere text-sm leading-5 ${
                              snapshot.nextStep ? 'text-slate-700' : 'text-slate-400'
                            }`}
                          >
                            {snapshot.nextStep
                              ? `下一步：${snapshot.nextStep}`
                              : '下一步：未填写备注'}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            className="primary small"
                            onClick={() => openRestorePreview(snapshot)}
                          >
                            <RotateCcw size={14} />恢复
                          </button>

                          <div className="relative" data-card-menu>
                            <button
                              type="button"
                              data-menu-trigger={snapshot.id}
                              className="secondary !h-[32px] !w-[32px] !p-0"
                              aria-label={`更多操作：${snapshot.name}`}
                              aria-haspopup="menu"
                              aria-expanded={menuOpen}
                              onClick={() =>
                                setOpenMenuId(prev => (prev === snapshot.id ? null : snapshot.id))
                              }
                            >
                              <MoreHorizontal size={16} />
                            </button>

                            {menuOpen && (
                              <div
                                role="menu"
                                className="absolute right-0 z-20 mt-1.5 w-36 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="ghost !h-8 w-full !justify-start !px-2.5 text-left !text-[13px] text-slate-700"
                                  onClick={() => openEditModal(snapshot, 'name')}
                                >
                                  <Edit3 size={14} />改名
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="ghost !h-8 w-full !justify-start !px-2.5 text-left !text-[13px] text-slate-700"
                                  onClick={() => openEditModal(snapshot, 'nextStep')}
                                >
                                  <MessageSquareText size={14} />修改下一步
                                </button>
                                <div className="my-1 border-t border-slate-100" />
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="ghost !h-8 w-full !justify-start !px-2.5 text-left !text-[13px] !text-red-600 hover:!bg-red-50"
                                  onClick={() => openDeleteModal(snapshot)}
                                >
                                  <Trash2 size={14} />删除
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2.5 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock size={13} />
                          保存于 {formatSnapshotTime(snapshot.createdAt)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Globe size={13} className="text-indigo-500" />
                          网页 {counts.web}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Folder size={13} className="text-indigo-500" />
                          目录 {counts.folder}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <FileText size={13} className="text-indigo-500" />
                          文件 {counts.file}
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      </main>

      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-slate-200/60 bg-white/60 px-6 py-2.5 text-xs text-slate-500">
        {recheckMessage && !checkingKeys && (
          <p role="status" className="w-full text-center">{recheckMessage}</p>
        )}
        {checkingKeys && (
          <p role="status" className="w-full text-center leading-5 text-slate-700">
            请先保存其他应用的工作，再逐一按下待验证的组合键。验证期间只记录响应，不打开面板。
            <br />若其他应用也响应，说明存在同键冲突，请调整该应用的快捷键或使用窗口按钮。
          </p>
        )}
        <span className="inline-flex items-center gap-1.5">
          <Keyboard size={14} className="text-slate-400" />
          <span>全局快捷键：</span>
          <kbd>⌘⇧S</kbd>
          <span>
            保存快照{keyStatus(saveBinding)}
          </span>
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span className="inline-flex items-center gap-1.5">
          <kbd>⌘⇧R</kbd>
          <span>
            恢复最近快照预览
            {keyStatus(restoreBinding)}
          </span>
        </span>
        {!checkingKeys && !showShortcutWarning && shortcutBindings.length > 0 && recheckButton}
        {shortcutBindings.some(item => item.registered) && (
          <button
            type="button"
            className="ghost small"
            disabled={rechecking}
            aria-label={checkingKeys ? '结束快捷键验证' : '验证全局快捷键'}
            onClick={() => {
              if (!checkingKeys) setReceivedKeys([])
              setRecheckMessage('')
              setMissedKeys(checkingKeys
                ? shortcutBindings.filter(b => b.registered && !receivedKeys.includes(b.action)).map(b => b.action)
                : [])
              setCheckingKeys(!checkingKeys)
            }}
          >
            {checkingKeys ? '结束验证' : '验证按键'}
          </button>
        )}
      </footer>

      <dialog
        ref={modalRef}
        className={modal?.kind === 'edit' || modal?.kind === 'delete' ? 'compact' : ''}
        aria-labelledby="panel-heading"
        onCancel={event => {
          event.preventDefault()
          closeModal()
        }}
      >
        {modal?.kind === 'save' && (
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-6 py-3.5">
              <div className="min-w-0 flex-1 text-left">
                <h2 id="panel-heading" className="text-lg font-semibold">
                  保存快照
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  候选项仅在内存展示，确认保存后写入本地快照；请留意排除含私人参数的链接
                </p>
              </div>
              <button
                type="button"
                className="icon shrink-0"
                aria-label="关闭面板"
                disabled={isModalBusy}
                onClick={closeModal}
              >
                <X />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
              {draftProtectedNotice && (
                <div
                  role="status"
                  className="flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-left text-xs leading-5 text-amber-950"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <Info className="mt-0.5 shrink-0 text-amber-600" size={15} />
                    <span className="wrap-anywhere">{draftProtectedNotice}</span>
                  </div>
                  <button
                    type="button"
                    className="icon !h-5 !w-5 shrink-0"
                    aria-label="关闭草稿保护提示"
                    onClick={() => setDraftProtectedNotice(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              <section
                aria-label="快照名称与下一步"
                className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5"
              >
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-left">
                    <span className="text-xs font-semibold text-slate-700">
                      快照名称 <span className="text-red-600">*</span>
                    </span>
                    <input
                      ref={saveNameInputRef}
                      type="text"
                      aria-label="快照名称"
                      placeholder="例如：网络实验报告"
                      value={snapshotName}
                      disabled={isSaving}
                      onChange={event => {
                        setSnapshotName(event.target.value)
                        setNameTouched(true)
                        if (saveError) setSaveError(null)
                      }}
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-left">
                    <span className="text-xs font-semibold text-slate-700">
                      下一步备注（可选）
                    </span>
                    <input
                      type="text"
                      aria-label="下一步备注"
                      placeholder="例如：核对 latency.csv 第 3 组的时间单位"
                      value={nextStepInput}
                      disabled={isSaving}
                      onChange={event => setNextStepInput(event.target.value)}
                    />
                  </label>
                </div>

                {nameInvalidLive && !saveError && (
                  <p role="alert" className="text-xs text-red-700">
                    快照名称不能为空，请输入名称后再保存。
                  </p>
                )}
              </section>

              <section aria-label="自动采集说明" className="flex items-center justify-between gap-3 text-left">
                <div className="text-xs leading-5 text-slate-500">
                  <p className="font-semibold text-slate-800">自动采集</p>
                  <p>打开面板时，从已启用且正在运行的应用读取网页标题与地址、文件夹或文件路径。</p>
                  <p>不读取文档正文。「采集一次」不改变自动采集设置。</p>
                  {preferenceError && <p role="alert" className="text-red-700">设置未保存，请重试或单独采集。</p>}
                </div>
                {sourcesChanged && (
                  <button type="button" className="primary small" disabled={isSaving} onClick={applyAutoSources}>
                    {!pendingSources.length ? '关闭自动采集' : !autoSources ? '开始自动采集'
                      : pendingSources.some(source => !autoSources.includes(source)) ? '保存并采集新增项' : '保存设置'}
                  </button>
                )}
              </section>

              <section
                aria-label="自动采集状态"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {captureSourcesList.map(source => {
                  const state = sourceStates[source] ?? { phase: 'awaiting_consent' }
                  const info = describeSourceState(source, state)
                  const isLoading = state.phase === 'loading'
                  const denied = state.phase === 'done' && state.result.status === 'denied'
                  const title = originBadgeText(source)
                  return (
                    <div
                      key={source}
                      className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
                          <input
                            type="checkbox"
                            aria-label={`自动采集 ${title}`}
                            checked={pendingSources.includes(source)}
                            disabled={isSaving}
                            onChange={event => {
                              const checked = event.target.checked
                              setPendingSources(prev => checked ? [...prev, source] : prev.filter(s => s !== source))
                            }}
                          />
                          {title}
                        </label>
                        <button
                          type="button"
                          className="ghost"
                          disabled={isLoading || isSaving}
                          onClick={() => handleRetrySource(source)}
                        >
                          <RefreshCw className={isLoading ? 'animate-spin' : ''} size={13} />
                          {state.phase === 'awaiting_consent' ? '采集一次' : denied ? '重新检测' : '重试'}
                        </button>
                      </div>
                      <div className="flex items-start gap-1.5 text-xs leading-5">
                        {isLoading ? (
                          <Loader2 className="mt-0.5 shrink-0 animate-spin text-indigo-500" size={14} />
                        ) : info.tone === 'ok' ? (
                          <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600" size={14} />
                        ) : info.tone === 'warn' || info.tone === 'error' ? (
                          <AlertCircle className="mt-0.5 shrink-0 text-amber-600" size={14} />
                        ) : null}
                        <div className="min-w-0 text-slate-500">
                          <p>{info.summary}</p>
                          {info.detail && <p>{info.detail}</p>}
                        </div>
                      </div>
                      {denied && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          <button
                            type="button"
                            className="secondary small"
                            disabled={isSaving || settingsBusy}
                            onClick={() => void openAutomationSettings()}
                          >
                            打开系统设置
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={isSaving}
                            onClick={() => {
                              const target = source === 'chrome' ? manualUrlRef.current
                                : source === 'finder' ? manualFolderRef.current : manualFileRef.current
                              target?.focus()
                              target?.scrollIntoView({ block: 'nearest' })
                            }}
                          >
                            手动添加
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
                {settingsFailed && (
                  <p role="alert" className="col-span-full text-xs text-amber-900">
                    无法打开系统设置，请手动前往「隐私与安全性 → 自动化」，授权后返回重新检测。
                  </p>
                )}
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
                      disabled={pickingKind !== null || isSaving}
                      ref={manualFolderRef}
                      onClick={() => void handlePickLocal('folder')}
                    >
                      <FolderPlus />
                      {pickingKind === 'folder' ? '选择目录中…' : '添加文件夹'}
                    </button>
                    <button
                      type="button"
                      className="secondary small"
                      disabled={pickingKind !== null || isSaving}
                      ref={manualFileRef}
                      onClick={() => void handlePickLocal('file')}
                    >
                      <FilePlus2 />
                      {pickingKind === 'file' ? '选择文件中…' : '添加文件'}
                    </button>
                  </div>
                </div>

                <form className="flex flex-wrap gap-2" onSubmit={handleAddWebUrl}>
                  <input
                    type="text"
                    ref={manualUrlRef}
                    aria-label="网页地址"
                    placeholder="https://example.com/参考网页"
                    value={urlInput}
                    disabled={isSaving}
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
                    disabled={isSaving}
                    onChange={event => setUrlTitleInput(event.target.value)}
                    className="min-w-[120px] flex-1"
                  />
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="secondary small !h-[36px] !px-3"
                  >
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

              <div className="flex items-center justify-between pt-0.5">
                <p className="text-xs font-medium text-slate-600" aria-live="polite">
                  已选 {selectedCount} 项（共 {candidates.length} 项候选资源）
                </p>
                {candidates.length > 0 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="ghost"
                      disabled={selectedCount === candidates.length || isSaving}
                      onClick={() => {
                        setSaveError(null)
                        setCandidates(prev => setAllChecked(prev, true))
                      }}
                    >
                      全部全选
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={selectedCount === 0 || isSaving}
                      onClick={() => setCandidates(prev => setAllChecked(prev, false))}
                    >
                      全部取消
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-3">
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
                          {group.kind === 'folder' && (
                            <Folder className="text-indigo-500" size={15} />
                          )}
                          {group.kind === 'file' && (
                            <FileText className="text-indigo-500" size={15} />
                          )}
                          <span>
                            {group.title}（已选 {groupChecked} / {groupItems.length}）
                          </span>
                        </div>
                        {groupItems.length > 0 && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              className="ghost"
                              disabled={groupChecked === groupItems.length || isSaving}
                              onClick={() => {
                                setSaveError(null)
                                setCandidates(prev => setGroupChecked(prev, group.kind, true))
                              }}
                            >
                              全选
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={groupChecked === 0 || isSaving}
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
                                  disabled={isSaving}
                                  onChange={event => {
                                    if (event.target.checked) setSaveError(null)
                                    setCandidates(prev =>
                                      toggleCandidate(prev, item.key, event.target.checked)
                                    )
                                  }}
                                />
                                <div className="min-w-0 flex-1 wrap-anywhere text-left">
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
                                  disabled={isSaving}
                                  onClick={() => handleRemoveCandidate(item.key)}
                                >
                                  <X />
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      ) : (
                        <p className="px-3.5 py-3 text-left text-xs text-slate-500">
                          {group.emptyHint}
                        </p>
                      )}
                    </section>
                  )
                })}
              </div>

              {saveError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-left text-xs leading-5 text-red-800"
                >
                  <AlertCircle className="mt-0.5 shrink-0 text-red-600" size={15} />
                  <span className="wrap-anywhere select-text">{saveError}</span>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-6 py-3.5">
              <span className="text-xs text-slate-500">
                {!validateSnapshotName(snapshotName).ok
                  ? '请填写快照名称后再提交'
                  : selectedCount === 0
                    ? '请至少勾选 1 项有效资源后再提交'
                    : `确认后将保存已选的 ${selectedCount} 项资源`}
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  className="secondary"
                  disabled={isModalBusy}
                  onClick={closeModal}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={isModalBusy}
                  onClick={() => void handleSaveSnapshot()}
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="animate-spin" />正在保存…
                    </>
                  ) : (
                    `确认保存（${selectedCount}）`
                  )}
                </button>
              </div>
            </div>
          </>
        )}

        {modal?.kind === 'edit' && (
          <form onSubmit={event => void handleSubmitEdit(event)} className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
              <h2 id="panel-heading" className="text-lg font-semibold">
                编辑快照信息
              </h2>
              <button
                type="button"
                className="icon shrink-0"
                aria-label="关闭面板"
                disabled={editBusy}
                onClick={closeModal}
              >
                <X />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-6 py-4 text-left">
              {draftProtectedNotice && (
                <p
                  role="status"
                  className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                >
                  {draftProtectedNotice}
                </p>
              )}

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-slate-700">
                  快照名称 <span className="text-red-600">*</span>
                </span>
                <input
                  ref={editNameInputRef}
                  type="text"
                  aria-label="编辑快照名称"
                  value={editName}
                  disabled={editBusy}
                  onChange={event => {
                    setEditName(event.target.value)
                    if (editError) setEditError(null)
                  }}
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-slate-700">下一步备注（可选）</span>
                <input
                  ref={editNextStepInputRef}
                  type="text"
                  aria-label="编辑下一步备注"
                  placeholder="可留空"
                  value={editNextStep}
                  disabled={editBusy}
                  onChange={event => setEditNextStep(event.target.value)}
                />
              </label>

              <p className="text-xs text-slate-500">
                修改名称与备注不会改变快照原有的资源清单及保存时的文件元数据。
              </p>

              {editError && (
                <p role="alert" className="text-xs font-medium text-red-700">
                  {editError}
                </p>
              )}
            </div>

            <div className="flex shrink-0 justify-end gap-2.5 border-t border-slate-100 px-6 py-3.5">
              <button
                type="button"
                className="secondary"
                disabled={editBusy}
                onClick={closeModal}
              >
                取消
              </button>
              <button type="submit" className="primary" disabled={editBusy}>
                {editBusy ? (
                  <>
                    <Loader2 className="animate-spin" />保存中…
                  </>
                ) : (
                  '保存修改'
                )}
              </button>
            </div>
          </form>
        )}

        {modal?.kind === 'delete' && (
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
              <h2 id="panel-heading" className="text-lg font-semibold">
                确认删除快照
              </h2>
              <button
                type="button"
                className="icon shrink-0"
                aria-label="关闭面板"
                disabled={deleteBusy}
                onClick={closeModal}
              >
                <X />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5 text-left">
              {draftProtectedNotice && (
                <p
                  role="status"
                  className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                >
                  {draftProtectedNotice}
                </p>
              )}

              <p className="wrap-anywhere text-sm text-slate-800">
                确定删除快照“<span className="font-semibold">{modal.snapshot.name}</span>”吗？
              </p>
              <p className="text-xs leading-5 text-slate-500">
                此操作只删除 ContextOS 中的本地快照记录（含 {modal.snapshot.resources.length}{' '}
                项引用），不会删除或改动磁盘上的任何原始文件、文件夹与浏览器网页。
              </p>
              {deleteError && (
                <p role="alert" className="text-xs font-medium text-red-700">
                  {deleteError}
                </p>
              )}
            </div>

            <div className="flex shrink-0 justify-end gap-2.5 border-t border-slate-100 px-6 py-3.5">
              <button
                type="button"
                className="secondary"
                disabled={deleteBusy}
                onClick={closeModal}
              >
                取消
              </button>
              <button
                type="button"
                className="danger"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDelete()}
              >
                {deleteBusy ? (
                  <>
                    <Loader2 className="animate-spin" />删除中…
                  </>
                ) : (
                  '确认删除'
                )}
              </button>
            </div>
          </>
        )}

        {modal?.kind === 'restore' && (
          <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-6 py-3.5">
              <div className="min-w-0 flex-1 text-left">
                <h2 id="panel-heading" className="truncate text-lg font-semibold">
                  恢复快照 · {restorePreview?.snapshot.name ?? modal.snapshot.name}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  保存于{' '}
                  {formatSnapshotTime(
                    restorePreview?.snapshot.createdAt ?? modal.snapshot.createdAt
                  )}{' '}
                  · 预览阶段仅只读检查元数据，不会自动启动外部程序或发起网络请求
                </p>
              </div>
              <button
                ref={restoreCloseBtnRef}
                type="button"
                className="icon shrink-0"
                aria-label="关闭面板"
                disabled={restoreBusy}
                onClick={closeModal}
              >
                <X />
              </button>
            </div>

            <div
              ref={restoreBodyRef}
              className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-6 py-4 text-left"
            >
              <section
                aria-label="下一步提示"
                className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5"
              >
                <p className="text-xs font-semibold text-indigo-900">上次记录的下一步</p>
                <p className="mt-1 wrap-anywhere text-[15px] font-semibold leading-6 text-slate-900">
                  {(restorePreview?.snapshot.nextStep ?? modal.snapshot.nextStep) ||
                    '未填写下一步备注'}
                </p>
              </section>

              {restoreError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-5 text-red-800"
                >
                  <AlertCircle className="mt-0.5 shrink-0 text-red-600" size={15} />
                  <span className="wrap-anywhere select-text">{restoreError}</span>
                </div>
              )}

              {restoreResult && (
                <section
                  role="status"
                  aria-label="恢复执行结果"
                  className={`space-y-2.5 rounded-xl border p-3.5 text-xs leading-5 ${
                    restoreResult.failedCount > 0
                      ? 'border-amber-200 bg-amber-50/80 text-amber-950'
                      : 'border-emerald-200 bg-emerald-50/80 text-emerald-950'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold">
                      {restoreResult.failedCount > 0 ? (
                        <AlertTriangle className="shrink-0 text-amber-600" size={16} />
                      ) : (
                        <CheckCircle2 className="shrink-0 text-emerald-600" size={16} />
                      )}
                      <span>
                        已请求打开 {restoreResult.openedCount} 项 · 跳过{' '}
                        {restoreResult.skippedCount} 项 · 失败 {restoreResult.failedCount} 项
                      </span>
                    </div>

                    {restoreResult.failedItems.length > 0 && (
                      <button
                        type="button"
                        className="secondary small"
                        disabled={restoreBusy || restoreLoading || retryIds.length === 0}
                        onClick={() => void executeRestoreBatch(retryIds, true)}
                      >
                        {restoreBusy && retryingFailed ? (
                          <>
                            <Loader2 className="animate-spin" size={13} />重试中…
                          </>
                        ) : (
                          <>
                            <RefreshCw size={13} />
                            只重试失败项（{retryIds.length}）
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <p className="text-slate-600">
                    网页仅报告向默认浏览器发送打开请求的结果；已打开项在重试失败项时不会重复打开。
                  </p>

                  {restoreResult.failedItems.length > 0 && (
                    <ul
                      aria-label="失败项列表"
                      className="divide-y divide-amber-200/70 rounded-lg border border-amber-200 bg-white/90"
                    >
                      {restoreResult.failedItems.map(failed => (
                        <li key={failed.resourceId} className="px-3 py-2 wrap-anywhere">
                          <p className="font-medium text-slate-900">
                            {failed.label}
                            <span className="ml-2 text-red-700">失败原因：{failed.reason}</span>
                          </p>
                          <p className="select-text text-[11.5px] text-slate-500">
                            {failed.target}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {restoreLoading && !restorePreview ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                  <Loader2 className="animate-spin text-indigo-500" size={18} />
                  <span>正在检查资料状态…</span>
                </div>
              ) : (
                restorePreview && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
                        <span>正常可用 {readyPreviewItems.length}</span>
                        <span
                          className={
                            modifiedPreviewItems.length > 0
                              ? 'font-medium text-amber-700'
                              : 'text-slate-500'
                          }
                        >
                          可能已修改 {modifiedPreviewItems.length}
                        </span>
                        <span
                          className={
                            unavailablePreviewItems.length > 0
                              ? 'font-medium text-red-700'
                              : 'text-slate-500'
                          }
                        >
                          无法访问 {unavailablePreviewItems.length}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          className="ghost"
                          disabled={restoreBusy || restoreLoading}
                          onClick={handleRecheckRestore}
                        >
                          <RefreshCw
                            className={restoreLoading ? 'animate-spin' : ''}
                            size={13}
                          />
                          重新检查
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          disabled={
                            restoreBusy || readyPreviewItems.length === 0 || allReadySelected
                          }
                          onClick={() =>
                            setRestoreSelectedIds(current =>
                              selectReadyRestoreItems(previewItems, current)
                            )
                          }
                        >
                          全选可用项
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          disabled={restoreBusy || restoreSelectedIds.size === 0}
                          onClick={() => setRestoreSelectedIds(new Set())}
                        >
                          清空选择
                        </button>
                      </div>
                    </div>

                    {modifiedPreviewItems.length > 0 && (
                      <p className="text-xs text-amber-800">
                        检测到 {modifiedPreviewItems.length}{' '}
                        份文件可能已修改，默认不勾选；如需打开磁盘上的当前版本，请单独勾选对应条目确认。
                      </p>
                    )}

                    {GROUPS.map(group => {
                      const groupItems = previewItems.filter(
                        item => item.resource.kind === group.kind
                      )
                      if (groupItems.length === 0) return null
                      const checkedInGroup = groupItems.filter(item =>
                        restoreSelectedIds.has(item.resource.id)
                      ).length
                      return (
                        <section
                          key={group.kind}
                          aria-label={`恢复${group.title}分组`}
                          className="rounded-xl border border-slate-200"
                        >
                          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3.5 py-2 text-xs font-semibold text-slate-700">
                            <div className="flex items-center gap-2">
                              {group.kind === 'web' && (
                                <Globe className="text-indigo-500" size={15} />
                              )}
                              {group.kind === 'folder' && (
                                <Folder className="text-indigo-500" size={15} />
                              )}
                              {group.kind === 'file' && (
                                <FileText className="text-indigo-500" size={15} />
                              )}
                              <span>
                                {group.title}（已选 {checkedInGroup} / {groupItems.length}）
                              </span>
                            </div>
                          </div>

                          <ul className="divide-y divide-slate-100">
                            {groupItems.map(item => {
                              const id = item.resource.id
                              const checked = restoreSelectedIds.has(id)
                              const target =
                                item.resource.kind === 'web'
                                  ? item.resource.url
                                  : item.resource.path
                              const runtimeFailure = failedReasonById.get(id)

                              return (
                                <li
                                  key={id}
                                  className={`flex items-start gap-3 px-3.5 py-2.5 ${
                                    !item.selectable
                                      ? 'bg-slate-50/90 opacity-75'
                                      : checked
                                        ? 'bg-white'
                                        : 'bg-slate-50/40'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    className="mt-1 shrink-0"
                                    aria-label={`选择恢复 ${item.resource.label}`}
                                    checked={checked}
                                    disabled={!item.selectable || restoreBusy}
                                    onChange={event =>
                                      toggleRestoreItem(id, event.target.checked)
                                    }
                                  />
                                  <div className="min-w-0 flex-1 wrap-anywhere">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-sm font-medium text-slate-800">
                                        {item.resource.label}
                                      </span>
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                          item.status === 'ready'
                                            ? 'bg-emerald-50 text-emerald-700'
                                            : item.status === 'modified'
                                              ? 'bg-amber-100 text-amber-800'
                                              : 'bg-red-100 text-red-700'
                                        }`}
                                      >
                                        {item.statusText}
                                      </span>
                                      {item.resource.kind === 'file' && item.resource.sourceApp && (
                                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                          由 {originBadgeText(item.resource.sourceApp)} 打开
                                        </span>
                                      )}
                                      {item.originalPath && (
                                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700">
                                          已定位新路径
                                        </span>
                                      )}
                                      {item.status === 'modified' && checked && (
                                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] text-indigo-700">
                                          已确认打开当前版本
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-0.5 select-text text-xs leading-5 text-slate-500">
                                      {item.originalPath && '当前位置：'}{target}
                                    </p>
                                    {item.originalPath && (
                                      <p className="select-text text-xs leading-5 text-slate-500">
                                        保存时：{item.originalPath}
                                      </p>
                                    )}
                                    {item.reason && (
                                      <p
                                        className={`mt-0.5 text-xs ${
                                          item.status === 'unavailable'
                                            ? 'text-red-700'
                                            : 'text-amber-700'
                                        }`}
                                      >
                                        {item.reason}
                                      </p>
                                    )}
                                    {runtimeFailure && (
                                      <p className="mt-0.5 text-xs font-medium text-red-700">
                                        上次执行失败：{runtimeFailure}
                                      </p>
                                    )}
                                  </div>
                                </li>
                              )
                            })}
                          </ul>
                        </section>
                      )
                    })}
                  </>
                )
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-6 py-3.5">
              <span className="text-xs text-slate-500">
                {selectableRestoreCount === 0 && !restoreLoading
                  ? '当前快照没有可打开的可用资源'
                  : restoreSelectedIds.size === 0
                    ? '请勾选需要打开的资源'
                    : `已选 ${restoreSelectedIds.size} 项（原快照共 ${previewItems.length} 项）`}
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  className="secondary"
                  disabled={restoreBusy}
                  onClick={closeModal}
                >
                  关闭
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={
                    restoreLoading ||
                    restoreBusy ||
                    selectableRestoreCount === 0 ||
                    restoreSelectedIds.size === 0
                  }
                  onClick={() => void executeRestoreBatch([...restoreSelectedIds], false)}
                >
                  {restoreBusy && !retryingFailed ? (
                    <>
                      <Loader2 className="animate-spin" />正在恢复…
                    </>
                  ) : (
                    `恢复所选（${restoreSelectedIds.size}）`
                  )}
                </button>
              </div>
            </div>
          </>
        )}
      </dialog>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
