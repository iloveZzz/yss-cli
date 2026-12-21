import type { WebContents } from 'electron'
import {
  checkEmbeddedBrowserKernelUrl,
  type EmbeddedBrowserControlState,
  type EmbeddedBrowserRpcRequest,
  type EmbeddedBrowserRpcResponse,
} from '../../../protocol/contracts/embedded-browser.js'
import type { EmbeddedCdpEngine } from './cdp-engine.js'

export interface ManagedTabView {
  tabId: string
  conversationId: string
  partitionKey: string
  electronPartition: string
  persistenceKind: 'persistent' | 'ephemeral'
  assistantId?: string
  assistantName?: string
  url: string
  title: string
  favicon?: string
  state: 'active' | 'discarded'
  protectedReason?: 'bot_driving' | 'waiting_input' | 'human_handoff' | 'downloading'
  lastActiveAt: number
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  devToolsOpen: boolean
  previewOrigin?: string
  previewExpired?: boolean
  discardThumbnailDataUrl?: string
  historicalEphemeral?: boolean
  view: { webContents: WebContents } | null
  botJobId?: string
  lastBlockedCrossOriginUrl?: string
}

export interface ConversationPoolView {
  conversationId: string
  activeTabId: string | null
  tabIds: string[]
  controlState: EmbeddedBrowserControlState
  controlBanner?: {
    jobId: string
    state: EmbeddedBrowserControlState
    actionSummary?: string
    persistenceLabel?: string
    controlledTabId?: string
    handoffApprovalId?: string
    handoffReason?: string
    handoffExpiresAt?: string
    recheckNotice?: string
    devToolsConflictMessage?: string
    triggerSource?: 'model_request' | 'user_pause'
  }
  boundJobId?: string
  boundPartitionKey?: string
  boundBlockedSites?: string[]
  boundEphemeralPreviewOrigin?: string
}

export interface BrowserRpcHostAdapter {
  readonly cdp: EmbeddedCdpEngine
  getSelfWorkbenchPort(): number | null
  countGlobalActiveViews(): number
  getOrCreatePool(convId: string): ConversationPoolView
  getTab(tabId: string): ManagedTabView | undefined
  listAllTabs(): ManagedTabView[]
  isOriginAllowedByPool(pool: ConversationPoolView, rawUrl: string): boolean
  listFilteredTabsForBot(pool: ConversationPoolView, targetPartitionKey: string): Array<Record<string, unknown>>
  openTabForBot(opts: {
    conversationId: string
    partitionKey: string
    persistenceKind: 'persistent' | 'ephemeral'
    assistantId?: string
    assistantName?: string
    url?: string
  }): Promise<{ ok: true; tabId: string } | { ok: false; errorCode: string; error: string }>
  activateTab(conversationId: string, tabId: string): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }>
  closeTabInternal(tabId: string): void
  clearPartitionStorage(partitionKey: string, reloadConvId?: string, nextPartitionKey?: string): Promise<boolean>
  focusHostWindow(): void
  syncActiveViewVisibility(): void
  emitState(convId: string): void
  notifyAutoOpen(convId: string, reason: 'prepare' | 'handoff' | 'focus', tabId?: string): void
  runControlledDownload(opts: {
    wc: WebContents
    ref?: string
    downloadsDir: string
    maxBytes: number
    timeoutMs: number
  }): Promise<{ ok: true; fileName: string; filePath: string; bytes: number; url: string } | { ok: false; errorCode: string; error: string }>
}

