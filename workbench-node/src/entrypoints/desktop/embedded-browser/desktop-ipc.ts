import { dialog, type BrowserWindow, type WebFrameMain } from 'electron'
import type { SessionInfo } from '../../../protocol.js'
import { EmbeddedBrowserManager, type BrowserViewportBounds } from './browser-manager.js'
import { EmbeddedBrowserRpcServer } from './rpc-server.js'

export function parseSessionPort(session: SessionInfo | undefined): number | null {
  try {
    const u = session?.origin ? new URL(session.origin) : null
    if (!u) return null
    return u.port ? Number.parseInt(u.port, 10) : (u.protocol === 'https:' ? 443 : 80)
  } catch {
    return null
  }
}

export function createDesktopEmbeddedBrowserHost(getWindow: () => BrowserWindow | undefined) {
  const send = (channel: string, payload?: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const manager = new EmbeddedBrowserManager({
    onStateChanged: (conversationId, state) => send('yss:embedded-browser-state', { conversationId, state }),
    onAutoOpenRequested: (conversationId, reason, tabId) => send('yss:embedded-browser-auto-open', { conversationId, reason, tabId }),
    onEscapePressed: () => send('yss:embedded-browser-escape'),
    onManualInputBlocked: (conversationId, message) => send('yss:embedded-browser-input-blocked', { conversationId, message }),
  })
  const rpc = new EmbeddedBrowserRpcServer(manager)
  return {
    manager,
    rpc,
    confirmCloseIfActive(win: BrowserWindow, nextSession: SessionInfo | undefined): boolean {
      if (!manager.hasActiveControlledRounds()) return true
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: '关闭工作台窗口',
        message: '当前存在正在运行或等待人工接管的内置浏览器轮次，关闭主窗口将安全中止这些轮次并释放租约。确认关闭吗？',
        buttons: ['取消', '确认关闭'],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice !== 1) return false
      void rpc.unbindCurrentSession()
      manager.resetForInstanceSwitch(parseSessionPort(nextSession))
      return true
    },
  }
}

export function registerEmbeddedBrowserWindowIpc(
  win: BrowserWindow,
  manager: EmbeddedBrowserManager,
  isAuthorizedFrame: (frame: WebFrameMain | null) => boolean,
): void {
  const ipc = win.webContents.ipc

  ipc.handle('yss:embedded-browser-get-state', (event, conversationId: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame) || typeof conversationId !== 'string' || !conversationId) return null
    return manager.getConversationState(conversationId)
  })

  ipc.handle('yss:embedded-browser-set-viewport', (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return null
    const p = (payload && typeof payload === 'object' ? payload : {}) as {
      conversationId?: unknown
      visible?: unknown
      fullscreen?: unknown
      bounds?: BrowserViewportBounds
    }
    return manager.setViewport({
      conversationId: typeof p.conversationId === 'string' ? p.conversationId : null,
      visible: Boolean(p.visible),
      fullscreen: typeof p.fullscreen === 'boolean' ? p.fullscreen : undefined,
      bounds: p.bounds && typeof p.bounds === 'object' ? p.bounds : undefined,
    })
  })

  ipc.handle('yss:embedded-browser-set-occlusion', async (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { snapshotDataUrl: null, masked: false }
    const p = (payload && typeof payload === 'object' ? payload : {}) as {
      occluded?: unknown
      conversationId?: unknown
    }
    return await manager.setOcclusion(Boolean(p.occluded), typeof p.conversationId === 'string' ? p.conversationId : null)
  })

  ipc.handle('yss:embedded-browser-open-tab', async (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { ok: false, errorCode: 'FORBIDDEN', error: '非法来源请求。' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const conversationId = typeof p.conversationId === 'string' ? p.conversationId : ''
    const partitionKey = typeof p.partitionKey === 'string' && p.partitionKey ? p.partitionKey : 'default'
    const persistenceKind = p.persistenceKind === 'ephemeral' ? 'ephemeral' : 'persistent'
    if (!conversationId) return { ok: false, errorCode: 'INVALID_ARGS', error: '缺少会话标识。' }
    return await manager.openTab({
      conversationId,
      partitionKey,
      persistenceKind,
      assistantId: typeof p.assistantId === 'string' ? p.assistantId : undefined,
      assistantName: typeof p.assistantName === 'string' ? p.assistantName : undefined,
      url: typeof p.url === 'string' ? p.url : undefined,
      activate: p.activate !== false,
    })
  })

  ipc.handle('yss:embedded-browser-activate-tab', async (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { ok: false, errorCode: 'FORBIDDEN', error: '非法来源请求。' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as { conversationId?: unknown; tabId?: unknown }
    if (typeof p.conversationId !== 'string' || typeof p.tabId !== 'string') {
      return { ok: false, errorCode: 'INVALID_ARGS', error: '参数无效。' }
    }
    return await manager.activateTab(p.conversationId, p.tabId)
  })

  ipc.handle('yss:embedded-browser-close-tab', (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { ok: false, error: '非法来源请求。' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as { conversationId?: unknown; tabId?: unknown }
    if (typeof p.conversationId !== 'string' || typeof p.tabId !== 'string') return { ok: false, error: '参数无效。' }
    return manager.closeTab(p.conversationId, p.tabId)
  })

  ipc.handle('yss:embedded-browser-navigate', async (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { ok: false, error: '非法来源请求。' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as { conversationId?: unknown; tabId?: unknown; url?: unknown }
    if (typeof p.conversationId !== 'string' || typeof p.tabId !== 'string' || typeof p.url !== 'string') {
      return { ok: false, error: '参数无效。' }
    }
    return await manager.navigateUser(p.conversationId, p.tabId, p.url)
  })

  ipc.handle('yss:embedded-browser-nav-command', (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return null
    const p = (payload && typeof payload === 'object' ? payload : {}) as {
      conversationId?: unknown
      tabId?: unknown
      command?: unknown
    }
    if (typeof p.conversationId !== 'string' || typeof p.tabId !== 'string') return null
    const cmd = p.command
    if (cmd !== 'back' && cmd !== 'forward' && cmd !== 'reload' && cmd !== 'stop' && cmd !== 'toggle_devtools') return null
    return manager.navCommand(p.conversationId, p.tabId, cmd)
  })
}
