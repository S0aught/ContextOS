export const extensions = ['csv', 'txt', 'md', 'pdf', 'docx', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg']

export const pickChannel = 'resources:pick'
export const captureSourcesChannel = 'sources:capture-all'
export const captureSourceChannel = 'sources:capture-one'
export const listSnapshotsChannel = 'snapshots:list'
export const saveSnapshotChannel = 'snapshots:save'
export const updateNoteChannel = 'snapshots:update-note'
export const deleteSnapshotChannel = 'snapshots:delete'
export const previewRestoreChannel = 'restore:preview'
export const restoreSelectedChannel = 'restore:selected'
export const automationSettingsChannel = 'settings:open-automation'
export const shortcutRecheckChannel = 'shortcuts:recheck'
export const shortcutStateChannel = 'shortcuts:state'
export const shortcutTriggerChannel = 'shortcuts:trigger'

export interface CandidateWeb {
  kind: 'web'
  label: string
  url: string
}

export interface CandidateFolder {
  kind: 'folder'
  label: string
  path: string
}

export interface CandidateFile {
  kind: 'file'
  label: string
  path: string
}

export type SelectedFile = CandidateFile
export type CandidateResource = CandidateWeb | CandidateFolder | CandidateFile
export type PickKind = 'file' | 'folder'

export interface WebResource {
  id: string
  kind: 'web'
  label: string
  url: string
}

export interface FileIdentity {
  volume: string
  device: string
  inode: string
  birthtimeNs: string
}

export interface FolderResource {
  identity?: FileIdentity
  id: string
  kind: 'folder'
  label: string
  path: string
}

export interface FileResource {
  identity?: FileIdentity
  id: string
  kind: 'file'
  label: string
  path: string
  size: number
  mtimeMs: number
}

export type Resource = WebResource | FolderResource | FileResource

export interface Snapshot {
  id: string
  name: string
  nextStep: string
  createdAt: string
  updatedAt: string
  resources: Resource[]
}

export interface Store {
  version: 1
  snapshots: Snapshot[]
}

export interface SaveSnapshotInput {
  name: string
  nextStep?: string
  resources: CandidateResource[]
}

export type CaptureSource = 'chrome' | 'finder'
export type CaptureStatus = 'ok' | 'empty' | 'not_running' | 'denied' | 'error'
export type CaptureErrorReason = 'timeout' | 'execution' | 'invalid_output'

export interface SourceCaptureResult<T extends CandidateResource = CandidateResource> {
  source: CaptureSource
  status: CaptureStatus
  items: T[]
  reason?: CaptureErrorReason
}

export interface CaptureSourcesResult {
  chrome: SourceCaptureResult<CandidateWeb>
  finder: SourceCaptureResult<CandidateFolder>
}

export type RestoreItemStatus = 'ready' | 'modified' | 'unavailable'

export interface RestorePreviewItem {
  originalPath?: string
  resource: Resource
  status: RestoreItemStatus
  modifiedVersion?: string
  statusText: string
  reason?: string
  selectable: boolean
  defaultChecked: boolean
}

export interface RestorePreview {
  snapshot: Snapshot
  items: RestorePreviewItem[]
}

export interface RestoreFailedItem {
  resourceId: string
  changedItem?: RestorePreviewItem
  kind: Resource['kind']
  label: string
  target: string
  reason: string
}

export interface RestoreExecutionResult {
  snapshotId: string
  openedCount: number
  skippedCount: number
  failedCount: number
  openedIds: string[]
  failedItems: RestoreFailedItem[]
}

export type ShortcutAction = 'save' | 'restore-latest'

export interface ShortcutBindingStatus {
  action: ShortcutAction
  accelerator: string
  display: string
  label: string
  registered: boolean
  checkUnavailable?: boolean
  error?: string
}

export interface ShortcutState {
  bindings: ShortcutBindingStatus[]
  pendingAction: { action: ShortcutAction; fromHotkey: boolean } | null
}

export interface ContextAPI {
  captureSources(): Promise<CaptureSourcesResult>
  captureSource(source: 'chrome'): Promise<SourceCaptureResult<CandidateWeb>>
  captureSource(source: 'finder'): Promise<SourceCaptureResult<CandidateFolder>>
  captureSource(source: CaptureSource): Promise<SourceCaptureResult>
  pickResources(kind: 'file'): Promise<CandidateFile[]>
  pickResources(kind: 'folder'): Promise<CandidateFolder[]>
  pickResources(kind: PickKind): Promise<Array<CandidateFile | CandidateFolder>>
  listSnapshots(): Promise<Snapshot[]>
  saveSnapshot(input: SaveSnapshotInput): Promise<Snapshot>
  updateNote(id: string, name: string, nextStep: string): Promise<Snapshot>
  deleteSnapshot(id: string): Promise<void>
  previewRestore(id: string): Promise<RestorePreview>
  restoreSelected(
    id: string,
    resourceIds: string[],
    confirmedVersions?: Record<string, string>
  ): Promise<RestoreExecutionResult>
  openAutomationSettings(): Promise<void>
  recheckShortcuts(): Promise<ShortcutBindingStatus[]>
  getShortcutState(): Promise<ShortcutState>
  onShortcutAction(listener: (action: ShortcutAction, fromHotkey: boolean) => void): () => void
}
