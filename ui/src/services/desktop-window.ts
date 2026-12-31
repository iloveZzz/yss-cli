import { readonly, shallowRef } from 'vue'

export interface DesktopWindowState {
  platform: string
  focused: boolean
  fullScreen: boolean
  maximized: boolean
  alwaysOnTop: boolean
}

export interface DesktopOpenApp {
  id: string
  label: string
  kind: 'file-manager' | 'editor' | 'terminal'
}

interface DesktopWindowBridge {
  openExperience?: (id: string) => Promise<boolean>
  manageExtensions?: (input: unknown) => Promise<unknown>
  platform?: string
  getWindowState?: () => Promise<DesktopWindowState | null>
  onWindowStateChanged?: (listener: (state: DesktopWindowState) => void) => () => void
  setAlwaysOnTop?: (value: boolean) => Promise<DesktopWindowState | null>
  titleBarDoubleClick?: () => Promise<{ ok: boolean }>
  chooseProjectDirectory?: (suggested?: string) => Promise<string | null>
  listProjectOpenApps?: () => Promise<DesktopOpenApp[]>
  openProjectDirectory?: (appId: string, directory: string) => Promise<{ ok: boolean; error?: string }>
}

function getBridge(): DesktopWindowBridge | undefined {
  return (window as Window & { yssDesktopNavigation?: DesktopWindowBridge }).yssDesktopNavigation
}

const initialBridge = typeof window !== 'undefined' ? getBridge() : undefined

export const openDesktopExperience = initialBridge?.openExperience
export const manageDesktopExtensions = initialBridge?.manageExtensions
export const chooseDesktopProjectDirectory = initialBridge?.chooseProjectDirectory
export const isDesktopElectron = Boolean(initialBridge?.getWindowState)
export const isMacPlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const desktopPlatform = initialBridge?.platform ?? (isDesktopElectron ? (isMacPlatform ? 'darwin' : 'linux') : 'web')

const windowState = shallowRef<DesktopWindowState>({
  platform: desktopPlatform,
  focused: typeof document !== 'undefined' ? document.hasFocus() : true,
  fullScreen: false,
  maximized: false,
  alwaysOnTop: false,
})

let initialized = false
let cachedAppsPromise: Promise<DesktopOpenApp[]> | undefined

function applyWindowState(next: DesktopWindowState | null | undefined) {
  if (!next) return
  windowState.value = next
}

export function initDesktopWindowSync() {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  const bridge = getBridge()
  if (bridge?.getWindowState) {
    void bridge.getWindowState().then(applyWindowState).catch(() => {})
  }
  if (bridge?.onWindowStateChanged) {
    bridge.onWindowStateChanged(applyWindowState)
  } else {
    window.addEventListener('focus', () => {
      windowState.value = { ...windowState.value, focused: true }
    })
    window.addEventListener('blur', () => {
      windowState.value = { ...windowState.value, focused: false }
    })
  }
}

export function useDesktopWindow() {
  initDesktopWindowSync()
  return {
    isDesktopElectron,
    desktopPlatform,
    isMacPlatform,
    windowState: readonly(windowState),
    async toggleAlwaysOnTop() {
      const bridge = getBridge()
      if (!bridge?.setAlwaysOnTop) return
      const next = !windowState.value.alwaysOnTop
      const updated = await bridge.setAlwaysOnTop(next).catch(() => null)
      if (updated) applyWindowState(updated)
    },
    async triggerTitleBarDoubleClick() {
      const bridge = getBridge()
      if (!bridge?.titleBarDoubleClick) return
      await bridge.titleBarDoubleClick().catch(() => {})
    },
  }
}

export function listDesktopProjectApps(forceRefresh = false): Promise<DesktopOpenApp[]> {
  const bridge = getBridge()
  if (!bridge?.listProjectOpenApps) return Promise.resolve([])
  if (!cachedAppsPromise || forceRefresh) {
    cachedAppsPromise = bridge.listProjectOpenApps().catch(() => [])
  }
  return cachedAppsPromise
}

export async function openDesktopProjectDirectory(appId: string, directory: string): Promise<{ ok: boolean; error?: string }> {
  const bridge = getBridge()
  if (!bridge?.openProjectDirectory) {
    return { ok: false, error: '仅桌面端支持直接唤起本机应用。' }
  }
  try {
    return await bridge.openProjectDirectory(appId, directory)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '无法打开工程目录。' }
  }
}
