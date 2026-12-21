import { createHash, randomUUID } from 'node:crypto'
import type { GuiEvidenceItemDto } from '../../../../protocol/contracts/gui-control.js'
import {
  EMBEDDED_BROWSER_CARRIER_LABELS,
  type EmbeddedBrowserExecutionCarrier,
} from '../../../../protocol/contracts/embedded-browser.js'
import {
  detectSpreadsheetFormat,
  detectWordFormat,
  MAX_SINGLE_DOWNLOAD_BYTES,
  redactGuiUnknown,
} from '../../../capability-tools/index.js'
import { compactObservation, observationVersion, recheckPlan } from './browser-observation.js'
import { acquireVitePreview, viteEntry } from '../../infrastructure/vite-preview.js'
import { prototypeVersion } from '../../infrastructure/gui-prototype-preview.js'
import { prepareModelImagePayload } from '../../../../kernel/image-processor.js'
import { checkUrlAgainstOriginPolicy } from '../../domain/gui-control-policy.js'
import {
  formatBrowserPersistenceInfo,
  isSensitiveBrowserRefMeta,
  sanitizeHandoffCategory,
  sanitizeHandoffModelText,
  sanitizeUrlForDisplay,
} from '../../domain/gui-handoff-policy.js'
import type { CuaToolCallContentItem, CuaToolCallResult } from '../../infrastructure/cua-client.js'
import { updateBrowserHandlesFromStructured } from './gui-broker-browser.js'
import { appendStepBudgetReminder, finalizeRecordingArtifacts, recordPrepareEvidence } from './gui-broker-media.js'
import type { GuiRoundContext } from './gui-types.js'

const MAX_MODEL_HANDOFFS_PER_ROUND = 3

