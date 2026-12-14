import { randomUUID } from 'node:crypto'
import { EMBEDDED_BROWSER_CARRIER_LABELS, type EmbeddedBrowserExecutionCarrier } from '../../../../protocol/contracts/embedded-browser.js'
import { resolve } from 'node:path'
import { inspectBitmapBuffer, mimeToImageExt, prepareModelImagePayload } from '../../../../kernel/image-processor.js'
import type {
  GuiEvidenceItemDto,
  GuiEvidenceMediaRefDto,
} from '../../../../protocol/contracts/gui-control.js'
import {
  checkUrlAgainstOriginPolicy,
  type AppIdentityInput,
} from '../../domain/gui-control-policy.js'
import { sanitizeUrlForDisplay } from '../../domain/gui-handoff-policy.js'
import type {
  CuaToolCallContentItem,
  CuaToolCallResult,
} from '../../infrastructure/cua-client.js'
import {
  redactGuiSecretString,
  redactGuiUnknown,
} from '../../../capability-tools/index.js'
import { isTaskTabResponse, restrictedBrowserUrl } from './gui-browser-response.js'
import { formatCompactBrowserState } from './gui-tool-pack.js'
import type { GuiFilteredFramesResult, GuiRoundContext } from './gui-types.js'

function inferMimeFromFileName(file: string): string {
  const lower = file.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  return 'image/png'
}

export async function finalizeRecordingArtifacts(
  ctx: GuiRoundContext,
  cleanupOpts?: { crashed?: boolean },
): Promise<void> {
  if (!ctx.recordingActive) return
  ctx.recordingActive = false
  const segIndex = ctx.recordingSegmentIndex || 1
  const segDir = ctx.activeRecordingDir || ctx.roundDir
  try {
    const liveRec = await ctx.client.getRecordingState(ctx.activeMode)
    if (
      liveRec.active &&
      liveRec.outputDir &&
      (resolve(liveRec.outputDir) === resolve(segDir) || resolve(liveRec.outputDir) === resolve(ctx.roundDir))
    ) {
      await ctx.client.callTool(
        ctx.activeMode,
        'stop_recording',
        { session: ctx.sessionTag },
        { timeoutMs: 8000 },
      )
    }
  } catch {
    // ignore on crash/shutdown
  }
  ctx.mediaStore.redactRecordingMetadataInDir(segDir)
  const scanned = ctx.mediaStore.scanRecordingArtifacts(ctx.params.jobId, segDir)
  if (scanned.afterFrames.length > 0 || scanned.clickFrames.length > 0 || scanned.videoFile || cleanupOpts?.crashed) {
    const mediaRefs: GuiEvidenceMediaRefDto[] = []
    for (let i = 0; i < scanned.afterFrames.length; i += 1) {
      const f = scanned.afterFrames[i]!
      mediaRefs.push({
        mediaId: `cua_rec_s${segIndex}_after_${i + 1}`,
        file: f.file,
        kind: 'after',
        capturedAt: f.capturedAt,
        mimeType: inferMimeFromFileName(f.file),
        visionSent: false,
      })
    }
    for (let i = 0; i < scanned.clickFrames.length; i += 1) {
      const f = scanned.clickFrames[i]!
      mediaRefs.push({
        mediaId: `cua_rec_s${segIndex}_click_${i + 1}`,
        file: f.file,
        kind: 'click',
        capturedAt: f.capturedAt,
        mimeType: inferMimeFromFileName(f.file),
        visionSent: false,
      })
    }
    const segLabel = segIndex > 1 ? `（第 ${segIndex} 段）` : ''
    const recEvidence: GuiEvidenceItemDto = {
      id: randomUUID(),
      jobId: ctx.params.jobId,
      toolName: 'cua_recording',
      actionSummary: cleanupOpts?.crashed
        ? `守护进程异常中断，已保存部分轨迹${segLabel}`
        : `轨迹录制已归档${segLabel}（${scanned.afterFrames.length} 帧后置图 / ${scanned.clickFrames.length} 帧落点图${scanned.videoFile ? ' / 含轨迹视频' : ''}）`,
      outcome: cleanupOpts?.crashed ? 'partial' : 'confirmed',
      visionSent: false,
      visionReason: 'recording_archive',
      ...(scanned.afterFrames.length > 0 ? { afterImageFile: scanned.afterFrames[scanned.afterFrames.length - 1]!.file } : {}),
      ...(scanned.clickFrames.length > 0 ? { clickImageFile: scanned.clickFrames[scanned.clickFrames.length - 1]!.file } : {}),
      ...(scanned.videoFile ? { videoFile: scanned.videoFile } : {}),
      ...(mediaRefs.length > 0 ? { mediaRefs } : {}),
      recordedPartial: Boolean(cleanupOpts?.crashed),
      videoInactiveReason: scanned.videoFile ? undefined : ctx.videoInactiveReason,
      capturedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }
    ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, recEvidence)
    ctx.params.traceHooks?.onEvidence?.(recEvidence)
  }
}

