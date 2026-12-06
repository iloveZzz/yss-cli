import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('yssMenuBar', {
  snapshot: (fresh: boolean) => ipcRenderer.invoke('yss:menu-bar-snapshot', fresh),
  action: (action: string, scope?: string) => ipcRenderer.invoke('yss:menu-bar-action', scope ? { action, scope } : { action }),
})
