import { contextBridge, ipcRenderer } from 'electron'
import { pickChannel, type ContextAPI } from '../shared/api'

const api: ContextAPI = {
  pickResources: kind => ipcRenderer.invoke(pickChannel, kind)
}
contextBridge.exposeInMainWorld('contextOS', api)