export function filterVisionAndArchiveFrames(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  driverResult: CuaToolCallResult,
): GuiFilteredFramesResult {
  ctx.stepCounter += 1
  const stepNumber = ctx.stepCounter
  let savedFrame: string | undefined
  let clickFrame: string | undefined
  let firstCapturedAt: string | undefined
  const archivedFrames: Array<{
    mediaId: string
    file: string
    kind: 'before' | 'click' | 'capture'
    capturedAt: string
    mimeType: string
    buffer: Buffer
  }> = []
  const imageBlocks: Array<{ block: CuaToolCallContentItem; buffer: Buffer }> = []
  const textBlocks: CuaToolCallContentItem[] = []

  for (let i = 0; i < driverResult.content.length; i += 1) {
    const block = driverResult.content[i]!
    if (block.type === 'image' && block.data) {
      const buf = Buffer.from(block.data, 'base64')
      let ext: 'png' | 'jpg' | 'webp' | 'gif' = mimeToImageExt(block.mimeType ?? 'image/png')
      let realMime = block.mimeType ?? 'image/png'
      try {
        const info = inspectBitmapBuffer(buf)
        ext = info.ext
        realMime = info.mimeType
      } catch {
        // Fall back to declared mimeType
      }
      const capturedAt = new Date().toISOString()
      if (!firstCapturedAt) firstCapturedAt = capturedAt
      try {
        const fileName = `step-${String(stepNumber).padStart(3, '0')}-${i}.${ext}`
        const saved = ctx.mediaStore.saveFrameBuffer(ctx.params.jobId, fileName, buf)
        const mediaId = `cua_f_${String(stepNumber).padStart(3, '0')}_${i}`
        const kind: 'before' | 'click' | 'capture' =
          toolName === 'cua_capture_screenshot'
            ? 'capture'
            : !savedFrame
              ? 'before'
              : 'click'
        if (!savedFrame) savedFrame = saved
        else if (!clickFrame) clickFrame = saved
        archivedFrames.push({ mediaId, file: saved, kind, capturedAt, mimeType: realMime, buffer: buf })
      } catch {
        // quota cap hit; preserve existing frames
      }
      imageBlocks.push({ block: { ...block, mimeType: realMime }, buffer: buf })
    } else {
      textBlocks.push({
        type: 'text',
        text: redactGuiSecretString(block.text ?? ''),
      })
    }
  }

  if (driverResult.structured && Object.keys(driverResult.structured).length > 0) {
    const redactedStruct = redactGuiUnknown(driverResult.structured) as Record<string, unknown>
    const useRawJson = Boolean(args.include_raw_json)
    const isBrowserStateStructured =
      toolName === 'cua_get_browser_state' &&
      !useRawJson &&
      (Array.isArray(redactedStruct.refs) ||
        Array.isArray(redactedStruct.action_refs) ||
        Array.isArray(redactedStruct.content_refs) ||
        Array.isArray(redactedStruct.tabs))

    let serialized = ''
    if (isBrowserStateStructured) {
      serialized = formatCompactBrowserState(redactedStruct, 8_000)
    } else {
      try {
        serialized = JSON.stringify(redactedStruct)
      } catch {
        serialized = ''
      }
      const maxChars = useRawJson ? 48_000 : 12_000
      if (serialized.length > maxChars) {
        serialized = `${serialized.slice(0, maxChars)}\n... (structured payload truncated at ${maxChars} chars; use query/scope_ref to narrow)`
      }
    }
    if (serialized) {
      const existingText = textBlocks.map(b => b.text ?? '').join('\n')
      if (!existingText.includes(serialized.slice(0, Math.min(100, serialized.length)))) {
        textBlocks.push({
          type: 'text',
          text: serialized,
        })
      }
    }
  }

  if (archivedFrames.length > 0) {
    const refsList = archivedFrames.map(f => `yss-media://${f.mediaId}`).join('、')
    textBlocks.push({
      type: 'text',
      text: `【本轮截图已归档】可使用 Markdown 图片语法 ![截图说明](yss-media://${archivedFrames[0]!.mediaId}) 在回复中直接向用户展示本帧效果（全部逻辑标识：${refsList}）。`,
    })
  }

  const degraded = Boolean(driverResult.structured?.degraded)
  const suspectedNoop = Boolean(driverResult.structured?.suspected_noop)
  const explicitlyRequested =
    Boolean(args.attach_screenshot)
    || (toolName === 'cua_capture_screenshot' && args.attach_to_model !== false)

  const buildMediaRefs = (sent: boolean): GuiEvidenceMediaRefDto[] =>
    archivedFrames.map((f, idx) => ({
      mediaId: f.mediaId,
      file: f.file,
      kind: f.kind,
      capturedAt: f.capturedAt,
      mimeType: f.mimeType,
      visionSent: sent && idx === 0,
    }))

  if (ctx.effectivePolicy.effectiveVisionMode === 'disabled') {
    const notice =
      ctx.effectivePolicy.visionDowngradeReason === 'text_only_model'
        ? '【纯语义降级】当前模型不支持视觉输入，已自动剥离窗口截图（本机仍保留截图回显）；遇 degraded: true 禁止盲猜像素坐标，请诚实报告能力受限。'
        : '【纯语义脱敏模式】当前会话已开启「禁止传图给模型」，已剥离窗口截图（本机仍保留截图回显供人类核对）；遇 degraded: true 禁止盲猜像素坐标。'
    if (imageBlocks.length > 0 || degraded || suspectedNoop || explicitlyRequested) {
      textBlocks.push({ type: 'text', text: notice })
    }
    return {
      content: textBlocks,
      visionSent: false,
      visionReason: ctx.effectivePolicy.visionDowngradeReason ?? 'disabled',
      savedFrame,
      clickFrame,
      capturedAt: firstCapturedAt,
      mediaRefs: buildMediaRefs(false),
    }
  }

  const shouldAttach = imageBlocks.length > 0 && (explicitlyRequested || degraded || suspectedNoop)
  if (!shouldAttach) {
    return {
      content: textBlocks,
      visionSent: false,
      visionReason: 'semantic_only_step',
      savedFrame,
      clickFrame,
      capturedAt: firstCapturedAt,
      mediaRefs: buildMediaRefs(false),
    }
  }

  const firstImage = imageBlocks[0]!
  let checkpointBlock: CuaToolCallContentItem = firstImage.block
  try {
    const prepared = prepareModelImagePayload(firstImage.buffer)
    checkpointBlock = {
      type: 'image',
      data: prepared.data,
      mimeType: prepared.mimeType,
    }
  } catch {
    // Keep original block if compression fails
  }

  return {
    content: [...textBlocks, checkpointBlock],
    visionSent: true,
    visionReason: degraded ? 'degraded_fallback' : suspectedNoop ? 'suspected_noop' : 'explicit_checkpoint',
    savedFrame,
    clickFrame,
    capturedAt: firstCapturedAt,
    mediaRefs: buildMediaRefs(true),
  }
}

