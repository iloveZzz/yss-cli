import { isBlockedSite } from '../../../../protocol/contracts/browser-sites.js'
import {
  conversationGuiControlConfigSchema,
  disabledAssistantGuiControlConfig,
  guiControlLevelRank,
  type AssistantGuiControlConfig,
} from '../../../../protocol/contracts/gui-control.js'
import {
  EMBEDDED_BROWSER_CARRIER_LABELS,
  type EmbeddedBrowserDegradedProjectionDto,
  type EmbeddedBrowserExecutionCarrier,
} from '../../../../protocol/contracts/embedded-browser.js'
import {
  formatBrowserPersistenceInfo,
  resolveConversationBrowserMode,
  sanitizeUrlForDisplay,
} from '../../../execution-sandbox/index.js'
import { recordedJob } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { parseOptions } from '../admin/admin-types-and-options.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  BOT_OPTIONS_KIND,
  type RoundRuntimeContext,
} from './round-types.js'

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
  const assistantGui: AssistantGuiControlConfig = assistantOpts?.guiControl ?? disabledAssistantGuiControlConfig()

  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  const convGui = convGuiParsed.success ? convGuiParsed.data : undefined
  const resolvedMode = resolveConversationBrowserMode(convGui, assistantGui, { enforceCeiling: true })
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

  // Scan latest Bot checkpoint from recorded jobs & evidence (FR-01.3 / B-05)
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
  const isG0 = guiControlLevelRank(convGui?.level ?? assistantGui.maxLevel) < 2 || guiControlLevelRank(assistantGui.maxLevel) < 2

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
      if (isBlockedSite(parsed.hostname, assistantGui.blockedSites)) {
        latestScreenshotFile = undefined
        latestCapturedAt = undefined
        displayUrl = '受限页面'
        displayHostOnly = '受限页面'
        isExternalRedacted = true
      } else {
        displayHostOnly = parsed.host
      }
    } catch {
      if (viewKind === 'dsh_writable' || viewKind === 'dsh_readonly') {
        displayUrl = '受限页面'
        displayHostOnly = '受限页面'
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
