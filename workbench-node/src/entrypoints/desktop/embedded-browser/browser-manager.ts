import { isBlockedSite } from '../../../protocol/contracts/browser-sites.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { type BrowserWindow, session, WebContentsView, type WebContents } from 'electron'
import {
  checkEmbeddedBrowserKernelUrl,
  EMBEDDED_BROWSER_IDLE_DISCARD_MS,
  EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS,
  EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION,
  normalizeEmbeddedBrowserInputUrl,
  type EmbeddedBrowserConversationStateDto,
  type EmbeddedBrowserRpcRequest,
  type EmbeddedBrowserRpcResponse,
  type EmbeddedBrowserTabDto,
} from '../../../protocol/contracts/embedded-browser.js'
import {
  dispatchEmbeddedBrowserRpc,
  type BrowserRpcHostAdapter,
  type ConversationPoolView,
  type ManagedTabView,
} from './browser-rpc-handlers.js'
import { EmbeddedCdpEngine } from './cdp-engine.js'

interface ManagedTab extends ManagedTabView {
  view: WebContentsView | null
}

interface ControlledDownloadSlot {
  webContentsId: number
  downloadsDir: string
  maxBytes: number
  resolve: (result: { ok: true; fileName: string; filePath: string; bytes: number; url: string } | { ok: false; error: string }) => void
  timer: ReturnType<typeof setTimeout>
}

export interface BrowserViewportBounds {
  x: number
  y: number
  width: number
  height: number
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch))
}

