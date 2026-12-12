import {
  conversationGuiControlConfigSchema,
  defaultAssistantGuiControlConfig,
  guiControlLevelRank,
  type AssistantGuiControlConfig,
  type ConversationGuiControlConfig,
} from '../../../../protocol/contracts/gui-control.js'
import {
  EMBEDDED_BROWSER_CARRIER_LABELS,
  idleEmbeddedOriginAllowSchema,
  type EmbeddedBrowserDegradedProjectionDto,
  type EmbeddedBrowserExecutionCarrier,
  type IdleEmbeddedOriginAllowResultDto,
} from '../../../../protocol/contracts/embedded-browser.js'
import {
  deriveDefaultConversationGuiControlConfig,
  extractExactHttpOrigin,
  formatBrowserPersistenceInfo,
  isOriginCoveredByCeiling,
  resolveConversationBrowserMode,
  sanitizeAssistantGuiControlConfig,
  sanitizeConversationGuiControlConfig,
  sanitizeUrlForDisplay,
} from '../../../execution-sandbox/index.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { parseOptions } from '../admin/admin-types-and-options.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { hasAssistantInFlight } from './round-job-coordinator.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  BOT_OPTIONS_KIND,
  type RoundRuntimeContext,
} from './round-types.js'

const BOT_QUEUED_NOTE_KIND = 'botQueuedNote'

export interface EmbeddedBrowserProjectionWithPartition extends EmbeddedBrowserDegradedProjectionDto {
  /** Provided for desktop `owner` to bind persistent partition & clear profile cleanly. */
  partitionKey?: string
  profileKey?: string
  defaultAssistantId?: string
  defaultAssistantName?: string
}

