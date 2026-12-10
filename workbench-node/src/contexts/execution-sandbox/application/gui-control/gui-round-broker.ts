import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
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
import type {
  CuaDriverClient,
  CuaToolCallResult,
} from '../../infrastructure/cua-client.js'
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
  appendStepBudgetReminder,
  filterVisionAndArchiveFrames,
  finalizeRecordingArtifacts,
  maybeEchoKeyNodeScreenshot,
  recordGuiToolEvidence,
} from './gui-broker-media.js'
import { buildGuiToolDefinitions } from './gui-tool-pack.js'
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
  readonly params: GuiRoundBrokerParams
  readonly activeMode: GuiHostingMode
  readonly boundGeneration: number
  readonly effectivePolicy: EffectiveGuiControlPolicy
  readonly roundDir: string
  readonly downloadsDir: string
  readonly acquiredNative: boolean
  readonly acquiredProfileKey?: string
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
    params,
    activeMode,
    boundGeneration,
    effectivePolicy,
    roundDir,
    downloadsDir,
    acquiredNative,
    acquiredProfileKey,
    leases,
    getSelfWorkbenchPort,
    getSelfIdentityContext,
    getDriverKernelEnforcesManifest,
  } = init

  const sessionTag = `yss-round-${params.jobId}-${randomUUID().slice(0, 8)}`
  let recordingActive = false
  let videoInactiveReason: string | undefined

  if (effectivePolicy.recordTrace) {
    const startRec = await client.callTool(
      activeMode,
      'start_recording',
      {
        session: sessionTag,
        output_dir: roundDir,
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
    const argsSummary = redactGuiSecretString(JSON.stringify(redactGuiUnknown(args))).slice(0, 300)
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

  const activeRecord: ActiveGuiRoundRecord = {
    jobId: params.jobId,
    conversationId: params.conversationId,
    conversationTitle: params.conversationTitle,
    assistantId: params.assistantId,
    assistantName: params.assistantName,
    level: effectivePolicy.level,
    waitingApproval: false,
    startedAt: new Date().toISOString(),
    cleanup: opts => cleanupImpl(opts),
  }

  const ctx: GuiRoundContext = {
    dataDir,
    mediaStore,
    client,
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
    activeRecord,
    leases,
    getSelfWorkbenchPort,
    getSelfIdentityContext,
    getDriverKernelEnforcesManifest,
    emitPolicyDenied,
    ephemeralPreview: init.ephemeralPreview,
    recordingActive,
    videoInactiveReason,
    knownWindows: new Map<string, AppIdentityInput & { isIsolatedBrowser?: boolean }>(),
    knownAppsByPid: new Map<number, { appId: string; name: string }>(),
    backgroundUnavailableWindows: new Set<string>(),
    browserOpened: false,
    attachedExistingChrome: false,
    activeBrowserTabs: [],
    revoked: false,
    sessionExpired: false,
    stepCounter: 0,
    guiCallCount: 0,
  }

  // 5-minute idle TTL keepalive timer (FR-07.1): ping every 90s via real `get_session` (valid additionalProperties:false schema)
  const keepaliveTimer = setInterval(() => {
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
  keepaliveTimer.unref?.()

  const cleanup = async (cleanupOpts?: { crashed?: boolean }) => {
    if (ctx.revoked) return
    ctx.revoked = true
    clearInterval(keepaliveTimer)
    leases.deleteActiveRound(params.jobId)

    if (ctx.ephemeralPreview) {
      await ctx.ephemeralPreview.close().catch(() => undefined)
      ctx.ephemeralPreview = undefined
    }

    // Stop recording ONLY if active recording belongs to THIS round's output directory (FR-01.3 / AC-11)
    await finalizeRecordingArtifacts(ctx, cleanupOpts)

    if (ctx.browserOpened) {
      ctx.browserOpened = false
      await client
        .callTool(activeMode, 'end_session', { session: sessionTag }, { timeoutMs: 5000 })
        .catch(() => undefined)
    }

    leases.releaseRoundLeases(params.jobId, acquiredProfileKey)

    try {
      if (existsSync(roundStagingDir)) {
        rmSync(roundStagingDir, { recursive: true, force: true })
      }
    } catch {
      // Best-effort staging cleanup on round exit.
    }
  }
  cleanupImpl = cleanup

  leases.registerActiveRound(activeRecord)

  const toolDefinitions = buildGuiToolDefinitions(effectivePolicy, {
    driverKernelEnforcesManifest: getDriverKernelEnforcesManifest(),
  })

  const invokeTool = async (
    toolName: string,
    rawArgs: Record<string, unknown>,
    toolCallId?: string,
  ): Promise<CuaToolCallResult> => {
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
      return await handleBrowserPrepare(ctx, toolName, args)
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
    if (decision.decision === 'require_approval' && decision.approvalKind === 'single_foreground') {
      const fg = await runForegroundApprovalGate(ctx, {
        toolName,
        decisionReason: decision.reason,
        targetApp,
        windowId,
      })
      if (fg.blocked) return fg.blocked
      acquiredTemporaryForegroundLease = fg.acquiredTemporaryForegroundLease
    }

    // Map YSS governed tool name -> cua-driver MCP tool name + sanitized args (aligned with cua-driver 0.73.7 strict schemas)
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
    const driverArgs: Record<string, unknown> = {
      ...args,
      session: sessionTag,
    }
    delete driverArgs.observe_after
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
    if (browserArgError) return browserArgError

    const driverRes = await client.callTool(activeMode, driverToolName, driverArgs, {
      expectedGeneration: boundGeneration,
    })
    ctx.guiCallCount += 1

    if (acquiredTemporaryForegroundLease) {
      leases.releaseNativeLeaseIfOwned(params.jobId)
    }

    if (driverRes.errorCode === 'SESSION_EXPIRED' || driverRes.errorCode === 'DAEMON_GENERATION_MISMATCH') {
      ctx.sessionExpired = true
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
