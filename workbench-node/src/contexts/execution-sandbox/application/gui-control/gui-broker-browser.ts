import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { inspectBitmapBuffer } from '../../../../kernel/image-processor.js'
import type { GuiEvidenceItemDto } from '../../../../protocol/contracts/gui-control.js'
import { EMBEDDED_BROWSER_CARRIER_LABELS } from '../../../../protocol/contracts/embedded-browser.js'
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
  if (!u || u === 'about:blank' || /^chrome:\/\/newtab\/?$/i.test(u)) return true
  const check = checkUrlAgainstOriginPolicy(u, ctx.effectivePolicy.allowedOrigins, {
    selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
    ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
  })
  return check.decision === 'allow'
}

function filterSafeBrowserTabs(
  ctx: GuiRoundContext,
  rawTabs: Array<Record<string, unknown>>,
  restrictToAllowed: boolean,
): Array<Record<string, unknown>> {
  if (!restrictToAllowed) return rawTabs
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
  const whitelistedHttp = tabs.find(t => typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
  if (whitelistedHttp) return whitelistedHttp
  return tabs.find(t => t.active === true) ?? tabs[0]
}

export function updateBrowserHandlesFromStructured(
  ctx: GuiRoundContext,
  structured: Record<string, unknown> | undefined,
  preferredUrl?: string,
): void {
  if (!structured) return
  if (typeof structured.target_id === 'string' && structured.target_id.trim()) {
    ctx.activeBrowserTargetId = structured.target_id.trim()
  }
  if (Array.isArray(structured.tabs)) {
    const rawTabs = structured.tabs.filter(
      (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
    )
    const enforceSafeTabFilter = ctx.attachedExistingChrome || ctx.useEmbeddedBrowser
    const safeTabs = filterSafeBrowserTabs(ctx, rawTabs, enforceSafeTabFilter)
    if (enforceSafeTabFilter) {
      // Never leak non-whitelisted user tab titles/URLs into model context
      structured.tabs = safeTabs
    }
    if (safeTabs.length > 0) {
      ctx.activeBrowserTabs = safeTabs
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
  if (ctx.activeBrowserPid === undefined) return false

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (ctx.activeBrowserWindowId === undefined) {
      const bwWins = await ctx.client.callTool(
        ctx.activeMode,
        'list_windows',
        { pid: ctx.activeBrowserPid, session: ctx.sessionTag },
        { expectedGeneration: ctx.boundGeneration, timeoutMs: 8000 },
      )
      const firstWin = Array.isArray(bwWins.structured?.windows)
        ? (bwWins.structured.windows[0] as Record<string, unknown> | undefined)
        : undefined
      if (firstWin && (typeof firstWin.window_id === 'number' || typeof firstWin.window_id === 'string')) {
        ctx.activeBrowserWindowId = firstWin.window_id
        ctx.knownWindows.set(String(ctx.activeBrowserWindowId), {
          appId: 'cua.isolated.browser',
          name: 'Isolated Browser',
          pid: ctx.activeBrowserPid,
          isIsolatedBrowser: true,
        })
      }
    }
    if (ctx.activeBrowserWindowId !== undefined) {
      const numericWindowId =
        typeof ctx.activeBrowserWindowId === 'number'
          ? ctx.activeBrowserWindowId
          : Number.parseInt(String(ctx.activeBrowserWindowId), 10)
      const bindRes = await ctx.client.callTool(
        ctx.activeMode,
        'get_browser_state',
        {
          pid: ctx.activeBrowserPid,
          window_id: Number.isFinite(numericWindowId) ? numericWindowId : ctx.activeBrowserWindowId,
          session: ctx.sessionTag,
        },
        { expectedGeneration: ctx.boundGeneration, timeoutMs: 10_000 },
      )
      if (bindRes.ok && bindRes.structured) {
        updateBrowserHandlesFromStructured(ctx, bindRes.structured)
        if (ctx.activeBrowserTargetId && ctx.activeBrowserTabId) return true
      }
    }
    if (attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, 250))
    }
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
        'OUT_OF_WHITELIST_ORIGIN',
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
        'OUT_OF_WHITELIST_ORIGIN',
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
  let requestedUrl: string | undefined
  if (typeof args.url === 'string' && args.url.trim()) {
    const check = checkUrlAgainstOriginPolicy(args.url.trim(), ctx.effectivePolicy.allowedOrigins, {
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
        const title = typeof w.title === 'string' ? w.title.trim() : ''
        if (title && !/^无标题|untitled/i.test(title)) s += 30
        if (requestedUrl && title) {
          try {
            const host = new URL(requestedUrl).hostname
            if (host && title.toLowerCase().includes(host.toLowerCase())) s += 25
          } catch {
            // ignore
          }
        }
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
      const msg = `附着本机运行中的 Google Chrome 失败（${attachRes.rawText.slice(0, 160)}）；按零静默回退规则未切换为临时浏览器。请核对 Chrome 运行状态后重试，或在运行设置中显式切换为「隔离持久化档案（isolated_named）」。`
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
    const bind1 = await ctx.client.callTool(
      ctx.activeMode,
      'get_browser_state',
      {
        pid: chromePid,
        window_id: chromeWid,
        include_snapshot: false,
        include_screenshot: false,
        session: ctx.sessionTag,
      },
      { expectedGeneration: ctx.boundGeneration, timeoutMs: 10_000 },
    )
    if (bind1.ok && bind1.structured) {
      updateBrowserHandlesFromStructured(ctx, bind1.structured, requestedUrl ?? previewUrl)
    }

    if (!ctx.activeBrowserTabId) {
      const newTabUrl = requestedUrl ?? previewUrl ?? 'about:blank'
      const opened = await ctx.client.openUrlInMacChromeNewTab(newTabUrl)
      if (opened.ok) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          await new Promise(resolve => setTimeout(resolve, 300))
          const rebind = await ctx.client.callTool(
            ctx.activeMode,
            'get_browser_state',
            {
              pid: chromePid,
              window_id: chromeWid,
              include_snapshot: false,
              include_screenshot: false,
              session: ctx.sessionTag,
            },
            { expectedGeneration: ctx.boundGeneration, timeoutMs: 10_000 },
          )
          if (rebind.ok && rebind.structured) {
            updateBrowserHandlesFromStructured(ctx, rebind.structured, newTabUrl)
            if (ctx.activeBrowserTabId) break
          }
        }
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
        '已检测到本机 Google Chrome，但未能绑定白名单或新开空白标签页（绝不覆盖用户无关标签，亦不静默回退至无状态临时浏览器）。请在 Chrome 中打开白名单页后重试，或切换为「隔离持久化档案（isolated_named）」。'
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: msg }],
        rawText: msg,
        errorCode: 'CHROME_ATTACH_UNAVAILABLE',
      }
    }
    driverPrep = attachRes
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
    const browserPid =
      typeof prepStruct.pid === 'number'
        ? prepStruct.pid
        : typeof ownerObj.owner_pid === 'number'
          ? ownerObj.owner_pid
          : undefined
    let browserWindowId =
      typeof prepStruct.window_id === 'number' || typeof prepStruct.window_id === 'string'
        ? prepStruct.window_id
        : undefined
    if (driverPrep.ok && browserPid !== undefined && browserWindowId === undefined) {
      const bwWins = await ctx.client.callTool(
        ctx.activeMode,
        'list_windows',
        { pid: browserPid, session: ctx.sessionTag },
        { expectedGeneration: ctx.boundGeneration, timeoutMs: 8000 },
      )
      const firstWin = Array.isArray(bwWins.structured?.windows)
        ? (bwWins.structured.windows[0] as Record<string, unknown> | undefined)
        : undefined
      if (firstWin && (typeof firstWin.window_id === 'number' || typeof firstWin.window_id === 'string')) {
        browserWindowId = firstWin.window_id
      }
    }
    if (browserWindowId !== undefined) {
      ctx.knownWindows.set(String(browserWindowId), {
        appId: 'cua.isolated.browser',
        name: 'Isolated Browser',
        pid: browserPid,
        isIsolatedBrowser: true,
      })
    }
    if (browserPid !== undefined) ctx.activeBrowserPid = browserPid
    if (browserWindowId !== undefined) ctx.activeBrowserWindowId = browserWindowId
    if (driverPrep.ok) {
      await bindPreparedBrowser(ctx)
    }
  }

  const carrier = connectionMode === 'attach_chrome' ? 'attached_chrome' : 'external_isolated'
  ctx.executionCarrier = carrier
  ctx.activeRecord.executionCarrier = carrier
  recordPrepareEvidence(ctx, carrier, `准备${EMBEDDED_BROWSER_CARRIER_LABELS[carrier]}${requestedUrl ? ` · ${sanitizeUrlForDisplay(requestedUrl)}` : ''}`, toolCallId, driverPrep.ok ? 'confirmed' : 'partial')
  const payload = { session: ctx.sessionTag, connectionMode, executionCarrier: carrier, executionCarrierLabel: EMBEDDED_BROWSER_CARRIER_LABELS[carrier], modeLabel: persistence.modeLabel, persistenceMode: persistence.persistenceMode, persistenceLabel: persistence.persistenceLabel, profileMode: ctx.effectivePolicy.browserProfileMode, profileName: ctx.effectivePolicy.browserProfileName, profileKey: ctx.acquiredProfileKey, allowedOrigins: ctx.effectivePolicy.allowedOrigins, ephemeralPreviewOrigin: ctx.ephemeralPreview?.origin, previewUrl, driverPrepared: driverPrep.ok, ...(ctx.activeBrowserPid !== undefined ? { pid: ctx.activeBrowserPid } : {}), ...(ctx.activeBrowserWindowId !== undefined ? { window_id: ctx.activeBrowserWindowId } : {}), ...(ctx.activeBrowserTargetId ? { target_id: ctx.activeBrowserTargetId } : {}), ...(ctx.activeBrowserTabId ? { tab_id: ctx.activeBrowserTabId } : {}), ...(ctx.activeBrowserTabs.length > 0 ? { tabs: ctx.activeBrowserTabs } : {}), ...(driverPrep.structured ? { browser: driverPrep.structured } : {}), ...(!driverPrep.ok ? { driverMessage: driverPrep.rawText } : {}) }
  const text = JSON.stringify(payload, null, 2)
  return {
    ok: true,
    content: [{ type: 'text', text }],
    structured: payload,
    rawText: text,
  }
}