export function getEmbeddedBrowserProjection(
  ctx: RoundRuntimeContext,
  conversationId: string,
  viewKind: 'owner' | 'local' | 'dsh_writable' | 'dsh_readonly',
): EmbeddedBrowserProjectionWithPartition {
  const convId = opaqueId.parse(conversationId)
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)

  const catalog = asObject(ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main'))
  const assistants = asArray(catalog.assistants).map(asObject)
  const channels = asArray(catalog.channels).map(asObject)
  const ownerId = String(conv.ownerId ?? '')
  const channel = channels.find(c => String(c.id ?? '') === ownerId)
  const defaultAssistantId = channel
    ? String(asObject(channel.settings).defaultAssistantId ?? asArray(asObject(channel.settings).memberIds)[0] ?? '')
    : ownerId
  const assistantRow = assistants.find(a => String(a.id ?? '') === defaultAssistantId)
  const defaultAssistantName = String(asObject(assistantRow?.settings).name ?? '')
  const assistantOpts = defaultAssistantId
    ? parseOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, defaultAssistantId))
    : undefined
  const assistantGui: AssistantGuiControlConfig = assistantOpts?.guiControl ?? defaultAssistantGuiControlConfig()

  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  const convGui = convGuiParsed.success ? convGuiParsed.data : undefined
  const resolvedMode = resolveConversationBrowserMode(convGui, assistantGui, { enforceCeiling: false })
  const effectiveMode = resolvedMode.ok ? resolvedMode.browserProfileMode : 'isolated_named'
  const effectiveProfileName = resolvedMode.ok ? (resolvedMode.browserProfileName ?? 'default') : 'default'
  const desktopHostOnline = Boolean(ctx.guiControl?.isEmbeddedBrowserAvailable())
  const persistence = formatBrowserPersistenceInfo(effectiveMode, effectiveProfileName, {
    isEmbedded: desktopHostOnline && effectiveMode !== 'attach_chrome',
  })

  const checkout = asObject(conv.checkout)
  const scopeId = String(checkout.projectId ?? 'solo')
  const partitionInfo =
    viewKind === 'owner' && defaultAssistantId && ctx.guiControl
      ? ctx.guiControl.resolveEmbeddedPartition(defaultAssistantId, scopeId, effectiveProfileName)
      : undefined

  // Scan latest Bot whitelisted checkpoint from recorded jobs & evidence (FR-01.3 / B-05)
  const convJobs = ctx.jobLedger
    .listJobs()
    .map(row => recordedJob(row))
    .filter(j => (j.kind === 'botRound' || j.kind === 'bot') && asObject(j.bot).conversationId === convId)
    .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))

  let latestJobId: string | undefined
  let latestCarrier: EmbeddedBrowserExecutionCarrier | undefined
  let latestUrl: string | undefined
  let latestScreenshotFile: string | undefined
  let latestCapturedAt: string | undefined
  let isExternalRedacted = false

  const autoEcho = convGui ? convGui.autoEchoScreenshots !== false : true
  const isG0 = (convGui?.level ?? assistantGui.defaultLevel) === 'G0'

  // FR-07.2 / E-11 / AC-13: Instantly mask projection frames whenever an active round is in `human_handoff`!
  const activeHandoff = convJobs.some((j) => {
    if (String(j.status ?? '') !== 'waitingInput') return false
    const ga = asObject(asObject(j.bot).guiApproval)
    return ga.kind === 'human_handoff' || ga.kind === 'browser_handoff' || ga.handoff === true
  })
  if ((activeHandoff || isG0) && viewKind !== 'owner') {
    return {
      conversationId: convId,
      available: false,
      desktopHostOnline,
      viewKind,
      browserModeLabel: persistence.modeLabel,
      displayUrl: undefined,
      displayHostOnly: activeHandoff ? '桌面正在人工敏感操作中，画面已自动隐藏' : '当前会话未开启桌面控制画面投影（G0）',
      isExternalRedacted: true,
      screenshotMediaFile: undefined,
      screenshotCapturedAt: undefined,
      canOpenExternal: false,
    }
  }

  for (const job of convJobs.slice(0, 8)) {
    const jid = String(job.id ?? '')
    const ev = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, jid)
    const guiItems = asArray(ev?.guiEvidence).map(asObject)
    if (!guiItems.length) continue
    for (let i = guiItems.length - 1; i >= 0; i -= 1) {
      const item = guiItems[i]
      if (!latestCarrier && typeof item.executionCarrier === 'string') {
        latestCarrier = item.executionCarrier as EmbeddedBrowserExecutionCarrier
      }
      if (item.outcome === 'refused' || item.route === 'policy_denied') continue
      const shot = autoEcho && typeof item.beforeImageFile === 'string' && item.beforeImageFile ? item.beforeImageFile : undefined
      const urlMatch = typeof item.actionSummary === 'string' ? item.actionSummary.match(/https?:\/\/[^\s)）]+/) : null
      const url = urlMatch ? sanitizeUrlForDisplay(urlMatch[0]) : undefined
      if (shot || url) {
        latestJobId = jid
        latestScreenshotFile = shot
        latestCapturedAt = shot ? (typeof item.capturedAt === 'string' ? item.capturedAt : String(item.createdAt ?? '')) : undefined
        latestUrl = url
        break
      }
    }
    if (latestJobId) break
  }

  let displayUrl = latestUrl
  let displayHostOnly: string | undefined
  if (latestUrl) {
    try {
      const parsed = new URL(latestUrl)
      const allowedOrigins = convGui?.allowedOrigins ?? assistantGui.allowedOrigins
      const covered = allowedOrigins.length > 0 && isOriginCoveredByCeiling(parsed.origin, allowedOrigins)
      if ((viewKind === 'dsh_writable' || viewKind === 'dsh_readonly') && !covered) {
        displayUrl = '非白名单外部页面'
        displayHostOnly = '非白名单外部页面'
        isExternalRedacted = true
      } else {
        displayHostOnly = parsed.host
      }
    } catch {
      if (viewKind === 'dsh_writable' || viewKind === 'dsh_readonly') {
        displayUrl = '非白名单外部页面'
        displayHostOnly = '非白名单外部页面'
        isExternalRedacted = true
      }
    }
  }

  const hideMedia = viewKind === 'dsh_readonly' || (viewKind === 'dsh_writable' && isExternalRedacted)
  return {
    conversationId: convId,
    available: Boolean(latestUrl || latestScreenshotFile),
    desktopHostOnline,
    viewKind,
    browserModeLabel: persistence.modeLabel,
    executionCarrier: latestCarrier,
    executionCarrierLabel: latestCarrier ? EMBEDDED_BROWSER_CARRIER_LABELS[latestCarrier] : undefined,
    jobId: latestJobId,
    displayUrl: viewKind === 'dsh_readonly' ? undefined : displayUrl,
    displayHostOnly,
    isExternalRedacted: isExternalRedacted || undefined,
    screenshotMediaFile: hideMedia ? undefined : latestScreenshotFile,
    screenshotCapturedAt: hideMedia ? undefined : latestCapturedAt,
    canOpenExternal: viewKind === 'owner' || viewKind === 'local',
    ...(partitionInfo
      ? {
          partitionKey: partitionInfo.driverProfileName,
          profileKey: partitionInfo.profileKey,
        }
      : {}),
    ...(viewKind === 'owner'
      ? {
          defaultAssistantId: defaultAssistantId || undefined,
          defaultAssistantName: defaultAssistantName || undefined,
        }
      : {}),
  }
}

