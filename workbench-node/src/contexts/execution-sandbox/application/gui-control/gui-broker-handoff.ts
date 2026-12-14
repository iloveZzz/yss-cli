import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { redactGuiUnknown } from '../../../capability-tools/index.js'
import { checkUrlAgainstOriginPolicy } from '../../domain/gui-control-policy.js'
import {
  formatBrowserPersistenceInfo,
  sanitizeHandoffCategory,
  sanitizeHandoffModelText,
  sanitizeUrlForDisplay,
} from '../../domain/gui-handoff-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import { isTaskTabResponse, restrictedBrowserUrl } from './gui-browser-response.js'
import { updateBrowserHandlesFromStructured } from './gui-broker-browser.js'
import { finalizeRecordingArtifacts } from './gui-broker-media.js'
import { formatCompactBrowserState } from './gui-tool-pack.js'
import type { GuiRoundContext } from './gui-types.js'

const MAX_HANDOFFS_PER_ROUND = 3

function pickPermittedReturnedTab(
  ctx: GuiRoundContext,
  structured: Record<string, unknown>,
): { ok: true; tabId?: string; url: string } | { ok: false; externalOrigin?: string; isBlankOrInternal: boolean } {
  const selfWorkbenchPort = ctx.getSelfWorkbenchPort()
  const ephemeralPreviewOrigin = ctx.effectivePolicy.ephemeralPreviewOrigin
  const blockedSites = ctx.effectivePolicy.blockedSites

  const checkStrictBusinessUrl = (raw: unknown): { allowed: boolean; url: string; origin?: string; blank: boolean } => {
    if (typeof raw !== 'string') return { allowed: false, url: '', blank: true }
    const u = raw.trim()
    if (!u || u === 'about:blank' || /^chrome:\/\//i.test(u) || /^file:\/\//i.test(u)) {
      return { allowed: false, url: u, blank: true }
    }
    const check = checkUrlAgainstOriginPolicy(u, blockedSites, { selfWorkbenchPort, ephemeralPreviewOrigin })
    if (check.decision === 'allow') {
      return { allowed: true, url: u, blank: false }
    }
    let origin: string | undefined
    try {
      origin = new URL(u).origin
    } catch {
      origin = undefined
    }
    return { allowed: false, url: u, origin, blank: false }
  }

  const tabs = Array.isArray(structured.tabs)
    ? structured.tabs.filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    : []

  if (ctx.attachedExistingChrome) {
    const owned = tabs.find(t => String(t.tab_id ?? t.id) === ctx.activeBrowserTabId)
    const check = checkStrictBusinessUrl(owned?.url)
    if (!owned || !ctx.activeBrowserTabId || !check.allowed) return { ok: false, isBlankOrInternal: true }
    return { ok: true, tabId: ctx.activeBrowserTabId, url: check.url }
  }

  const reportedActiveTabId =
    typeof structured.active_tab_id === 'string' && structured.active_tab_id.trim()
      ? structured.active_tab_id.trim()
      : typeof structured.tab_id === 'string' && structured.tab_id.trim()
        ? structured.tab_id.trim()
        : undefined

  const nativeTitle = typeof structured.native_title === 'string' ? structured.native_title.trim() : ''
  const activeTab =
    tabs.find(t => t.active === true) ??
    (reportedActiveTabId
      ? tabs.find(t => String(t.tab_id ?? t.id ?? '').trim() === reportedActiveTabId)
      : undefined) ??
    (tabs.length === 1 ? tabs[0] : undefined) ??
    (nativeTitle
      ? tabs.find(t => typeof t.title === 'string' && t.title.trim() && nativeTitle.includes(t.title.trim()))
      : undefined)
  const activeUrl =
    typeof activeTab?.url === 'string'
      ? activeTab.url
      : typeof structured.url === 'string'
        ? structured.url
        : typeof structured.active_url === 'string'
          ? structured.active_url
          : undefined

  // Prefer active tab first: if an active tab was identified (even blank or external SSO),
  // NEVER fall back to scanning other tabs in the window!
  const activeCheck = checkStrictBusinessUrl(activeUrl)
  if (activeCheck.allowed) {
    const tid =
      typeof activeTab?.tab_id === 'string'
        ? activeTab.tab_id.trim()
        : typeof activeTab?.id === 'string'
          ? activeTab.id.trim()
          : reportedActiveTabId ?? ctx.activeBrowserTabId
    return { ok: true, tabId: tid, url: activeCheck.url }
  }

  // Only when NO active tab and NO top-level URL were reported (e.g., original tab closed during SSO popup flow),
  // look for a permitted non-blank tab; otherwise surface the first non-blank external origin accurately.
  let fallbackExternalOrigin = activeCheck.origin
  let fallbackBlank = activeCheck.blank
  if (!activeTab && !activeUrl && tabs.length > 0) {
    for (const tab of tabs) {
      const res = checkStrictBusinessUrl(tab.url)
      if (res.allowed) {
        const tid =
          typeof tab.tab_id === 'string'
            ? tab.tab_id.trim()
            : typeof tab.id === 'string'
              ? tab.id.trim()
              : undefined
        return { ok: true, tabId: tid, url: res.url }
      }
      if (!res.blank && res.origin && !fallbackExternalOrigin) {
        fallbackExternalOrigin = res.origin
        fallbackBlank = false
      }
    }
  }

  return {
    ok: false,
    externalOrigin: fallbackExternalOrigin,
    isBlankOrInternal: fallbackBlank,
  }
}