function saveEchoImageToFiltered(
  ctx: GuiRoundContext,
  imgBlock: CuaToolCallContentItem,
  filtered: GuiFilteredFramesResult,
): void {
  if (!imgBlock.data) return
  const buf = Buffer.from(imgBlock.data, 'base64')
  let ext: 'png' | 'jpg' | 'webp' | 'gif' = mimeToImageExt(imgBlock.mimeType ?? 'image/png')
  let realMime = imgBlock.mimeType ?? 'image/png'
  try {
    const info = inspectBitmapBuffer(buf)
    ext = info.ext
    realMime = info.mimeType
  } catch {
    // fallback
  }
  const echoCapturedAt = new Date().toISOString()
  const fileName = `step-${String(ctx.stepCounter).padStart(3, '0')}-echo.${ext}`
  const saved = ctx.mediaStore.saveFrameBuffer(ctx.params.jobId, fileName, buf)
  const mediaId = `cua_echo_${String(ctx.stepCounter).padStart(3, '0')}`
  filtered.savedFrame = saved
  filtered.capturedAt = echoCapturedAt
  filtered.visionSent = false
  filtered.visionReason = 'local_echo_only'
  filtered.mediaRefs.push({
    mediaId,
    file: saved,
    kind: 'capture',
    capturedAt: echoCapturedAt,
    mimeType: realMime,
    visionSent: false,
  })
}

