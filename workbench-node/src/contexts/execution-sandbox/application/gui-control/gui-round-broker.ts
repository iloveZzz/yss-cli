import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  EffectiveGuiControlPolicy,
  GuiEvidenceItemDto,
  GuiHostingMode,
} from '../../../../protocol/contracts/gui-control.js'
import {
  evaluateGuiToolPolicy,
  getGovernedGuiGuide,
  type AppIdentityInput,
  type GuiRedlineCode,
  type SelfIdentityContext,
} from '../../domain/gui-control-policy.js'
import {
  isRuntimeTccPermissionError,
  sanitizePolicyArgsForTrace,
} from '../../domain/gui-handoff-policy.js'
import type {
  CuaDriverClient,
  CuaToolCallResult,
} from '../../infrastructure/cua-client.js'
import { focusMacBrowserWindow } from '../../infrastructure/cua-mac-helpers.js'
import type { EphemeralPrototypePreviewServer } from '../../infrastructure/gui-prototype-preview.js'
import {
  redactGuiSecretString,
  redactGuiUnknown,
  type GuiMediaStore,
} from '../../../capability-tools/index.js'
import {
  handleBrowserObserveAfter,
  handleBrowserPostResponse,
  handleBrowserPrepare,
  prepareBrowserDriverArgs,
} from './gui-broker-browser.js'
import {
  checkPostResponseAppRedline,
  handleDesktopPostResponse,
  prepareDesktopDriverArgs,
  runForegroundApprovalGate,
} from './gui-broker-desktop.js'
import {
  handleSpreadsheetInspect,
  handleSpreadsheetWrite,
  isPathInsideDir,
  realpathOrResolve,
  runUploadApprovalGate,
} from './gui-broker-files.js'
import {
  handleEmbeddedBrowserPrepare,
  handleEmbeddedBrowserTool,
  runEmbeddedHumanHandoffGate,
} from './gui-broker-embedded.js'
import type { EmbeddedBrowserBridge } from '../../infrastructure/embedded-browser-bridge.js'
import { runHumanBrowserHandoffGate } from './gui-broker-handoff.js'
import {
  appendStepBudgetReminder,
  filterVisionAndArchiveFrames,
  finalizeRecordingArtifacts,
  maybeEchoKeyNodeScreenshot,
  recordGuiToolEvidence,
} from './gui-broker-media.js'
import { runBrowserScenario } from './browser-scenario.js'
import { buildGuiToolDefinitions, prototypeRequest } from './gui-tool-pack.js'
import type {
  ActiveGuiRoundRecord,
  GuiRoundBroker,
  GuiRoundBrokerParams,
  GuiRoundContext,
  GuiRoundLeaseHooks,
} from './gui-types.js'

export interface CreateGuiRoundBrokerInit {
  readonly dataDir: string
  readonly mediaStore: GuiMediaStore
  readonly client: CuaDriverClient
  readonly embeddedBridge?: EmbeddedBrowserBridge
  readonly useEmbeddedBrowser: boolean
  readonly skipCuaDriver: boolean
  readonly params: GuiRoundBrokerParams
  readonly activeMode: GuiHostingMode
  readonly boundGeneration: number
  readonly effectivePolicy: EffectiveGuiControlPolicy
  readonly roundDir: string
  readonly downloadsDir: string
  readonly acquiredNative: boolean
  readonly acquiredProfileKey?: string
  readonly acquiredDriverProfileName?: string
  readonly ephemeralPreview?: EphemeralPrototypePreviewServer
  readonly leases: GuiRoundLeaseHooks
  readonly getSelfWorkbenchPort: () => number | null
  readonly getSelfIdentityContext: () => SelfIdentityContext
  readonly getDriverKernelEnforcesManifest: () => boolean
}