function blockedPageDataUrl(title: string, detail: string): string {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f8fafc;color:#1e293b;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}.card{max-width:460px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;box-shadow:0 4px 16px rgba(15,23,42,.06)}h1{font-size:16px;margin:0 0 8px}p{font-size:13px;line-height:1.6;color:#475569;margin:0}</style></head><body><div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></div></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export class EmbeddedBrowserManager {
  readonly cdp = new EmbeddedCdpEngine()
  private readonly tabs = new Map<string, ManagedTab>()
  private readonly pools = new Map<string, ConversationPoolView>()
  private readonly configuredPartitions = new Set<string>()
  private readonly controlledDownloads = new Map<number, ControlledDownloadSlot>()
  private hostWindow: BrowserWindow | null = null
  private selfWorkbenchPort: number | null = null
  private visibleConversationId: string | null = null
  private paneVisible = false
  private occluded = false
  private fullscreen = false
  private bounds: BrowserViewportBounds = { x: 0, y: 0, width: 0, height: 0 }
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private onStateChanged?: (convId: string, state: EmbeddedBrowserConversationStateDto) => void
  private onAutoOpenRequested?: (convId: string, reason: 'prepare' | 'handoff' | 'focus', tabId?: string) => void
  private onEscapePressed?: () => void
  private onManualInputBlocked?: (convId: string, message: string) => void

  constructor(opts: {
    onStateChanged?: (convId: string, state: EmbeddedBrowserConversationStateDto) => void
    onAutoOpenRequested?: (convId: string, reason: 'prepare' | 'handoff' | 'focus', tabId?: string) => void
    onEscapePressed?: () => void
    onManualInputBlocked?: (convId: string, message: string) => void
  } = {}) {
    this.onStateChanged = opts.onStateChanged
    this.onAutoOpenRequested = opts.onAutoOpenRequested
    this.onEscapePressed = opts.onEscapePressed
    this.onManualInputBlocked = opts.onManualInputBlocked
    this.idleTimer = setInterval(() => this.sweepIdleBackgroundTabs(), 60_000)
    this.idleTimer.unref?.()
  }

  attachHostWindow(win: BrowserWindow | null, selfWorkbenchPort: number | null): void {
    if (this.hostWindow && this.hostWindow !== win && !this.hostWindow.isDestroyed()) {
      for (const tab of this.tabs.values()) {
        if (tab.view) {
          try { this.hostWindow.contentView.removeChildView(tab.view) } catch { /* ignore */ }
        }
      }
    }
    this.hostWindow = win
    this.selfWorkbenchPort = selfWorkbenchPort
    if (win && !win.isDestroyed()) {
      for (const tab of this.tabs.values()) {
        if (tab.view) {
          try {
            win.contentView.addChildView(tab.view)
            tab.view.setVisible(false)
          } catch { /* ignore */ }
        }
      }
      this.syncActiveViewVisibility()
    }
  }

  controlledJobs(): string[] {
    return [...this.pools.values()].flatMap(pool =>
      pool.boundJobId && (pool.controlState === 'bot_driving' || pool.controlState === 'human_handoff')
        ? [pool.boundJobId] : []).sort()
  }

  hasActiveControlledRounds(): boolean {
    for (const pool of this.pools.values()) {
      if (pool.controlState === 'bot_driving' || pool.controlState === 'human_handoff') return true
    }
    return false
  }

  resetForInstanceSwitch(nextSelfPort: number | null): void {
    for (const tab of this.tabs.values()) this.destroyTabView(tab)
    this.tabs.clear()
    this.pools.clear()
    this.controlledDownloads.clear()
    this.visibleConversationId = null
    this.paneVisible = false
    this.occluded = false
    this.fullscreen = false
    this.selfWorkbenchPort = nextSelfPort
  }

  dispose(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    this.resetForInstanceSwitch(null)
  }

  private getOrCreatePool(conversationId: string): ConversationPoolView {
    let pool = this.pools.get(conversationId)
    if (!pool) {
      pool = { conversationId, activeTabId: null, tabIds: [], controlState: 'idle' }
      this.pools.set(conversationId, pool)
    }
    return pool
  }

  private countGlobalActiveViews(): number {
    let count = 0
    for (const tab of this.tabs.values()) if (tab.state === 'active' && tab.view) count += 1
    return count
  }

  private toTabDto(tab: ManagedTab): EmbeddedBrowserTabDto {
    return {
      tabId: tab.tabId,
      conversationId: tab.conversationId,
      partitionKey: tab.partitionKey,
      persistenceKind: tab.persistenceKind,
      assistantId: tab.assistantId,
      assistantName: tab.assistantName,
      url: tab.url,
      title: tab.title || (tab.url === 'about:blank' ? '新标签页' : tab.url),
      favicon: tab.favicon,
      state: tab.state,
      protectedReason: tab.protectedReason,
      lastActiveAt: tab.lastActiveAt,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      loading: tab.loading,
      devToolsOpen: tab.devToolsOpen,
      previewExpired: tab.previewExpired,
      discardThumbnailDataUrl: tab.state === 'discarded' ? tab.discardThumbnailDataUrl : undefined,
      historicalEphemeral: tab.historicalEphemeral,
    }
  }

  getConversationState(conversationId: string): EmbeddedBrowserConversationStateDto {
    const pool = this.getOrCreatePool(conversationId)
    const convTabs = pool.tabIds.map(id => this.tabs.get(id)).filter((t): t is ManagedTab => Boolean(t))
    const globalActiveCount = this.countGlobalActiveViews()
    const allProtected = globalActiveCount >= EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS && !this.pickLruDiscardCandidate()
    const atConvCap = convTabs.length >= EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION
    const canOpenNewTab = !atConvCap && !allProtected
    const openTabDisabledReason = atConvCap
      ? `当前会话已达 ${EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION} 个标签上限，请先关闭旧标签。`
      : allProtected
        ? `全局 ${EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS} 个活视图均处于受保护态，请先等待任务完成或结束接管。`
        : undefined
    return {
      conversationId,
      activeTabId: pool.activeTabId,
      tabs: convTabs.map(t => this.toTabDto(t)),
      controlState: pool.controlState,
      controlBanner: pool.controlBanner ? { ...pool.controlBanner } : undefined,
      canOpenNewTab,
      openTabDisabledReason,
      maxTabsPerConversation: EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION,
      globalActiveCount,
      maxGlobalActive: EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS,
    }
  }

  private emitState(conversationId: string): void {
    this.onStateChanged?.(conversationId, this.getConversationState(conversationId))
  }

  private configureElectronPartition(electronPartition: string): Electron.Session {
    const ses = session.fromPartition(electronPartition)
    if (this.configuredPartitions.has(electronPartition)) return ses
    this.configuredPartitions.add(electronPartition)
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (details.url.startsWith('data:text/html;') || details.url === 'about:blank') {
        callback({ cancel: false })
        return
      }
      const check = checkEmbeddedBrowserKernelUrl(details.url, this.selfWorkbenchPort)
      // Include redirects and subframes. Human handoff stays independent of Bot permissions.
      const tab = details.webContentsId === undefined ? undefined : this.findTabByWebContentsId(details.webContentsId)
      const pool = tab && this.pools.get(tab.conversationId)
      if (tab && pool?.boundJobId && tab.botJobId === pool.boundJobId && pool.controlState !== 'human_handoff' &&
          tab.partitionKey === pool.boundPartitionKey && !this.isOriginAllowedByPool(pool, details.url)) {
        if (details.resourceType === 'mainFrame') tab.lastBlockedCrossOriginUrl = details.url
        callback({ cancel: true })
        return
      }
      callback({ cancel: !check.allowed })
    })
    ses.on('will-download', (_event, item, webContents) => {
      const slot = this.controlledDownloads.get(webContents.id)
      if (!slot) return
      const tab = this.findTabByWebContentsId(webContents.id)
      const prevReason = tab?.protectedReason
      if (tab && !tab.protectedReason) {
        tab.protectedReason = 'downloading'
        this.emitState(tab.conversationId)
      }
      const safeName = basename(item.getFilename() || `download-${Date.now()}`).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_')
      mkdirSync(slot.downloadsDir, { recursive: true, mode: 0o700 })
      const destPath = join(slot.downloadsDir, safeName)
      item.setSavePath(destPath)
      let abortedBySize = false
      item.on('updated', () => {
        if (item.getReceivedBytes() > slot.maxBytes) {
          abortedBySize = true
          item.cancel()
        }
      })
      item.once('done', (_doneEvent, state) => {
        clearTimeout(slot.timer)
        this.controlledDownloads.delete(webContents.id)
        if (tab && tab.protectedReason === 'downloading') {
          tab.protectedReason = prevReason
          this.emitState(tab.conversationId)
        }
        if (abortedBySize) {
          slot.resolve({ ok: false, error: `下载文件超出体积上限（${Math.round(slot.maxBytes / (1024 * 1024))} MB），已自动中止。` })
        } else if (state === 'completed') {
          slot.resolve({ ok: true, fileName: safeName, filePath: destPath, bytes: item.getReceivedBytes(), url: item.getURL() })
        } else {
          slot.resolve({ ok: false, error: `受控下载未完成（状态：${state}）。` })
        }
      })
    })
    return ses
  }

  private findTabByWebContentsId(wcId: number): ManagedTab | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.id === wcId) return tab
    }
    return undefined
  }

  private pickLruDiscardCandidate(excludeTabId?: string): ManagedTab | null {
    let oldest: ManagedTab | null = null
    for (const tab of this.tabs.values()) {
      if (tab.state !== 'active' || !tab.view || tab.tabId === excludeTabId || tab.protectedReason) continue
      if (this.paneVisible && tab.conversationId === this.visibleConversationId) {
        if (this.pools.get(tab.conversationId)?.activeTabId === tab.tabId) continue
      }
      if (!oldest || tab.lastActiveAt < oldest.lastActiveAt) oldest = tab
    }
    return oldest
  }

  private async discardTab(tab: ManagedTab): Promise<void> {
    if (tab.state !== 'active' || !tab.view || tab.protectedReason) return
    const pool = this.pools.get(tab.conversationId)
    if (pool?.controlState !== 'human_handoff' && !tab.view.webContents.isDestroyed()) {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined
        const img = await Promise.race([
          tab.view.webContents.capturePage(),
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1_000) }),
        ]).finally(() => { if (timer) clearTimeout(timer) })
        if (img && !img.isEmpty()) tab.discardThumbnailDataUrl = img.resize({ width: 480 }).toDataURL()
      } catch {
        tab.discardThumbnailDataUrl = undefined
      }
    } else {
      tab.discardThumbnailDataUrl = undefined
    }
    this.destroyTabView(tab)
    tab.state = 'discarded'
    tab.loading = false
    tab.devToolsOpen = false
    this.emitState(tab.conversationId)
  }

  private destroyTabView(tab: ManagedTab): void {
    const view = tab.view
    tab.view = null
    if (!view) return
    try { this.cdp.detachSilently(view.webContents) } catch { /* ignore */ }
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      try { this.hostWindow.contentView.removeChildView(view) } catch { /* ignore */ }
    }
    try { if (!view.webContents.isDestroyed()) view.webContents.close() } catch { /* ignore */ }
  }

  private async ensureActiveCapacity(excludeTabId?: string): Promise<boolean> {
    while (this.countGlobalActiveViews() >= EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS) {
      const candidate = this.pickLruDiscardCandidate(excludeTabId)
      if (!candidate) return false
      await this.discardTab(candidate)
    }
    return true
  }

  private sweepIdleBackgroundTabs(): void {
    const cutoff = Date.now() - EMBEDDED_BROWSER_IDLE_DISCARD_MS
    for (const tab of this.tabs.values()) {
      if (tab.state !== 'active' || !tab.view || tab.protectedReason) continue
      if (tab.conversationId === this.visibleConversationId && this.paneVisible) continue
      if (tab.lastActiveAt < cutoff) void this.discardTab(tab)
    }
  }

  private isOriginAllowedByPool(pool: ConversationPoolView, rawUrl: string): boolean {
    if (!rawUrl || rawUrl === 'about:blank') return true
    const check = checkEmbeddedBrowserKernelUrl(rawUrl, this.selfWorkbenchPort)
    if (!check.allowed || !pool.boundBlockedSites) return false
    return !isBlockedSite(new URL(check.normalizedUrl).hostname, pool.boundBlockedSites)
  }

  private mountViewForTab(tab: ManagedTab): WebContentsView {
    const ses = this.configureElectronPartition(tab.electronPartition)
    const view = new WebContentsView({
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
    })
    const wc = view.webContents
    const syncNavMeta = () => {
      if (wc.isDestroyed()) return
      const curUrl = wc.getURL()
      if (curUrl && !curUrl.startsWith('data:text/html;')) tab.url = curUrl
      tab.title = wc.getTitle() || tab.title
      tab.canGoBack = wc.navigationHistory.canGoBack()
      tab.canGoForward = wc.navigationHistory.canGoForward()
      this.emitState(tab.conversationId)
    }
    wc.on('did-start-loading', () => { tab.loading = true; this.emitState(tab.conversationId) })
    wc.on('did-stop-loading', () => { tab.loading = false; syncNavMeta() })
    wc.on('did-navigate', syncNavMeta)
    wc.on('did-navigate-in-page', syncNavMeta)
    wc.on('page-title-updated', (_e, title) => { tab.title = title; this.emitState(tab.conversationId) })
    wc.on('page-favicon-updated', (_e, favicons) => { if (favicons.length) { tab.favicon = favicons[0]; this.emitState(tab.conversationId) } })
    wc.on('devtools-opened', () => { tab.devToolsOpen = true; this.emitState(tab.conversationId) })
    wc.on('devtools-closed', () => {
      tab.devToolsOpen = false
      this.cdp.clearDevToolsConflict(wc)
      const pool = this.pools.get(tab.conversationId)
      if (pool?.controlBanner?.devToolsConflictMessage) pool.controlBanner.devToolsConflictMessage = undefined
      this.emitState(tab.conversationId)
    })
    wc.on('will-navigate', (event, targetUrl) => {
      if (targetUrl.startsWith('data:text/html;')) return
      const check = checkEmbeddedBrowserKernelUrl(targetUrl, this.selfWorkbenchPort)
      if (!check.allowed) {
        event.preventDefault()
        void wc.loadURL(blockedPageDataUrl('安全拦截', check.reason))
      }
    })
    wc.on('will-redirect', (event) => {
      if (!event.isMainFrame) return
      const check = checkEmbeddedBrowserKernelUrl(event.url, this.selfWorkbenchPort)
      if (!check.allowed) {
        event.preventDefault()
        void wc.loadURL(blockedPageDataUrl('安全拦截（重定向阻断）', check.reason))
      }
    })
    wc.setWindowOpenHandler(({ url }) => {
      const check = checkEmbeddedBrowserKernelUrl(url, this.selfWorkbenchPort)
      if (!check.allowed) return { action: 'deny' }
      const pool = this.pools.get(tab.conversationId)
      const fromBot = Boolean(pool?.boundJobId && tab.botJobId === pool.boundJobId && pool.controlState !== 'human_handoff')
      if (pool && fromBot) {
        if (!this.isOriginAllowedByPool(pool, check.normalizedUrl)) {
          tab.lastBlockedCrossOriginUrl = check.normalizedUrl
          return { action: 'deny' }
        }
        if (pool.tabIds.length >= EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION) {
          void wc.loadURL(check.normalizedUrl)
          return { action: 'deny' }
        }
      }
      if (pool?.controlState === 'human_handoff' && pool.tabIds.length >= EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION) {
        void wc.loadURL(check.normalizedUrl)
        return { action: 'deny' }
      }
      void this.openTab({
        conversationId: tab.conversationId,
        partitionKey: tab.partitionKey,
        persistenceKind: tab.persistenceKind,
        assistantId: tab.assistantId,
        assistantName: tab.assistantName,
        url: check.normalizedUrl,
        isBotPrepare: fromBot,
        activate: true,
      })
      return { action: 'deny' }
    })
    wc.on('before-input-event', (event, input) => {
      const pool = this.pools.get(tab.conversationId)
      if (pool?.controlState === 'bot_driving' && pool.controlBanner?.controlledTabId === tab.tabId && !this.cdp.isDispatchingCdpInput(wc)) {
        event.preventDefault()
        if (input.type === 'keyDown' || input.type === 'mouseDown') {
          this.onManualInputBlocked?.(tab.conversationId, 'Bot 正在操控此页，请先点击「暂停并接管」。')
        }
        return
      }
      if (this.fullscreen && input.type === 'keyDown' && input.key === 'Escape') {
        void wc.executeJavaScript(
          `(() => { const el = document.activeElement; const inInput = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable); const hasDialog = Boolean(document.querySelector('[role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden]), dialog[open]')); return !inInput && !hasDialog; })()`,
          true,
        ).then(shouldExit => { if (shouldExit) this.onEscapePressed?.() }).catch(() => undefined)
      }
    })

    tab.view = view
    tab.state = 'active'
    tab.discardThumbnailDataUrl = undefined
    tab.lastActiveAt = Date.now()
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.addChildView(view)
      view.setBounds({
        x: 0,
        y: 0,
        width: this.bounds.width > 100 ? Math.round(this.bounds.width) : 1280,
        height: this.bounds.height > 100 ? Math.round(this.bounds.height) : 800,
      })
      view.setVisible(false)
    }
    return view
  }

  private syncActiveViewVisibility(): void {
    const activeVisibleTabId =
      this.paneVisible && !this.occluded && this.visibleConversationId
        ? (this.pools.get(this.visibleConversationId)?.activeTabId ?? null)
        : null
    for (const tab of this.tabs.values()) {
      if (!tab.view) continue
      const show = Boolean(activeVisibleTabId && tab.tabId === activeVisibleTabId && this.bounds.width > 0 && this.bounds.height > 0)
      if (show) {
        tab.view.setBounds({
          x: Math.round(this.bounds.x),
          y: Math.round(this.bounds.y),
          width: Math.max(1, Math.round(this.bounds.width)),
          height: Math.max(1, Math.round(this.bounds.height)),
        })
      }
      tab.view.setVisible(show)
    }
  }

  setViewport(opts: { conversationId: string | null; visible: boolean; fullscreen?: boolean; bounds?: BrowserViewportBounds }): EmbeddedBrowserConversationStateDto | null {
    this.visibleConversationId = opts.conversationId
    this.paneVisible = opts.visible
    if (!opts.visible) this.occluded = false
    if (typeof opts.fullscreen === 'boolean') this.fullscreen = opts.fullscreen
    if (opts.bounds) this.bounds = opts.bounds
    if (opts.conversationId && opts.visible) {
      const pool = this.getOrCreatePool(opts.conversationId)
      const active = pool.activeTabId ? this.tabs.get(pool.activeTabId) : undefined
      if (active && active.state === 'discarded') void this.activateTab(opts.conversationId, active.tabId)
    }
    this.syncActiveViewVisibility()
    return opts.conversationId ? this.getConversationState(opts.conversationId) : null
  }

  async setOcclusion(occluded: boolean, conversationId: string | null): Promise<{ snapshotDataUrl: string | null; masked: boolean }> {
    this.occluded = occluded
    if (!occluded) {
      this.syncActiveViewVisibility()
      return { snapshotDataUrl: null, masked: false }
    }
    const pool = conversationId ? this.pools.get(conversationId) : undefined
    if (pool?.controlState === 'human_handoff') {
      this.syncActiveViewVisibility()
      return { snapshotDataUrl: null, masked: true }
    }
    let snapshotDataUrl: string | null = null
    const activeTab = pool?.activeTabId ? this.tabs.get(pool.activeTabId) : undefined
    if (activeTab?.view && !activeTab.view.webContents.isDestroyed()) {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined
        const img = await Promise.race([
          activeTab.view.webContents.capturePage(),
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1_000) }),
        ]).finally(() => { if (timer) clearTimeout(timer) })
        if (img && !img.isEmpty()) snapshotDataUrl = img.toDataURL()
      } catch { snapshotDataUrl = null }
    }
    this.syncActiveViewVisibility()
    return { snapshotDataUrl, masked: false }
  }

  async openTab(opts: {
    conversationId: string
    partitionKey: string
    persistenceKind: 'persistent' | 'ephemeral'
    assistantId?: string
    assistantName?: string
    url?: string
    activate?: boolean
    isBotPrepare?: boolean
  }): Promise<{ ok: true; tab: EmbeddedBrowserTabDto; state: EmbeddedBrowserConversationStateDto } | { ok: false; errorCode: string; error: string }> {
    const pool = this.getOrCreatePool(opts.conversationId)
    if (pool.tabIds.length >= EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION && opts.isBotPrepare && opts.persistenceKind === 'ephemeral') {
      const oldHist = pool.tabIds.map(id => this.tabs.get(id)).filter((t): t is ManagedTab => Boolean(t && t.historicalEphemeral && !t.protectedReason)).sort((a, b) => a.lastActiveAt - b.lastActiveAt)[0]
      if (oldHist) this.closeTabInternal(oldHist.tabId)
    }
    if (pool.tabIds.length >= EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION) {
      return { ok: false, errorCode: 'CONVERSATION_TAB_LIMIT', error: `当前会话已达 ${EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION} 个标签上限，请先关闭旧标签后重试。` }
    }
    if (!(await this.ensureActiveCapacity())) {
      return { ok: false, errorCode: 'EMBEDDED_BROWSER_CAPACITY_FULL', error: `全局 ${EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS} 个内置浏览器活视图均处于受保护态，无法新建标签页（绝不静默回退）。` }
    }
    const normalizedUrl = opts.url ? normalizeEmbeddedBrowserInputUrl(opts.url) : 'about:blank'
    const check = checkEmbeddedBrowserKernelUrl(normalizedUrl, this.selfWorkbenchPort)
    const tabId = `tab-${randomUUID().slice(0, 12)}`
    const electronPartition = opts.persistenceKind === 'persistent' ? `persist:yss-browser-${opts.partitionKey}` : `yss-browser-ephemeral-${opts.partitionKey}`
    const tab: ManagedTab = {
      tabId, conversationId: opts.conversationId, partitionKey: opts.partitionKey, electronPartition,
      botJobId: opts.isBotPrepare ? pool.boundJobId : undefined,
      persistenceKind: opts.persistenceKind, assistantId: opts.assistantId, assistantName: opts.assistantName,
      url: check.allowed ? check.normalizedUrl : 'about:blank',
      title: check.allowed && check.normalizedUrl !== 'about:blank' ? check.normalizedUrl : '新标签页',
      state: 'active', lastActiveAt: Date.now(), canGoBack: false, canGoForward: false, loading: false, devToolsOpen: false, view: null,
    }
    this.tabs.set(tabId, tab)
    pool.tabIds.push(tabId)
    if (opts.activate !== false || !pool.activeTabId) pool.activeTabId = tabId
    const view = this.mountViewForTab(tab)
    if (!check.allowed) void view.webContents.loadURL(blockedPageDataUrl('安全拦截', check.reason))
    else if (check.normalizedUrl !== 'about:blank') {
      const loadP = view.webContents.loadURL(check.normalizedUrl).catch(() => undefined)
      if (opts.isBotPrepare) {
        let t: ReturnType<typeof setTimeout> | undefined
        await Promise.race([loadP, new Promise<void>(r => { t = setTimeout(r, 12_000) })]).finally(() => { if (t) clearTimeout(t) })
      } else {
        void loadP
      }
    }
    this.syncActiveViewVisibility()
    this.emitState(opts.conversationId)
    return { ok: true, tab: this.toTabDto(tab), state: this.getConversationState(opts.conversationId) }
  }

  async activateTab(conversationId: string, tabId: string): Promise<{ ok: true; state: EmbeddedBrowserConversationStateDto } | { ok: false; errorCode: string; error: string }> {
    const pool = this.getOrCreatePool(conversationId)
    const tab = this.tabs.get(tabId)
    if (!tab || tab.conversationId !== conversationId) return { ok: false, errorCode: 'TAB_NOT_FOUND', error: '目标标签页不存在。' }
    if (tab.state === 'discarded' || !tab.view) {
      if (!(await this.ensureActiveCapacity(tab.tabId))) {
        return { ok: false, errorCode: 'EMBEDDED_BROWSER_CAPACITY_FULL', error: `全局 ${EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS} 个活视图均处于受保护态，暂时无法唤醒该休眠标签。` }
      }
      const view = this.mountViewForTab(tab)
      if (tab.previewExpired) void view.webContents.loadURL(blockedPageDataUrl('临时静态原型预览已结束', '该静态原型临时预览已随轮次结束关闭，请开启新轮重新预览。'))
      else if (tab.url && tab.url !== 'about:blank') {
        const check = checkEmbeddedBrowserKernelUrl(tab.url, this.selfWorkbenchPort)
        if (check.allowed) void view.webContents.loadURL(check.normalizedUrl).catch(() => undefined)
      }
    }
    tab.lastActiveAt = Date.now()
    pool.activeTabId = tabId
    this.syncActiveViewVisibility()
    this.emitState(conversationId)
    return { ok: true, state: this.getConversationState(conversationId) }
  }

  private closeTabInternal(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    this.destroyTabView(tab)
    this.tabs.delete(tabId)
    const pool = this.pools.get(tab.conversationId)
    if (pool) {
      pool.tabIds = pool.tabIds.filter(id => id !== tabId)
      if (pool.activeTabId === tabId) pool.activeTabId = pool.tabIds[pool.tabIds.length - 1] ?? null
    }
  }

  closeTab(conversationId: string, tabId: string): { ok: boolean; error?: string; state: EmbeddedBrowserConversationStateDto } {
    const pool = this.getOrCreatePool(conversationId)
    const tab = this.tabs.get(tabId)
    if (!tab || tab.conversationId !== conversationId) return { ok: false, error: '目标标签页不存在。', state: this.getConversationState(conversationId) }
    if (pool.controlState === 'bot_driving' && pool.controlBanner?.controlledTabId === tabId) {
      return { ok: false, error: 'Bot 正在操控此标签页，请先点击「暂停并接管」后再关闭。', state: this.getConversationState(conversationId) }
    }
    this.closeTabInternal(tabId)
    this.syncActiveViewVisibility()
    this.emitState(conversationId)
    return { ok: true, state: this.getConversationState(conversationId) }
  }

  async navigateUser(conversationId: string, tabId: string, rawUrl: string): Promise<{ ok: boolean; error?: string; state: EmbeddedBrowserConversationStateDto }> {
    const pool = this.getOrCreatePool(conversationId)
    const tab = this.tabs.get(tabId)
    if (!tab || tab.conversationId !== conversationId) return { ok: false, error: '目标标签页不存在。', state: this.getConversationState(conversationId) }
    if (pool.controlState === 'bot_driving' && pool.controlBanner?.controlledTabId === tabId) {
      return { ok: false, error: 'Bot 正在操控此页，请先点击「暂停并接管」。', state: this.getConversationState(conversationId) }
    }
    if (tab.state === 'discarded' || !tab.view) {
      const act = await this.activateTab(conversationId, tabId)
      if (!act.ok) return { ok: false, error: act.error, state: this.getConversationState(conversationId) }
    }
    const check = checkEmbeddedBrowserKernelUrl(normalizeEmbeddedBrowserInputUrl(rawUrl), this.selfWorkbenchPort)
    if (!check.allowed) {
      void tab.view?.webContents.loadURL(blockedPageDataUrl('安全拦截', check.reason))
      return { ok: false, error: check.reason, state: this.getConversationState(conversationId) }
    }
    tab.previewExpired = false
    tab.url = check.normalizedUrl
    tab.lastActiveAt = Date.now()
    void tab.view?.webContents.loadURL(check.normalizedUrl).catch(() => undefined)
    this.emitState(conversationId)
    return { ok: true, state: this.getConversationState(conversationId) }
  }

  navCommand(conversationId: string, tabId: string, cmd: 'back' | 'forward' | 'reload' | 'stop' | 'toggle_devtools'): EmbeddedBrowserConversationStateDto {
    const pool = this.getOrCreatePool(conversationId)
    const tab = this.tabs.get(tabId)
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return this.getConversationState(conversationId)
    const wc = tab.view.webContents
    if (cmd === 'toggle_devtools') {
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      else wc.openDevTools({ mode: 'detach' })
      return this.getConversationState(conversationId)
    }
    if (pool.controlState === 'bot_driving' && pool.controlBanner?.controlledTabId === tabId) return this.getConversationState(conversationId)
    if (cmd === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    else if (cmd === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    else if (cmd === 'stop') wc.stop()
    else if (cmd === 'reload') {
      if (tab.previewExpired) void wc.loadURL(blockedPageDataUrl('临时静态原型预览已结束', '该静态原型临时预览已随轮次结束关闭，请开启新轮重新预览。'))
      else wc.reload()
    }
    return this.getConversationState(conversationId)
  }

  async clearPartitionStorage(partitionKey: string, reloadConversationId?: string, nextPartitionKey?: string): Promise<boolean> {
    try {
      const ses = session.fromPartition(`persist:yss-browser-${partitionKey}`)
      await ses.clearStorageData()
      await ses.clearCache()
    } catch { return false }
    const affectedConvs = new Set<string>()
    if (reloadConversationId) affectedConvs.add(reloadConversationId)
    for (const tab of this.tabs.values()) {
      if (tab.partitionKey !== partitionKey) continue
      affectedConvs.add(tab.conversationId)
      if (nextPartitionKey && tab.persistenceKind === 'persistent') {
        const prevUrl = tab.view && !tab.view.webContents.isDestroyed() ? (tab.view.webContents.getURL() || tab.url) : tab.url
        tab.partitionKey = nextPartitionKey
        tab.electronPartition = `persist:yss-browser-${nextPartitionKey}`
        tab.discardThumbnailDataUrl = undefined
        if (tab.state === 'active' && tab.view) {
          this.destroyTabView(tab)
          const view = this.mountViewForTab(tab)
          if (prevUrl && prevUrl !== 'about:blank') {
            const check = checkEmbeddedBrowserKernelUrl(prevUrl, this.selfWorkbenchPort)
            if (check.allowed) void view.webContents.loadURL(check.normalizedUrl).catch(() => undefined)
          }
        }
      } else if (tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.reload()
      }
    }
    this.syncActiveViewVisibility()
    for (const cid of affectedConvs) this.emitState(cid)
    return true
  }

  private listFilteredTabsForBot(pool: ConversationPoolView, targetPartitionKey: string): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = []
    for (const tid of pool.tabIds) {
      const tab = this.tabs.get(tid)
      if (!tab || tab.historicalEphemeral || tab.partitionKey !== targetPartitionKey) continue
      if (!this.isOriginAllowedByPool(pool, tab.url)) continue
      out.push({ tab_id: tab.tabId, id: tab.tabId, title: tab.title, url: tab.url, active: pool.activeTabId === tab.tabId })
    }
    return out
  }

  private rpcAdapter(): BrowserRpcHostAdapter {
    return {
      cdp: this.cdp,
      getSelfWorkbenchPort: () => this.selfWorkbenchPort,
      countGlobalActiveViews: () => this.countGlobalActiveViews(),
      getOrCreatePool: convId => this.getOrCreatePool(convId),
      getTab: tabId => this.tabs.get(tabId),
      listAllTabs: () => [...this.tabs.values()],
      isOriginAllowedByPool: (pool, rawUrl) => this.isOriginAllowedByPool(pool, rawUrl),
      listFilteredTabsForBot: (pool, pk) => this.listFilteredTabsForBot(pool, pk),
      openTabForBot: async opts => {
        const res = await this.openTab({ ...opts, activate: true, isBotPrepare: true })
        return res.ok ? { ok: true, tabId: res.tab.tabId } : res
      },
      activateTab: async (convId, tabId) => {
        const res = await this.activateTab(convId, tabId)
        return res.ok ? { ok: true } : res
      },
      closeTabInternal: tabId => this.closeTabInternal(tabId),
      clearPartitionStorage: (pk, convId, nextPk) => this.clearPartitionStorage(pk, convId, nextPk),
      focusHostWindow: () => {
        if (this.hostWindow && !this.hostWindow.isDestroyed()) {
          if (this.hostWindow.isMinimized()) this.hostWindow.restore()
          this.hostWindow.show()
          this.hostWindow.focus()
        }
      },
      syncActiveViewVisibility: () => this.syncActiveViewVisibility(),
      emitState: convId => this.emitState(convId),
      notifyAutoOpen: (convId, reason, tabId) => this.onAutoOpenRequested?.(convId, reason, tabId),
      runControlledDownload: async ({ wc, ref, downloadsDir, maxBytes, timeoutMs }) => {
        if (!downloadsDir) return { ok: false, errorCode: 'INVALID_ARGS', error: '缺少 downloadsDir。' }
        const downloadPromise = new Promise<{ ok: true; fileName: string; filePath: string; bytes: number; url: string } | { ok: false; error: string }>(resolve => {
          const timer = setTimeout(() => {
            this.controlledDownloads.delete(wc.id)
            resolve({ ok: false, error: `等待受控下载超时（${Math.round(timeoutMs / 1000)} 秒）。` })
          }, timeoutMs)
          this.controlledDownloads.set(wc.id, { webContentsId: wc.id, downloadsDir, maxBytes, resolve, timer })
        })
        const clickRes = await this.cdp.performClick(wc, { ref })
        if (!clickRes.ok) {
          const slot = this.controlledDownloads.get(wc.id)
          if (slot) { clearTimeout(slot.timer); this.controlledDownloads.delete(wc.id) }
          return clickRes
        }
        const dl = await downloadPromise
        return dl.ok ? dl : { ok: false, errorCode: 'DOWNLOAD_FAILED', error: dl.error }
      },
    }
  }

  async handleRpc(req: EmbeddedBrowserRpcRequest): Promise<EmbeddedBrowserRpcResponse> {
    return await dispatchEmbeddedBrowserRpc(this.rpcAdapter(), req)
  }
}
