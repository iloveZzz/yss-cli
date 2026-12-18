import { contextBridge, ipcRenderer } from 'electron'

ipcRenderer.on('yss:panel-reduced-motion', (_event, reduced: boolean) => {
  document.documentElement?.toggleAttribute('data-reduced', reduced)
})

contextBridge.exposeInMainWorld('yssCuaGuide', {
  getState: () => ipcRenderer.invoke('yss:cua-guide-state'),
  onUpdate: (listener: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('yss:cua-guide-update', handler)
    return () => ipcRenderer.removeListener('yss:cua-guide-update', handler)
  },
  startDrag: () => ipcRenderer.send('yss:cua-guide-start-drag'),
  action: (payload: Record<string, unknown>) => ipcRenderer.invoke('yss:cua-guide-action', payload),
})

window.addEventListener('DOMContentLoaded', () => {
  const panel = document.querySelector('.shell')
  if (!panel) return
  new ResizeObserver(() => {
    ipcRenderer.send('yss:cua-guide-height', panel.getBoundingClientRect().height)
  }).observe(panel)
})
