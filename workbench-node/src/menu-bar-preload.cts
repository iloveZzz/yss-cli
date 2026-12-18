import { contextBridge, ipcRenderer } from 'electron'

ipcRenderer.on('yss:panel-reduced-motion', (_event, reduced: boolean) => {
  document.documentElement?.toggleAttribute('data-reduced', reduced)
})

contextBridge.exposeInMainWorld('yssMenuBar', {
  snapshot: (fresh: boolean) => ipcRenderer.invoke('yss:menu-bar-snapshot', fresh),
  action: (action: string, scope?: string) => ipcRenderer.invoke('yss:menu-bar-action', scope ? { action, scope } : { action }),
})