function makeErrorResult(errorCode: string, text: string): CuaToolCallResult {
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
        checkUrlAgainstOriginPolicy(url, ctx.effectivePolicy.blockedSites, { selfWorkbenchPort: ctx.getSelfWorkbenchPort() })
          .decision === 'allow'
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
        : ((!ctx.prototype?.verify ? ctx.activeBrowserPartitionKey : undefined) ??
          `ephem-${ctx.params.jobId}-${randomUUID().slice(0, 6)}`)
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

    if (
      ctx.revoked ||
      ctx.userPauseRequested ||
      !ctx.params.isWorkspaceStillValid() ||
      !ctx.params.reverifyBeforeExecute().ok
    )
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
      recheck:
        previewUrl && version
          ? recheckPlan(ctx, String(args.prototype_file), files, partitionKey !== previousPartition)
          : undefined,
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

async function archiveEmbeddedScreenshot(
  ctx: GuiRoundContext,
  dataBase64: string,
  suffix: string,
  _visionSent: boolean,
): Promise<{ file: string; mediaId: string; capturedAt: string } | null> {
  try {
    const buf = Buffer.from(dataBase64, 'base64')
    ctx.stepCounter += 1
    const seq = String(ctx.stepCounter).padStart(3, '0')
    const fileName = `step-${seq}-${suffix}.png`
    const key = createHash('sha256').update(buf).digest('hex')
    const index = ctx.archivedShots ??= new Map()
    const saved = index.get(key) ?? ctx.mediaStore.saveFrameBuffer(ctx.params.jobId, fileName, buf)
    if (saved) index.set(key, saved)
    if (!saved) return null
    const capturedAt = new Date().toISOString()
    return { file: saved, mediaId: `eb_${suffix}_${seq}`, capturedAt }
  } catch {
    return null
  }
}

export async function runEmbeddedHumanHandoffGate(
  ctx: GuiRoundContext,
  args: Record<string, unknown>,
  opts: {
    triggerSource?: 'model_request' | 'user_pause'
    skippedStaleAction?: boolean
    priorResult?: CuaToolCallResult
  } = {},
): Promise<CuaToolCallResult> {
  ctx.handoffEpoch = (ctx.handoffEpoch ?? 0) + 1
  const triggerSource = opts.triggerSource ?? 'model_request'
  if (!ctx.embeddedBridge) {
    return makeErrorResult('EMBEDDED_BROWSER_HOST_OFFLINE', '桌面内置浏览器宿主不可用。')
  }
  if (!ctx.browserOpened || !ctx.activeBrowserTabId) {
    return makeErrorResult('BROWSER_NOT_PREPARED', '尚未绑定内置受控浏览器会话，请先调用 cua_browser_prepare。')
  }
  if (triggerSource === 'model_request') {
    if (ctx.handoffCount >= MAX_MODEL_HANDOFFS_PER_ROUND) {
      return makeErrorResult(
        'HANDOFF_LIMIT_EXCEEDED',
        `本轮人工浏览器接管申请已达上限（最多 ${MAX_MODEL_HANDOFFS_PER_ROUND} 次），已节流拦停。请结束本轮并向用户说明阻塞及替代方案（可附 A2UI 决策卡）。`,
      )
    }
    ctx.handoffCount += 1
  }

  const category = sanitizeHandoffCategory(args.category)
  const reason =
    sanitizeHandoffModelText(args.reason, 240) ||
    (triggerSource === 'user_pause'
      ? '操作者已主动暂停并接管内置浏览器页面，等待人工操作完成后继续。'
      : '页面停留在需要人工认证的入口（登录 / SSO / 验证码 / 密码输入），请在右侧内置浏览器中完成登录。')
  const userActionHint = sanitizeHandoffModelText(args.user_action_hint ?? args.expected_url_hint, 200)

  const hadActiveRecording = ctx.recordingActive
  let recordingSealedNote: string | undefined
  if (hadActiveRecording) {
    await finalizeRecordingArtifacts(ctx)
    ctx.leases.releaseRecorderLeaseIfOwned(ctx.params.jobId)
    recordingSealedNote = '进入人工接管前已自动停止并封口本轮录屏段（接管期间零录屏、零截屏），并已释放全局录制器租约。'
  }

  const persistence = formatBrowserPersistenceInfo(
    ctx.effectivePolicy.browserProfileMode,
    ctx.effectivePolicy.browserProfileName,
    { isEmbedded: true },
  )
  const sanitizedUrl = sanitizeUrlForDisplay(ctx.lastSafeBusinessUrl ?? ctx.currentBrowserUrl)
  const thumbnailMediaFile =
    ctx.effectivePolicy.autoEchoScreenshots && ctx.lastSafeBusinessThumbnail
      ? ctx.lastSafeBusinessThumbnail
      : undefined
  const timeoutMinutes = ctx.leases.getHandoffTimeoutMinutes()
  const timeoutMs = timeoutMinutes * 60_000
  const expiresAt = new Date(Date.now() + timeoutMs).toISOString()

  ctx.activeRecord.waitingApproval = true
  ctx.leases.setRoundLeaseWaitingState(ctx.params.jobId, true, 'handoff', expiresAt)
  ctx.params.traceHooks?.onApprovalState?.({
    kind: 'human_browser_handoff',
    state: 'waiting',
    label: triggerSource === 'user_pause' ? '操作者主动接管内置浏览器' : '等待人工浏览器接管',
    detail: `${persistence.persistenceLabel}${recordingSealedNote ? `；${recordingSealedNote}` : ''}`,
  })

  const payload = {
    kind: 'human_browser_handoff' as const,
    toolName: triggerSource === 'user_pause' ? 'user_pause_handoff' : 'cua_request_human_handoff',
    reason,
    summary: reason,
    assistantName: ctx.params.assistantName,
    targetUrl: sanitizedUrl || undefined,
    handoffCategory: category,
    browserMode: ctx.effectivePolicy.browserProfileMode,
    profileName: ctx.effectivePolicy.browserProfileMode === 'isolated_named' ? (ctx.effectivePolicy.browserProfileName || 'default') : undefined,
    persistenceLabel: persistence.persistenceLabel,
    sanitizedUrl: sanitizedUrl || undefined,
    userActionHint: userActionHint || undefined,
    thumbnailMediaFile,
    expiresAt,
    recordingSealedNote,
    executionCarrier: ctx.executionCarrier,
    triggerSource,
  }

  const waitHandle = ctx.params.beginHandoffWait?.(payload, timeoutMs)
  const convId = ctx.params.conversationId ?? ctx.params.jobId

  await ctx.embeddedBridge.callRpc('set_control_state', {
    conversationId: convId,
    jobId: ctx.params.jobId,
    tabId: ctx.activeBrowserTabId,
    state: 'human_handoff',
    handoffApprovalId: waitHandle?.requestId,
    handoffReason: reason,
    handoffExpiresAt: expiresAt,
    triggerSource,
  })

  const clearWaiting = () => {
    ctx.activeRecord.waitingApproval = false
    ctx.userPauseRequested = false
    ctx.leases.setRoundLeaseWaitingState(ctx.params.jobId, false)
  }

  try {
    for (;;) {
      const decision = waitHandle
        ? await waitHandle.waitForAnswer()
        : await ctx.params.requestApproval(payload)

      if (decision.decision === 'timed_out' || decision.decision === 'denied' || decision.decision === 'invalidated') {
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        const statusLabel =
          decision.decision === 'timed_out'
            ? '接管超时（已释放）'
            : decision.decision === 'denied'
              ? '已放弃接管（转替代方案）'
              : '已失效'
        const detail =
          decision.decision === 'timed_out'
            ? `接管等待超过 ${timeoutMinutes} 分钟上限，已释放租约并保持页面存活供查看。`
            : decision.decision === 'denied'
              ? '已放弃接管，已立即撤回本轮 GUI 通道并释放租约（内置浏览器页面保持存活）。'
              : (decision.reason ?? '原接管等待已失效。')
        waitHandle?.settleFinal(decision.decision, detail, recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: decision.decision,
          label: statusLabel,
          detail,
        })
        const modelMsg =
          decision.decision === 'denied'
            ? '操作者已放弃现场接管；工作台已撤回本轮全部 GUI 工具通道并释放租约（内置浏览器页面保持存活）。请直接收尾总结当前阻塞事实，并按需附带简洁的 ```a2ui 1.0 策略决策卡。'
            : decision.decision === 'timed_out'
              ? `接管超时（已释放）：操作者在 ${timeoutMinutes} 分钟内未完成接管，已撤回本轮 GUI 通道。请直接总结当前状态并结束本轮。`
              : `原接管等待已失效（零执行）：${detail}`
        return {
          ok: false,
          isError: decision.decision === 'invalidated',
          content: [{ type: 'text', text: modelMsg }],
          rawText: statusLabel,
          errorCode: decision.decision === 'denied' ? 'USER_ABANDONED_HANDOFF' : decision.decision === 'timed_out' ? 'HANDOFF_TIMED_OUT' : 'HANDOFF_INVALIDATED',
        }
      }

      // User clicked「我已完成，继续执行」-> Atomic 2-step recheck BEFORE settleFinal('approved')! (FR-05.3 / AC-04)
      const reverify = ctx.params.reverifyBeforeExecute()
      if (!reverify.ok) {
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('invalidated', reverify.reason, recordingSealedNote)
        return makeErrorResult('HANDOFF_INVALIDATED', `恢复前安全复检未通过：${reverify.reason}`)
      }

      const probe = await ctx.embeddedBridge.callRpc('probe_handoff', {
        conversationId: convId,
        partitionKey: ctx.activeBrowserPartitionKey,
      })
      if (!probe.ok || !probe.result) {
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        const errText = probe.error ?? '受控内置浏览器标签页已失效。'
        waitHandle?.settleFinal('invalidated', errText, recordingSealedNote)
        return makeErrorResult('HANDOFF_INVALIDATED', `恢复前复检失败：${errText}`)
      }

      if (probe.result.returnedWhitelisted !== true) {
        const activeUrl = typeof probe.result.activeUrl === 'string' ? probe.result.activeUrl : ''
        const safeOrigin = (() => { try { return activeUrl ? new URL(activeUrl).origin : '空白页' } catch { return '外部页面' } })()
        const notice = `当前页面仍停留在受限网站（${safeOrigin}）或空白页，请完成登录并跳转回授权业务页后再点继续，或放弃接管。`
        const noticeRedacted = '当前页面仍停留在受限页面，等待本机完成跳转后继续。'
        waitHandle?.reopenPending(notice, noticeRedacted)
        await ctx.embeddedBridge.callRpc('set_control_state', {
          conversationId: convId,
          jobId: ctx.params.jobId,
          tabId: ctx.activeBrowserTabId,
          state: 'human_handoff',
          recheckNotice: notice,
          triggerSource,
        })
        continue
      }

      if (probe.result.cdpAttachOk !== true) {
        // FR-05.3 / AC-04: DevTools conflict keeps human_handoff pending, NEVER invalidates round!
        const devMsg = typeof probe.result.error === 'string' ? probe.result.error : '当前标签调试通道被开发者工具占用，请先关闭 DevTools 后再次点击继续执行。'
        waitHandle?.reopenPending(devMsg, '当前标签调试通道被开发者工具占用，等待本机关闭 DevTools 后继续。')
        await ctx.embeddedBridge.callRpc('set_control_state', {
          conversationId: convId,
          jobId: ctx.params.jobId,
          tabId: ctx.activeBrowserTabId,
          state: 'human_handoff',
          devToolsConflictMessage: devMsg,
          triggerSource,
        })
        continue
      }

      // Broker-side dual-track URL & tab verification (FR-02.2 / FR-04.2)
      const probedUrl = typeof probe.result.activeUrl === 'string' ? probe.result.activeUrl : ''
      if (probedUrl) {
        const brokerCheck = checkUrlAgainstOriginPolicy(probedUrl, ctx.effectivePolicy.blockedSites, {
          selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
          ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
        })
        if (brokerCheck.decision !== 'allow') {
          const notice = `复检未通过：当前页面（${sanitizeUrlForDisplay(probedUrl)}）被本轮网站访问策略拦截，请回到业务页后再点继续。`
          const noticeRedacted = '当前页面仍停留在受限页面，等待本机完成跳转后继续。'
          waitHandle?.reopenPending(notice, noticeRedacted)
          await ctx.embeddedBridge.callRpc('set_control_state', {
            conversationId: convId,
            jobId: ctx.params.jobId,
            tabId: ctx.activeBrowserTabId,
            state: 'human_handoff',
            recheckNotice: notice,
            triggerSource,
          })
          continue
        }
      }
      if (typeof probe.result.tabId === 'string') ctx.activeBrowserTabId = probe.result.tabId
      if (probedUrl) {
        ctx.currentBrowserUrl = probedUrl
        ctx.lastSafeBusinessUrl = probedUrl
      }
      if (Array.isArray(probe.result.tabs)) {
        updateBrowserHandlesFromStructured(ctx, { tabs: probe.result.tabs }, probedUrl || undefined)
      }
      clearWaiting()
      waitHandle?.settleFinal('approved', '已完成人工接管并通过网站访问策略与调试通道复检，原轮继续执行。', recordingSealedNote)
      ctx.params.traceHooks?.onApprovalState?.({
        kind: 'human_browser_handoff',
        state: 'approved',
        label: '已接管完成（继续执行）',
        detail: `已回到允许访问的页面 ${sanitizeUrlForDisplay(ctx.currentBrowserUrl)}`,
      })
      await ctx.embeddedBridge.callRpc('set_control_state', {
        conversationId: convId,
        jobId: ctx.params.jobId,
        tabId: ctx.activeBrowserTabId,
        state: 'bot_driving',
        actionSummary: '接管完成，恢复页面观测',
      })

      const snapRpc = await ctx.embeddedBridge.callRpc('get_browser_state', {
        conversationId: convId,
        partitionKey: ctx.activeBrowserPartitionKey,
        tabId: ctx.activeBrowserTabId,
        include_snapshot: true,
        include_screenshot: false,
      })
      let snapshotText = ''
      if (snapRpc.ok && snapRpc.result?.structured && typeof snapRpc.result.structured === 'object') {
        const struct = snapRpc.result.structured as Record<string, unknown>
        updateBrowserHandlesFromStructured(ctx, struct)
        snapshotText = compactObservation(ctx,struct,{},ctx.activeBrowserTabId??'')
      }

      const prefix = opts.skippedStaleAction
        ? '操作者已主动暂停并人工调整页面；你先前发出的过时浏览器动作未执行。请基于以下最新允许访问的页面状态重新决策并继续执行：'
        : triggerSource === 'user_pause'
          ? '操作者已主动人工接管并调整了页面，现已交回控制权。请基于以下最新允许访问的页面状态继续执行：'
          : '人工浏览器接管已完成，页面已回到允许访问的业务页面并完成复检。请基于以下最新页面状态继续执行：'

      const content: CuaToolCallContentItem[] = []
      if (opts.priorResult?.content.length) content.push(...opts.priorResult.content)
      content.push({ type: 'text', text: snapshotText ? `${prefix}\n\n${snapshotText}` : prefix })
      const interrupted = opts.skippedStaleAction || opts.priorResult?.ok === false || !!ctx.step
      return { ok: !interrupted, ...(interrupted ? {isError: true, errorCode: opts.priorResult?.errorCode ?? 'HANDOFF_INTERRUPTED'} : {}), content, rawText: content.map(c => c.text ?? '').join('\n') }
    }
  } finally {
    if (ctx.activeRecord.waitingApproval) clearWaiting()
  }
}

