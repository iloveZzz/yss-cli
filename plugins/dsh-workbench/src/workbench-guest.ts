interface DesktopBrowser {
  acquire(workspace: string): Promise<{ lease: string, partition: string }>
  release(lease: string): Promise<void>
  onOpenRequested(lease: string, listener: (url: string) => void): () => void
}

interface WorkbenchGuest extends HTMLElement {
  loadURL(url: string): Promise<void>
  getURL(): string
  clearHistory(): void
  canGoBack(): boolean
  goBack(): void
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

interface ViewEvents {
  historyChanged: (hasPrevious: boolean) => void
  toolbarChanged: (toolbar: DshToolbarState | undefined) => void
  unavailable: (message: string) => void
}

export interface WorkbenchGuestControls {
  back(): void
  invoke(state: DshToolbarState, action: DshToolbarAction): Promise<boolean>
}

function toolbarState(value: unknown): value is DshToolbarState {
  if (!value || typeof value !== 'object') return false
  const state = value as DshToolbarState
  return Number.isSafeInteger(state.revision) && typeof state.page === 'string' &&
    typeof state.blocked === 'boolean' && typeof state.expired === 'boolean' &&
    Array.isArray(state.actions) && state.actions.length <= 12 && state.actions.every(action =>
      action && typeof action.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(action.id) &&
      typeof action.label === 'string' && action.label.length <= 64 &&
      (!action.checkout || (typeof action.checkout.specId === 'string' && /^[a-f0-9]{32}$/.test(action.checkout.specId) &&
        typeof action.checkout.digest === 'string' && /^[a-f0-9]{64}$/.test(action.checkout.digest)))
    )
}

export function workbenchUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/'
    || url.search || url.username || url.password || !/^#dsh=[a-f0-9]{64}$/.test(url.hash)) {
    throw new Error('YSS 本机页面地址无法核对。')
  }
  url.searchParams.set('dsh-panel', '1')
  return url
}

