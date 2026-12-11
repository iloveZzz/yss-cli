import { randomUUID } from 'node:crypto'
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
  extractExactHttpOrigin,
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
import { runHumanBrowserHandoffGate } from './gui-broker-handoff.js'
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

  if (effectivePolicy.recordTrace) {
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
    const blockedOrigin =
      redlineCode === 'OUT_OF_WHITELIST_ORIGIN' && typeof args.url === 'string'
        ? (extractExactHttpOrigin(args.url, getSelfWorkbenchPort()) ?? undefined)
        : undefined
    params.traceHooks?.onPolicyDenied?.({ toolName, redlineCode, reason, argsSummary, blockedOrigin })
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

  const activeRecord: ActiveGuiRoundRecord = {
    jobId: params.jobId,
    conversationId: params.conversationId,
    conversationTitle: params.conversationTitle,
    assistantId: params.assistantId,
    assistantName: params.assistantName,
    level: effectivePolicy.level,
    waitingApproval: false,
    startedAt: new Date().toISOString(),
    focusBrowser: () => focusBrowserImpl(),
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
    return await focusMacBrowserWindow({
      pid: ctx.activeBrowserPid,
      isChrome: ctx.attachedExistingChrome,
    })
  }

  const releaseBrowserAndLeases = async (cleanupOpts?: { crashed?: boolean }) => {
    if (ctx.ephemeralPreview) {
      await ctx.ephemeralPreview.close().catch(() => undefined)
      ctx.ephemeralPreview = undefined
    }

    // Stop recording ONLY if active recording belongs to THIS round's output directory (FR-01.3 / AC-11)
    await finalizeRecordingArtifacts(ctx, cleanupOpts)

    if (ctx.browserOpened) {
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
      // Safe detach-only contract (FR-05.2 / B-01): NEVER close or terminate user's personal Google Chrome!
      if (!wasAttachedChrome) {
        // For driver-owned isolated_named Chromium, send graceful SIGTERM before end_session so Chrome flushes
        // SQLite Cookies and LevelDB localStorage cleanly to its persistent profile directory (instead of SIGKILL data loss).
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
            // Process already exited or unavailable; proceed to end_session
          }
        }
        await client
          .callTool(activeMode, 'end_session', { session: sessionTag }, { timeoutMs: 5000 })
          .catch(() => undefined)
      }
    }

    leases.releaseRoundLeases(params.jobId, acquiredProfileKey)
  }
  ctx.releaseBrowserAndLeases = () => releaseBrowserAndLeases()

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

  const cleanupStagingDir = () => {
    try {
      if (existsSync(roundStagingDir)) {
        rmSync(roundStagingDir, { recursive: true, force: true })
      }
    } catch {
      // Best-effort staging cleanup on round exit.
    }
  }

  const cleanup = async (cleanupOpts?: { crashed?: boolean }) => {
    ctx.revoked = true
    clearInterval(keepaliveTimer)
    leases.deleteActiveRound(params.jobId)
    await releaseBrowserAndLeases(cleanupOpts)
    cleanupStagingDir()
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

    // Governed human browser handoff gate (FR-02)
    if (toolName === 'cua_request_human_handoff') {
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

    // FR-03.1 (secondary path): Clean-close & release all leases on runtime macOS TCC permission revocation (zero deadlock!)
    if (!driverRes.ok && isRuntimeTccPermissionError(driverRes.errorCode, driverRes.rawText)) {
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