export async function createGuiRoundBroker(init: CreateGuiRoundBrokerInit): Promise<GuiRoundBroker> {
  const {
    dataDir,
    mediaStore,
    client,
    embeddedBridge,
    useEmbeddedBrowser,
    skipCuaDriver,
    params,
    activeMode,
    boundGeneration,
    effectivePolicy,
    roundDir,
    downloadsDir,
    acquiredNative,
    acquiredProfileKey,
    acquiredDriverProfileName,
    leases,
    getSelfWorkbenchPort,
    getSelfIdentityContext,
    getDriverKernelEnforcesManifest,
  } = init

  const sessionTag = `yss-round-${params.jobId}-${randomUUID().slice(0, 8)}`
  let recordingActive = false
  let recordingSegmentIndex = 1
  const initialRecordingDir = join(roundDir, 'segments', 'seg-01')
  let videoInactiveReason: string | undefined

  if (effectivePolicy.recordTrace && !skipCuaDriver) {
    mkdirSync(initialRecordingDir, { recursive: true, mode: 0o700 })
    const startRec = await client.callTool(
      activeMode,
      'start_recording',
      {
        session: sessionTag,
        output_dir: initialRecordingDir,
        record_video: effectivePolicy.recordVideo,
      },
      { expectedGeneration: boundGeneration },
    )
    if (startRec.ok) {
      recordingActive = true
      if (effectivePolicy.recordVideo && startRec.structured?.video_active === false) {
        videoInactiveReason =
          typeof startRec.structured.video_inactive_reason === 'string'
            ? startRec.structured.video_inactive_reason
            : '系统版本或录屏接口不支持视频录制，已保留逐帧前后截图与点击落点图。'
      }
    } else {
      videoInactiveReason = startRec.rawText || '录制器启动失败'
    }
  }

  const roundStagingDir = join(
    tmpdir(),
    'yss-cua-staging',
    params.jobId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || randomUUID(),
  )
  const roundStagingFiles = new Set<string>()

  const emitPolicyDenied = (
    toolName: string,
    redlineCode: GuiRedlineCode,
    reason: string,
    args: Record<string, unknown>,
  ) => {
    const safeArgs = sanitizePolicyArgsForTrace(args, redlineCode === 'SECURE_TEXT_FIELD_BLOCKED')
    const argsSummary = redactGuiSecretString(JSON.stringify(redactGuiUnknown(safeArgs))).slice(0, 300)
    params.traceHooks?.onPolicyDenied?.({ toolName, redlineCode, reason, argsSummary })
    const evidence: GuiEvidenceItemDto = {
      id: randomUUID(),
      jobId: params.jobId,
      toolName,
      actionSummary: reason,
      outcome: 'refused',
      route: 'policy_denied',
      redlineCode,
      createdAt: new Date().toISOString(),
    }
    mediaStore.appendEvidenceItem(params.jobId, evidence)
    params.traceHooks?.onEvidence?.(evidence)
  }

  let cleanupImpl: (cleanupOpts?: { crashed?: boolean }) => Promise<void> = async () => undefined
  let focusBrowserImpl: () => Promise<{ ok: boolean; message: string }> = async () => ({
    ok: false,
    message: '尚未绑定受控浏览器窗口。',
  })
  let pauseHandoffImpl: (
    action?: 'pause' | 'cancel',
  ) => Promise<{ ok: boolean; message: string; state: 'paused_immediately' | 'pause_pending_atomic_step' | 'resumed' }> = async () => ({
    ok: false,
    message: '当前轮次不支持主动暂停接管。',
    state: 'paused_immediately',
  })

  const activeRecord: ActiveGuiRoundRecord & { waitingApproval: boolean } = {
    jobId: params.jobId,
    conversationId: params.conversationId,
    conversationTitle: params.conversationTitle,
    assistantId: params.assistantId,
    assistantName: params.assistantName,
    level: effectivePolicy.level,
    waitingApproval: false,
    startedAt: new Date().toISOString(),
    focusBrowser: () => focusBrowserImpl(),
    requestUserPauseHandoff: action => pauseHandoffImpl(action),
    cleanup: opts => cleanupImpl(opts),
  }

  const ctx: GuiRoundContext = {
    dataDir,
    mediaStore,
    client,
    embeddedBridge,
    useEmbeddedBrowser,
    skipCuaDriver,
    params,
    activeMode,
    boundGeneration,
    effectivePolicy,
    sessionTag,
    roundDir,
    downloadsDir,
    roundStagingDir,
    roundStagingFiles,
    acquiredNative,
    acquiredProfileKey,
    acquiredDriverProfileName,
    activeRecord,
    leases,
    getSelfWorkbenchPort,
    getSelfIdentityContext,
    getDriverKernelEnforcesManifest,
    emitPolicyDenied,
    ephemeralPreview: init.ephemeralPreview,
    recordingActive,
    recordingSegmentIndex,
    activeRecordingDir: initialRecordingDir,
    videoInactiveReason,
    knownWindows: new Map<string, AppIdentityInput & { isIsolatedBrowser?: boolean }>(),
    knownAppsByPid: new Map<number, { appId: string; name: string }>(),
    backgroundUnavailableWindows: new Set<string>(),
    browserOpened: false,
    attachedExistingChrome: false,
    activeBrowserTabs: [],
    observedBrowserRefs: new Map(),
    handoffCount: 0,
    revoked: false,
    sessionExpired: false,
    stepCounter: 0,
    guiCallCount: 0,
    releaseBrowserAndLeases: async () => undefined,
  }

  focusBrowserImpl = async () => {
    if (!ctx.browserOpened) {
      return { ok: false, message: '当前轮次尚未打开受控浏览器窗口。' }
    }
    if (ctx.useEmbeddedBrowser && ctx.embeddedBridge) {
      const rpc = await ctx.embeddedBridge.callRpc('focus_tab', {
        conversationId: params.conversationId ?? params.jobId,
        tabId: ctx.activeBrowserTabId,
      })
      return { ok: rpc.ok, message: typeof rpc.result?.message === 'string' ? rpc.result.message : (rpc.error ?? '已聚焦内置浏览器。') }
    }
    return await focusMacBrowserWindow({
      pid: ctx.activeBrowserPid,
      isChrome: ctx.attachedExistingChrome,
    })
  }

  pauseHandoffImpl = async (action = 'pause') => {
    if (!ctx.useEmbeddedBrowser || !ctx.embeddedBridge || !ctx.browserOpened) {
      return { ok: false, message: '当前轮次未使用内置浏览器或尚未打开页面。', state: 'paused_immediately' }
    }
    if (action === 'cancel') {
      if (ctx.activeRecord.waitingApproval) {
        return { ok: false, message: '当前轮次已进入正式人工接管挂起，请点击「我已完成，继续执行」或「放弃接管」。', state: 'paused_immediately' }
      }
      ctx.userPauseRequested = false
      await ctx.embeddedBridge.callRpc('set_control_state', {
        conversationId: params.conversationId ?? params.jobId,
        jobId: params.jobId,
        tabId: ctx.activeBrowserTabId,
        state: 'bot_driving',
        actionSummary: '操作者已取消暂停，恢复执行',
      })
      return { ok: true, message: '已取消暂停并交回 Bot 控制权。', state: 'resumed' }
    }
    if (ctx.activeRecord.waitingApproval) {
      return { ok: true, message: '当前轮次已处于人工接管挂起态，请直接操作内置浏览器后点击继续。', state: 'paused_immediately' }
    }
    ctx.handoffEpoch = (ctx.handoffEpoch ?? 0) + 1
    ctx.userPauseRequested = true
    if (ctx.inFlightEmbeddedTool) {
      return { ok: true, message: '已收到暂停请求，当前原子动作落定后将立即切入人工接管态。', state: 'pause_pending_atomic_step' }
    }
    await ctx.embeddedBridge.callRpc('set_control_state', {
      conversationId: params.conversationId ?? params.jobId,
      jobId: params.jobId,
      tabId: ctx.activeBrowserTabId,
      state: 'human_handoff',
      handoffReason: '操作者已主动暂停并接管内置浏览器（思考间隙闸门已就位）。',
      triggerSource: 'user_pause',
    })
    return { ok: true, message: '已立即解锁内置浏览器供你接管；后续模型动作将被安全拦截等待你确认继续。', state: 'paused_immediately' }
  }

  const releaseBrowserAndLeases = async (cleanupOpts?: { crashed?: boolean }) => {
    ctx.prototype?.release?.()
    ctx.prototype = undefined
    const closedPreviewOrigin = ctx.ephemeralPreview?.origin
    if (ctx.ephemeralPreview) {
      await ctx.ephemeralPreview.close().catch(() => undefined)
      ctx.ephemeralPreview = undefined
    }

    if (!skipCuaDriver) {
      await finalizeRecordingArtifacts(ctx, cleanupOpts)
    }

    if (ctx.browserOpened) {
      if (ctx.useEmbeddedBrowser) {
        ctx.browserOpened = false
        await ctx.embeddedBridge
          ?.callRpc('release_round', {
            conversationId: params.conversationId ?? params.jobId,
            jobId: params.jobId,
            closedPreviewOrigin,
          })
          .catch(() => undefined)
      } else {
        const wasAttachedChrome = ctx.attachedExistingChrome
        const isolatedNamedPid =
          !wasAttachedChrome &&
          ctx.effectivePolicy.browserProfileMode === 'isolated_named' &&
          typeof ctx.activeBrowserPid === 'number' &&
          ctx.activeBrowserPid > 1
            ? ctx.activeBrowserPid
            : undefined
        ctx.browserOpened = false
        ctx.attachedExistingChrome = false
        if (!wasAttachedChrome) {
          if (isolatedNamedPid !== undefined) {
            try {
              process.kill(isolatedNamedPid, 'SIGTERM')
              const deadline = Date.now() + 1800
              while (Date.now() < deadline) {
                await new Promise(resolveWait => setTimeout(resolveWait, 100))
                try {
                  process.kill(isolatedNamedPid, 0)
                } catch {
                  break
                }
              }
            } catch {
              // ignore
            }
          }
          await client
            .callTool(activeMode, 'end_session', { session: sessionTag }, { timeoutMs: 5000 })
            .catch(() => undefined)
        }
      }
    }

    leases.releaseRoundLeases(params.jobId, acquiredProfileKey)
  }
  ctx.releaseBrowserAndLeases = () => releaseBrowserAndLeases()

  const unsubEmbeddedDisconnect = useEmbeddedBrowser && embeddedBridge
    ? embeddedBridge.onDisconnected((reason) => {
        if (ctx.revoked) return
        ctx.revoked = true
        leases.deleteActiveRound(params.jobId)
        params.onFatalHostDisconnect?.(reason)
        void releaseBrowserAndLeases({ crashed: true })
      })
    : null

  const keepaliveTimer = !skipCuaDriver
    ? setInterval(() => {
        if (ctx.revoked) return
        void client
          .callTool(activeMode, 'get_session', { session: sessionTag }, { expectedGeneration: boundGeneration, timeoutMs: 5000 })
          .then(res => {
            if (res.errorCode === 'SESSION_EXPIRED' || res.errorCode === 'DAEMON_GENERATION_MISMATCH') {
              ctx.sessionExpired = true
            }
          })
          .catch(() => undefined)
      }, 90_000)
    : null
  keepaliveTimer?.unref?.()

  const cleanupStagingDir = () => {
    try {
      if (existsSync(roundStagingDir)) {
        rmSync(roundStagingDir, { recursive: true, force: true })
      }
    } catch {
      // Best-effort staging cleanup on round exit.
    }
  }

  const cleanup = async (cleanupOpts?: { crashed?: boolean; switching?: boolean }) => {
    ctx.revoked = true
    unsubEmbeddedDisconnect?.()
    if (keepaliveTimer) clearInterval(keepaliveTimer)
    leases.deleteActiveRound(params.jobId)
    await releaseBrowserAndLeases(cleanupOpts)
    if (!cleanupOpts?.switching) cleanupStagingDir()
  }
  cleanupImpl = cleanup

  leases.registerActiveRound(activeRecord)

  const toolDefinitions = buildGuiToolDefinitions(effectivePolicy, {
    driverKernelEnforcesManifest: getDriverKernelEnforcesManifest(),
    omitNativeDiscoveryTools: skipCuaDriver,
  })

  const invokeTool = async (
    toolName: string,
    rawArgs: Record<string, unknown>,
    toolCallId?: string,
    batchStep = false,
  ): Promise<CuaToolCallResult> => {
    if (ctx.batchActive && !batchStep) {
      const message = '当前场景仍在执行，请等本次结果再操作。'
      return { ok:false, isError:true, errorCode:'BROWSER_BUSY', rawText:message, content:[{type:'text',text:message}] }
    }
    if (ctx.revoked) {
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: '本轮 GUI 工具通道已撤回，禁止继续调用。' }],
        rawText: '本轮 GUI 工具通道已撤回。',
        errorCode: 'TOOL_CHANNEL_REVOKED',
      }
    }

    const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {}

    if (toolName === 'cua_browser_run_steps') {
      return runBrowserScenario(ctx, args, toolCallId, (name, step, id) => invokeTool(name, step, id, true))
    }
    // Governed guide (FR-02.3: never passthrough upstream get_guide)
    if (toolName === 'cua_get_guide') {
      const guideText = getGovernedGuiGuide(
        typeof args.topic === 'string' ? args.topic : undefined,
        effectivePolicy,
      )
      return {
        ok: true,
        content: [{ type: 'text', text: guideText }],
        rawText: guideText,
      }
    }

    // Governed spreadsheet inspect/write helpers (zero shell; bridges downloaded templates -> staged fixtures -> browser upload)
    if (toolName === 'cua_spreadsheet_inspect') {
      return handleSpreadsheetInspect(ctx, toolName, args)
    }
    if (toolName === 'cua_spreadsheet_write') {
      return handleSpreadsheetWrite(ctx, toolName, args)
    }

    // Browser prepare helper
    if (toolName === 'cua_browser_prepare') {
      const request = prototypeRequest(params, args)
      if (request.error) {
        ctx.emitPolicyDenied(toolName, 'BLOCKED_BROWSER_SITE', request.error, args)
        return { ok: false, isError: true, errorCode: 'POLICY_DENIED',
          content: [{ type: 'text', text: request.error }], rawText: request.error }
      }
      if (request.file) args.prototype_file = request.file
      if (ctx.useEmbeddedBrowser) {
        return await handleEmbeddedBrowserPrepare(ctx, toolName, args, toolCallId)
      }
      return await handleBrowserPrepare(ctx, toolName, args, toolCallId)
    }

    // Governed human browser handoff gate (FR-02)
    if (toolName === 'cua_request_human_handoff') {
      if (ctx.useEmbeddedBrowser) {
        return await runEmbeddedHumanHandoffGate(ctx, args)
      }
      return await runHumanBrowserHandoffGate(ctx, args)
    }

    // Resolve target app metadata from args or known windows cache
    const windowId = typeof args.window_id === 'string'
      ? args.window_id
      : typeof args.window_id === 'number' && Number.isFinite(args.window_id)
        ? String(args.window_id)
        : undefined
    const knownWin = windowId ? ctx.knownWindows.get(windowId) : undefined
    const targetApp: AppIdentityInput | undefined = knownWin
      ? knownWin
      : args.app_id || args.bundle_id || args.app_name
        ? {
            appId: String(args.app_id ?? args.bundle_id ?? ''),
            name: String(args.app_name ?? ''),
            pid: typeof args.pid === 'number' ? args.pid : undefined,
          }
        : undefined

    const decision = evaluateGuiToolPolicy(toolName, args, effectivePolicy, {
      ...getSelfIdentityContext(),
      targetApp,
      targetUrl: typeof args.url === 'string' ? args.url : ctx.currentBrowserUrl,
      targetIsIsolatedBrowser: knownWin?.isIsolatedBrowser,
      driverKernelEnforcesManifest: getDriverKernelEnforcesManifest(),
      priorBackgroundUnavailable: Boolean(windowId && ctx.backgroundUnavailableWindows.has(windowId)),
      isEmbeddedBrowser: ctx.useEmbeddedBrowser,
    })

    if (decision.decision === 'hard_deny') {
      emitPolicyDenied(toolName, decision.redlineCode, decision.reason, args)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访 [${decision.redlineCode}]：${decision.reason}` }],
        rawText: `策略拒访 [${decision.redlineCode}]：${decision.reason}`,
        errorCode: decision.redlineCode,
      }
    }

    // Upload batch policy + TOCTOU approval gate (FR-04.3 / AC-08)
    if (toolName === 'cua_browser_set_input_files') {
      const uploadBlocked = await runUploadApprovalGate(ctx, toolName, args)
      if (uploadBlocked) return uploadBlocked
    }

    // Single foreground approval gate (FR-04.3 / AC-08 / RQ2)
    let acquiredTemporaryForegroundLease = false
    let mobileApproval: import('./gui-types.js').GuiApprovalDecision['mobile']
    const actionDigest = () => createHash('sha256').update(JSON.stringify([toolName, args, targetApp])).digest('hex')
    let reviewedDigest = ''
    if (decision.decision === 'require_approval' && decision.approvalKind === 'single_foreground') {
      reviewedDigest = actionDigest()
      const fg = await runForegroundApprovalGate(ctx, {
        actionDigest: reviewedDigest,
        toolName,
        decisionReason: decision.reason,
        targetApp,
        windowId,
      })
      if (fg.blocked) return fg.blocked
      acquiredTemporaryForegroundLease = fg.acquiredTemporaryForegroundLease
      mobileApproval = fg.mobile
    }

    // Map the governed YSS tool to its cua-driver MCP name and sanitize arguments before dispatch.
    const rawDriverName = toolName.replace(/^cua_/, '')
    const isLightweightCapture = rawDriverName === 'capture_screenshot'
    const captureTarget: 'browser' | 'window' =
      args.target === 'window' || (args.target !== 'browser' && effectivePolicy.level === 'G1')
        ? 'window'
        : 'browser'
    const driverToolName = isLightweightCapture
      ? (captureTarget === 'window' ? 'get_window_state' : 'get_browser_state')
      : rawDriverName
    const observeAfterRequested =
      Boolean(args.observe_after) &&
      (driverToolName === 'browser_navigate' ||
        driverToolName === 'browser_click' ||
        driverToolName === 'browser_select')

    if (
      ctx.useEmbeddedBrowser &&
      (driverToolName.startsWith('browser_') ||
        driverToolName === 'get_browser_state' ||
        (isLightweightCapture && captureTarget === 'browser'))
    ) {
      return await handleEmbeddedBrowserTool(ctx, toolName, driverToolName, args, observeAfterRequested, toolCallId)
    }
    if (ctx.skipCuaDriver) {
      const reason = `当前轮次为纯 G2 桌面内置浏览器直通模式（未启动 cua-driver），不允许调用非内置浏览器工具 ${toolName}。`
      ctx.emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', reason, args)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访 [LEVEL_INSUFFICIENT]：${reason}` }],
        rawText: reason,
        errorCode: 'LEVEL_INSUFFICIENT',
      }
    }
    const driverArgs: Record<string, unknown> = {
      ...args,
      session: sessionTag,
    }
    delete driverArgs.observe_after
    delete driverArgs.since_revision
    delete driverArgs.checkpoint
    delete driverArgs.include_raw_json
    if (isLightweightCapture) {
      delete driverArgs.target
      delete driverArgs.attach_to_model
      delete driverArgs.reason
      driverArgs.include_screenshot = true
      driverArgs.include_accessibility_tree = false
    }

    prepareDesktopDriverArgs(driverToolName, driverArgs, knownWin)
    const browserArgError = await prepareBrowserDriverArgs(ctx, driverToolName, driverArgs)
    if (mobileApproval) {
      try {
        if (browserArgError || actionDigest() !== reviewedDigest || !ctx.params.reverifyBeforeExecute().ok ||
            ctx.revoked || ctx.sessionExpired || client.getActiveGeneration(activeMode) !== boundGeneration ||
            String(driverArgs.window_id) !== windowId || driverArgs.pid !== targetApp?.pid ||
            driverArgs.delivery_mode !== 'foreground') throw Error()
        mobileApproval.recheck()
      } catch {
        const detail = '窗口、操作、设备授信或执行条件已变化，本次未切换。'
        if (acquiredTemporaryForegroundLease) leases.releaseNativeLeaseIfOwned(params.jobId)
        mobileApproval.settle(false, detail)
        params.traceHooks?.onApprovalState?.({ kind: 'single_foreground', state: 'invalidated', label: '已失效', detail })
        return { ok: false, isError: true, content: [{ type: 'text', text: detail }],
          rawText: detail, errorCode: 'APPROVAL_INVALIDATED' }
      }
    }
    if (browserArgError) return browserArgError

    const driverRes = await client.callTool(activeMode, driverToolName, driverArgs, {
      expectedGeneration: boundGeneration,
    })
    ctx.guiCallCount += 1

    if (acquiredTemporaryForegroundLease) {
      leases.releaseNativeLeaseIfOwned(params.jobId)
    }

    const sessionExpired = driverRes.errorCode === 'SESSION_EXPIRED' || driverRes.errorCode === 'DAEMON_GENERATION_MISMATCH'
    const permissionLost = !driverRes.ok && isRuntimeTccPermissionError(driverRes.errorCode, driverRes.rawText)
    if (mobileApproval && (sessionExpired || permissionLost)) {
      const detail = '原桌面会话或系统权限已失效，请在原主机核对本次操作。'
      mobileApproval.settle(false, detail)
      params.traceHooks?.onApprovalState?.({ kind: 'single_foreground', state: 'invalidated', label: '已失效', detail })
    } else if (mobileApproval && driverRes.ok && !driverRes.isError) {
      const detail = '主机已核实并批准本次切前台，原操作已返回。'
      mobileApproval.settle(true, detail)
      params.traceHooks?.onApprovalState?.({ kind: 'single_foreground', state: 'approved', label: '已批准', detail })
    }
    if (sessionExpired) ctx.sessionExpired = true

    // FR-03.1 (secondary path): Clean-close & release all leases on runtime macOS TCC permission revocation (zero deadlock!)
    if (permissionLost) {
      const reason = `运行期检测到 macOS 系统权限（辅助功能/屏幕录制）缺失或被撤销：${driverRes.rawText.slice(0, 200)}。已安全收尾当前轮次并释放全部租约与受控浏览器，请在空闲态完成系统授权（嵌入式模式同步热重启换代）后开启新轮次。`
      ctx.revoked = true
      await releaseBrowserAndLeases()
      params.traceHooks?.onRuntimePermissionLost?.({
        toolName,
        reason,
        activeMode,
      })
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: reason }],
        rawText: reason,
        errorCode: 'RUNTIME_TCC_PERMISSION_LOST',
      }
    }

    const desktopEarly = await handleDesktopPostResponse(ctx, driverToolName, driverRes, windowId)
    if (desktopEarly) return desktopEarly

    const browserPost = handleBrowserPostResponse(ctx, toolName, driverToolName, args, driverRes)
    if (browserPost.blocked) return browserPost.blocked

    const postRedlineResult = checkPostResponseAppRedline(ctx, toolName, args, driverRes)
    if (postRedlineResult) return postRedlineResult

    const filtered = filterVisionAndArchiveFrames(ctx, toolName, args, driverRes)
    if (browserPost.downloadedGuidanceText) {
      filtered.content.push({ type: 'text', text: browserPost.downloadedGuidanceText })
    }

    let observeAfterOriginBlocked = false
    if (observeAfterRequested && driverRes.ok) {
      observeAfterOriginBlocked = await handleBrowserObserveAfter(ctx, toolName, args, filtered)
    }

    await maybeEchoKeyNodeScreenshot(ctx, toolName, args, driverRes.ok, observeAfterOriginBlocked, filtered)

    if (
      driverRes.ok &&
      !observeAfterOriginBlocked &&
      (driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state') &&
      filtered.savedFrame
    ) {
      ctx.lastSafeBusinessThumbnail = filtered.savedFrame
    }

    appendStepBudgetReminder(ctx.guiCallCount, filtered.content)

    return recordGuiToolEvidence(ctx, {
      toolName,
      driverToolName,
      args,
      driverRes,
      filtered,
      targetApp,
      downloadSummary: browserPost.downloadSummary,
      toolCallId,
    })
  }

  return {
    jobId: params.jobId,
    sessionTag,
    policy: effectivePolicy,
    toolDefinitions,
    ephemeralPreviewOrigin: ctx.ephemeralPreview?.origin,
    recordingActive,
    videoInactiveReason,
    downloadsDir,
    stagingDir: roundStagingDir,
    registerStagedFile: (filePath: string) => {
      const real = realpathOrResolve(filePath)
      if (isPathInsideDir(real, roundStagingDir)) {
        roundStagingFiles.add(real)
      }
    },
    invokeTool,
    cleanup,
  }
}