export async function dispatchEmbeddedBrowserRpc(
  host: BrowserRpcHostAdapter,
  req: EmbeddedBrowserRpcRequest,
): Promise<EmbeddedBrowserRpcResponse> {
  const p = req.params ?? {}
  const convId = typeof p.conversationId === 'string' ? p.conversationId : ''

  if (req.method === 'ping') {
    return { ok: true, result: { pong: true, activeViews: host.countGlobalActiveViews(),
      ...(typeof p.previewPartition === 'string' ? {previewInUse: host.listAllTabs().some(tab =>
        tab.partitionKey===p.previewPartition && URL.canParse(tab.url) && new URL(tab.url).origin===p.previewOrigin)} : {}) } }
  }

  if (req.method === 'clear_partition') {
    const pk = typeof p.partitionKey === 'string' ? p.partitionKey : ''
    const nextPk = typeof p.nextPartitionKey === 'string' && p.nextPartitionKey.trim() ? p.nextPartitionKey.trim() : undefined
    if (!pk) return { ok: false, errorCode: 'INVALID_ARGS', error: '缺少 partitionKey。' }
    const cleared = await host.clearPartitionStorage(pk, convId || undefined, nextPk)
    return { ok: true, result: { cleared } }
  }

  if (req.method === 'cleanup_assistant') {
    const assistantId = typeof p.assistantId === 'string' ? p.assistantId : ''
    const partitionKeys = Array.isArray(p.partitionKeys) ? p.partitionKeys.filter((x): x is string => typeof x === 'string') : []
    for (const tab of host.listAllTabs()) {
      if (tab.assistantId === assistantId || partitionKeys.includes(tab.partitionKey)) {
        host.closeTabInternal(tab.tabId)
      }
    }
    for (const pk of partitionKeys) {
      await host.clearPartitionStorage(pk)
    }
    host.syncActiveViewVisibility()
    return { ok: true, result: { cleaned: true } }
  }

  if (!convId) {
    return { ok: false, errorCode: 'INVALID_ARGS', error: '缺少 conversationId。' }
  }
  const pool = host.getOrCreatePool(convId)

  if (req.method === 'prepare') {
    const jobId = typeof p.jobId === 'string' ? p.jobId : ''
    const partitionKey = typeof p.partitionKey === 'string' ? p.partitionKey : `ephem-${jobId}`
    const persistenceKind = p.persistenceKind === 'ephemeral' ? 'ephemeral' : 'persistent'
    const assistantId = typeof p.assistantId === 'string' ? p.assistantId : undefined
    const assistantName = typeof p.assistantName === 'string' ? p.assistantName : undefined
    if (!jobId || !Array.isArray(p.blockedSites) || !p.blockedSites.every(x => typeof x === 'string')) {
      return { ok: false, errorCode: 'INVALID_ARGS', error: '缺少有效的网站访问策略，请更新并重启工作台。' }
    }
    const blockedSites: string[] = p.blockedSites
    const ephemeralPreviewOrigin = typeof p.ephemeralPreviewOrigin === 'string' ? p.ephemeralPreviewOrigin : undefined
    const persistenceLabel = typeof p.persistenceLabel === 'string' ? p.persistenceLabel : ''
    const requestedUrl = typeof p.url === 'string' ? p.url : undefined

    if (requestedUrl && !host.isOriginAllowedByPool({ ...pool, boundBlockedSites: blockedSites }, requestedUrl)) {
      return { ok: false, errorCode: 'BLOCKED_BROWSER_SITE', error: '网站访问策略禁止助手打开此页面。' }
    }
    if (pool.boundJobId && pool.boundJobId !== jobId)
      return { ok: false, errorCode: 'BROWSER_BUSY', error: '该会话已有受控页面。' }
    pool.boundJobId = jobId
    pool.boundPartitionKey = partitionKey
    pool.boundBlockedSites = blockedSites
    pool.boundEphemeralPreviewOrigin = ephemeralPreviewOrigin

    if (persistenceKind === 'ephemeral') {
      for (const tid of pool.tabIds) {
        const t = host.getTab(tid)
        if (t && t.persistenceKind === 'ephemeral' && t.partitionKey !== partitionKey) {
          t.historicalEphemeral = true
        }
      }
    }

    let chosen: ManagedTabView | undefined
    if (p.reusePreview === true && requestedUrl && persistenceKind === 'ephemeral') {
      chosen = pool.tabIds.map(id=>host.getTab(id)).find(t=>t && !t.historicalEphemeral &&
        t.partitionKey===partitionKey && t.url===requestedUrl && t.assistantId===assistantId && !t.previewExpired)
    }
    if (persistenceKind === 'persistent') {
      const candidates = pool.tabIds
        .map(id => host.getTab(id))
        .filter((t): t is ManagedTabView => Boolean(t && !t.historicalEphemeral && t.partitionKey === partitionKey && host.isOriginAllowedByPool(pool, t.url)))
      chosen =
        candidates.find(t => t.tabId === pool.activeTabId) ??
        (requestedUrl ? candidates.find(t => t.url === requestedUrl) : undefined) ??
        candidates[0]
    }

    if (!chosen) {
      const opened = await host.openTabForBot({
        conversationId: convId,
        partitionKey,
        persistenceKind,
        assistantId,
        assistantName,
        url: 'about:blank',
      })
      if (!opened.ok) return { ok: false, errorCode: opened.errorCode, error: opened.error }
      chosen = host.getTab(opened.tabId)
    } else {
      chosen.botJobId = jobId
    }
    if (chosen && (chosen.state === 'discarded' || !chosen.view)) {
      const act = await host.activateTab(convId, chosen.tabId)
      if (!act.ok) return { ok: false, errorCode: act.errorCode, error: act.error }
    }

    if (!chosen || !chosen.view) {
      return { ok: false, errorCode: 'PREPARE_FAILED', error: '无法初始化内置浏览器标签页。' }
    }
    chosen.botJobId = jobId
    chosen.lastBlockedCrossOriginUrl = undefined
    if (requestedUrl && requestedUrl !== 'about:blank') {
      const currentTabUrl = chosen.view.webContents.getURL() || chosen.url
      if (currentTabUrl !== requestedUrl || p.reloadPreview === true) {
        const check = checkEmbeddedBrowserKernelUrl(requestedUrl, host.getSelfWorkbenchPort())
        if (!check.allowed) return { ok: false, errorCode: check.code, error: check.reason }
        let t: ReturnType<typeof setTimeout> | undefined
        const loaded = await Promise.race([
          chosen.view.webContents.loadURL(check.normalizedUrl).then(() => true, () => false),
          new Promise<boolean>(r => { t = setTimeout(() => r(false), 12_000) }),
        ]).finally(() => { if (t) clearTimeout(t) })
        if (!loaded && !chosen.lastBlockedCrossOriginUrl)
          return { ok: false, errorCode: 'PREPARE_FAILED', error: '未能确认目标页面加载完成。' }
      }
    }
    if (chosen.lastBlockedCrossOriginUrl || !host.isOriginAllowedByPool(pool, chosen.view.webContents.getURL())) {
      chosen.botJobId = undefined
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: '页面跳转到了受限网站，已阻止访问。' }
    }
    chosen.protectedReason = 'bot_driving'
    if (ephemeralPreviewOrigin && requestedUrl?.startsWith(ephemeralPreviewOrigin)) {
      chosen.previewOrigin = ephemeralPreviewOrigin
      chosen.previewExpired = false
    }
    pool.activeTabId = chosen.tabId
    pool.controlState = 'bot_driving'
    pool.controlBanner = {
      jobId,
      state: 'bot_driving',
      actionSummary: '已准备内置受控浏览器',
      persistenceLabel,
      controlledTabId: chosen.tabId,
    }
    host.syncActiveViewVisibility()
    host.emitState(convId)
    host.notifyAutoOpen(convId, 'prepare', chosen.tabId)

    return {
      ok: true,
      result: {
        target_id: `eb-${convId}`,
        tab_id: chosen.tabId,
        active_tab_id: chosen.tabId,
        partitionKey,
        tabs: host.listFilteredTabsForBot(pool, partitionKey),
      },
    }
  }

  if (req.method === 'focus_tab') {
    const tabId = typeof p.tabId === 'string' ? p.tabId : pool.controlBanner?.controlledTabId ?? pool.activeTabId ?? undefined
    host.focusHostWindow()
    if (tabId) await host.activateTab(convId, tabId)
    host.notifyAutoOpen(convId, 'focus', tabId)
    return { ok: true, result: { message: '已切换至工作台内置浏览器视图。' } }
  }

  if (req.method === 'set_control_state') {
    const nextState = (p.state as EmbeddedBrowserControlState) ?? 'idle'
    pool.controlState = nextState
    const controlledTabId = typeof p.tabId === 'string' ? p.tabId : pool.controlBanner?.controlledTabId
    const tab = controlledTabId ? host.getTab(controlledTabId) : undefined
    if (nextState === 'human_handoff') {
      if (tab) {
        tab.protectedReason = 'human_handoff'
        if (tab.view) host.cdp.detachSilently(tab.view.webContents)
      }
      pool.controlBanner = {
        ...(pool.controlBanner ?? { jobId: String(p.jobId ?? pool.boundJobId ?? ''), state: 'human_handoff' }),
        state: 'human_handoff',
        controlledTabId,
        handoffApprovalId: typeof p.handoffApprovalId === 'string' ? p.handoffApprovalId : pool.controlBanner?.handoffApprovalId,
        handoffReason: typeof p.handoffReason === 'string' ? p.handoffReason : pool.controlBanner?.handoffReason,
        handoffExpiresAt: typeof p.handoffExpiresAt === 'string' ? p.handoffExpiresAt : pool.controlBanner?.handoffExpiresAt,
        recheckNotice: typeof p.recheckNotice === 'string' ? p.recheckNotice : undefined,
        devToolsConflictMessage: typeof p.devToolsConflictMessage === 'string' ? p.devToolsConflictMessage : undefined,
        triggerSource: p.triggerSource === 'user_pause' ? 'user_pause' : 'model_request',
      }
      host.notifyAutoOpen(convId, 'handoff', controlledTabId)
    } else if (nextState === 'bot_driving') {
      if (tab) {
        tab.botJobId = pool.boundJobId
        tab.protectedReason = p.waitingInput ? 'waiting_input' : 'bot_driving'
      }
      if (pool.controlBanner) {
        pool.controlBanner.state = 'bot_driving'
        if (typeof p.actionSummary === 'string') pool.controlBanner.actionSummary = p.actionSummary
        pool.controlBanner.recheckNotice = undefined
        pool.controlBanner.devToolsConflictMessage = undefined
      }
    } else {
      if (tab) tab.protectedReason = undefined
      pool.controlBanner = undefined
    }
    host.emitState(convId)
    return { ok: true, result: { state: nextState } }
  }

  if (req.method === 'release_round') {
    if (pool.boundJobId !== p.jobId) return { ok: true, result: { keptAlive: true } }
    const closedPreviewOrigin = typeof p.closedPreviewOrigin === 'string' ? p.closedPreviewOrigin : pool.boundEphemeralPreviewOrigin
    for (const tid of pool.tabIds) {
      const tab = host.getTab(tid)
      if (!tab) continue
      tab.botJobId = undefined
      if (tab.protectedReason && tab.protectedReason !== 'downloading') tab.protectedReason = undefined
      if (tab.view) host.cdp.detachSilently(tab.view.webContents)
      if (closedPreviewOrigin && tab.url.startsWith(closedPreviewOrigin)) tab.previewExpired = true
    }
    pool.controlState = 'idle'
    pool.controlBanner = undefined
    pool.boundJobId = undefined
    host.emitState(convId)
    return { ok: true, result: { keptAlive: true } }
  }

  if (req.method === 'probe_handoff') {
    const targetPartitionKey = typeof p.partitionKey === 'string' ? p.partitionKey : (pool.boundPartitionKey ?? '')
    const samePartitionTabs = pool.tabIds
      .map(id => host.getTab(id))
      .filter((t): t is ManagedTabView => Boolean(t && !t.historicalEphemeral && t.partitionKey === targetPartitionKey))
    if (samePartitionTabs.length === 0) {
      return { ok: false, errorCode: 'TAB_CLOSED', error: '受控内置浏览器标签页已关闭或失效。' }
    }
    const liveTabs = samePartitionTabs.filter(t => Boolean(t.view && !t.view.webContents.isDestroyed()))
    const activeTab = liveTabs.find(t => t.tabId === pool.activeTabId) ?? liveTabs[0] ?? samePartitionTabs[0]
    const activeUrl = activeTab.view && !activeTab.view.webContents.isDestroyed() ? (activeTab.view.webContents.getURL() || activeTab.url) : activeTab.url
    let chosenTab: ManagedTabView | undefined
    if (host.isOriginAllowedByPool(pool, activeUrl) && activeUrl !== 'about:blank') {
      chosenTab = activeTab
    }
    if (!chosenTab) {
      return { ok: true, result: { returnedWhitelisted: false, activeUrl } }
    }
    if (!chosenTab.view || chosenTab.view.webContents.isDestroyed()) {
      const act = await host.activateTab(convId, chosenTab.tabId)
      if (!act.ok || !chosenTab.view) return { ok: false, errorCode: 'TAB_CLOSED', error: '受控内置浏览器标签页已关闭或失效。' }
    }
    const cdpProbe = await host.cdp.ensureAttached(chosenTab.view.webContents, { inHandoff: false })
    if (!cdpProbe.ok) {
      return {
        ok: true,
        result: {
          returnedWhitelisted: true,
          cdpAttachOk: false,
          errorCode: cdpProbe.errorCode,
          error: cdpProbe.error,
          tabId: chosenTab.tabId,
          activeUrl: chosenTab.view.webContents.getURL(),
        },
      }
    }
    pool.activeTabId = chosenTab.tabId
    return {
      ok: true,
      result: {
        returnedWhitelisted: true,
        cdpAttachOk: true,
        tabId: chosenTab.tabId,
        activeUrl: chosenTab.view.webContents.getURL(),
        tabs: host.listFilteredTabsForBot(pool, targetPartitionKey),
      },
    }
  }

  // Per-tab controlled operations
  const targetPartitionKey = typeof p.partitionKey === 'string' ? p.partitionKey : (pool.boundPartitionKey ?? '')
  const tabId = typeof p.tabId === 'string' ? p.tabId : (pool.controlBanner?.controlledTabId ?? pool.activeTabId ?? '')
  const tab = host.getTab(tabId)
  if (!tab || tab.conversationId !== convId || tab.historicalEphemeral || tab.partitionKey !== targetPartitionKey) {
    return { ok: false, errorCode: 'TAB_ISOLATED_OR_MISSING', error: '目标内置浏览器标签不存在或不属于本轮授权分区。' }
  }
  if (pool.controlState === 'human_handoff') {
    return { ok: false, errorCode: 'HANDOFF_BLIND_MODE', error: '人工接管挂起期间禁止执行任何浏览器读取或操作。' }
  }
  tab.botJobId = pool.boundJobId
  if (tab.state === 'discarded' || !tab.view) {
    const act = await host.activateTab(convId, tab.tabId)
    if (!act.ok) return { ok: false, errorCode: act.errorCode, error: act.error }
  }
  const wc = tab.view!.webContents
  tab.lastActiveAt = Date.now()
  tab.lastBlockedCrossOriginUrl = undefined
  if (pool.controlBanner && typeof p.actionSummary === 'string') {
    pool.controlBanner.actionSummary = p.actionSummary
    host.emitState(convId)
  }

  if (p.expectedPage && wc.getURL() !== p.expectedPage) return {ok:false,errorCode:'STALE_PREVIEW',error:'页面已切换，停止后续动作。'}
  const targetId = `eb-${convId}`
  if (req.method === 'navigate') {
    const url = typeof p.url === 'string' ? p.url : ''
    const check = checkEmbeddedBrowserKernelUrl(url, host.getSelfWorkbenchPort())
    if (!check.allowed) return { ok: false, errorCode: check.code, error: check.reason }
    if (!host.isOriginAllowedByPool(pool, check.normalizedUrl)) {
      return { ok: false, errorCode: 'BLOCKED_BROWSER_SITE', error: '网站访问策略禁止助手打开此页面。' }
    }
    try {
      await wc.loadURL(check.normalizedUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!tab.lastBlockedCrossOriginUrl && !/ERR_ABORTED/i.test(msg)) return { ok: false, errorCode: 'NAVIGATE_FAILED', error: msg }
    }
    if (tab.lastBlockedCrossOriginUrl || !host.isOriginAllowedByPool(pool, wc.getURL())) {
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: '页面跳转到了受限网站，已阻止访问。' }
    }
    return {
      ok: true,
      result: {
        status: 'ok',
        target_id: targetId,
        tab_id: tab.tabId,
        url: wc.getURL() || check.normalizedUrl,
        refs_invalidated: true,
        tabs: host.listFilteredTabsForBot(pool, targetPartitionKey),
      },
    }
  }

  if (req.method === 'capture_screenshot') {
    const currentUrl = wc.getURL() || tab.url
    if (!host.isOriginAllowedByPool(pool, currentUrl)) {
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: '当前页面已跳转至受限网站，禁止截屏。' }
    }
    const shot = await host.cdp.captureViewportScreenshot(wc, p.lightweight === true)
    if (wc.getURL() !== currentUrl || tab.lastBlockedCrossOriginUrl) return {ok:false,errorCode:'PAGE_CHANGED',error:'页面已变化，放弃旧截图。'}
    if (!shot.ok) return { ok: false, errorCode: shot.errorCode, error: shot.error }
    return { ok: true, result: { url: currentUrl, dataBase64: shot.dataBase64, mimeType: shot.mimeType } }
  }

  if (req.method === 'get_browser_state') {
    const currentUrl = wc.getURL() || tab.url
    if (!host.isOriginAllowedByPool(pool, currentUrl)) {
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: `当前页面已跳转至受限网站（${currentUrl}）。`, result: { url: currentUrl } }
    }
    const snap = await host.cdp.captureSemanticSnapshot(wc, {
      targetId,
      tabId: tab.tabId,
      tabs: host.listFilteredTabsForBot(pool, targetPartitionKey),
      query: typeof p.query === 'string' ? p.query : undefined,
      scopeRef: typeof p.scope_ref === 'string' ? p.scope_ref : undefined,
      includeScreenshot: p.include_screenshot === true,
      includeSnapshot: p.include_snapshot !== false,
    })
    if (wc.getURL() !== currentUrl || tab.lastBlockedCrossOriginUrl) return {ok:false,errorCode:'PAGE_CHANGED',error:'页面已变化，请重新观测。'}
    if (!snap.ok) return { ok: false, errorCode: snap.errorCode, error: snap.error }
    return { ok: true, result: { structured: snap.structured, ...(snap.screenshotBase64 ? { screenshotBase64: snap.screenshotBase64 } : {}) } }
  }

  if (req.method === 'click' || req.method === 'type' || req.method === 'select' || req.method === 'pointer' || req.method === 'dialog' || req.method === 'set_input_files' || req.method === 'download') {
    const curUrl = wc.getURL() || tab.url
    if (!host.isOriginAllowedByPool(pool, curUrl)) {
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: `当前页面（${curUrl}）被本轮网站访问策略拦截，拒绝执行交互。`, result: { url: curUrl } }
    }
  }

  if (req.method === 'click') {
    const res = await host.cdp.performClick(wc, {
      ref: typeof p.ref === 'string' ? p.ref : undefined,
      x: typeof p.x === 'number' ? p.x : undefined,
      y: typeof p.y === 'number' ? p.y : undefined,
    })
    if (!res.ok) return { ok: false, errorCode: res.errorCode, error: res.error }
    await new Promise(r => setTimeout(r, 150))
    if (tab.lastBlockedCrossOriginUrl) {
      const blockedUrl = tab.lastBlockedCrossOriginUrl
      tab.lastBlockedCrossOriginUrl = undefined
      return { ok: false, errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', error: `点击触发了受限网站弹窗（${blockedUrl}）。`, result: { url: blockedUrl } }
    }
    return { ok: true, result: { status: 'ok', x: res.x, y: res.y, url: wc.getURL(), target_id: targetId, tab_id: tab.tabId } }
  }

  if (req.method === 'type') {
    const res = await host.cdp.performType(wc, {
      ref: typeof p.ref === 'string' ? p.ref : '',
      text: typeof p.text === 'string' ? p.text : '',
      replace: p.replace === true,
      clear: p.clear === true,
    })
    return res.ok ? { ok: true, result: { status: 'ok', url: wc.getURL(), target_id: targetId, tab_id: tab.tabId } } : { ok: false, errorCode: res.errorCode, error: res.error }
  }

  if (req.method === 'select') {
    const res = await host.cdp.performSelect(wc, {
      ref: typeof p.ref === 'string' ? p.ref : '',
      value: typeof p.value === 'string' ? p.value : undefined,
      label: typeof p.label === 'string' ? p.label : undefined,
    })
    return res.ok ? { ok: true, result: { status: 'ok', value: res.selectedValue, label: res.selectedLabel, url: wc.getURL(), target_id: targetId, tab_id: tab.tabId } } : { ok: false, errorCode: res.errorCode, error: res.error }
  }

  if (req.method === 'pointer') {
    const res = await host.cdp.performPointer(wc, {
      action: p.action as 'hover' | 'right_click' | 'double_click' | 'scroll' | 'drag',
      ref: typeof p.ref === 'string' ? p.ref : undefined,
      x: typeof p.x === 'number' ? p.x : undefined,
      y: typeof p.y === 'number' ? p.y : undefined,
      delta_x: typeof p.delta_x === 'number' ? p.delta_x : undefined,
      delta_y: typeof p.delta_y === 'number' ? p.delta_y : undefined,
      destination_ref: typeof p.destination_ref === 'string' ? p.destination_ref : undefined,
      to_x: typeof p.to_x === 'number' ? p.to_x : undefined,
      to_y: typeof p.to_y === 'number' ? p.to_y : undefined,
    })
    return res.ok ? { ok: true, result: { status: 'ok', url: wc.getURL(), target_id: targetId, tab_id: tab.tabId } } : { ok: false, errorCode: res.errorCode, error: res.error }
  }

  if (req.method === 'dialog') {
    const res = await host.cdp.handleDialog(wc, {
      action: p.action as 'inspect' | 'accept' | 'dismiss',
      dialog_id: typeof p.dialog_id === 'string' ? p.dialog_id : undefined,
      prompt_text: typeof p.prompt_text === 'string' ? p.prompt_text : undefined,
    })
    return res.ok ? { ok: true, result: { status: 'ok', dialog: res.dialog, handled: res.handled, target_id: targetId, tab_id: tab.tabId } } : { ok: false, errorCode: res.errorCode, error: res.error }
  }

  if (req.method === 'set_input_files') {
    const files = Array.isArray(p.files) ? p.files.filter((x): x is string => typeof x === 'string') : []
    const res = await host.cdp.performSetInputFiles(wc, { ref: typeof p.ref === 'string' ? p.ref : '', files })
    return res.ok ? { ok: true, result: { status: 'ok', count: res.count, target_id: targetId, tab_id: tab.tabId } } : { ok: false, errorCode: res.errorCode, error: res.error }
  }

  if (req.method === 'download') {
    const dl = await host.runControlledDownload({
      wc,
      ref: typeof p.ref === 'string' ? p.ref : undefined,
      downloadsDir: typeof p.downloadsDir === 'string' ? p.downloadsDir : '',
      maxBytes: typeof p.maxBytes === 'number' ? p.maxBytes : 50 * 1024 * 1024,
      timeoutMs: (() => {
        const raw = typeof p.timeoutMs === 'number' ? p.timeoutMs : (typeof p.timeout_ms === 'number' ? p.timeout_ms : 30_000)
        return Math.min(Math.max(raw, 2000), 120_000)
      })(),
    })
    return dl.ok ? { ok: true, result: { status: 'ok', path: dl.filePath, fileName: dl.fileName, bytes: dl.bytes, url: dl.url } } : { ok: false, errorCode: dl.errorCode, error: dl.error }
  }

  return { ok: false, errorCode: 'UNKNOWN_METHOD', error: `不支持的内置浏览器方法：${String(req.method)}` }
}