export async function runHumanBrowserHandoffGate(
  ctx: GuiRoundContext,
  args: Record<string, unknown>,
): Promise<CuaToolCallResult> {
  if (ctx.effectivePolicy.level !== 'G2' && ctx.effectivePolicy.level !== 'G3') {
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: '当前档位未开启受控浏览器，无法发起人工浏览器接管。' }],
      rawText: '当前档位不支持人工浏览器接管。',
      errorCode: 'LEVEL_INSUFFICIENT',
    }
  }

  if (!ctx.browserOpened || (!ctx.activeBrowserTargetId && ctx.activeBrowserPid === undefined)) {
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: '尚未绑定受控浏览器会话，请先调用 cua_browser_prepare 后再申请人工浏览器接管。' }],
      rawText: '尚未绑定受控浏览器会话。',
      errorCode: 'BROWSER_NOT_PREPARED',
    }
  }

  if (ctx.handoffCount >= MAX_HANDOFFS_PER_ROUND) {
    return {
      ok: false,
      isError: true,
      content: [
        {
          type: 'text',
          text: `本轮人工浏览器接管申请已达上限（最多 ${MAX_HANDOFFS_PER_ROUND} 次），已节流拦停。请结束本轮并向用户说明阻塞及替代方案（可附 A2UI 决策卡）。`,
        },
      ],
      rawText: '本轮人工浏览器接管申请已达上限。',
      errorCode: 'HANDOFF_LIMIT_EXCEEDED',
    }
  }
  ctx.handoffCount += 1

  const category = sanitizeHandoffCategory(args.category)
  const reason =
    sanitizeHandoffModelText(args.reason, 240) ||
    '页面停留在需要人工认证的入口（登录 / SSO / 验证码 / 密码输入），请在本机受控浏览器中完成登录。'
  const userActionHint = sanitizeHandoffModelText(args.user_action_hint ?? args.expected_url_hint, 200)

  // Mandatory pre-handoff recording seal (FR-02.2 / B-02): never record password managers, OTP, or external SSO!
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
    label: '等待人工浏览器接管',
    detail: `${persistence.persistenceLabel}${recordingSealedNote ? `；${recordingSealedNote}` : ''}`,
  })

  const payload = {
    kind: 'human_browser_handoff' as const,
    toolName: 'cua_request_human_handoff',
    reason,
    summary: reason,
    assistantName: ctx.params.assistantName,
    targetUrl: sanitizedUrl || undefined,
    handoffCategory: category,
    browserMode: ctx.effectivePolicy.browserProfileMode,
    profileName:
      ctx.effectivePolicy.browserProfileMode === 'isolated_named'
        ? (ctx.effectivePolicy.browserProfileName || 'default')
        : undefined,
    persistenceLabel: persistence.persistenceLabel,
    sanitizedUrl: sanitizedUrl || undefined,
    userActionHint: userActionHint || undefined,
    thumbnailMediaFile,
    expiresAt,
    recordingSealedNote,
    executionCarrier: ctx.executionCarrier ?? (ctx.attachedExistingChrome ? 'attached_chrome' : 'external_isolated'),
    triggerSource: 'model_request' as const,
  }

  const waitHandle = ctx.params.beginHandoffWait?.(payload, timeoutMs)

  const clearWaiting = () => {
    ctx.activeRecord.waitingApproval = false
    ctx.leases.setRoundLeaseWaitingState(ctx.params.jobId, false)
  }

  try {
    for (;;) {
      const decision = waitHandle
        ? await waitHandle.waitForAnswer()
        : await ctx.params.requestApproval(payload)

      if (decision.decision === 'timed_out') {
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('timed_out', `接管等待已超过 ${timeoutMinutes} 分钟上限，已自动释放浏览器与租约。`, recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: 'timed_out',
          label: '接管超时（已释放）',
          detail: `等待超过 ${timeoutMinutes} 分钟，已安全释放浏览器与租约，未执行任何未知动作。`,
        })
        return {
          ok: false,
          isError: false,
          content: [
            {
              type: 'text',
              text: `接管超时（已释放）：操作者在 ${timeoutMinutes} 分钟内未完成浏览器登录接管，工作台已自动安全释放受控浏览器与租约并撤回本轮 GUI 工具通道。请直接总结当前状态并结束本轮，切勿重试任何浏览器工具。`,
            },
          ],
          rawText: '接管超时（已释放）',
          errorCode: 'HANDOFF_TIMED_OUT',
        }
      }

      if (decision.decision === 'denied') {
        // Hard-revoke GUI channel & release browser + leases immediately on abandon (FR-02.4 / B-04)
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('denied', '已放弃接管（转替代方案），已立即释放浏览器与租约并撤回本轮 GUI 通道。', recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: 'denied',
          label: '已放弃接管（转替代方案）',
          detail: '操作者放弃现场登录，已立即释放浏览器与租约并硬撤回本轮 GUI 工具通道。',
        })
        return {
          ok: false,
          isError: false,
          content: [
            {
              type: 'text',
              text: '操作者已放弃现场登录接管；工作台已立即释放受控浏览器与租约，并硬撤回本轮全部 GUI 工具通道。请直接收尾总结当前阻塞事实，并按需在正文后附带精简的 ```a2ui 1.0 策略决策卡（提供 2–4 个替代方案，尊重用户纯文字偏好）。',
            },
          ],
          rawText: '已放弃接管（转替代方案）',
          errorCode: 'USER_ABANDONED_HANDOFF',
        }
      }

      if (decision.decision === 'invalidated') {
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('invalidated', decision.reason ?? '原人工接管等待已失效（零执行）。', recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: 'invalidated',
          label: '已失效',
          detail: decision.reason ?? '原人工接管等待已失效。',
        })
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: `原接管等待已失效（零执行）：${decision.reason ?? '轮次条件已变化'}` }],
          rawText: `原接管等待已失效：${decision.reason ?? '轮次条件已变化'}`,
          errorCode: 'HANDOFF_INVALIDATED',
        }
      }

      // Phase 1: Cross-timepoint liveness & session re-verification (FR-02.3)
      const recheck = ctx.params.reverifyBeforeExecute()
      if (!recheck.ok || ctx.sessionExpired) {
        const failReason = ctx.sessionExpired
          ? 'cua-driver 会话已超时回收或守护进程已换代。'
          : (recheck as { ok: false; reason: string }).reason
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('invalidated', failReason, recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: 'invalidated',
          label: '已失效',
          detail: failReason,
        })
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: `接管恢复前复检失效（零执行）：${failReason}` }],
          rawText: `接管复检失效：${failReason}`,
          errorCode: 'HANDOFF_INVALIDATED',
        }
      }

      // Phase 2: Blind probe of tabs & active URL (zero snapshot / zero screenshot) to recheck the website policy.
      // Per cua-driver contract: Mode 1 (bind) accepts { pid, window_id, session } WITHOUT include_snapshot/include_screenshot
      // and inherently returns only target_id + tabs[] metadata (zero DOM walk, zero screenshot).
      const probeArgs: Record<string, unknown> = { session: ctx.sessionTag }
      if (ctx.activeBrowserPid !== undefined && ctx.activeBrowserWindowId !== undefined) {
        probeArgs.pid = ctx.activeBrowserPid
        probeArgs.window_id = Number(ctx.activeBrowserWindowId)
      } else if (ctx.activeBrowserTargetId) {
        probeArgs.target_id = ctx.activeBrowserTargetId
        if (ctx.activeBrowserTabId) probeArgs.tab_id = ctx.activeBrowserTabId
      }

      let probeRes = await ctx.client.callTool(ctx.activeMode, 'get_browser_state', probeArgs, {
        expectedGeneration: ctx.boundGeneration,
        timeoutMs: 10_000,
      })
      // If original tab closed during SSO popup flow, retry without stale tab_id
      if (!ctx.attachedExistingChrome && (!probeRes.ok || !probeRes.structured) && ctx.activeBrowserTargetId && 'tab_id' in probeArgs) {
        const fallbackProbe: Record<string, unknown> = {
          target_id: ctx.activeBrowserTargetId,
          session: ctx.sessionTag,
        }
        probeRes = await ctx.client.callTool(ctx.activeMode, 'get_browser_state', fallbackProbe, {
          expectedGeneration: ctx.boundGeneration,
          timeoutMs: 10_000,
        })
      }

      if (!probeRes.ok || !probeRes.structured) {
        const lostReason =
          probeRes.errorCode === 'DAEMON_GENERATION_MISMATCH' || probeRes.errorCode === 'SESSION_EXPIRED'
            ? 'cua-driver 守护进程已换代或驱动会话已回收。'
            : '目标受控浏览器窗口已关闭或连接已断开。'
        clearWaiting()
        ctx.revoked = true
        await ctx.releaseBrowserAndLeases()
        waitHandle?.settleFinal('invalidated', lostReason, recordingSealedNote)
        ctx.params.traceHooks?.onApprovalState?.({
          kind: 'human_browser_handoff',
          state: 'invalidated',
          label: '已失效',
          detail: lostReason,
        })
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: `接管恢复前复检失效（零执行）：${lostReason}` }],
          rawText: `接管复检失效：${lostReason}`,
          errorCode: 'HANDOFF_INVALIDATED',
        }
      }

      const tabCheck = pickPermittedReturnedTab(ctx, probeRes.structured)
      if (!tabCheck.ok) {
        const localNotice = tabCheck.externalOrigin
          ? `当前页面仍停留在外部认证域 ${tabCheck.externalOrigin}，请完成跳转回到授权业务页后再点「我已完成，继续执行」，或选择放弃接管。`
          : '当前浏览器仍停留在空白页或内置页，请确认已回到授权业务页后再点「我已完成，继续执行」，或选择放弃接管。'
        const redactedNotice = tabCheck.externalOrigin
          ? '当前页面仍停留在受限页面，等待本机操作者完成跳转回到授权业务页后继续。'
          : '当前浏览器仍停留在空白页或内置页，等待本机操作者回到授权业务页后继续。'
        if (waitHandle) {
          waitHandle.reopenPending(localNotice, redactedNotice)
          continue
        }
        clearWaiting()
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: localNotice }],
          rawText: localNotice,
          errorCode: 'HANDOFF_STILL_EXTERNAL',
        }
      }

      // Phase 2 passed: rebind permitted tab, clear waiting, optionally resume recording, capture compact snapshot!
      updateBrowserHandlesFromStructured(ctx, probeRes.structured, tabCheck.url)
      if (tabCheck.tabId) ctx.activeBrowserTabId = tabCheck.tabId
      ctx.currentBrowserUrl = tabCheck.url
      ctx.lastSafeBusinessUrl = tabCheck.url

      clearWaiting()

      let postRecNote = recordingSealedNote
      if (hadActiveRecording && ctx.effectivePolicy.recordTrace) {
        const reacquired = await ctx.leases.tryReacquireRecorderLease(
          ctx.activeMode,
          ctx.params,
          ctx.effectivePolicy.recordVideo,
        )
        if (reacquired.ok) {
          const nextSeg = (ctx.recordingSegmentIndex || 1) + 1
          const nextSegDir = join(ctx.roundDir, 'segments', `seg-${String(nextSeg).padStart(2, '0')}`)
          mkdirSync(nextSegDir, { recursive: true, mode: 0o700 })
          const restarted = await ctx.client.callTool(
            ctx.activeMode,
            'start_recording',
            {
              session: ctx.sessionTag,
              output_dir: nextSegDir,
              record_video: ctx.effectivePolicy.recordVideo,
            },
            { expectedGeneration: ctx.boundGeneration, timeoutMs: 8000 },
          )
          if (restarted.ok) {
            ctx.recordingSegmentIndex = nextSeg
            ctx.activeRecordingDir = nextSegDir
            ctx.recordingActive = true
            postRecNote = `接管前录屏已封口（接管期零录屏），恢复后已开启第 ${nextSeg} 段录制。`
          } else {
            ctx.leases.releaseRecorderLeaseIfOwned(ctx.params.jobId)
            postRecNote = '接管前录屏已封口；恢复后段录制启动失败，已保留前段轨迹与后续脱敏步骤截图。'
          }
        } else {
          postRecNote = '接管前录屏已封口；接管后段未续录（录制器已被占用），已保留前段轨迹与后续脱敏步骤截图。'
        }
      }

      const resumedDisplayUrl = sanitizeUrlForDisplay(tabCheck.url)
      waitHandle?.settleFinal(
        'approved',
        `已接管完成（继续执行），已回到允许访问的页面 ${resumedDisplayUrl}${postRecNote ? `；${postRecNote}` : ''}`,
        postRecNote,
      )
      ctx.params.traceHooks?.onApprovalState?.({
        kind: 'human_browser_handoff',
        state: 'approved',
        label: '已接管完成（继续执行）',
        detail: `复检通过，已回到允许访问的页面 ${resumedDisplayUrl}${postRecNote ? `；${postRecNote}` : ''}`,
      })

      // Fetch fresh compact semantic_v2 snapshot of the permitted business page
      // MUST filter unrelated tabs & redact secrets before exposing to LLM (P0-5 / AC-07)!
      let compactSnapshotText = ''
      if (ctx.activeBrowserTargetId && ctx.activeBrowserTabId) {
        const snapRes = await ctx.client.callTool(
          ctx.activeMode,
          'get_browser_state',
          {
            target_id: ctx.activeBrowserTargetId,
            tab_id: ctx.activeBrowserTabId,
            snapshot_format: 'semantic_v2',
            include_screenshot: false,
            session: ctx.sessionTag,
          },
          { expectedGeneration: ctx.boundGeneration, timeoutMs: 12_000 },
        )
        if (snapRes.ok && snapRes.structured && isTaskTabResponse(ctx, snapRes.structured) &&
            !restrictedBrowserUrl(ctx, snapRes.structured) &&
            checkUrlAgainstOriginPolicy(String(snapRes.structured.url ?? tabCheck.url), ctx.effectivePolicy.blockedSites, {
              selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
            }).decision === 'allow') {
          updateBrowserHandlesFromStructured(ctx, snapRes.structured, tabCheck.url)
          const sanitizedStruct = redactGuiUnknown(snapRes.structured) as Record<string, unknown>
          compactSnapshotText = formatCompactBrowserState(sanitizedStruct)
        }
      }

      const resumeText = [
        `人工浏览器接管已完成，恢复前安全复检通过（当前已回到允许访问的页面：${sanitizeUrlForDisplay(tabCheck.url)}）。`,
        `浏览器模式：${persistence.persistenceLabel}`,
        ...(postRecNote ? [`录制状态：${postRecNote}`] : []),
        ...(compactSnapshotText ? ['', '【当前页面紧凑语义快照】', compactSnapshotText] : []),
      ].join('\n')

      return {
        ok: true,
        content: [{ type: 'text', text: resumeText }],
        structured: {
          resumed: true,
          url: sanitizeUrlForDisplay(tabCheck.url),
          target_id: ctx.activeBrowserTargetId,
          tab_id: ctx.activeBrowserTabId,
          persistenceMode: persistence.persistenceMode,
          persistenceLabel: persistence.persistenceLabel,
          ...(postRecNote ? { recordingNote: postRecNote } : {}),
        },
        rawText: resumeText,
      }
    }
  } catch (err) {
    clearWaiting()
    ctx.revoked = true
    await ctx.releaseBrowserAndLeases().catch(() => undefined)
    const msg = err instanceof Error ? err.message : String(err)
    waitHandle?.settleFinal('invalidated', msg, recordingSealedNote)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `人工浏览器接管异常中止：${msg}` }],
      rawText: msg,
      errorCode: 'HANDOFF_FAILED',
    }
  }
}
