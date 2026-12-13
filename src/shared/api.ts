export const extensions = ['csv', 'txt', 'md', 'pdf', 'docx', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg']

export const pickChannel = 'resources:pick'
export const captureSourcesChannel = 'sources:capture-all'
export const captureSourceChannel = 'sources:capture-one'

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

export interface ContextAPI {
  captureSources(): Promise<CaptureSourcesResult>
  captureSource(source: 'chrome'): Promise<SourceCaptureResult<CandidateWeb>>
  captureSource(source: 'finder'): Promise<SourceCaptureResult<CandidateFolder>>
  captureSource(source: CaptureSource): Promise<SourceCaptureResult>
  pickResources(kind: 'file'): Promise<CandidateFile[]>
  pickResources(kind: 'folder'): Promise<CandidateFolder[]>
  pickResources(kind: PickKind): Promise<Array<CandidateFile | CandidateFolder>>
}