/**
 * FR-03.3 / AC-10: Idle-state embedded browser toolbar Origin whitelist addition.
 * Writes exact Origin ONLY (never auto-starts a new round); preserves lossless channel config init
 * and requires explicit confirmation when widening target assistant upper bound.
 */
export function allowIdleEmbeddedOrigin(
  ctx: RoundRuntimeContext,
  conversationId: string,
  body: unknown,
): IdleEmbeddedOriginAllowResultDto {
  const convId = opaqueId.parse(conversationId)
  const parsed = idleEmbeddedOriginAllowSchema.safeParse(body)
  if (!parsed.success) {
    throw new WorkbenchError('INVALID_INPUT', '请提供合法的 Origin 参数。', 400)
  }
  const selfPort = ctx.guiControl?.getSelfIdentityContext().selfWorkbenchPort ?? null
  const exactOrigin = extractExactHttpOrigin(parsed.data.origin, selfPort)
  if (!exactOrigin) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      '目标 Origin 无效或属于禁止放行地址（仅允许合法 http:// 或 https:// 精确 Origin，且严禁工作台主端口与带口令地址）。',
      400,
    )
  }

  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
  if (conv.archived === true) throw new WorkbenchError('CONFLICT', '已归档会话不可修改白名单。', 409)

  const convJobs = ctx.jobLedger
    .listJobs()
    .map(row => recordedJob(row))
    .filter(j => (j.kind === 'botRound' || j.kind === 'bot') && asObject(j.bot).conversationId === convId)
  const busyJob = convJobs.find(j => !terminalJobStatus(String(j.status ?? '')) || j.status === 'recoveryRequired')
  if (busyJob) {
    throw new WorkbenchError('CONFLICT', '当前会话存在在途、待答复或结果待核对轮次，严禁修改白名单。', 409)
  }
  const hasQueuedOrPaused = ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND).some(
    note =>
      note.targetKind === 'conversation' &&
      note.targetId === convId &&
      (note.status === 'queued' || note.status === 'readyToSend' || note.status === 'unconsumed_retained'),
  )
  if (hasQueuedOrPaused) {
    throw new WorkbenchError('CONFLICT', '当前会话存在排队中或暂停待核对的队列项，已锁定白名单修改。', 409)
  }

  const catalog = asObject(ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main'))
  const assistants = asArray(catalog.assistants).map(asObject)
  const channels = asArray(catalog.channels).map(asObject)
  const ownerId = String(conv.ownerId ?? '')
  const channel = channels.find(c => String(c.id ?? '') === ownerId)

  let targetAssistantId = parsed.data.targetAssistantId
  if (channel) {
    const memberIds = asArray(asObject(channel.settings).memberIds).map(String)
    if (!targetAssistantId) {
      const latestWithAssistant = [...convJobs]
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
        .find(j => typeof asObject(j.bot).assistantId === 'string')
      targetAssistantId =
        String(asObject(latestWithAssistant?.bot).assistantId ?? '') ||
        String(asObject(channel.settings).defaultAssistantId ?? '') ||
        memberIds[0] ||
        ''
    }
    if (!targetAssistantId || !memberIds.includes(targetAssistantId)) {
      throw new WorkbenchError('CONFLICT', '所选目标助手已移出当前频道，无法写入白名单。', 409)
    }
  } else {
    targetAssistantId = ownerId
  }

  const assistantRow = assistants.find(a => String(a.id ?? '') === targetAssistantId)
  if (!assistantRow || assistantRow.archived === true) {
    throw new WorkbenchError('CONFLICT', '目标助手不存在或已归档，无法写入白名单。', 409)
  }
  const assistantName = String(asObject(assistantRow.settings).name ?? targetAssistantId)
  const assistantOpts = parseOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, targetAssistantId))
  const assistantGui = assistantOpts.guiControl ?? defaultAssistantGuiControlConfig()
  if (guiControlLevelRank(assistantGui.maxLevel) < guiControlLevelRank('G2')) {
    throw new WorkbenchError('CONFLICT', `助手「${assistantName}」当前上限为 ${assistantGui.maxLevel}，须先在助手设置开启 G2 或 G3。`, 409)
  }

  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  let baseConvGui: ConversationGuiControlConfig
  if (convGuiParsed.success) {
    baseConvGui = { ...convGuiParsed.data, allowedOrigins: [...convGuiParsed.data.allowedOrigins] }
  } else if (channel) {
    const memberIds = asArray(asObject(channel.settings).memberIds).map(String)
    const unionOrigins = new Set<string>(assistantGui.allowedOrigins)
    for (const mid of memberIds) {
      const mOpts = parseOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, mid))
      for (const o of mOpts.guiControl?.allowedOrigins ?? []) unionOrigins.add(o)
    }
    const base = deriveDefaultConversationGuiControlConfig(assistantGui)
    baseConvGui = { ...base, allowedOrigins: [...unionOrigins].slice(0, 64) }
  } else {
    baseConvGui = deriveDefaultConversationGuiControlConfig(assistantGui)
  }

  if (guiControlLevelRank(baseConvGui.level) < guiControlLevelRank('G2')) {
    throw new WorkbenchError('CONFLICT', '当前会话未开启 G2/G3 浏览器控制，无法写入白名单。', 409)
  }

  const coveredByAssistant = isOriginCoveredByCeiling(exactOrigin, assistantGui.allowedOrigins)
  const coveredBySession = isOriginCoveredByCeiling(exactOrigin, baseConvGui.allowedOrigins)
  if (coveredByAssistant && coveredBySession) {
    return {
      ok: true,
      origin: exactOrigin,
      scope: 'session_only',
      assistantId: targetAssistantId,
      assistantName,
      alreadyCovered: true,
    }
  }

  let nextAssistantGui = assistantGui
  let scope: 'session_only' | 'assistant_and_session' = 'session_only'

  if (!coveredByAssistant) {
    if (hasAssistantInFlight(ctx, targetAssistantId)) {
      throw new WorkbenchError('CONFLICT', `助手「${assistantName}」正被其他会话的在途或待答复轮次锁定，暂不可扩充助手白名单上限。`, 409)
    }
    if (!parsed.data.confirmAssistantUpdate) {
      throw new WorkbenchError(
        'CONFIRM_ASSISTANT_ORIGIN_WIDENING',
        `将同步把 ${exactOrigin} 加入助手「${assistantName}」的 Origin 白名单上限及当前会话白名单（不自动开启新轮次），请确认。`,
        409,
        { assistantId: targetAssistantId, assistantName, origin: exactOrigin },
      )
    }
    if (assistantGui.allowedOrigins.length >= 64) {
      throw new WorkbenchError('CONFLICT', `助手「${assistantName}」的 Origin 白名单已达 64 条上限。`, 409)
    }
    const validatedAssistant = sanitizeAssistantGuiControlConfig({
      ...assistantGui,
      allowedOrigins: [...assistantGui.allowedOrigins, exactOrigin],
    })
    if (!validatedAssistant.ok) {
      throw new WorkbenchError('INVALID_INPUT', validatedAssistant.error, 400)
    }
    nextAssistantGui = validatedAssistant.value
    scope = 'assistant_and_session'
  }

  if (!coveredBySession && baseConvGui.allowedOrigins.length >= 64) {
    throw new WorkbenchError('CONFLICT', '当前会话的 Origin 白名单已达 64 条上限。', 409)
  }
  const nextOrigins = coveredBySession ? baseConvGui.allowedOrigins : [...baseConvGui.allowedOrigins, exactOrigin]
  const validatedConv = sanitizeConversationGuiControlConfig(
    { ...baseConvGui, allowedOrigins: nextOrigins },
    nextAssistantGui,
    { hasBoundValidProject: Boolean(conv.checkout), enforceCeiling: !channel },
  )
  if (!validatedConv.ok) {
    throw new WorkbenchError('INVALID_INPUT', validatedConv.error, 400)
  }

  if (scope === 'assistant_and_session') {
    ctx.admin.changeConfiguration(targetAssistantId, {
      action: 'guiControl',
      revision: assistantOpts.revision,
      guiControl: nextAssistantGui,
    })
  }

  const latestConv = ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, convId) ?? conv
  const convVersion = typeof latestConv.version === 'number' ? latestConv.version : 0
  ctx.directoryRepo.save(BOT_CONVERSATION_KIND, convId, {
    ...latestConv,
    guiControl: validatedConv.value,
    version: convVersion + 1,
  })
  ctx.onChanged?.()

  return {
    ok: true,
    origin: exactOrigin,
    scope,
    assistantId: targetAssistantId,
    assistantName,
  }
}
