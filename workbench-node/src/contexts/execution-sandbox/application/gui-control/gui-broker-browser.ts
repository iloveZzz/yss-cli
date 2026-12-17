import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { inspectBitmapBuffer } from '../../../../kernel/image-processor.js'
import type { GuiEvidenceItemDto } from '../../../../protocol/contracts/gui-control.js'
import { EMBEDDED_BROWSER_CARRIER_LABELS } from '../../../../protocol/contracts/embedded-browser.js'
import { isTaskTabResponse, restrictedBrowserUrl } from './gui-browser-response.js'
import { recordPrepareEvidence } from './gui-broker-media.js'
import { checkUrlAgainstOriginPolicy } from '../../domain/gui-control-policy.js'
import { formatBrowserPersistenceInfo, isSensitiveBrowserRefMeta, sanitizeUrlForDisplay } from '../../domain/gui-handoff-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import {
  detectSpreadsheetFormat,
  detectWordFormat,
  MAX_SINGLE_DOWNLOAD_BYTES,
  redactGuiUnknown,
} from '../../../capability-tools/index.js'
import { isPathInsideDir } from './gui-broker-files.js'
import { formatCompactBrowserState } from './gui-tool-pack.js'
import type { GuiFilteredFramesResult, GuiRoundContext } from './gui-types.js'

function isSafeTabUrlForPolicy(ctx: GuiRoundContext, rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false
  const u = rawUrl.trim()
  if (u.startsWith('about:blank#yss-')) return true
  if (!u || u === 'about:blank' || /^chrome:\/\/newtab\/?$/i.test(u)) return true
  const check = checkUrlAgainstOriginPolicy(u, ctx.effectivePolicy.blockedSites, {
    selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
    ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
  })
  return check.decision === 'allow'
}

function filterSafeBrowserTabs(
  ctx: GuiRoundContext,
  rawTabs: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  if (ctx.attachedExistingChrome) {
    return rawTabs.filter(tab => ctx.activeBrowserTabId && String(tab.tab_id ?? tab.id) === ctx.activeBrowserTabId &&
      isSafeTabUrlForPolicy(ctx, tab.url))
  }
  return rawTabs.filter(tab => isSafeTabUrlForPolicy(ctx, tab.url))
}

