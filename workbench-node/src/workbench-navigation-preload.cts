import { contextBridge, ipcRenderer } from 'electron'

interface DesktopWindowState {
  platform: string
  focused: boolean
  fullScreen: boolean
  maximized: boolean
  alwaysOnTop: boolean
}

interface DesktopOpenApp {
  id: string
  label: string
  kind: 'file-manager' | 'editor' | 'terminal'
}

function openExternalLink(event: MouseEvent) {
  if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return
  const link = event.composedPath().find(node => node instanceof HTMLAnchorElement)
  if (!link || link.target.toLowerCase() !== '_blank' || link.hasAttribute('download') ||
      !['http:', 'https:'].includes(link.protocol) || link.origin === location.origin) return
  event.preventDefault()
  ipcRenderer.send('yss:desktop-open-external-link', link.href)
}

window.addEventListener('click', openExternalLink)
window.addEventListener('auxclick', openExternalLink)

let pending: string | undefined
let receive: ((route: string) => void) | undefined
ipcRenderer.on('yss:desktop-spec-navigation', (_event, route: string) => {
  if (receive) receive(route)
  else pending = route
})
contextBridge.exposeInMainWorld('yssDesktopNavigation', {
  platform: process.platform,
  onSpecNavigation: (listener: (route: string) => void) => {
    receive = listener
    if (pending !== undefined) {
      const route = pending
      pending = undefined
      listener(route)
    }
  },
  getWindowState: () =>
    ipcRenderer.invoke('yss:desktop-window-get-state') as Promise<DesktopWindowState | null>,
  onWindowStateChanged: (listener: (state: DesktopWindowState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopWindowState) => listener(state)
    ipcRenderer.on('yss:desktop-window-state', handler)
    return () => ipcRenderer.removeListener('yss:desktop-window-state', handler)
  },
  setAlwaysOnTop: (value: boolean) =>
    ipcRenderer.invoke('yss:desktop-window-set-always-on-top', value) as Promise<DesktopWindowState | null>,
  titleBarDoubleClick: () =>
    ipcRenderer.invoke('yss:desktop-window-titlebar-dblclick') as Promise<{ ok: boolean }>,
  listProjectOpenApps: () =>
    ipcRenderer.invoke('yss:desktop-project-apps') as Promise<DesktopOpenApp[]>,
  openProjectDirectory: (appId: string, directory: string) =>
    ipcRenderer.invoke('yss:desktop-open-project-directory', { appId, directory }) as Promise<{
      ok: boolean
      error?: string
    }>,
  requestMacPermission: (permission: 'accessibility' | 'screen_recording') =>
    ipcRenderer.invoke('yss:desktop-request-mac-permission', permission) as Promise<{
      ok: boolean
      systemSettingsUrl?: string
      accessibilityTrusted?: boolean
      error?: string
    }>,
  controlEmbeddedCua: (action: 'ensure_started' | 'restart' | 'stop') =>
    ipcRenderer.invoke('yss:desktop-cua-embedded-control', action) as Promise<{
      ok: boolean
      error?: string
      state?: {
        available: boolean
        running: boolean
        generation: number
        socketPath?: string
      }
    }>,
  openCuaPermissionGuide: (permission: 'accessibility' | 'screen_recording') =>
    ipcRenderer.invoke('yss:desktop-open-cua-permission-guide', permission) as Promise<{
      ok: boolean
      error?: string
    }>,
  onCuaStatusChanged: (listener: () => void) => {
    const handler = () => listener()
    ipcRenderer.on('yss:desktop-cua-status-changed', handler)
    return () => ipcRenderer.removeListener('yss:desktop-cua-status-changed', handler)
  },
})