export async function mountWorkbenchGuest(container: HTMLElement, url: URL, events: ViewEvents, signal: AbortSignal) {
  const desktop = (globalThis as typeof globalThis & {
    dshDesktop?: { protocolVersion: number, browser?: DesktopBrowser }
  }).dshDesktop
  if (desktop?.protocolVersion !== 1 || !desktop.browser) {
    throw new Error('当前宿主无法承载 YSS 工作台，请使用支持插件的 DSH 桌面。')
  }
  const browser = desktop.browser
  // The root panel has a YSS data scope of its own, even when no DSH session is open.
  const { lease, partition } = await browser.acquire('yss-workbench')
  function release() {
    void browser.release(lease).catch(() => { /* The desktop may have already released its guest. */ })
  }
  if (signal.aborted) {
    release()
    signal.throwIfAborted()
  }
  const guest = document.createElement('webview') as WorkbenchGuest
  guest.className = 'yss-workbench-guest'
  guest.dataset.sidebarBrowserFrame = 'webview'
  guest.setAttribute('aria-label', 'YSS 可视化工作台')
  guest.setAttribute('name', lease)
  guest.setAttribute('partition', partition)
  guest.setAttribute('allowpopups', '')
  guest.setAttribute('src', 'about:blank#' + lease)
  const unsubscribe = browser.onOpenRequested(lease, (value) => {
    if (signal.aborted || !URL.canParse(value)) return
    const destination = new URL(value)
    if (['http:', 'https:'].includes(destination.protocol) && destination.origin !== url.origin
      && !destination.username && !destination.password) {
      window.open(destination.href, '_blank', 'noopener,noreferrer')
    }
  })
  signal.addEventListener('abort', () => {
    unsubscribe()
    guest.remove()
    release()
  }, { once: true })

  const loading = AbortSignal.any([signal, AbortSignal.timeout(12000)])
  await new Promise<void>((resolve, reject) => {
    loading.addEventListener('abort', () => reject(loading.reason), { once: true })
    guest.addEventListener('dom-ready', () => {
      if (!loading.aborted) void guest.loadURL(url.href).catch(reject)
    }, { once: true, signal: loading })
    // Electron can resolve loadURL while the bootstrap document is finishing.
    guest.addEventListener('did-finish-load', () => {
      const loaded = new URL(guest.getURL())
      if (loaded.protocol === 'about:') return
      if (loaded.origin === url.origin && loaded.pathname === url.pathname) resolve()
      else reject(new Error('YSS 本机页面地址无法核对。'))
    }, { signal: loading })
    container.append(guest)
  }).catch((error: unknown) => {
    signal.throwIfAborted()
    throw new Error('YSS 工作台页面加载失败，请重新连接。', { cause: error })
  })
  signal.throwIfAborted()
  // Drop the inert bootstrap document from the in-panel back history.
  guest.clearHistory()
  let documentVersion = 0
  let currentToolbar: DshToolbarState | undefined
  const expectedOrigin = JSON.stringify(url.origin)
  function evaluate(body: string, userGesture = false) {
    return guest.executeJavaScript(`(async () => {
      if (location.origin !== ${expectedOrigin} || location.pathname !== '/' ||
        new URLSearchParams(location.search).get('dsh-panel') !== '1') return null
      ${body}
    })()`, userGesture)
  }
  function resetToolbar() {
    documentVersion++
    currentToolbar = undefined
    events.toolbarChanged(undefined)
  }
  async function observeToolbar(version: number) {
    let after: number | null = null
    while (!signal.aborted && documentVersion === version) {
      const result = await evaluate(`
        if (!window.__yssPaneToolbar) {
          const timeout = AbortSignal.timeout(6000)
          await new Promise(resolve => {
            window.addEventListener('yss-pane-toolbar-ready', resolve, { once: true, signal: timeout })
            timeout.addEventListener('abort', resolve, { once: true })
          })
        }
        return window.__yssPaneToolbar?.read(${after})
      `)
      if (signal.aborted || documentVersion !== version || !toolbarState(result)) return
      if (result.expired) {
        events.unavailable('YSS 本机工作台的连接已失效。')
        return
      }
      if (!currentToolbar?.blocked && result.blocked) guest.focus()
      currentToolbar = result
      events.toolbarChanged(result)
      updateHistory()
      after = result.revision
    }
  }
  function startToolbar() {
    resetToolbar()
    const version = documentVersion
    void observeToolbar(version).catch(() => {
      if (!signal.aborted && documentVersion === version && currentToolbar) {
        events.unavailable('YSS 工作台操作栏连接中断，请重新连接。')
      }
    })
  }
  function updateHistory() {
    if (!signal.aborted) events.historyChanged(guest.canGoBack())
  }
  let historyFrame: number | undefined
  function scheduleHistory() {
    if (historyFrame !== undefined) return
    // The navigation event can precede the new history state when a push is immediately replaced.
    historyFrame = window.requestAnimationFrame(() => {
      historyFrame = undefined
      updateHistory()
    })
  }
  function checkNavigation(event: Event) {
    const { url: destination } = event as Event & { url: string }
    if (!URL.canParse(destination) || new URL(destination).origin !== url.origin) {
      events.unavailable('当前页面已离开 YSS 本机工作台，请重新连接。')
      return
    }
    scheduleHistory()
  }
  guest.addEventListener('did-start-navigation', (event) => {
    const navigation = event as Event & { isMainFrame: boolean, isInPlace: boolean }
    if (navigation.isMainFrame && !navigation.isInPlace) resetToolbar()
  }, { signal })
  guest.addEventListener('did-finish-load', startToolbar, { signal })
  guest.addEventListener('did-navigate', checkNavigation, { signal })
  guest.addEventListener('did-navigate-in-page', (event) => {
    if ((event as Event & { isMainFrame: boolean }).isMainFrame) checkNavigation(event)
  }, { signal })
  guest.addEventListener('did-fail-load', (event) => {
    const failure = event as Event & { isMainFrame: boolean, errorCode: number }
    if (failure.isMainFrame && failure.errorCode !== -3) {
      events.unavailable('YSS 工作台页面加载失败，请重新连接。')
    }
  }, { signal })
  guest.addEventListener('render-process-gone', () => {
    events.unavailable('YSS 工作台页面连接中断，请重试。')
  }, { signal })
  updateHistory()
  startToolbar()
  return {
    back() {
      if (!signal.aborted && !currentToolbar?.blocked && guest.canGoBack()) {
        guest.goBack()
        guest.focus()
      }
    },
    async invoke(state, action) {
      if (signal.aborted || currentToolbar !== state || state.blocked ||
        !state.actions.some(item => item.id === action.id && !item.disabled)) return false
      if (action.focusContent) guest.focus()
      return await evaluate(
        `return window.__yssPaneToolbar?.invoke(${state.revision}, ${JSON.stringify(action.id)})`,
        true,
      ) === true
    },
  } satisfies WorkbenchGuestControls
}
import type { DshToolbarAction, DshToolbarState } from '../../../ui/src/services/dsh-toolbar-model.js'
