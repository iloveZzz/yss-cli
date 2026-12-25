import { randomUUID } from 'node:crypto'
import { EMBEDDED_BROWSER_CARRIER_LABELS, type EmbeddedBrowserExecutionCarrier } from '../../../../protocol/contracts/embedded-browser.js'
import { checkUrlAgainstOriginPolicy } from '../../domain/gui-control-policy.js'
import { formatBrowserPersistenceInfo, sanitizeUrlForDisplay } from '../../domain/gui-handoff-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import { acquireVitePreview, viteEntry } from '../../infrastructure/vite-preview.js'
import { prototypeVersion } from '../../infrastructure/gui-prototype-preview.js'
import { recheckPlan } from './browser-observation.js'
import { recordPrepareEvidence } from './gui-broker-media.js'
import type { GuiRoundContext } from './gui-types.js'

export function makeErrorResult(errorCode: string, text: string): CuaToolCallResult {
  return {
    ok: false,
    isError: true,
    content: [{ type: 'text', text }],
    rawText: text,
    errorCode,
  }
}

export async function handleEmbeddedBrowserPrepare(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  toolCallId?: string,
): Promise<CuaToolCallResult> {
  if (!ctx.embeddedBridge || !ctx.embeddedBridge.isAvailable()) {
    return makeErrorResult('EMBEDDED_BROWSER_HOST_OFFLINE', '桌面内置浏览器宿主当前不在线，无法准备内置受控浏览器。')
  }
  if (ctx.effectivePolicy.level === 'G1') {
    ctx.emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位不支持受控浏览器。', args)
    return makeErrorResult('POLICY_DENIED', '策略拒访：G1 档位不支持受控浏览器。')
  }
  let previewUrl: string | undefined
  let vite: Awaited<ReturnType<typeof acquireVitePreview>>
  const files = new Map<string, string>()
  let version: string | undefined
  if (typeof args.prototype_file === 'string' && args.prototype_file.trim()) {
    if (!ctx.ephemeralPreview) {
      ctx.emitPolicyDenied(toolName, 'BLOCKED_BROWSER_SITE', '当前会话未启用有效的绑定工程受控静态原型预览。', args)
      return makeErrorResult('POLICY_DENIED', '策略拒访：未启用绑定工程静态原型预览。')
    }
    const resolvedUrl = ctx.ephemeralPreview.urlForFile(args.prototype_file.trim())
    if (!resolvedUrl) {
      ctx.emitPolicyDenied(toolName, 'BLOCKED_BROWSER_SITE', '目标静态原型路径越界或为受保护文件。', args)
      return makeErrorResult('POLICY_DENIED', '策略拒访：静态原型路径越界。')
    }
    previewUrl = resolvedUrl
    const file = args.prototype_file.trim()
    const root = ctx.params.checkoutRoot
    version = prototypeVersion(file, files)
    if (ctx.effectivePolicy.level === 'G2' && root && viteEntry(file, root)) {
      const allowed = (url: string) =>
        !ctx.revoked &&
        !ctx.userPauseRequested &&
        ctx.params.isWorkspaceStillValid() &&
        ctx.params.reverifyBeforeExecute().ok &&
        ctx.effectivePolicy.allowProjectPrototypePreview &&
        checkUrlAgainstOriginPolicy(url, ctx.effectivePolicy.blockedSites, { selfWorkbenchPort: ctx.getSelfWorkbenchPort() }).decision ===
          'allow'
      vite = await acquireVitePreview({
        root,
        file,
        bridge: ctx.embeddedBridge,
        scope: JSON.stringify([
          ctx.params.scopeId,
          ctx.params.conversationId ?? ctx.params.jobId,
          ctx.params.assistantId,
          ctx.params.effectiveWorkspaceRoots,
        ]),
        launch: ctx.params.allowViteLaunch === true && !ctx.params.verificationOnly,
        allowed,
      })
      if (!vite)
        return makeErrorResult(
          'VITE_NOT_VERIFIED',
          '未能核实或启动当前工程的 Vite 实例。可改用构建后的 dist/index.html，或在授权范围内按网址单步调试。',
        )
      previewUrl = vite.url
    }
  }
  let adopted = false
  try {
    if (previewUrl) {
      const check = checkUrlAgainstOriginPolicy(previewUrl, ctx.effectivePolicy.blockedSites, {
        selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
      })
      if (check.decision !== 'allow') {
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: check.reason }],
          rawText: check.reason,
          errorCode: check.redlineCode,
        }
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
        return makeErrorResult(check.redlineCode, `策略拒访 [${check.redlineCode}]：${check.reason}`)
      }
      requestedUrl = args.url.trim()
    }

    const configuredMode = ctx.effectivePolicy.browserProfileMode
    const isPersistent = !previewUrl && configuredMode === 'isolated_named'
    const carrier: EmbeddedBrowserExecutionCarrier = isPersistent ? 'embedded_persistent' : 'embedded_ephemeral'
    const previousPartition = ctx.activeBrowserPartitionKey
    const partitionKey = vite
      ? vite.partition
      : isPersistent && ctx.acquiredDriverProfileName
        ? ctx.acquiredDriverProfileName
        : ((!ctx.prototype?.verify ? ctx.activeBrowserPartitionKey : undefined) ?? `ephem-${ctx.params.jobId}-${randomUUID().slice(0, 6)}`)
    const persistence = formatBrowserPersistenceInfo(configuredMode, ctx.effectivePolicy.browserProfileName, {
      isEmbedded: true,
    })

    // The host can bind a pool before tab creation/navigation fails. Cleanup must release that job too.
    ctx.browserOpened = true
    const rpc = await ctx.embeddedBridge.callRpc('prepare', {
      conversationId: ctx.params.conversationId ?? ctx.params.jobId,
      jobId: ctx.params.jobId,
      partitionKey,
      persistenceKind: isPersistent ? 'persistent' : 'ephemeral',
      assistantId: ctx.params.assistantId,
      assistantName: ctx.params.assistantName,
      blockedSites: ctx.effectivePolicy.blockedSites,
      ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
      persistenceLabel: persistence.persistenceLabel,
      url: previewUrl ?? requestedUrl,
      reusePreview: !!previewUrl,
      reloadPreview: !vite && !!previewUrl && ctx.prototype?.url === previewUrl && !ctx.prototype.valid(),
    })
    if (!rpc.ok || !rpc.result) {
      return makeErrorResult(rpc.errorCode ?? 'PREPARE_FAILED', rpc.error ?? '内置浏览器准备失败。')
    }

    if (ctx.revoked || ctx.userPauseRequested || !ctx.params.isWorkspaceStillValid() || !ctx.params.reverifyBeforeExecute().ok)
      return makeErrorResult('TOOL_CHANNEL_REVOKED', '授权或控制权发生变化，未绑定页面。')
    ctx.captureChoice = args.capture_mode === 'light' || args.capture_mode === 'visual' ? args.capture_mode : 'smart'
    ctx.attachedExistingChrome = false
    ctx.activeBrowserPartitionKey = partitionKey
    ctx.executionCarrier = carrier
    ctx.activeRecord.executionCarrier = carrier
    ctx.activeBrowserTargetId =
      typeof rpc.result.target_id === 'string' ? rpc.result.target_id : `eb-${ctx.params.conversationId ?? ctx.params.jobId}`
    ctx.activeBrowserTabId = typeof rpc.result.tab_id === 'string' ? rpc.result.tab_id : undefined
    if (Array.isArray(rpc.result.tabs)) {
      ctx.activeBrowserTabs = rpc.result.tabs as Array<Record<string, unknown>>
    }
    if (previewUrl ?? requestedUrl) {
      ctx.currentBrowserUrl = previewUrl ?? requestedUrl
      ctx.lastSafeBusinessUrl = previewUrl ?? requestedUrl
    }

    ctx.prototype?.release?.()
    ctx.prototype = undefined
    if (previewUrl && ctx.ephemeralPreview) {
      const file = String(args.prototype_file)
      ctx.prototype = {
        url: previewUrl,
        tabId: ctx.activeBrowserTabId,
        valid: () => !!version && version === prototypeVersion(file) && (!vite || vite.active()),
        verify: vite?.verify,
        release: vite?.release,
      }
      adopted = true
      ctx.observedBrowserRefs.clear()
      ctx.lastPageRevision = undefined
      ctx.snapshot = undefined
      ctx.lastCheckpoint = undefined
    }
    recordPrepareEvidence(
      ctx,
      carrier,
      `准备${EMBEDDED_BROWSER_CARRIER_LABELS[carrier]}${requestedUrl ? ` · ${sanitizeUrlForDisplay(requestedUrl)}` : ''}`,
      toolCallId,
    )

    const payload = {
      session: ctx.sessionTag,
      connectionMode: configuredMode,
      executionCarrier: carrier,
      executionCarrierLabel: EMBEDDED_BROWSER_CARRIER_LABELS[carrier],
      modeLabel: persistence.modeLabel,
      persistenceMode: persistence.persistenceMode,
      persistenceLabel: persistence.persistenceLabel,
      profileMode: configuredMode,
      profileName: ctx.effectivePolicy.browserProfileName,
      profileKey: ctx.acquiredProfileKey,
      blockedSites: ctx.effectivePolicy.blockedSites,
      ephemeralPreviewOrigin: ctx.ephemeralPreview?.origin,
      previewUrl,
      recheck: previewUrl && version ? recheckPlan(ctx, String(args.prototype_file), files, partitionKey !== previousPartition) : undefined,
      ...(previewUrl
        ? {
            previewKind: vite ? (vite.managed ? 'vite-managed' : 'vite-borrowed') : 'static',
            previewChanged: !!vite && partitionKey !== previousPartition,
            previewVersion: version?.slice(0, 16),
          }
        : {}),
      captureMode: ctx.effectivePolicy.recordTrace ? 'trace' : (ctx.effectivePolicy.captureMode ?? ctx.captureChoice),
      driverPrepared: true,
      target_id: ctx.activeBrowserTargetId,
      tab_id: ctx.activeBrowserTabId,
      tabs: ctx.activeBrowserTabs,
    }
    const text = JSON.stringify(payload, null, 2)
    return { ok: true, content: [{ type: 'text', text }], structured: payload, rawText: text }
  } finally {
    if (!adopted) vite?.release()
  }
}
