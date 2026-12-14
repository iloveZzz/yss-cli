import {
  checkAppRedline,
  filterEnumeratedRecords,
  isNativeAppAllowlisted,
  type AppIdentityInput,
} from '../../domain/gui-control-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import type { GuiApprovalDecision, GuiRoundContext } from './gui-types.js'

export async function runForegroundApprovalGate(
  ctx: GuiRoundContext,
  opts: {
    toolName: string
    decisionReason: string
    actionDigest: string
    targetApp?: AppIdentityInput
    windowId?: string
  },
): Promise<{ blocked: CuaToolCallResult } | { blocked: null; acquiredTemporaryForegroundLease: boolean; mobile?: GuiApprovalDecision['mobile'] }> {
  const { toolName, decisionReason, targetApp, windowId } = opts
  const leaseRes = ctx.leases.acquireNativeDesktopLease(ctx.params)
  if (!leaseRes.ok) {
    return {
      blocked: {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: leaseRes.message }],
        rawText: leaseRes.message,
        errorCode: 'GUI_LEASE_CONFLICT',
      },
    }
  }
  const acquiredTemporaryForegroundLease = !ctx.acquiredNative
  ctx.activeRecord.waitingApproval = true
  ctx.leases.setNativeLeaseWaitingApproval(ctx.params.jobId, true)
  ctx.params.traceHooks?.onApprovalState?.({
    kind: 'single_foreground',
    state: 'waiting',
    label: '等待单次切前台审批',
    detail: decisionReason,
  })

  const approval = await ctx.params.requestApproval({
    kind: 'single_foreground',
    toolName,
    reason: decisionReason,
    summary: `请求对目标窗口执行单步前台动作（${toolName}）；短暂激活窗口并可能影响输入焦点，等待期间继续持有桌面控制租约。`,
    assistantName: ctx.params.assistantName,
    targetAppName: targetApp?.name ?? undefined,
    targetAppId: targetApp?.appId ?? undefined,
    targetWindowTitle: targetApp?.title ?? undefined,
    targetWindowId: windowId,
    actionDigest: opts.actionDigest,
  })

  ctx.activeRecord.waitingApproval = false
  ctx.leases.setNativeLeaseWaitingApproval(ctx.params.jobId, false)

  if (approval.decision === 'denied') {
    if (acquiredTemporaryForegroundLease) {
      ctx.leases.releaseNativeLeaseIfOwned(ctx.params.jobId)
    }
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'single_foreground',
      state: 'denied',
      label: '已拒绝（保持后台）',
      detail: approval.reason ?? '操作者拒绝切前台，原轮继续保持后台模式。',
    })
    return {
      blocked: {
        ok: false,
        isError: false,
        content: [{ type: 'text', text: '已拒绝（保持后台）：操作者拒绝了本次切前台请求，请保持后台执行其他允许操作或诚实说明阻塞，严禁静默重试。' }],
        rawText: '已拒绝（保持后台）',
        errorCode: 'USER_DENIED_FOREGROUND',
      },
    }
  }

  if (approval.decision === 'invalidated') {
    if (acquiredTemporaryForegroundLease) {
      ctx.leases.releaseNativeLeaseIfOwned(ctx.params.jobId)
    }
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'single_foreground',
      state: 'invalidated',
      label: '已失效',
      detail: approval.reason ?? '原单次切前台批准已失效，保持零执行。',
    })
    return {
      blocked: {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `原批准已失效（零投递）：${approval.reason ?? '轮次条件已变化'}` }],
        rawText: `原批准已失效：${approval.reason ?? '轮次条件已变化'}`,
        errorCode: 'APPROVAL_INVALIDATED',
      },
    }
  }

  // Cross-timepoint pre-execution re-verify (FR-04.4)
  const recheck = ctx.params.reverifyBeforeExecute()
  let windowStillAlive = !approval.mobile
  if (windowId) {
    const liveWins = await ctx.client.callTool(
      ctx.activeMode,
      'list_windows',
      { session: ctx.sessionTag },
      { expectedGeneration: ctx.boundGeneration, timeoutMs: 5000 },
    ).catch(error => {
      if (!approval.mobile) throw error
      return null
    })
    if (liveWins?.ok && Array.isArray(liveWins.structured?.windows)) {
      const found = (liveWins.structured.windows as Array<Record<string, unknown>>).find(
        w => String(w.window_id ?? w.id ?? '') === windowId,
      )
      if (!found) {
        windowStillAlive = false
      } else if (
        targetApp?.pid &&
        typeof found.pid === 'number' &&
        found.pid !== targetApp.pid
      ) {
        windowStillAlive = false
      } else if (approval.mobile && targetApp?.pid && found.pid === targetApp.pid &&
          !!targetApp.appId && found.title === targetApp.title &&
          isNativeAppAllowlisted(targetApp, ctx.effectivePolicy)) {
        // Some drivers expose only PID + title. Resolve the bundle live, never from the earlier cache.
        let bundle = found.bundle_id ?? found.app_id ?? found.appId
        if (!bundle) {
          const apps = await ctx.client.callTool(ctx.activeMode, 'list_apps', {},
            { expectedGeneration: ctx.boundGeneration, timeoutMs: 5000 }).catch(() => null)
          if (apps?.ok && Array.isArray(apps.structured?.apps)) {
            const app = (apps.structured.apps as Array<Record<string, unknown>>).find(a => a.pid === found.pid)
            bundle = app?.bundle_id ?? app?.app_id ?? app?.appId
          }
        }
        windowStillAlive = bundle === targetApp.appId
      }
    }
  }

  if (
    ctx.revoked ||
    !recheck.ok ||
    ctx.sessionExpired ||
    ctx.client.getActiveGeneration(ctx.activeMode) !== ctx.boundGeneration ||
    !windowStillAlive
  ) {
    const invalidReason = !recheck.ok
      ? recheck.reason
      : ctx.sessionExpired
        ? '驱动会话空闲超时已回收'
        : !windowStillAlive
          ? '无法确认原应用、进程和目标窗口仍然一致'
          : '守护进程代次已变更或轮次已停止'
    if (acquiredTemporaryForegroundLease) {
      ctx.leases.releaseNativeLeaseIfOwned(ctx.params.jobId)
    }
    approval.mobile?.settle(false, invalidReason)
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'single_foreground',
      state: 'invalidated',
      label: '已失效',
      detail: invalidReason,
    })
    return {
      blocked: {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `原批准已失效（零投递）：${invalidReason}` }],
        rawText: `原批准已失效：${invalidReason}`,
        errorCode: 'APPROVAL_INVALIDATED',
      },
    }
  }

  if (approval.mobile) return { blocked: null, acquiredTemporaryForegroundLease, mobile: approval.mobile }
  ctx.params.traceHooks?.onApprovalState?.({
    kind: 'single_foreground',
    state: 'approved',
    label: '已批准（单次切前台）',
    detail: '已通过跨时点复核，仅执行当前单步动作，不升级整轮模式。',
  })
  return { blocked: null, acquiredTemporaryForegroundLease }
}