function pickPreferredTab(
  tabs: Array<Record<string, unknown>>,
  preferredUrl?: string,
): Record<string, unknown> | undefined {
  if (tabs.length === 0) return undefined
  if (preferredUrl) {
    const cleanPref = preferredUrl.trim().replace(/\/+$/, '')
    const exact = tabs.find(t => typeof t.url === 'string' && t.url.trim().replace(/\/+$/, '') === cleanPref)
    if (exact) return exact
    try {
      const prefOrigin = new URL(preferredUrl).origin
      const sameOrigin = tabs.find(t => {
        if (typeof t.url !== 'string') return false
        try {
          return new URL(t.url).origin === prefOrigin
        } catch {
          return false
        }
      })
      if (sameOrigin) return sameOrigin
    } catch {
      // ignore
    }
  }
  const allowedHttp = tabs.find(t => typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
  if (allowedHttp) return allowedHttp
  return tabs.find(t => t.active === true) ?? tabs[0]
}

export function updateBrowserHandlesFromStructured(
  ctx: GuiRoundContext,
  structured: Record<string, unknown> | undefined,
  preferredUrl?: string,
): void {
  if (!structured) return
  if (ctx.attachedExistingChrome) {
    delete structured.native_title
    delete structured.active_tab_id
    delete structured.active_url
  }
  if (!ctx.attachedExistingChrome && typeof structured.target_id === 'string' && structured.target_id.trim()) {
    ctx.activeBrowserTargetId = structured.target_id.trim()
  }
  if (Array.isArray(structured.tabs)) {
    const rawTabs = structured.tabs.filter(
      (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
    )
    const safeTabs = filterSafeBrowserTabs(ctx, rawTabs)
    structured.tabs = safeTabs
    ctx.activeBrowserTabs = safeTabs
    if (safeTabs.length > 0) {
      const chosen = pickPreferredTab(safeTabs, preferredUrl)
      const nextTabId =
        typeof chosen?.tab_id === 'string'
          ? chosen.tab_id.trim()
          : typeof chosen?.id === 'string'
            ? chosen.id.trim()
            : undefined
      if (nextTabId) ctx.activeBrowserTabId = nextTabId
      if (typeof chosen?.url === 'string' && /^https?:\/\//i.test(chosen.url)) {
        ctx.currentBrowserUrl = chosen.url
      }
    }
  }
  if (!ctx.attachedExistingChrome) {
    if (typeof structured.active_tab_id === 'string' && structured.active_tab_id.trim()) {
      ctx.activeBrowserTabId = structured.active_tab_id.trim()
    } else if (typeof structured.tab_id === 'string' && structured.tab_id.trim()) {
      ctx.activeBrowserTabId = structured.tab_id.trim()
    }
  }
  const rawRefs = Array.isArray(structured.refs) ? structured.refs : Array.isArray(structured.elements) ? structured.elements : null
  if (rawRefs) {
    ctx.observedBrowserRefs.clear()
    for (const item of rawRefs) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const refId = typeof rec.ref === 'string' ? rec.ref.trim() : ''
      if (!refId) continue
      const states = rec.states && typeof rec.states === 'object' ? (rec.states as Record<string, unknown>) : undefined
      ctx.observedBrowserRefs.set(refId, {
        role: typeof rec.role === 'string' ? rec.role : undefined,
        name: typeof rec.name === 'string' ? rec.name : undefined,
        secure: rec.secure === true || rec.is_secure === true || states?.password === true || states?.protected === true,
      })
    }
  }
}

export async function bindPreparedBrowser(ctx: GuiRoundContext): Promise<boolean> {
  if (ctx.activeBrowserTargetId && ctx.activeBrowserTabId) return true
  if (ctx.attachedExistingChrome || ctx.activeBrowserPid === undefined) return false

  // A just-launched browser can briefly expose only zero-size helper windows.
  // Re-list within the driver-owned PID instead of retrying a stale first window.
  const pid = ctx.activeBrowserPid
  for (let attempt = 0; attempt < 6 && !ctx.revoked; attempt++) {
    const candidates = new Set<string | number>()
    if (attempt === 0 && ctx.activeBrowserWindowId !== undefined) candidates.add(ctx.activeBrowserWindowId)
    if (!candidates.size) {
      const result = await ctx.client.callTool(ctx.activeMode, 'list_windows',
        { pid, session: ctx.sessionTag }, { expectedGeneration: ctx.boundGeneration, timeoutMs: 8000 })
      const wins = result.ok && Array.isArray(result.structured?.windows)
        ? result.structured.windows as Record<string,unknown>[] : []
      for (const win of wins) {
        if (win.pid != null && Number(win.pid) !== pid) continue
        const bounds = win.bounds as Record<string, unknown> | undefined
        if (bounds && (bounds.width === 0 || bounds.height === 0)) continue
        if (typeof win.window_id === 'number' || typeof win.window_id === 'string') candidates.add(win.window_id)
        if (candidates.size >= 4) break
      }
    }
    for (const windowId of candidates) {
      if (ctx.revoked) return false
      const result = await ctx.client.callTool(ctx.activeMode, 'get_browser_state', {
        pid, window_id: /^\d+$/.test(String(windowId)) ? Number(windowId) : windowId, session: ctx.sessionTag,
      }, { expectedGeneration: ctx.boundGeneration, timeoutMs: 10000 })
      if (!result.ok || !result.structured || typeof result.structured.target_id !== 'string') continue
      ctx.activeBrowserTabId = undefined
      updateBrowserHandlesFromStructured(ctx, result.structured)
      if (!ctx.activeBrowserTargetId || !ctx.activeBrowserTabId) continue
      ctx.activeBrowserWindowId = windowId
      ctx.knownWindows.set(String(windowId), { appId:'cua.isolated.browser', name:'Isolated Browser', pid, isIsolatedBrowser:true })
      return true
    }
    if (attempt < 5) await new Promise(resolve => setTimeout(resolve, 300))
  }
  return Boolean(ctx.activeBrowserTargetId && ctx.activeBrowserTabId)
}

export async function handleBrowserPrepare(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  toolCallId?: string,
): Promise<CuaToolCallResult> {
  if (ctx.effectivePolicy.level === 'G1') {
    ctx.emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位不支持隔离浏览器。', args)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: '策略拒访：G1 档位不支持隔离浏览器。' }],
      rawText: '策略拒访：G1 档位不支持隔离浏览器。',
      errorCode: 'POLICY_DENIED',
    }
  }
  let previewUrl: string | undefined
  if (typeof args.prototype_file === 'string' && args.prototype_file.trim()) {
    if (!ctx.ephemeralPreview) {
      ctx.emitPolicyDenied(
        toolName,
        'BLOCKED_BROWSER_SITE',
        '当前会话未启用有效的绑定工程受控静态原型预览。',
        args,
      )
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: '策略拒访：当前会话未启用绑定工程静态原型预览或未绑定有效项目。' }],
        rawText: '策略拒访：未启用绑定工程静态原型预览。',
        errorCode: 'POLICY_DENIED',
      }
    }
    const resolvedUrl = ctx.ephemeralPreview.urlForFile(args.prototype_file.trim())
    if (!resolvedUrl) {
      ctx.emitPolicyDenied(
        toolName,
        'BLOCKED_BROWSER_SITE',
        '目标静态原型路径超出有效工作区目录范围、包含符号链接或为受保护文件。',
        args,
      )
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: '策略拒访：目标静态原型文件超出有效工作区或受保护目录范围。' }],
        rawText: '策略拒访：静态原型路径越界。',
        errorCode: 'POLICY_DENIED',
      }
    }
    previewUrl = resolvedUrl
  }
  if (previewUrl) {
    const check = checkUrlAgainstOriginPolicy(previewUrl, ctx.effectivePolicy.blockedSites, { selfWorkbenchPort: ctx.getSelfWorkbenchPort() })
    if (check.decision !== 'allow') {
      return { ok: false, isError: true, content: [{ type: 'text', text: check.reason }], rawText: check.reason, errorCode: check.redlineCode }
    }
  }
  let requestedUrl: string | undefined
  if (typeof args.url === 'string' && args.url.trim()) {
    const check = checkUrlAgainstOriginPolicy(args.url.trim(), ctx.effectivePolicy.blockedSites, {
      selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
      ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
    })
    if (check.decision !== 'allow') {
      ctx.emitPolicyDenied(toolName, check.redlineCode, check.reason, args)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访 [${check.redlineCode}]：${check.reason}` }],
        rawText: check.reason,
        errorCode: check.redlineCode,
      }
    }
    requestedUrl = args.url.trim()
  }
  ctx.browserOpened = true
  ctx.attachedExistingChrome = false
  ctx.activeBrowserPid = undefined
  ctx.activeBrowserWindowId = undefined
  ctx.activeBrowserTargetId = undefined
  ctx.activeBrowserTabId = undefined
  ctx.activeBrowserTabs = []
  ctx.currentBrowserUrl = undefined
  ctx.lastSafeBusinessUrl = undefined
  ctx.observedBrowserRefs.clear()

  const configuredMode = ctx.effectivePolicy.browserProfileMode
  const persistence = formatBrowserPersistenceInfo(configuredMode, ctx.effectivePolicy.browserProfileName)
  let connectionMode: 'attach_chrome' | 'isolated_new' | 'isolated_named' = configuredMode
  let driverPrep: CuaToolCallResult | undefined

  if (configuredMode === 'attach_chrome') {
    // Explicit opt-in Google Chrome attach mode (FR-05.2): NEVER silently fall back to stateless isolated Chromium!
    const chromeWinSearch = await ctx.client.callTool(
      ctx.activeMode,
      'list_windows',
      { app: 'Google Chrome', session: ctx.sessionTag },
      { expectedGeneration: ctx.boundGeneration, timeoutMs: 5000 },
    )
    const chromeWindows = Array.isArray(chromeWinSearch.structured?.windows)
      ? (chromeWinSearch.structured.windows as Array<Record<string, unknown>>)
      : []
    const validChromeWindows = chromeWindows.filter(
      w => typeof w.pid === 'number' && (typeof w.window_id === 'number' || typeof w.window_id === 'string'),
    )
    validChromeWindows.sort((a, b) => {
      const score = (w: Record<string, unknown>): number => {
        let s = 0
        if (w.on_current_space === true) s += 100
        if (w.is_on_screen === true) s += 20
        return s
      }
      return score(b) - score(a)
    })
    const runningChromeWin = validChromeWindows[0]
    if (!runningChromeWin) {
      ctx.browserOpened = false
      const msg =
        '当前会话显式选择了「附着本机运行中的 Chrome（attach_chrome）」，但本机未检测到正在运行的 Google Chrome 窗口（绝不静默回退至无状态临时浏览器）。请先启动本机 Chrome 后重试，或在运行设置中显式切换为「隔离持久化档案（isolated_named）」。'
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: msg }],
        rawText: msg,
        errorCode: 'CHROME_ATTACH_UNAVAILABLE',
      }
    }

    const chromePid = Number(runningChromeWin.pid)
    const chromeWid = Number(runningChromeWin.window_id)
    const attachRes = await ctx.client.callTool(
      ctx.activeMode,
      'browser_prepare',
      {
        pid: chromePid,
        window_id: chromeWid,
        strategy: { kind: 'existing_profile' },
        delivery_mode: 'foreground',
        session: ctx.sessionTag,
      },
      { expectedGeneration: ctx.boundGeneration, timeoutMs: 25_000 },
    )
    if (!attachRes.ok) {
      ctx.browserOpened = false
      const msg = '附着本机 Chrome 失败，请核对 Chrome 状态后重试，或在会话中选择内置隔离浏览器。'
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: msg }],
        rawText: msg,
        errorCode: 'CHROME_ATTACH_UNAVAILABLE',
      }
    }

    ctx.attachedExistingChrome = true
    ctx.activeBrowserPid = chromePid
    ctx.activeBrowserWindowId = chromeWid
    // A matching URL or the active tab is not proof of ownership. Only claim a tab
    // containing the nonce issued by this prepare call, never a user's existing tab.
    const marker = 'about:blank#yss-' + randomUUID()
    const opened = await ctx.client.openUrlInMacChromeNewTab(marker)
    if (opened.ok) {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 300))
        const probe = await ctx.client.callTool(ctx.activeMode, 'get_browser_state', {
          pid: chromePid, window_id: chromeWid, session: ctx.sessionTag,
        }, { expectedGeneration: ctx.boundGeneration, timeoutMs: 10_000 })
        const state = probe.structured
        if (!probe.ok || !state || typeof state.target_id !== 'string' || !Array.isArray(state.tabs)) continue
        const matches = state.tabs.filter(t => t && t.url === marker)
        if (matches.length !== 1) continue
        const id = matches[0].tab_id ?? matches[0].id
        if (typeof id !== 'string' || !id.trim()) continue
        ctx.activeBrowserTargetId = state.target_id
        ctx.activeBrowserTabId = id.trim()
        ctx.activeBrowserTabs = [{ tab_id: id.trim(), url: 'about:blank' }]
        break
      }
    }

    if (!ctx.activeBrowserTargetId || !ctx.activeBrowserTabId) {
      ctx.browserOpened = false
      ctx.attachedExistingChrome = false
      ctx.activeBrowserPid = undefined
      ctx.activeBrowserWindowId = undefined
      ctx.activeBrowserTargetId = undefined
      ctx.activeBrowserTabId = undefined
      ctx.activeBrowserTabs = []
      const msg =
        '未能确认本轮新开的 Chrome 标签页，已停止附着。请重试或选择内置隔离浏览器。'
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: msg }],
        rawText: msg,
        errorCode: 'CHROME_ATTACH_UNAVAILABLE',
      }
    }
    const destination = requestedUrl ?? previewUrl
    if (destination) {
      const nav = await ctx.client.callTool(ctx.activeMode, 'browser_navigate', {
        target_id: ctx.activeBrowserTargetId, tab_id: ctx.activeBrowserTabId, url: destination, session: ctx.sessionTag,
      }, { expectedGeneration: ctx.boundGeneration, timeoutMs: 25_000 })
      const post = handleBrowserPostResponse(ctx, toolName, 'browser_navigate', args, nav)
      if (post.blocked) return post.blocked
      if (!nav.ok) return browserDenied('无法在本轮新标签中打开网页。')
      ctx.currentBrowserUrl = typeof nav.structured?.url === 'string' ? nav.structured.url : destination
      ctx.activeBrowserTabs = [{ tab_id: ctx.activeBrowserTabId, url: ctx.currentBrowserUrl }]
    }
    // Never forward the driver's attachment payload (it can enumerate personal tabs).
    driverPrep = { ok: true, content: [], rawText: '' }
    connectionMode = 'attach_chrome'
  } else {
    const prepProfile =
      configuredMode === 'isolated_named' && ctx.acquiredDriverProfileName
        ? { mode: 'isolated_named', name: ctx.acquiredDriverProfileName }
        : { mode: 'isolated_new' }
    driverPrep = await ctx.client.callTool(
      ctx.activeMode,
      'browser_prepare',
      {
        allow_launch: true,
        profile: prepProfile,
        session: ctx.sessionTag,
      },
      { expectedGeneration: ctx.boundGeneration, timeoutMs: 30_000 },
    )
    const prepStruct = (driverPrep.structured ?? {}) as Record<string, unknown>
    const ownerObj = (prepStruct.endpoint_ownership && typeof prepStruct.endpoint_ownership === 'object'
      ? prepStruct.endpoint_ownership
      : {}) as Record<string, unknown>
    const browserPid = prepStruct.prepared_pid ?? prepStruct.pid ?? ownerObj.owner_pid
    if (driverPrep.ok && typeof browserPid === 'number' && browserPid > 1) {
      ctx.activeBrowserPid = browserPid
      if (typeof prepStruct.window_id === 'number' || typeof prepStruct.window_id === 'string')
        ctx.activeBrowserWindowId = prepStruct.window_id
    }
    if (!driverPrep.ok || !await bindPreparedBrowser(ctx) || ctx.revoked) {
      recordPrepareEvidence(ctx, 'external_isolated', '受管驱动未能绑定隔离浏览器页面', toolCallId, 'partial')
      const reason = driverPrep.ok ? '隔离浏览器已启动，但驱动未能绑定本轮页面。' : '受管驱动未能启动隔离浏览器。'
      return { ok:false, isError:true, errorCode:'PREPARE_FAILED', rawText:reason, content:[{type:'text',text:reason}] }
    }
    if (previewUrl) {
      const nav = await ctx.client.callTool(ctx.activeMode, 'browser_navigate', {
        target_id:ctx.activeBrowserTargetId, tab_id:ctx.activeBrowserTabId, url:previewUrl, session:ctx.sessionTag,
      }, { expectedGeneration:ctx.boundGeneration, timeoutMs:25000 })
      const post = handleBrowserPostResponse(ctx, toolName, 'browser_navigate', args, nav)
      if (post.blocked) return post.blocked
      if (!nav.ok) return browserDenied('受管驱动未能打开本轮静态原型。')
    }
  }

  const carrier = connectionMode === 'attach_chrome' ? 'attached_chrome' : 'external_isolated'
  ctx.executionCarrier = carrier
  ctx.activeRecord.executionCarrier = carrier
  recordPrepareEvidence(ctx, carrier, `准备${EMBEDDED_BROWSER_CARRIER_LABELS[carrier]}${requestedUrl ? ` · ${sanitizeUrlForDisplay(requestedUrl)}` : ''}`, toolCallId, driverPrep.ok ? 'confirmed' : 'partial')
  const payload = {
    session: ctx.sessionTag,
    connectionMode,
    executionCarrier: carrier,
    executionCarrierLabel: EMBEDDED_BROWSER_CARRIER_LABELS[carrier],
    modeLabel: persistence.modeLabel,
    persistenceMode: persistence.persistenceMode,
    persistenceLabel: persistence.persistenceLabel,
    profileMode: ctx.effectivePolicy.browserProfileMode,
    profileName: ctx.effectivePolicy.browserProfileName,
    profileKey: ctx.acquiredProfileKey,
    blockedSites: ctx.effectivePolicy.blockedSites,
    ephemeralPreviewOrigin: ctx.ephemeralPreview?.origin,
    previewUrl,
    driverPrepared: driverPrep.ok,
    target_id: ctx.activeBrowserTargetId,
    tab_id: ctx.activeBrowserTabId,
    tabs: ctx.activeBrowserTabs,
    ...(!driverPrep.ok ? { driverMessage: driverPrep.rawText } : {}),
  }
  const text = JSON.stringify(payload, null, 2)
  return {
    ok: true,
    content: [{ type: 'text', text }],
    structured: payload,
    rawText: text,
  }
}

function browserDenied(reason: string): CuaToolCallResult {
  return { ok: false, isError: true, content: [{ type: 'text', text: reason }], rawText: reason, errorCode: 'POLICY_DENIED' }
}

export async function prepareBrowserDriverArgs(
  ctx: GuiRoundContext,
  driverToolName: string,
  driverArgs: Record<string, unknown>,
): Promise<CuaToolCallResult | null> {
  const isBrowserTool = driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state'
  if (isBrowserTool && (driverArgs.pid !== undefined || driverArgs.window_id !== undefined ||
      (driverArgs.target_id !== undefined && driverArgs.target_id !== ctx.activeBrowserTargetId) ||
      (driverArgs.tab_id !== undefined && driverArgs.tab_id !== ctx.activeBrowserTabId &&
        !ctx.activeBrowserTabs.some(t => (t.tab_id ?? t.id) === driverArgs.tab_id)))) {
    return browserDenied('仅允许访问本轮浏览器已绑定的标签页。')
  }
  if (isBrowserTool && ctx.effectivePolicy.browserProfileMode === 'attach_chrome') {
    if (!ctx.attachedExistingChrome || !ctx.activeBrowserTargetId || !ctx.activeBrowserTabId ||
        (driverArgs.tab_id !== undefined && driverArgs.tab_id !== ctx.activeBrowserTabId)) {
      return browserDenied('仅允许操作本轮新开的 Chrome 标签页，请先准备浏览器。')
    }
    driverArgs.target_id = ctx.activeBrowserTargetId
    driverArgs.tab_id = ctx.activeBrowserTabId
  }
  if (driverToolName === 'get_browser_state') {
    if ('attach_screenshot' in driverArgs) {
      driverArgs.include_screenshot = Boolean(driverArgs.attach_screenshot)
      delete driverArgs.attach_screenshot
    }
    delete driverArgs.since
    if (!driverArgs.target_id || !driverArgs.tab_id) {
      await bindPreparedBrowser(ctx)
    }
    if (!driverArgs.target_id && ctx.activeBrowserTargetId) {
      driverArgs.target_id = ctx.activeBrowserTargetId
    }
    if (!driverArgs.tab_id && ctx.activeBrowserTabId) {
      driverArgs.tab_id = ctx.activeBrowserTabId
    }
    if (!driverArgs.target_id || !driverArgs.tab_id) {
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: '隔离浏览器尚未绑定目标页面，请先调用 cua_browser_prepare。' }],
        rawText: '隔离浏览器尚未绑定目标页面，请先调用 cua_browser_prepare。',
        errorCode: 'BROWSER_NOT_PREPARED',
      }
    }
    if (driverArgs.include_snapshot !== false && !driverArgs.snapshot_format) {
      driverArgs.snapshot_format = 'semantic_v2'
    }
  }

  if (driverToolName.startsWith('browser_') && driverToolName !== 'browser_prepare') {
    if (!driverArgs.target_id || !driverArgs.tab_id) {
      await bindPreparedBrowser(ctx)
    }
    if (!driverArgs.target_id && ctx.activeBrowserTargetId) {
      driverArgs.target_id = ctx.activeBrowserTargetId
    }
    if (!driverArgs.tab_id && ctx.activeBrowserTabId) {
      driverArgs.tab_id = ctx.activeBrowserTabId
    }
    if (!driverArgs.target_id || !driverArgs.tab_id) {
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: '隔离浏览器尚未准备就绪，请先调用 cua_browser_prepare 获取并绑定浏览器会话。' }],
        rawText: '隔离浏览器尚未准备就绪，请先调用 cua_browser_prepare。',
        errorCode: 'BROWSER_NOT_PREPARED',
      }
    }
  }

  if (driverToolName === 'browser_type') {
    const targetRef = typeof driverArgs.ref === 'string' ? driverArgs.ref.trim() : ''
    const refMeta = targetRef ? ctx.observedBrowserRefs.get(targetRef) : undefined
    if (isSensitiveBrowserRefMeta(refMeta)) {
      const reason = '硬红线拦截：目标输入框属于密码或敏感凭据字段，严禁自动填入凭据；请调用 cua_request_human_handoff({ category: "password_field", reason: "..." }) 交由本机操作者亲自输入。'
      ctx.emitPolicyDenied('cua_browser_type', 'SECURE_TEXT_FIELD_BLOCKED', reason, driverArgs)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访 [SECURE_TEXT_FIELD_BLOCKED]：${reason}` }],
        rawText: reason,
        errorCode: 'SECURE_TEXT_FIELD_BLOCKED',
      }
    }
    if ('clear' in driverArgs && !('replace' in driverArgs)) {
      driverArgs.replace = Boolean(driverArgs.clear)
    }
    delete driverArgs.clear
  }

  if (driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state') {
    ctx.browserOpened = true
  }

  if (driverToolName === 'browser_download') {
    driverArgs.destination_root = ctx.downloadsDir
    driverArgs.max_bytes = MAX_SINGLE_DOWNLOAD_BYTES
  }

  return null
}

