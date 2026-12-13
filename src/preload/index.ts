import { contextBridge, ipcRenderer } from 'electron'
import {
  captureSourceChannel,
  captureSourcesChannel,
  pickChannel,
  type CaptureSource,
  type ContextAPI,
  type PickKind
} from '../shared/api'

const api: ContextAPI = {
  captureSources: () => ipcRenderer.invoke(captureSourcesChannel),
  captureSource: ((source: CaptureSource) =>
    ipcRenderer.invoke(captureSourceChannel, source)) as ContextAPI['captureSource'],
  pickResources: ((kind: PickKind) =>
    ipcRenderer.invoke(pickChannel, kind)) as ContextAPI['pickResources']
}

contextBridge.exposeInMainWorld('contextOS', api)