export async function maybeEchoKeyNodeScreenshot(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
  driverResOk: boolean,
  observeAfterOriginBlocked: boolean,
  filtered: GuiFilteredFramesResult,
): Promise<void> {
  // FR-04.2: Key-node automatic local screenshot echo (ONLY after final Origin & observe_after pass;
  // NEVER sent to model; silently skipped on quota full or unavailable background capture)
  if (
    !ctx.effectivePolicy.autoEchoScreenshots ||
    !driverResOk ||
    observeAfterOriginBlocked ||
    filtered.savedFrame ||
    ctx.mediaStore.isOverQuota(0)
  ) {
    return
  }

  const isBrowserKeyNode =
    (toolName === 'cua_browser_navigate' || toolName === 'cua_get_browser_state') &&
    Boolean(ctx.activeBrowserTargetId && ctx.activeBrowserTabId)
  const isNativeKeyNode = toolName === 'cua_get_window_state' && Boolean(args.window_id || args.app_id)

  if (isBrowserKeyNode) {
    try {
      const echoRes = await ctx.client.callTool(
        ctx.activeMode,
        'get_browser_state',
        {
          target_id: ctx.activeBrowserTargetId,
          tab_id: ctx.activeBrowserTabId,
          include_screenshot: true,
          include_accessibility_tree: false,
          session: ctx.sessionTag,
        },
        { expectedGeneration: ctx.boundGeneration, timeoutMs: 8_000 },
      )
      if (ctx.attachedExistingChrome && (!echoRes.structured || !isTaskTabResponse(ctx, echoRes.structured))) return
      if (echoRes.structured && restrictedBrowserUrl(ctx, echoRes.structured)) return
      const echoUrl =
        typeof echoRes.structured?.url === 'string'
          ? echoRes.structured.url
          : typeof (echoRes.structured?.page as Record<string, unknown> | undefined)?.url === 'string'
            ? String((echoRes.structured!.page as Record<string, unknown>).url)
            : ctx.currentBrowserUrl
      const echoOriginOk = !echoUrl || checkUrlAgainstOriginPolicy(echoUrl, ctx.effectivePolicy.blockedSites, {
        selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
        ephemeralPreviewOrigin: ctx.effectivePolicy.ephemeralPreviewOrigin,
      }).decision === 'allow'
      if (echoRes.ok && echoOriginOk) {
        const imgBlock = echoRes.content.find(c => c.type === 'image' && c.data)
        if (imgBlock) saveEchoImageToFiltered(ctx, imgBlock, filtered)
      }
    } catch {
      // Silent skip on background capture failure or quota cap
    }
  } else if (isNativeKeyNode) {
    try {
      const echoRes = await ctx.client.callTool(
        ctx.activeMode,
        'get_window_state',
        {
          ...(args.window_id !== undefined ? { window_id: args.window_id } : {}),
          ...(args.app_id !== undefined ? { app_id: args.app_id } : {}),
          include_screenshot: true,
          include_accessibility_tree: false,
          session: ctx.sessionTag,
        },
        { expectedGeneration: ctx.boundGeneration, timeoutMs: 8_000 },
      )
      if (echoRes.ok) {
        const imgBlock = echoRes.content.find(c => c.type === 'image' && c.data)
        if (imgBlock) saveEchoImageToFiltered(ctx, imgBlock, filtered)
      }
    } catch {
      // Silent skip — NEVER request foreground for auto-echo!
    }
  }
}

