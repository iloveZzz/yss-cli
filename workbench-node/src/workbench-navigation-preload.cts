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

// A reused service can serve a different UI from the installed desktop bundle.
window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement
  const syncMotion = () => ipcRenderer.send('yss:workbench-reduced-motion', root.hasAttribute('data-reduced'))
  new MutationObserver(syncMotion).observe(root, { attributeFilter: ['data-reduced'] })
  syncMotion()
  const version = document.querySelector<HTMLMetaElement>('meta[name="yss-bot-input"]')?.content
  if (version !== 'skill-v1') ipcRenderer.send('yss:desktop-incompatible-bot-input')
}, { once: true })

let pending: string | undefined
let receive: ((route: string) => void) | undefined
ipcRenderer.on('yss:desktop-spec-navigation', (_event, route: string) => {
  if (receive) receive(route)
  else pending = route
})
contextBridge.exposeInMainWorld('yssDesktopNavigation', {
  platform: process.platform,
  onConnectionState: (listener: (state: { message: string, pending: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { message: string, pending: boolean }) => listener(state)
    ipcRenderer.on('yss:connection-state', handler)
    return () => ipcRenderer.removeListener('yss:connection-state', handler)
  },
  connectionAction: (action: 'retry' | 'diagnose') => ipcRenderer.send('yss:connection-action', action),
  openExperience: (id: string) => ipcRenderer.invoke('yss:desktop-experience', id) as Promise<boolean>,
  manageExtensions: (input: unknown) => ipcRenderer.invoke('yss:desktop-extensions', input),
  mobileAdmin: (path: string, body?: unknown) => ipcRenderer.invoke('yss:desktop-mobile-admin', path, body),
  manageService: (command: unknown) => ipcRenderer.invoke('yss:desktop-service', command),
  onServiceChanged: (listener: () => void) => {
    const handler = () => listener()
    ipcRenderer.on('yss:desktop-service-changed', handler)
    return () => ipcRenderer.removeListener('yss:desktop-service-changed', handler)
  },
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
  chooseProjectDirectory: (suggested?: string) =>
    ipcRenderer.invoke('yss:desktop-choose-project-directory', suggested) as Promise<string | null>,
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
  openCuaPermissionGuide: (permission: 'accessibility' | 'screen_recording', expectedAppPath?: string) =>
    ipcRenderer.invoke('yss:desktop-open-cua-permission-guide', permission, expectedAppPath) as Promise<{
      ok: boolean
      error?: string
    }>,
  onCuaStatusChanged: (listener: () => void) => {
    const handler = () => listener()
    ipcRenderer.on('yss:desktop-cua-status-changed', handler)
    return () => ipcRenderer.removeListener('yss:desktop-cua-status-changed', handler)
  },
})

contextBridge.exposeInMainWorld('yssDesktopBrowser', {
  available: true,
  getState: (conversationId: string) =>
    ipcRenderer.invoke('yss:embedded-browser-get-state', conversationId),
  setViewport: (payload: {
    conversationId: string | null
    visible: boolean
    fullscreen?: boolean
    bounds?: { x: number; y: number; width: number; height: number }
  }) => ipcRenderer.invoke('yss:embedded-browser-set-viewport', payload),
  setOcclusion: (payload: { occluded: boolean; conversationId: string | null }) =>
    ipcRenderer.invoke('yss:embedded-browser-set-occlusion', payload) as Promise<{
      snapshotDataUrl: string | null
      masked: boolean
    }>,
  openTab: (payload: {
    conversationId: string
    partitionKey: string
    persistenceKind: 'persistent' | 'ephemeral'
    assistantId?: string
    assistantName?: string
    url?: string
    activate?: boolean
  }) => ipcRenderer.invoke('yss:embedded-browser-open-tab', payload),
  activateTab: (conversationId: string, tabId: string) =>
    ipcRenderer.invoke('yss:embedded-browser-activate-tab', { conversationId, tabId }),
  closeTab: (conversationId: string, tabId: string) =>
    ipcRenderer.invoke('yss:embedded-browser-close-tab', { conversationId, tabId }),
  navigate: (conversationId: string, tabId: string, url: string) =>
    ipcRenderer.invoke('yss:embedded-browser-navigate', { conversationId, tabId, url }),
  navCommand: (conversationId: string, tabId: string, command: 'back' | 'forward' | 'reload' | 'stop' | 'toggle_devtools') =>
    ipcRenderer.invoke('yss:embedded-browser-nav-command', { conversationId, tabId, command }),
  openExternalUrl: (url: string) => {
    ipcRenderer.send('yss:desktop-open-external-link', url)
  },
  onStateChanged: (listener: (payload: { conversationId: string; state: unknown }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { conversationId: string; state: unknown }) => listener(payload)
    ipcRenderer.on('yss:embedded-browser-state', handler)
    return () => ipcRenderer.removeListener('yss:embedded-browser-state', handler)
  },
  onAutoOpenRequested: (listener: (payload: { conversationId: string; reason: 'prepare' | 'handoff' | 'focus'; tabId?: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { conversationId: string; reason: 'prepare' | 'handoff' | 'focus'; tabId?: string }) => listener(payload)
    ipcRenderer.on('yss:embedded-browser-auto-open', handler)
    return () => ipcRenderer.removeListener('yss:embedded-browser-auto-open', handler)
  },
  onEscapePressed: (listener: () => void) => {
    const handler = () => listener()
    ipcRenderer.on('yss:embedded-browser-escape', handler)
    return () => ipcRenderer.removeListener('yss:embedded-browser-escape', handler)
  },
  onManualInputBlocked: (listener: (payload: { conversationId: string; message: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { conversationId: string; message: string }) => listener(payload)
    ipcRenderer.on('yss:embedded-browser-input-blocked', handler)
    return () => ipcRenderer.removeListener('yss:embedded-browser-input-blocked', handler)
  },
})