export function prepareDesktopDriverArgs(
  driverToolName: string,
  driverArgs: Record<string, unknown>,
  knownWin?: AppIdentityInput & { isIsolatedBrowser?: boolean },
): void {
  if (driverToolName === 'list_windows') {
    if (typeof driverArgs.app_id === 'string' && !driverArgs.app) {
      driverArgs.app = driverArgs.app_id
    }
    delete driverArgs.app_id
  }
  if (driverToolName === 'get_window_state') {
    if ('attach_screenshot' in driverArgs) {
      driverArgs.include_screenshot = Boolean(driverArgs.attach_screenshot)
      delete driverArgs.attach_screenshot
    }
    delete driverArgs.app_id
  }
  // Normalize native G3 tool args to satisfy cua-driver 0.73.7 strict `additionalProperties: false` schemas
  if (driverToolName === 'launch_app') {
    if (typeof driverArgs.app_name === 'string' && !driverArgs.name) {
      driverArgs.name = driverArgs.app_name
    }
    delete driverArgs.app_name
    delete driverArgs.app_id
  }
  if (
    driverToolName === 'click' ||
    driverToolName === 'type_text' ||
    driverToolName === 'set_value' ||
    driverToolName === 'press_key' ||
    driverToolName === 'hotkey' ||
    driverToolName === 'scroll' ||
    driverToolName === 'drag' ||
    driverToolName === 'invoke_menu' ||
    driverToolName === 'set_window_frame'
  ) {
    if (typeof driverArgs.ref === 'string' && !driverArgs.element_token) {
      driverArgs.element_token = driverArgs.ref
    }
    delete driverArgs.ref
    delete driverArgs.app_id
    if (typeof driverArgs.window_id === 'string' && /^\d+$/.test(driverArgs.window_id)) {
      driverArgs.window_id = Number.parseInt(driverArgs.window_id, 10)
    }
    if (driverArgs.pid === undefined && knownWin?.pid !== undefined) {
      driverArgs.pid = knownWin.pid
    }
    if (driverToolName === 'invoke_menu' && driverArgs.menu_path && !driverArgs.path) {
      driverArgs.path = Array.isArray(driverArgs.menu_path)
        ? driverArgs.menu_path
        : String(driverArgs.menu_path)
            .split('>')
            .map(s => s.trim())
            .filter(Boolean)
      delete driverArgs.menu_path
    }
  }
  if (driverToolName === 'run_steps') {
    driverArgs.foreground_fallback = false
    driverArgs.delivery_mode = 'background'
    if (typeof driverArgs.app_id === 'string' && !driverArgs.app) {
      driverArgs.app = driverArgs.app_id
    }
    delete driverArgs.app_id
    delete driverArgs.stop_on_error
  }
}