export async function handleEmbeddedBrowserTool(
  ctx: GuiRoundContext,
  toolName: string,
  driverToolName: string,
  args: Record<string, unknown>,
  observeAfterRequested: boolean,
  toolCallId?: string,
): Promise<CuaToolCallResult> {
  if (!ctx.embeddedBridge || !ctx.embeddedBridge.isAvailable()) {
    ctx.revoked = true
    await ctx.releaseBrowserAndLeases()
    return makeErrorResult('EMBEDDED_BROWSER_HOST_LOST', '桌面内置浏览器宿主已断开，本轮已安全中止（绝不静默切换外部驱动）。')
  }
  if (!ctx.browserOpened || !ctx.activeBrowserTabId) {
    return makeErrorResult('BROWSER_NOT_PREPARED', '内置受控浏览器尚未准备就绪，请先调用 cua_browser_prepare。')
  }

  // Two-phase user pause-and-handoff (FR-04.3 / AC-05):
  // If user clicked Pause during LLM thinking gap, intercept stale tool call with ZERO execution!
  if (ctx.userPauseRequested) {
    return await runEmbeddedHumanHandoffGate(
      ctx,
      { category: 'login', reason: '操作者在模型思考间隙主动暂停并接管了内置浏览器。' },
      { triggerSource: 'user_pause', skippedStaleAction: true },
    )
  }

  // Password field ref-level hard redline
  if (driverToolName === 'browser_type') {
    const targetRef = typeof args.ref === 'string' ? args.ref.trim() : ''
    const refMeta = targetRef ? ctx.observedBrowserRefs.get(targetRef) : undefined
    if (isSensitiveBrowserRefMeta(refMeta)) {
      const reason = '硬红线拦截：目标输入框属于密码或敏感凭据字段，严禁自动填入凭据；请调用 cua_request_human_handoff({ category: "password_field", reason: "..." }) 交由操作者亲自输入。'
      ctx.emitPolicyDenied(toolName, 'SECURE_TEXT_FIELD_BLOCKED', reason, args)
      return makeErrorResult('SECURE_TEXT_FIELD_BLOCKED', `策略拒访 [SECURE_TEXT_FIELD_BLOCKED]：${reason}`)
    }
  }

  const convId = ctx.params.conversationId ?? ctx.params.jobId
  const methodMap: Record<string, EmbeddedBrowserRpcMethodName> = {
    browser_navigate: 'navigate',
    get_browser_state: 'get_browser_state',
    browser_click: 'click',
    browser_type: 'type',
    browser_select: 'select',
    browser_pointer: 'pointer',
    browser_dialog: 'dialog',
    browser_set_input_files: 'set_input_files',
    browser_download: 'download',
  }
  type EmbeddedBrowserRpcMethodName =
    | 'navigate' | 'get_browser_state' | 'capture_screenshot' | 'click' | 'type'
    | 'select' | 'pointer' | 'dialog' | 'set_input_files' | 'download'

  const isCapture = toolName === 'cua_capture_screenshot'
  const rpcMethod: EmbeddedBrowserRpcMethodName | undefined = isCapture ? 'capture_screenshot' : methodMap[driverToolName]
  if (!rpcMethod) {
    return makeErrorResult('UNSUPPORTED_TOOL', `内置浏览器暂不支持工具 ${toolName}。`)
  }

  const started = Date.now()
  const policy = ctx.effectivePolicy
  const mode = policy.recordTrace ? 'trace' : (policy.captureMode ?? ctx.captureChoice ?? 'smart')
  const tabId = typeof args.tab_id === 'string' ? args.tab_id : ctx.activeBrowserTabId
  const timingsMs: Record<string, number> = {}
  const mediaRefs: NonNullable<GuiEvidenceItemDto['mediaRefs']> = []
  const epoch = ctx.handoffEpoch
  const active = () =>
    epoch === ctx.handoffEpoch &&
    !ctx.revoked &&
    !ctx.userPauseRequested &&
    ctx.params.isWorkspaceStillValid() &&
    ctx.params.reverifyBeforeExecute().ok
  const capture = async (kind: 'before' | 'after' | 'capture') => {
    if (!active()) return
    const start = Date.now()
    try {
      const shot = await ctx.embeddedBridge!.callRpc('capture_screenshot', {
        conversationId: convId,
        partitionKey: ctx.activeBrowserPartitionKey,
        tabId,
        ...(ctx.step ? { expectedPage: ctx.prototype?.url } : {}),
        lightweight: mode !== 'trace' && mode !== 'visual',
      })
      timingsMs[kind + 'Capture'] = Date.now() - start
      if (!active() || !shot.ok || typeof shot.result?.dataBase64 !== 'string') return
      const archiveStart = Date.now()
      const frame = await archiveEmbeddedScreenshot(ctx, shot.result.dataBase64, 'echo', false)
      timingsMs[kind + 'Archive'] = Date.now() - archiveStart
      if (frame) {
        ctx.lastSafeBusinessThumbnail = frame.file
        mediaRefs.push({ ...frame, kind, mimeType: 'image/png', visionSent: false })
      }
      return frame
    } catch {
      return undefined
    }
  }
  const mutation = !isCapture && rpcMethod !== 'get_browser_state'
  if (ctx.step && (!ctx.prototype?.valid() || !active()))
    return makeErrorResult('STALE_PREVIEW', '预览已变化，停止批量动作。')
  const before = mode === 'trace' && mutation ? await capture('before') : undefined
  if (ctx.step && !ctx.prototype?.valid()) return makeErrorResult('STALE_PREVIEW', '预览已变化，停止批量动作。')
  if (!active()) return makeErrorResult('TOOL_CHANNEL_REVOKED', '授权或页面控制权已变化，操作未执行。')
  const rpcStart = Date.now()
  ctx.inFlightEmbeddedTool = true
  let rpcRes
  try {
    rpcRes = await ctx.embeddedBridge.callRpc(rpcMethod, {
      ...args,
      ...(ctx.step ? { expectedPage: ctx.prototype?.url } : {}),
      ...(isCapture ? { lightweight: !!ctx.step && (mode === 'smart' || mode === 'light') } : {}),
      conversationId: convId,
      partitionKey: ctx.activeBrowserPartitionKey,
      tabId: typeof args.tab_id === 'string' ? args.tab_id : ctx.activeBrowserTabId,
      actionSummary: `${toolName}${typeof args.url === 'string' ? ` · ${sanitizeUrlForDisplay(args.url)}` : ''}`,
      ...(rpcMethod === 'download' ? { downloadsDir: ctx.downloadsDir, maxBytes: MAX_SINGLE_DOWNLOAD_BYTES } : {}),
      ...(rpcMethod === 'get_browser_state'
        ? { include_screenshot: Boolean(args.attach_screenshot) && ctx.effectivePolicy.effectiveVisionMode !== 'disabled' }
        : {}),
    })
  } finally {
    ctx.inFlightEmbeddedTool = false
  }
  timingsMs[rpcMethod] = Date.now() - rpcStart
  ctx.guiCallCount += 1
  if (rpcRes.ok && !active() && !ctx.userPauseRequested) {
    if (mutation && !ctx.revoked) {
      const item: GuiEvidenceItemDto = {
        id: randomUUID(),
        jobId: ctx.params.jobId,
        toolCallId,
        toolName,
        stepId: ctx.step?.id,
        scenario: ctx.step?.scenario,
        stepCount: ctx.step?.count,
        route: 'browser_dom',
        actionSummary: '动作已执行，授权变化后丢弃页面结果',
        outcome: 'unverifiable',
        observation: 'missing',
        actionExecuted: true,
        timingsMs,
        createdAt: new Date().toISOString(),
      }
      ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, item)
      ctx.params.traceHooks?.onEvidence?.(item)
    }
    return makeErrorResult('TOOL_CHANNEL_REVOKED', '授权已变化，丢弃页面结果。')
  }

  if (!rpcRes.ok) {
    if (rpcRes.errorCode === 'EMBEDDED_BROWSER_HOST_LOST' || rpcRes.errorCode === 'EMBEDDED_BROWSER_HOST_OFFLINE') {
      ctx.revoked = true
      await ctx.releaseBrowserAndLeases()
    }
    if (rpcRes.errorCode === 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED') {
      const blockedUrl = typeof rpcRes.result?.url === 'string' ? sanitizeUrlForDisplay(rpcRes.result.url) : ''
      const text = `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：目标页面已跳转或包含受限网站（${blockedUrl || '外部页面'}），已即时截断页面树与截图回传并禁止后续交互。若属人工 SSO/登录认证，可调用 cua_request_human_handoff({ category: "sso_redirect", reason: "..." }) 挂起等待用户完成登录。`
      ctx.emitPolicyDenied(toolName, 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', text, args)
      return makeErrorResult('REDIRECT_OR_CROSS_ORIGIN_BLOCKED', text)
    }
    if (rpcRes.errorCode === 'SECURE_TEXT_FIELD_BLOCKED') {
      ctx.emitPolicyDenied(toolName, 'SECURE_TEXT_FIELD_BLOCKED', rpcRes.error ?? '密码框硬拦截', args)
    }
    if (ctx.step && isCapture) ctx.step.missingFrame = true
    if (
      rpcRes.errorCode !== 'SECURE_TEXT_FIELD_BLOCKED' &&
      rpcRes.errorCode !== 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED' &&
      active()
    ) {
      if (!isCapture && (policy.autoEchoScreenshots || mode === 'trace')) await capture('after')
      const failure: GuiEvidenceItemDto = {
        id: randomUUID(),
        jobId: ctx.params.jobId,
        toolCallId,
        toolName,
        scenario: ctx.step?.scenario,
        stepId: ctx.step?.id,
        stepCount: ctx.step?.count,
        route: 'browser_dom',
        outcome: 'unverifiable',
        observation: 'missing',
        captureMode: mode,
        timingsMs,
        actionSummary: toolName + ' · ' + (rpcRes.errorCode ?? '执行失败'),
        mediaRefs,
        visionSent: false,
        createdAt: new Date().toISOString(),
      }
      ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, failure)
      ctx.params.traceHooks?.onEvidence?.(failure)
    }
    const errResult = makeErrorResult(rpcRes.errorCode ?? 'EMBEDDED_BROWSER_ERROR', rpcRes.error ?? '内置浏览器执行失败。')
    if (ctx.userPauseRequested && !ctx.revoked) {
      return await runEmbeddedHumanHandoffGate(
        ctx,
        { category: 'login', reason: '操作者在当前步骤执行期间点击了「暂停并接管」。' },
        { triggerSource: 'user_pause', priorResult: errResult },
      )
    }
    return errResult
  }

  const r = rpcRes.result ?? {}
  if (typeof r.url === 'string' && /^https?:\/\//i.test(r.url)) {
    const check = checkUrlAgainstOriginPolicy(r.url, ctx.effectivePolicy.blockedSites, {
      selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
      ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
    })
    if (check.decision !== 'allow') {
      const safe = sanitizeUrlForDisplay(r.url)
      const text = `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：动作后页面跳转至受限网站（${safe}），已截断页面快照。若属外部 SSO/登录认证，可调用 cua_request_human_handoff 交由操作者完成登录。`
      ctx.emitPolicyDenied(toolName, 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', text, args)
      return makeErrorResult('REDIRECT_OR_CROSS_ORIGIN_BLOCKED', text)
    }
    ctx.currentBrowserUrl = r.url
    ctx.lastSafeBusinessUrl = r.url
  }

  const content: CuaToolCallContentItem[] = []
  let savedFrame: string | undefined
  let visionSent = false

  if (isCapture && typeof r.dataBase64 === 'string') {
    const attachModel = args.attach_to_model !== false && ctx.effectivePolicy.effectiveVisionMode !== 'disabled'
    const archiveStart = Date.now()
    const archived = await archiveEmbeddedScreenshot(ctx, r.dataBase64, 'capture', attachModel)
    timingsMs.archive = Date.now() - archiveStart
    if (archived) {
      savedFrame = archived.file
      ctx.lastSafeBusinessThumbnail = archived.file
      mediaRefs.push({
        mediaId: archived.mediaId,
        file: archived.file,
        kind: 'capture',
        capturedAt: archived.capturedAt,
        mimeType: 'image/png',
        visionSent: attachModel,
      })
    }
    if (attachModel) {
      const encodeStart = Date.now()
      const prepared = prepareModelImagePayload(Buffer.from(r.dataBase64, 'base64'))
      timingsMs.encode = Date.now() - encodeStart
      visionSent = true
      content.push({ type: 'image', data: prepared.data, mimeType: prepared.mimeType })
    }
    const mediaTag = archived ? `（媒体引用：yss-media://${archived.mediaId}）` : ''
    content.push({
      type: 'text',
      text: `已采集内置浏览器页面截图（${sanitizeUrlForDisplay(typeof r.url === 'string' ? r.url : ctx.currentBrowserUrl)}）${mediaTag}。`,
    })
  } else if (rpcMethod === 'get_browser_state' && r.structured && typeof r.structured === 'object') {
    const struct = redactGuiUnknown(r.structured) as Record<string, unknown>
    r.structured = struct
    updateBrowserHandlesFromStructured(ctx, struct)
    const compact = compactObservation(ctx, struct, args, tabId)
    content.push({ type: 'text', text: compact })
    if (typeof r.screenshotBase64 === 'string') {
      const sendImg = ctx.effectivePolicy.effectiveVisionMode !== 'disabled' && Boolean(args.attach_screenshot)
      const archived = await archiveEmbeddedScreenshot(ctx, r.screenshotBase64, 'state', sendImg)
      if (archived) {
        savedFrame = archived.file
        ctx.lastSafeBusinessThumbnail = archived.file
        mediaRefs.push({
          mediaId: archived.mediaId,
          file: archived.file,
          kind: 'capture',
          capturedAt: archived.capturedAt,
          mimeType: 'image/png',
          visionSent: sendImg,
        })
      }
      if (sendImg) {
        const prepared = prepareModelImagePayload(Buffer.from(r.screenshotBase64, 'base64'))
        visionSent = true
        content.push({ type: 'image', data: prepared.data, mimeType: prepared.mimeType })
      }
    }
  } else if (rpcMethod === 'download' && typeof r.path === 'string') {
    const dlPath = r.path
    const dlName = typeof r.fileName === 'string' ? r.fileName : dlPath
    const dlBytes = typeof r.bytes === 'number' ? r.bytes : 0
    if (ctx.mediaStore.isOverQuota(0)) {
      content.push({
        type: 'text',
        text: `已下载 ${dlName}（${dlBytes} B），提示：当前工作台 GUI 媒体总占用已超过配额，请适时清理历史媒体。`,
      })
    }
    const ssFmt = detectSpreadsheetFormat(dlPath)
    const docFmt = detectWordFormat(dlPath)
    const hint = ssFmt
      ? `（检测到 ${ssFmt.toUpperCase()} 表格，可用 yss_spreadsheet_inspect 检视内容；路径：${dlPath}）`
      : docFmt
        ? `（检测到 DOCX 文档，可用 yss_word_inspect 检视内容；路径：${dlPath}）`
        : `（已落盘至本轮隔离下载目录：${dlPath}）`
    content.push({ type: 'text', text: `内置浏览器下载完成：${dlName}（${dlBytes} B）${hint}` })
  } else {
    content.push({ type: 'text', text: JSON.stringify(redactGuiUnknown(r)) })
  }

  // Observe after action if requested
  let observeOutcome: GuiEvidenceItemDto['outcome'] = 'confirmed'
  if (observeAfterRequested) {
    const readStart = Date.now()
    const afterRpc = active()
      ? await ctx.embeddedBridge.callRpc('get_browser_state', {
          conversationId: convId,
          partitionKey: ctx.activeBrowserPartitionKey,
          tabId,
          include_snapshot: true,
          include_screenshot: false,
        })
      : undefined
    timingsMs.observe = Date.now() - readStart
    if (afterRpc?.ok && active() && afterRpc.result?.structured && typeof afterRpc.result.structured === 'object') {
      const struct = redactGuiUnknown(afterRpc.result.structured) as Record<string, unknown>
      const afterUrl = typeof struct.url === 'string' ? struct.url : undefined
      if (afterUrl) {
        const chk = checkUrlAgainstOriginPolicy(afterUrl, ctx.effectivePolicy.blockedSites, {
          selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
          ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
        })
        if (chk.decision === 'allow') {
          ctx.currentBrowserUrl = afterUrl
          ctx.lastSafeBusinessUrl = afterUrl
          r.structured = struct
          updateBrowserHandlesFromStructured(ctx, struct)
          content.push({ type: 'text', text: `【动作后页面状态】\n${compactObservation(ctx, struct, {}, tabId)}` })
        } else {
          observeOutcome = 'refused'
          const reason = `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：动作后页面跳转至受限网站（${sanitizeUrlForDisplay(afterUrl)}），已截断页面快照。若属 SSO 登录认证，可调用 cua_request_human_handoff。`
          ctx.emitPolicyDenied(toolName, 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED', reason, args)
          content.push({ type: 'text', text: reason })
        }
      }
    }
  }

  const page = r.structured as Record<string, unknown> | undefined
  const read = rpcMethod === 'get_browser_state' || observeAfterRequested
  const verified =
    read &&
    !!page &&
    !page.degraded &&
    !page.error &&
    typeof page.url === 'string' &&
    [page.refs, page.content_refs].some((refs) => Array.isArray(refs) && refs.length > 0)
  if (read && !verified && observeOutcome === 'confirmed') {
    observeOutcome = 'unverifiable'
    content.push({ type: 'text', text: '未取得有效页面观测。请重新读页确认，不要重放已执行的动作。' })
  }
  const revision = page ? observationVersion(page) : ctx.step?.revision
  const unchanged = revision && revision === ctx.lastPageRevision
  ctx.consecutiveReads = unchanged && !mutation ? (ctx.consecutiveReads ?? 0) + 1 : 0
  ctx.lastPageRevision = revision
  const salient =
    page && Array.isArray(page.content_refs)
      ? page.content_refs
          .filter((n) => ['heading', 'dialog', 'alert', 'alertdialog', 'status'].includes(n.role))
          .map((n) => [n.role, n.name])
      : []
  const checkpoint = page ? JSON.stringify([page.url, salient]) : undefined
  const keyChange = verified && !args.query && !args.scope_ref && checkpoint !== ctx.lastCheckpoint
  const auto =
    mode === 'visual'
      ? mutation || !unchanged || args.checkpoint === true
      : mode === 'smart' && (rpcMethod === 'navigate' || keyChange || args.checkpoint === true || ctx.step?.checkpoint)
  const wantFrame =
    isCapture || mode === 'trace' || (policy.autoEchoScreenshots && (auto || observeOutcome === 'unverifiable'))
  if (!savedFrame && wantFrame && !isCapture && observeOutcome !== 'refused') {
    const shot = await capture(mutation ? 'after' : 'capture')
    savedFrame = shot?.file
    if (!savedFrame && active()) content.push({ type: 'text', text: '未取得本步截图，视觉状态未验证。' })
  }
  if (ctx.step && wantFrame && !savedFrame) ctx.step.missingFrame = true
  if (savedFrame && keyChange) ctx.lastCheckpoint = checkpoint
  timingsMs.total = Date.now() - (ctx.step?.started ?? started)
  if (ctx.step && mutation) timingsMs.locate = started - ctx.step.started
  if (!ctx.step) {
    appendStepBudgetReminder(ctx.guiCallCount, content)
    if (ctx.consecutiveReads === 2)
      content.push({ type: 'text', text: '页面连续观测无变化，请改用定向查询，或汇总未验证项。' })
  }
  const evidence: GuiEvidenceItemDto = {
    id: randomUUID(),
    jobId: ctx.params.jobId,
    toolCallId,
    toolName,
    actionSummary: `${toolName}${ctx.currentBrowserUrl ? ` · ${sanitizeUrlForDisplay(ctx.currentBrowserUrl)}` : ''}`,
    outcome: observeOutcome,
    captureMode: mode,
    timingsMs,
    revision,
    actionExecuted: mutation,
    observation: read ? (verified ? 'verified' : 'missing') : undefined,
    stepId: ctx.step?.id,
    scenario: ctx.step?.scenario,
    stepCount: ctx.step?.count,
    ...(mode === 'trace' && rpcMethod === 'click' && typeof r.x === 'number' && typeof r.y === 'number'
      ? { clickPoint: { x: r.x, y: r.y } }
      : {}),
    recordedPartial: wantFrame && (!savedFrame || (mode === 'trace' && mutation && !before)),
    route: 'browser_dom',
    executionCarrier: ctx.executionCarrier,
    executionCarrierLabel: ctx.executionCarrier ? EMBEDDED_BROWSER_CARRIER_LABELS[ctx.executionCarrier] : undefined,
    visionSent,
    visionReason: visionSent ? 'on_demand_model' : savedFrame ? 'local_echo_only' : undefined,
    beforeImageFile: before?.file ?? savedFrame,
    afterImageFile: mutation ? savedFrame : undefined,
    capturedAt: mediaRefs[0]?.capturedAt,
    mediaRefs: mediaRefs.length > 0 ? mediaRefs : undefined,
    ...(rpcMethod === 'download' && typeof r.fileName === 'string'
      ? {
          downloads: [
            {
              fileName: r.fileName,
              bytes: typeof r.bytes === 'number' ? r.bytes : 0,
              origin: sanitizeUrlForDisplay(ctx.currentBrowserUrl),
            },
          ],
        }
      : {}),
    createdAt: new Date().toISOString(),
  }
  ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, evidence)
  ctx.params.traceHooks?.onEvidence?.(evidence)

  const toolResult: CuaToolCallResult = {
    ok: observeOutcome === 'confirmed',
    ...(observeOutcome !== 'confirmed' ? { isError: true, errorCode: 'OBSERVATION_UNAVAILABLE' } : {}),
    content,
    structured: r,
    rawText: content.map((c) => c.text ?? '').join('\n'),
  }

  // Two-phase user pause: if user clicked Pause while this atomic step was in-flight, enter handoff now!
  if (ctx.userPauseRequested) {
    return await runEmbeddedHumanHandoffGate(
      ctx,
      { category: 'login', reason: '操作者在当前步骤执行期间点击了「暂停并接管」。' },
      { triggerSource: 'user_pause', priorResult: toolResult },
    )
  }

  return toolResult
}