export function recordPrepareEvidence(
  ctx: GuiRoundContext,
  carrier: EmbeddedBrowserExecutionCarrier,
  summary: string,
  toolCallId?: string,
  outcome: 'confirmed' | 'partial' = 'confirmed',
): void {
  const evidence: GuiEvidenceItemDto = {
    id: randomUUID(),
    jobId: ctx.params.jobId,
    toolCallId,
    toolName: 'cua_browser_prepare',
    actionSummary: summary,
    outcome,
    route: 'browser_dom',
    executionCarrier: carrier,
    executionCarrierLabel: EMBEDDED_BROWSER_CARRIER_LABELS[carrier],
    createdAt: new Date().toISOString(),
  }
  ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, evidence)
  ctx.params.traceHooks?.onEvidence?.(evidence)
}

export function appendStepBudgetReminder(guiCallCount: number, content: CuaToolCallContentItem[]): void {
  // Soft step-budget convergence reminder (never hard-kills, gently prevents 45-step spirals)
  if (guiCallCount === 15) {
    content.push({
      type: 'text',
      text: '【步骤收敛提醒】本轮已执行 15 次 GUI 操作；若核心主路径已验证完毕，请优先汇总当前结论并结束本轮，扩展场景可列在结论末尾供用户追问。',
    })
  } else if (guiCallCount === 25 || (guiCallCount > 25 && guiCallCount % 10 === 0)) {
    content.push({
      type: 'text',
      text: `【强烈收敛提醒】本轮已执行 ${guiCallCount} 次 GUI 操作，耗时与上下文开销偏高！请立即停止扩展额外测试场景，优先汇总已核实结果并输出完整结论交付给用户。`,
    })
  }
}

export function recordGuiToolEvidence(
  ctx: GuiRoundContext,
  opts: {
    toolName: string
    driverToolName: string
    args: Record<string, unknown>
    driverRes: CuaToolCallResult
    filtered: GuiFilteredFramesResult
    targetApp?: AppIdentityInput
    downloadSummary?: GuiEvidenceItemDto['downloads']
    toolCallId?: string
  },
): CuaToolCallResult {
  const { toolName, driverToolName, args, driverRes, filtered, targetApp, downloadSummary, toolCallId } = opts
  const outcome: GuiEvidenceItemDto['outcome'] = !driverRes.ok
    ? 'partial'
    : driverRes.structured?.suspected_noop
      ? 'suspected_noop'
      : 'confirmed'
  const route: GuiEvidenceItemDto['route'] =
    args.delivery_mode === 'foreground'
      ? 'single_foreground'
      : driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state'
        ? 'browser_dom'
        : typeof args.x === 'number' && typeof args.y === 'number'
          ? 'pixel'
          : 'semantic'

  const evidence: GuiEvidenceItemDto = {
    id: randomUUID(),
    jobId: ctx.params.jobId,
    ...(toolCallId ? { toolCallId } : {}),
    toolName,
    actionSummary: redactGuiSecretString(
      `${toolName}${ctx.currentBrowserUrl ? ` · ${sanitizeUrlForDisplay(ctx.currentBrowserUrl)}` : targetApp?.name ? ` · ${targetApp.name}` : ''}`,
    ),
    outcome,
    route,
    visionSent: filtered.visionSent,
    visionReason: filtered.visionReason,
    beforeImageFile: filtered.savedFrame,
    clickImageFile: filtered.clickFrame,
    ...(filtered.capturedAt ? { capturedAt: filtered.capturedAt } : {}),
    ...(filtered.mediaRefs.length > 0 ? { mediaRefs: filtered.mediaRefs } : {}),
    downloads: downloadSummary,
    videoInactiveReason: ctx.videoInactiveReason,
    createdAt: new Date().toISOString(),
  }
  ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, evidence)
  ctx.params.traceHooks?.onEvidence?.(evidence)

  return {
    ...driverRes,
    content: filtered.content,
    rawText: filtered.content
      .filter(c => c.type === 'text')
      .map(c => c.text ?? '')
      .join('\n'),
  }
}