export async function handleDesktopPostResponse(
  ctx: GuiRoundContext,
  driverToolName: string,
  driverRes: CuaToolCallResult,
  windowId?: string,
): Promise<CuaToolCallResult | null> {
  // Track background_unavailable (explicitly excluding automation_consent_required!)
  if (
    driverRes.errorCode === 'background_unavailable' ||
    driverRes.structured?.error_code === 'background_unavailable'
  ) {
    if (windowId) ctx.backgroundUnavailableWindows.add(windowId)
  }

  if (
    driverToolName === 'invoke_menu' &&
    (driverRes.errorCode === 'automation_consent_required' ||
      driverRes.structured?.error_code === 'automation_consent_required')
  ) {
    const msg =
      '系统「自动化（Automation）」权限未授予目标应用（automation_consent_required）。请在「系统设置 → 隐私与安全性 → 自动化」中授权，切勿将其误判为需切前台。'
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: msg }],
      structured: { ...(driverRes.structured ?? {}), error_code: 'automation_consent_required' },
      rawText: msg,
      errorCode: 'automation_consent_required',
    }
  }

  // Silent record stripping on list_apps / list_windows (FR-04.2 / RQ5)
  if (driverToolName === 'list_apps' && driverRes.ok && Array.isArray(driverRes.structured?.apps)) {
    const rawApps = driverRes.structured.apps as Array<Record<string, unknown>>
    const filtered = filterEnumeratedRecords(
      rawApps.map(a => ({
        ...a,
        appId: String(a.bundle_id ?? a.app_id ?? a.appId ?? ''),
        name: String(a.name ?? ''),
        pid: typeof a.pid === 'number' ? a.pid : undefined,
      })),
      ctx.getSelfIdentityContext(),
    ).filter(item => ctx.effectivePolicy.browserProfileMode !== 'attach_chrome' || isNativeAppAllowlisted(item, ctx.effectivePolicy))
    for (const a of filtered) {
      if (typeof a.pid === 'number' && a.appId) {
        ctx.knownAppsByPid.set(a.pid, { appId: a.appId, name: a.name })
      }
    }
    const payload = { apps: filtered }
    const text = JSON.stringify(payload, null, 2)
    return { ok: true, content: [{ type: 'text', text }], structured: payload, rawText: text }
  }

  if (driverToolName === 'list_windows' && driverRes.ok && Array.isArray(driverRes.structured?.windows)) {
    const rawWins = driverRes.structured.windows as Array<Record<string, unknown>>
    const needsPidLookup = rawWins.some(
      w => !w.bundle_id && !w.app_id && !w.appId && typeof w.pid === 'number' && !ctx.knownAppsByPid.has(w.pid),
    )
    if (needsPidLookup) {
      try {
        const appList = await ctx.client.callTool(
          ctx.activeMode,
          'list_apps',
          {},
          { expectedGeneration: ctx.boundGeneration, timeoutMs: 6000 },
        )
        if (appList.ok && Array.isArray(appList.structured?.apps)) {
          for (const rawApp of appList.structured.apps as Array<Record<string, unknown>>) {
            const pid = typeof rawApp.pid === 'number' ? rawApp.pid : undefined
            const appId = String(rawApp.bundle_id ?? rawApp.app_id ?? rawApp.appId ?? '')
            const name = String(rawApp.name ?? '')
            if (pid !== undefined && appId) {
              ctx.knownAppsByPid.set(pid, { appId, name })
            }
          }
        }
      } catch {
        // Fall back to raw window fields if app lookup fails
      }
    }
    const filtered = filterEnumeratedRecords(
      rawWins.map(w => {
        const pid = typeof w.pid === 'number' ? w.pid : undefined
        const byPid = pid !== undefined ? ctx.knownAppsByPid.get(pid) : undefined
        return {
          ...w,
          appId: String(w.bundle_id ?? w.app_id ?? w.appId ?? byPid?.appId ?? ''),
          name: String(w.app_name ?? w.name ?? byPid?.name ?? ''),
          title: String(w.title ?? ''),
          pid,
        }
      }),
      ctx.getSelfIdentityContext(),
    ).filter(item => ctx.effectivePolicy.browserProfileMode !== 'attach_chrome' || isNativeAppAllowlisted(item, ctx.effectivePolicy))
    for (const w of filtered) {
      const id = String((w as Record<string, unknown>).window_id ?? (w as Record<string, unknown>).id ?? '')
      if (id) {
        ctx.knownWindows.set(id, {
          appId: w.appId,
          name: w.name,
          title: w.title,
          pid: w.pid,
          isIsolatedBrowser: Boolean((w as Record<string, unknown>).is_isolated_browser),
        })
      }
    }
    const payload = { windows: filtered }
    const text = JSON.stringify(payload, null, 2)
    return { ok: true, content: [{ type: 'text', text }], structured: payload, rawText: text }
  }

  return null
}

export function checkPostResponseAppRedline(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  driverRes: CuaToolCallResult,
): CuaToolCallResult | null {
  // Also check app redline on returned window metadata (e.g. if window_id belonged to a denylist app)
  if (driverRes.structured && typeof driverRes.structured.bundle_id === 'string') {
    const postRedline = checkAppRedline(
      {
        appId: String(driverRes.structured.bundle_id),
        name: String(driverRes.structured.app_name ?? ''),
        title: String(driverRes.structured.title ?? ''),
        pid: typeof driverRes.structured.pid === 'number' ? driverRes.structured.pid : undefined,
      },
      ctx.getSelfIdentityContext(),
    )
    if (postRedline) {
      ctx.emitPolicyDenied(toolName, postRedline.redlineCode, postRedline.reason, args)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访 [${postRedline.redlineCode}]：${postRedline.reason}` }],
        rawText: `策略拒访 [${postRedline.redlineCode}]：${postRedline.reason}`,
        errorCode: postRedline.redlineCode,
      }
    }
  }
  return null
}