export async function prepareBrowserDriverArgs(
  ctx: GuiRoundContext,
  driverToolName: string,
  driverArgs: Record<string, unknown>,
): Promise<CuaToolCallResult | null> {
  if (driverToolName === 'get_browser_state') {
    if ('attach_screenshot' in driverArgs) {
      driverArgs.include_screenshot = Boolean(driverArgs.attach_screenshot)
      delete driverArgs.attach_screenshot
    }
    delete driverArgs.since
    const hasExplicitBindIds = driverArgs.pid !== undefined && driverArgs.window_id !== undefined
    if (hasExplicitBindIds) {
      driverArgs.pid = Number(driverArgs.pid)
      driverArgs.window_id = Number(driverArgs.window_id)
      delete driverArgs.snapshot_format
    } else {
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
    if (driverRes.ok && driverRes.structured) {
      updateBrowserHandlesFromStructured(ctx, driverRes.structured)
    }
    const returnedUrls: string[] = []
    const activeUrl =
      typeof driverRes.structured?.url === 'string'
        ? driverRes.structured.url
        : typeof driverRes.structured?.active_url === 'string'
          ? driverRes.structured.active_url
          : undefined
    if (activeUrl) returnedUrls.push(activeUrl)
    if (Array.isArray(driverRes.structured?.cross_origin_frames)) {
      for (const frame of driverRes.structured.cross_origin_frames) {
        if (typeof frame === 'string') returnedUrls.push(frame)
        else if (frame && typeof frame === 'object' && typeof (frame as Record<string, unknown>).url === 'string') {
          returnedUrls.push(String((frame as Record<string, unknown>).url))
        }
      }
    }
    for (const candidateUrl of returnedUrls) {
      const check = checkUrlAgainstOriginPolicy(candidateUrl, ctx.effectivePolicy.allowedOrigins, {
        selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
        ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
      })
      if (check.decision !== 'allow') {
        const safeUrl = sanitizeUrlForDisplay(candidateUrl)
        ctx.emitPolicyDenied(
          toolName,
          'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
          `页面重定向、新标签页或跨域 iframe 指向非白名单 Origin（${safeUrl}），已即时截断页面树与截图回传。`,
          args,
        )
        return {
          blocked: {
            ok: false,
            isError: true,
            content: [
              {
                type: 'text',
                text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：目标页面已跳转或包含白名单外域（${safeUrl}），已即时截断页面树与截图回传并禁止后续交互。若此次跳转属于需要本机操作者人工完成的外部 SSO / 登录认证，可调用 cua_request_human_handoff({ category: "sso_redirect", reason: "..." }) 挂起本轮并等待用户完成登录回到业务页。`,
              },
            ],
            rawText: `策略拒访：页面越界至 ${safeUrl}，已截断回传。`,
            errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
          },
        }
      }
    }
    if (activeUrl) {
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
    const obsUrl =
      typeof obsRes.structured.url === 'string'
        ? obsRes.structured.url
        : typeof (obsRes.structured.page as Record<string, unknown> | undefined)?.url === 'string'
          ? String((obsRes.structured.page as Record<string, unknown>).url)
          : undefined
    let obsAllowed = true
    if (obsUrl) {
      const check = checkUrlAgainstOriginPolicy(obsUrl, ctx.effectivePolicy.allowedOrigins, {
        selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
        ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
      })
      if (check.decision !== 'allow') {
        const safeObsUrl = sanitizeUrlForDisplay(obsUrl)
        obsAllowed = false
        observeAfterOriginBlocked = true
        ctx.emitPolicyDenied(
          toolName,
          'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
          `动作后页面跳转至非白名单 Origin（${safeObsUrl}），已截断观测回传。`,
          args,
        )
        filtered.content.push({
          type: 'text',
          text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：动作后页面跳转至非白名单 Origin（${safeObsUrl}），已截断页面快照。若此次跳转属于外部 SSO / 登录认证，可调用 cua_request_human_handoff 交由本机操作者完成登录。`,
        })
      } else {
        ctx.currentBrowserUrl = obsUrl
        ctx.lastSafeBusinessUrl = obsUrl
      }
    }
    if (obsAllowed) {
      updateBrowserHandlesFromStructured(ctx, obsRes.structured)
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
