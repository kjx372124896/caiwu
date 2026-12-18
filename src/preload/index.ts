import { contextBridge, ipcRenderer } from 'electron'
import type { WorkbenchApi } from '../shared/api'
import { CHANNELS } from '../shared/channels'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api: WorkbenchApi = {
  settings: {
    getProfileRoot: () => invoke(CHANNELS.settings.getProfileRoot),
    setProfileRoot: (p) => invoke(CHANNELS.settings.setProfileRoot, p)
  }
}

contextBridge.exposeInMainWorld('workbench', api)