export function handleBrowserPostResponse(
  ctx: GuiRoundContext,
  toolName: string,
  driverToolName: string,
  args: Record<string, unknown>,
  driverRes: CuaToolCallResult,
):
  | { blocked: CuaToolCallResult }
  | {
      blocked: null
      downloadSummary?: GuiEvidenceItemDto['downloads']
      downloadedGuidanceText?: string
    } {
  // Redirect / new tab / cross-origin iframe cutoff on browser responses (FR-04.2 / AC-06)
  if (driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state') {
    if (ctx.attachedExistingChrome) {
      if (!driverRes.ok || !driverRes.structured || !isTaskTabResponse(ctx, driverRes.structured)) {
        return { blocked: browserDenied('无法核实本轮 Chrome 标签页或操作失败，未返回其他标签内容。') }
      }
      // Text blocks can duplicate the unfiltered JSON containing all tabs.
      driverRes.content = driverRes.content.filter(block => block.type === 'image')
      driverRes.rawText = ''
    }
    const candidateUrl = driverRes.structured && restrictedBrowserUrl(ctx, driverRes.structured)
    if (candidateUrl) {
      ctx.currentBrowserUrl = candidateUrl
      const safeUrl = sanitizeUrlForDisplay(candidateUrl)
      ctx.emitPolicyDenied(
        toolName,
        'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
        `页面重定向、新标签页或跨域 iframe 指向受限网站（${safeUrl}），已即时截断页面树与截图回传。`,
        args,
      )
      return {
        blocked: {
          ok: false,
          isError: true,
          content: [
            {
              type: 'text',
              text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：目标页面已跳转或包含受限网站（${safeUrl}），已即时截断页面树与截图回传并禁止后续交互。若此次跳转属于需要本机操作者人工完成的外部 SSO / 登录认证，可调用 cua_request_human_handoff({ category: "sso_redirect", reason: "..." }) 挂起本轮并等待用户完成登录回到业务页。`,
            },
          ],
          rawText: `策略拒访：页面越界至 ${safeUrl}，已截断回传。`,
          errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
        },
      }
    }
    const pageUrl = (driverRes.structured?.page as Record<string, unknown> | undefined)?.url
    const activeUrl = driverRes.structured?.url ?? driverRes.structured?.active_url ?? pageUrl
    if (driverRes.ok && driverRes.structured) {
      if (Array.isArray(driverRes.structured.tabs)) {
        driverRes.content = driverRes.content.filter(block => block.type === 'image')
        driverRes.rawText = ''
      }
      updateBrowserHandlesFromStructured(ctx, driverRes.structured)
    }
    if (typeof activeUrl === 'string' && /^https?:/i.test(activeUrl)) {
      ctx.currentBrowserUrl = activeUrl
      ctx.lastSafeBusinessUrl = activeUrl
    }
  }

  // Download size & path enforcement after driver_download
  let downloadSummary: GuiEvidenceItemDto['downloads']
  let downloadedGuidanceText: string | undefined
  if (driverToolName === 'browser_download' && driverRes.ok) {
    const downloadId =
      typeof driverRes.structured?.download_id === 'string' && driverRes.structured.download_id.trim()
        ? basename(driverRes.structured.download_id.trim())
        : undefined
    const downloadedPath =
      typeof driverRes.structured?.path === 'string'
        ? driverRes.structured.path
        : typeof driverRes.structured?.file_path === 'string'
          ? driverRes.structured.file_path
          : downloadId
            ? join(ctx.downloadsDir, downloadId)
            : undefined
    if (downloadedPath && existsSync(downloadedPath)) {
      const st = lstatSync(downloadedPath)
      if (
        st.isSymbolicLink() ||
        !isPathInsideDir(downloadedPath, ctx.downloadsDir) ||
        st.size > MAX_SINGLE_DOWNLOAD_BYTES ||
        ctx.mediaStore.isOverQuota(0)
      ) {
        rmSync(downloadedPath, { force: true })
        ctx.emitPolicyDenied(
          toolName,
          'UPLOAD_PROTECTED_OR_INVALID_FILE',
          '隔离下载文件超过体积限额、为符号链接或落盘越界，已中止并清理残余文件。',
          args,
        )
        return {
          blocked: {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: '隔离下载超出单文件/本轮体积限额或路径校验失败，已中止并清理残余文件。' }],
            rawText: '隔离下载超限并已清理。',
            errorCode: 'DOWNLOAD_QUOTA_EXCEEDED',
          },
        }
      }
      let dlMediaId: string | undefined
      let dlMimeType: string | undefined
      try {
        const dlBuf = readFileSync(downloadedPath)
        const dlImg = inspectBitmapBuffer(dlBuf)
        dlMediaId = `cua_dl_${String(ctx.stepCounter + 1).padStart(3, '0')}`
        dlMimeType = dlImg.mimeType
      } catch {
        // Non-bitmap download
      }
      downloadSummary = [
        {
          fileName: basename(downloadedPath),
          bytes: st.size,
          origin: ctx.currentBrowserUrl,
          ...(dlMediaId ? { mediaId: dlMediaId } : {}),
        },
      ]
      const detectedFormat = detectSpreadsheetFormat(downloadedPath)
      if (detectedFormat) {
        downloadedGuidanceText = `【表格下载就绪（${detectedFormat}）】文件路径：${downloadedPath}\n可直接调用 cua_spreadsheet_inspect({ path: ${JSON.stringify(downloadedPath)} }) 读取表头，再调用 cua_spreadsheet_write({ output_name: "test.${detectedFormat}", template_path: ${JSON.stringify(downloadedPath)}, rows_csv: "..." }) 填入测试行并上传。`
      } else if (detectWordFormat(downloadedPath)) {
        downloadedGuidanceText = `【Word 文档下载就绪（docx）】文件路径：${downloadedPath}\n可直接调用 read_word_document({ path: ${JSON.stringify(downloadedPath)} }) 分析内容与占位符，或调用 write_word_document({ output_path: "result.docx", template_path: ${JSON.stringify(downloadedPath)}, replacements_json: "...", output_target: "staging" }) 生成填充后的 .docx 并通过 cua_browser_set_input_files 上传。`
      } else if (dlMediaId && dlMimeType) {
        downloadedGuidanceText = `【图片下载已落盘】${basename(downloadedPath)}（${st.size} bytes）；可在回复中使用 ![下载图片](yss-media://${dlMediaId}) 直接内联展示。`
      } else {
        downloadedGuidanceText = `【下载已落盘】文件路径：${downloadedPath}（${st.size} bytes）`
      }
    }
  }

  return { blocked: null, downloadSummary, downloadedGuidanceText }
}

export async function handleBrowserObserveAfter(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  filtered: GuiFilteredFramesResult,
): Promise<boolean> {
  // Optional single-turn `observe_after: true` on navigate / click / select:
  // fetches compact semantic_v2 snapshot immediately in the same tool call to cut LLM round-trips in half!
  if (!ctx.activeBrowserTargetId || !ctx.activeBrowserTabId) return false

  let observeAfterOriginBlocked = false
  await new Promise(resolve => setTimeout(resolve, 150))
  const obsRes = await ctx.client.callTool(
    ctx.activeMode,
    'get_browser_state',
    {
      target_id: ctx.activeBrowserTargetId,
      tab_id: ctx.activeBrowserTabId,
      snapshot_format: 'semantic_v2',
      session: ctx.sessionTag,
    },
    { expectedGeneration: ctx.boundGeneration, timeoutMs: 10_000 },
  )
  if (obsRes.ok && obsRes.structured) {
    if (!isTaskTabResponse(ctx, obsRes.structured)) return true
    const obsUrl = restrictedBrowserUrl(ctx, obsRes.structured)
    if (obsUrl) {
      const safeObsUrl = sanitizeUrlForDisplay(obsUrl)
      ctx.currentBrowserUrl = obsUrl
      observeAfterOriginBlocked = true
      ctx.emitPolicyDenied(
        toolName,
        'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
        `动作后页面跳转至受限网站（${safeObsUrl}），已截断观测回传。`,
        args,
      )
      filtered.content.push({
        type: 'text',
        text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：动作后页面跳转至受限网站（${safeObsUrl}），已截断页面快照。若此次跳转属于外部 SSO / 登录认证，可调用 cua_request_human_handoff 交由本机操作者完成登录。`,
      })
    } else {
      updateBrowserHandlesFromStructured(ctx, obsRes.structured)
      const url = obsRes.structured.url ?? (obsRes.structured.page as Record<string, unknown> | undefined)?.url
      if (typeof url === 'string' && /^https?:/i.test(url)) {
        ctx.currentBrowserUrl = url
        ctx.lastSafeBusinessUrl = url
      }
      const compactAfter = formatCompactBrowserState(
        redactGuiUnknown(obsRes.structured) as Record<string, unknown>,
        8_000,
      )
      if (compactAfter) {
        filtered.content.push({
          type: 'text',
          text: `【动作后页面状态】\n${compactAfter}`,
        })
      }
    }
  }
  return observeAfterOriginBlocked
}
