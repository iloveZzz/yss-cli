import { hydrateLatestContexts } from './rounds/task-context/snapshot.js'
import { attentionItems, chatHistoryState, chatView, hiddenChatRounds, needsResultReview, removeAttention, shouldNotify } from './chat-history.js'
import { channelRequests, type IntakeContext } from './rounds/channel-continuation.js'
import { changeIntake, intakeList } from './rounds/channel-intake.js'
import { checkChannelReceipt } from './rounds/channel-receipts.js'
import { memberUnassigned } from '../domain/channel-member-skills.js'
import { runInheritance } from './admin/run-inheritance.js'
import { channelRuntimeCatalog } from './channel-membership.js'
import { safeHistoryText } from './handoff/conversation-history.js'
import { readFullRoundAgentText } from './rounds/round-result-text.js'
import { captureAccess, displayedAccess, queuedAccess } from './task-access.js'
import { z } from 'zod'
const BOT_SETUP_PROPOSAL_KIND = 'botSetupProposal' as const
const BOT_SETUP_RECEIPT_KIND = 'botSetupReceipt' as const
import { BOT_STRUCTURED_INPUT_KIND } from '../infrastructure/bot-structured-input.js'
import { invalidPreviewNotice, skillInteractionSchema } from '../../../protocol/bot-skill-interaction.js'
import { BotCanvasSnapshotRepository } from '../infrastructure/canvas-snapshot-repository.js'
import { computeBotFolderScope, parseBotAssistantOptions, type BotFolderScope } from './admin/local-bots-admin.js'
import type { ChatMediaStore } from '../../capability-tools/index.js'
import { BOT_SESSION_KIND, type StoredConversationSession } from './bot-context-sync.js'
const BOT_HANDOFF_DRAFT_KIND = 'botHandoffDraft' as const
type StoredHandoffDraft = ModelRow & { targetKind?: string, sourceConversationId?: string, status?: string, updatedAt: string }
import { historicalJob, recordedJob, terminalJobStatus } from '../../../kernel/storage/history.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import { localActivities, readJob } from '../../../kernel/storage/local-activities.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { composerReferences } from '../../../protocol/contracts/bot-composer.js'
import {
  userImageAttachmentsSchema,
  type UserImageAttachmentDto,
} from '../../../protocol/contracts/bot-media.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type { Workbench } from '../../spec-governance/index.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../infrastructure/bot-cognition-repositories.js'

const object = (value: unknown): ModelRow => value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : []
const attentionKind = 'botAttentionReviewed'
const overviewDispositionKind = 'botOverviewDisposition'
const reference = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('conclusion'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('message'), roundId: opaqueId, messageId: z.int().positive() }).strict(),
])
const draft = z.object({
  previewOnly: z.boolean().optional(),
  prepared: z.object({ id: identifier, at: z.string().max(64), path: z.string().min(1).max(512) }).strict().optional(),
  action: z.literal('saveDraft'), id: opaqueId, version: z.int().nonnegative(), text: z.string().max(32_768),
  assistantId: identifier.nullish(), selectRecipient: z.boolean().optional(), reference: reference.nullish(),
  matterId: opaqueId.optional(), replyMatterId: opaqueId.optional(), newMatter: z.boolean().optional(),
  recipientIds: z.array(identifier).max(100).optional(),
  composerReferences: composerReferences.optional(),
  images: userImageAttachmentsSchema.optional(),
  expectedDelivery: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
}).strict()

function imageIdsFingerprint(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return ''
  return raw
    .map(item => (item && typeof item === 'object' && typeof (item as Record<string, unknown>).mediaId === 'string'
      ? String((item as Record<string, unknown>).mediaId)
      : ''))
    .filter(Boolean)
    .join(',')
}

const versionConflict = () => new WorkbenchError('CONCURRENT_CHANGE', 'Bot 记录已变化，请重新读取。', 409)

export class LocalBots {
  constructor(
    private readonly workbench: Workbench,
    private readonly directoryRepo: BotDirectoryRepository,
    private readonly memoryRepo: BotMemoryRepository,
    private readonly jobLedger: Pick<JobLedgerPort, 'listJobs' | 'listJobsByConversationId' | 'findJob'>,
    private readonly isPendingRequest?: (conversationId: string, requestId: string) => boolean,
    private readonly chatMedia?: ChatMediaStore,
    private readonly sharedSourcesVisible?: (cid: string, sources: string[]) => boolean,
  ) {}

  private get store(): WorkbenchStore { return this.workbench.store }

  private records() {
    const catalog = this.directoryRepo.find('botCatalog', 'main')
    return { version: catalog?.version ?? 0, assistants: rows(catalog?.assistants),
      channels: rows(catalog?.channels), folders: rows(catalog?.folders) }
  }

  catalog(includeReplies = false) {
    const conversations = this.directoryRepo.list('botConversation')
      .filter(conv => conv.delegationIsolated !== true)
      .map(({ id, ownerId, title, archived, pinned, pinnedAt, branchSource, createdAt, version }) => {
        const isArchived = archived === true
        const isPinned = !isArchived && pinned === true
        return {
          id,
          ownerId,
          title,
          archived: isArchived,
          pinned: isPinned,
          pinnedAt: isPinned && typeof pinnedAt === 'string' ? pinnedAt : null,
          isBranch: Boolean(branchSource && typeof branchSource === 'object'),
          createdAt,
          version: typeof version === 'number' ? version : 0,
        }
      })
      .sort((a, b) => {
        const pinDiff = Number(b.pinned) - Number(a.pinned)
        if (pinDiff !== 0) return pinDiff
        if (a.pinned && b.pinned) {
          const pinnedAtDiff = String(b.pinnedAt ?? '').localeCompare(String(a.pinnedAt ?? ''))
          if (pinnedAtDiff !== 0) return pinnedAtDiff
        }
        return String(b.createdAt).localeCompare(String(a.createdAt))
      })
    const publicCatalog = this.records()
    // Source pins and resource manifests are available only in the scoped settings endpoint.
    publicCatalog.channels = publicCatalog.channels.map(channel => {
      const { skillComposition: _private, ...settings } = (channel.settings ?? {}) as ModelRow
      return { ...channel, settings: { ...settings, unassignedMemberIds: settings.unassignedMemberIds ?? [] } }
    })
    return {
      catalog: publicCatalog,
      ...(includeReplies ? { replies: this.store.botSidebarReplies(conversations.filter(c => !c.archived).map(c => String(c.id))) } : {}),
      conversations,
      projects: this.workbench.catalog().projects.filter(row => row.active),
      channelRuntimes: channelRuntimeCatalog(),
      capabilities: { deleteArchivedConversation: true, deleteArchivedChannel: true },
    }
  }

  /** A new conversation may inherit its permission. Never expose assistant configuration or memory here. */
  mobilePermissionCeiling(id:string) {
    return parseBotAssistantOptions(this.directoryRepo.find('botAssistantOptions',id)).permission
  }

  queuedAccess(id: string) { return queuedAccess(this.directoryRepo, id) }

  mobileAssistantRevision(id: string) { return this.directoryRepo.find('botAssistantOptions', id)?.revision }
  runPermission(conv: ModelRow) { return captureAccess(this.directoryRepo, conv).permission }
  queuedPermission(task: unknown) { return displayedAccess(this.directoryRepo, task, 'fullAccess') }

  mobilePermissions(conversation: ModelRow) {
    const catalog = this.records()
    const channel = catalog.channels.find(row => row.id === conversation.ownerId)
    const recipients = channel ? object(channel.settings).memberIds : [conversation.ownerId]
    const entries = catalog.assistants.flatMap(({id, archived}) => {
      if (!Array.isArray(recipients) || !recipients.includes(id) || archived === true) return []
      const eligible = object(conversation.checkout).projectId && !memberUnassigned(object(channel?.settings), String(id))
      return [[String(id), eligible ? captureAccess(this.directoryRepo, conversation).permission : 'readOnly'] as const]
    })
    return Object.fromEntries(entries)
  }

  mobileQuestionReceipt(jobId: string) {
    const last = this.store.latestJobEvent(jobId, 'botQuestionResult')
    if (last) return { id:last.payload.requestId, answer:last.payload.answer, at:last.createdAt, by:last.payload.resolvedBy }
  }

  channelInbox(view: IntakeContext) {
    const { conversation } = view
    if (object(conversation.contextSession).invalidatedNeedsFresh || !this.isChannelOwner(String(conversation.ownerId))) return { intakes: [] }
    const state = this.directoryRepo.find('botChannelIntake', String(conversation.id))
    const past = Array.isArray(state?.past) ? state.past.filter(entry =>
      (object(entry).contextStart ?? '') === (conversation.contextStart ?? '')) : []
    const hidden = hiddenChatRounds(this.directoryRepo, String(conversation.id))
    const requests = channelRequests(this.intakes(conversation), view)
    return { intakes: requests.intakes, intakeVersion: Number(state?.version ?? 0),
      continuationHistory: [...past, ...requests.past].filter(r => !hidden.has(String(r.rootRoundId))), continuationHeads: requests.heads }
  }

  intakes(conversation: ModelRow) {
    if (object(conversation.contextSession).invalidatedNeedsFresh || !this.isChannelOwner(String(conversation.ownerId))) return []
    return intakeList(this.directoryRepo, String(conversation.id), conversation.contextStart).map(item => {
      if (item.initialization) {
        const { initialization, ...message } = item
        return { ...message, initializationStatus: object(initialization).status }
      }
      if (item.kind !== 'selector') return item
      const draft = object(item.draft)
      const key = sha256(JSON.stringify([conversation.id, draft.routingStart ?? draft.version, conversation.contextStart]))
      const result = this.directoryRepo.find('botRoutingDecision', key)
      if (!result) return item
      const { kind, member, scope } = result
      const suggestion = { id: key, kind: kind === 'pending' ? 'clarify' : kind, member, scope }
      return { ...item, suggestion }
    })
  }

  intake(input: unknown) {
    const id = opaqueId.parse(object(input).id)
    const before = this.conversation(id)
    const channel = this.records().channels.find(c => c.id === before.conversation.ownerId && !c.archived)
    if (!channel) throw new WorkbenchError('FORBIDDEN', '此话题不可提交频道消息。', 403)
    const continued = changeIntake(this.directoryRepo, input, { ...before, activity: id => this.store.fileActivityEvents(id) }, !!object(object(channel.settings).routing).enabled)
    const view = this.conversation(id)
    return { ...view, ...this.channelInbox(view), continued }
  }

  isChannelOwner(id:string) { return this.records().channels.some(c=>c.id===id) }

  mobileResult(conversationId:string, jobId:string, offset:number) {
    const view = this.chatView(this.conversation(conversationId))
    const job = view.rounds.find(r=>r.id===jobId)
    if (!job || view.conversation.delegationIsolated || object(job.bot).homeWorkspace)
      throw new WorkbenchError('FORBIDDEN','仅可查看原话题的公开答复。',403)
    const previews = offset ? [] : view.canvases.filter(c=>c.roundId===jobId).map(c=>({
      title:c.title,version:c.version,status:c.status,summary:c.summary,
      // Preserve document hierarchy as inert labels. No URLs, event attributes or field values.
      thumbnail:c.status==='ready'?Array.from(String(c.html??'').slice(0,100000)
        .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
        .matchAll(/<(h[1-4]|p|button|label|li|td|th)\b[^>]*>([^<>]{1,160})<\/\1>/gi))
        .slice(0,10).map(m=>({kind:m[1].toLowerCase(),text:safeHistoryText(m[2].trim().slice(0,50))})):[],
      // Static preview only. No script, markup, active controls or external resources cross the bridge.
      text:c.status==='ready' ? safeHistoryText(String(c.report||c.html||'')
        .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
        .replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,1200)) : c.reason,
    }))
    const text = safeHistoryText(readFullRoundAgentText(this.store,jobId)
      .replace(/\x60{3}(?:canvas|yss-canvas|html)\b[\s\S]*?(?:\x60{3}|$)/gi,'〔交互内容请在桌面原话题打开〕'))
    const part=text.slice(offset,offset+32768)
    return {text:part, previews, offset, next:offset+part.length<text.length?offset+part.length:null,
      version:job.updatedAt, limited:text.length>=2*1024*1024}
  }

  mobileQuestion(jobId: string) {
    const waiting = this.store.latestJobEvent(jobId, 'inputRequested')
    const request = object(waiting?.payload.request)
    if (request.protocolMethod !== 'bot/askQuestion') return
    const first = rows(object(request.params).questions)[0]
    if (!first || typeof first.question !== 'string') return
    return {
      id: waiting?.payload.requestId, text: first.question,
      options: rows(first.options).map(item => item.label).filter(label => typeof label === 'string'),
    }
  }

  conversation(id: string, includeCleared = false) {
    const saved = this.directoryRepo.find('botConversation', opaqueId.parse(id))
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const catalog = this.records()
    const owner = [...catalog.assistants, ...catalog.channels].find(row => row.id === saved.ownerId)
    const hidden = hiddenChatRounds(this.directoryRepo, id)
    // Individual removals stay in the model history. Clear starts a new history.
    const rounds = this.jobLedger.listJobsByConversationId(id).filter(historicalJob)
      .filter(job => includeCleared || !hidden.get(String(job.id))?.cleared)
      .map(recordedJob).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) ||
        String(a.id).localeCompare(String(b.id)))
    const existingConvIds = new Set(
      this.directoryRepo.list('botConversation').map(c => String(c.id)),
    )
    const annotateImgs = (raw: unknown): UserImageAttachmentDto[] => {
      const parsed = userImageAttachmentsSchema.safeParse(raw)
      if (!parsed.success || parsed.data.length === 0) return []
      return this.chatMedia ? this.chatMedia.annotateAttachments(parsed.data, existingConvIds) : parsed.data
    }
    // A version belongs to one draft. Sending another matter with the same text/version must not consume it.
    const sent = new Map(rounds.flatMap(row => {
      const bot = object(row.bot)
      return bot.submissionSource === 'cli' || Number(bot.draftVersion) < 0 ? []
        : [[String(bot.draftMatterId ?? '') + '/' + bot.draftVersion, bot] as const]
    }))
    const visibleDraft = (original: ModelRow, key = ''): ModelRow => {
      const bot = sent.get(key + '/' + original.version)
      if (bot && bot.prompt === String(original.text ?? '').trim() &&
          imageIdsFingerprint(bot.images) === imageIdsFingerprint(original.images)) {
        return { version: original.version, text: '', assistantId: null, needsRecipient: false, recipientIds: [],
          reference: null, expectedDelivery: [], composerReferences: [], images: [] }
      }
      return { ...original, images: annotateImgs(original.images) }
    }
    const draft = visibleDraft(object(saved.draft))
    hydrateLatestContexts(this.store, rounds)
    for (const round of rounds) {
      const bot = object(round.bot)
      if (Array.isArray(bot.images) && bot.images.length > 0) bot.images = annotateImgs(bot.images)
      if (bot.taskAccess && !terminalJobStatus(String(round.status))) bot.liveAccessMode = displayedAccess(this.directoryRepo, bot.taskAccess, bot.accessMode)
    }
    const rawGrant = saved.grant && typeof saved.grant === 'object' && !Array.isArray(saved.grant)
      ? (saved.grant as ModelRow)
      : null
    let grant: ModelRow | null = null
    if (
      rawGrant
      && typeof rawGrant.id === 'string'
      && typeof rawGrant.assistantId === 'string'
      && !rounds.some(round => ((round.bot ?? {}) as ModelRow).grantId === rawGrant.id)
    ) {
      const channel = catalog.channels.find(item => item.id === saved.ownerId && item.archived !== true)
      const assistantOwner = catalog.assistants.find(item => item.id === saved.ownerId && item.archived !== true)
      const draftRecipient = typeof draft.assistantId === 'string' ? draft.assistantId : null
      let activeBot: ModelRow | undefined
      if (channel && draft.needsRecipient !== true) {
        const chSettings = (channel.settings ?? {}) as ModelRow
        const memberIds = Array.isArray(chSettings.memberIds) ? chSettings.memberIds : []
        const named = draftRecipient ?? (typeof chSettings.defaultAssistantId === 'string' ? chSettings.defaultAssistantId : null)
        if (named && memberIds.includes(named) && !memberUnassigned(chSettings, named)) {
          activeBot = catalog.assistants.find(item => item.id === named && item.archived !== true)
        }
      } else if (assistantOwner) {
        activeBot = assistantOwner
      }
      if (
        activeBot
        && activeBot.id === rawGrant.assistantId
        && (typeof rawGrant.assistantVersion !== 'number' || (activeBot.version ?? 0) === rawGrant.assistantVersion)
      ) {
        grant = rawGrant
      }
    }
    const rawSession = this.directoryRepo.find(BOT_SESSION_KIND, id) as StoredConversationSession | null
    const settings = object(owner?.settings)
    const targetId = settings.defaultAssistantId ? draft.assistantId || settings.defaultAssistantId : saved.ownerId
    const target = catalog.assistants.find(a => a.id === targetId && !a.archived)
    const selectedRuntime = object(settings.defaultAssistantId ? object(target?.settings).runtime : saved.runtime ?? settings.runtime)
    const model = object(selectedRuntime.model)
    const sameTarget = target && rawSession?.assistantId === targetId && rawSession?.host === selectedRuntime.host &&
      (!model.id || (rawSession?.contextUsage?.model?.id === model.id && rawSession?.contextUsage?.model?.provider === model.provider))
    const contextSession = rawSession
      ? {
          invalidatedNeedsFresh: rawSession.invalidatedNeedsFresh === true,
          invalidatedReason: rawSession.invalidatedReason ?? null,
          invalidatedAt: rawSession.invalidatedAt ?? null,
          hostCompacted: rawSession.hostCompacted === true,
          waitingRoundInvalidated: rawSession.waitingRoundInvalidated === true,
          host:rawSession.host, roundCount:rawSession.roundCount,
          automaticContext: sameTarget && !rawSession.invalidatedNeedsFresh ? rawSession.automaticContext : undefined,
          contextUsage: sameTarget && !rawSession.invalidatedNeedsFresh ? rawSession.contextUsage ?? null : null,
        }
      : {
          invalidatedNeedsFresh: false,
          invalidatedReason: null,
          invalidatedAt: null,
          hostCompacted: false,
          waitingRoundInvalidated: false,
          contextUsage: null,
        }
    const latest = this.memoryRepo.list(BOT_HANDOFF_DRAFT_KIND)
      .map(r => r as unknown as StoredHandoffDraft)
      .filter(d => !['discarded', 'failed'].includes(String(d.status)) && d.targetKind === 'conversation' && d.sourceConversationId === id && String(d.createdAt ?? '') >= String(saved.contextStart ?? ''))
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    const permitted = !latest?.sharedChannel || latest.status === 'confirmed' ||
      this.sharedSourcesVisible?.(id, rows(object(latest.coverage).sources).map(r => String(r.id)))
    const latestHandoff = latest && permitted && !contextSession.invalidatedNeedsFresh && latest.status !== 'discarded' && latest.status !== 'failed'
      ? latest : null

    // FR-03.2: Safe tombstone degradation when handoff source conversation S1 has been permanently deleted!
    let handoffSource = saved.handoffSource && typeof saved.handoffSource === 'object' && !Array.isArray(saved.handoffSource)
      ? ({ ...(saved.handoffSource as ModelRow) })
      : null
    if (handoffSource && typeof handoffSource.conversationId === 'string') {
      const sourceExists = this.store.hasExtension('botConversation', handoffSource.conversationId)
      if (!sourceExists) {
        handoffSource = {
          sourceRoundCount: handoffSource.sourceRoundCount,
          sourceDeleted: true,
          tombstoneLabel: '原交接话题已删除',
        }
      } else {
        handoffSource = { ...handoffSource, sourceDeleted: false }
      }
    }

    // Safe tombstone degradation when branch source topic has been permanently deleted
    let branchSource = saved.branchSource && typeof saved.branchSource === 'object' && !Array.isArray(saved.branchSource)
      ? ({ ...(saved.branchSource as ModelRow) })
      : null
    if (branchSource && typeof branchSource.conversationId === 'string') {
      const sourceExists = this.store.hasExtension('botConversation', branchSource.conversationId)
      if (!sourceExists) {
        branchSource = {
          ...branchSource,
          sourceDeleted: true,
          tombstoneLabel: '原分支话题已删除',
        }
      } else {
        branchSource = { ...branchSource, sourceDeleted: false }
      }
    }
    const rawBranchHistory = Array.isArray(saved.branchHistory) ? saved.branchHistory : []
    const branchHistory = rawBranchHistory.map(item => {
      const turn = object(item)
      if (Array.isArray(turn.images) && turn.images.length > 0) {
        return { ...turn, images: annotateImgs(turn.images) }
      }
      return turn
    })

    const isArchived = saved.archived === true || owner?.archived === true
    const isPinned = !isArchived && saved.pinned === true
    const personal = !isArchived && target && target.id === saved.ownerId && !saved.delegationIsolated
    const preferences = personal ? this.directoryRepo.find('botAssistantOptions', String(target.id)) : null
    // A topic refresh needs only runtime defaults. Avoid cloning the assistant's memory and skill history.
    const defaults = preferences && {
      revision: preferences.revision, projectBinding: preferences.projectBinding, permission: preferences.permission,
      defaultSandbox: preferences.defaultSandbox, guiControl: preferences.guiControl,
    }
    const conversation: ModelRow & { archived: boolean, draft: ModelRow } = {
      ...saved,
      ...(personal ? {
        inheritance: runInheritance(saved, target, parseBotAssistantOptions(defaults), rounds.length),
      } : {}),
      archived: isArchived,
      pinned: isPinned,
      pinnedAt: isPinned && typeof saved.pinnedAt === 'string' ? saved.pinnedAt : null,
      draft: contextSession.invalidatedNeedsFresh ? { ...draft, reference: null, prepared: undefined, previewOnly: draft.prepared ? true : draft.previewOnly } : draft,
      ...(saved.matterDrafts ? { matterDrafts: Object.fromEntries(Object.entries(object(saved.matterDrafts)).map(([key, raw]) => {
        const item = visibleDraft(object(raw), key)
        return [key, contextSession.invalidatedNeedsFresh ? { ...item, reference: null, replyMatterId: undefined } : item]
      })) } : {}),
      grant,
      contextSession,
      handoffDraft: latestHandoff,
      ...(contextSession.invalidatedNeedsFresh ? { handoffSummary: null, handoffSections: null, handoffRemarkLength: null, handoffPhoneRule: null, handoffSource: null } : {}),
      ...(handoffSource && !contextSession.invalidatedNeedsFresh ? { handoffSource } : {}),
      ...(branchSource ? { branchSource } : {}),
      ...(branchHistory.length ? { branchHistory } : {}),
    }
    const assistantById = new Map(catalog.assistants.map(a => [String(a.id), a]))
    const channelById = new Map(catalog.channels.map(c => [String(c.id), c]))
    const setupProposals = this.directoryRepo.list(BOT_SETUP_PROPOSAL_KIND)
      .filter(p => String(p.conversationId ?? '') === id)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
      .map(p => ({
        ...p,
        appliedEntities: Array.isArray(p.appliedEntities)
          ? (p.appliedEntities as ModelRow[]).map(ent => {
              if (ent.kind === 'assistant') {
                const cur = assistantById.get(String(ent.id))
                return { ...ent, lifecycleState: !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active' }
              }
              if (ent.kind === 'channel') {
                const cur = channelById.get(String(ent.id))
                return { ...ent, lifecycleState: !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active' }
              }
              return ent
            })
          : [],
      }))
    const setupReceipts = this.directoryRepo.list(BOT_SETUP_RECEIPT_KIND)
      .filter(r => String(r.conversationId ?? '') === id)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    const structuredInputs = this.directoryRepo.list(BOT_STRUCTURED_INPUT_KIND)
      .filter(c => String(c.conversationId ?? '') === id)
      .map(c => c.status === 'answered' && c.interaction && !skillInteractionSchema.safeParse(c.interaction).success
        ? { ...c, readableSummary: invalidPreviewNotice } : c)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))

    const isChannel = catalog.channels.some(c => String(c.id) === String(saved.ownerId))
    let firstRunShapingState: 'eligible' | 'shaping' | 'completed' = 'completed'
    if (!isChannel && owner && owner.archived !== true) {
      const storedShaping = this.directoryRepo.find('botFirstRunShaping', String(owner.id))
      const instruction = String(object(owner.settings).instruction ?? '').trim()
      if (storedShaping?.state === 'completed' || instruction.length > 0) {
        firstRunShapingState = 'completed'
      } else if (storedShaping?.state === 'shaping') {
        firstRunShapingState = 'shaping'
      } else {
        const ownedConvIds = new Set(
          this.directoryRepo.list('botConversation')
            .filter(c => String(c.ownerId) === String(owner.id))
            .map(c => String(c.id)),
        )
        const hasCompletedSolo = this.jobLedger.listJobs().some(row => {
          const rec = recordedJob(row)
          const b = object(rec.bot)
          return rec.kind === 'botRound' && !b.delivery && ownedConvIds.has(String(b.conversationId ?? '')) && rec.status === 'completed'
        })
        firstRunShapingState = hasCompletedSolo ? 'completed' : 'eligible'
      }
    }

    const canvases = new BotCanvasSnapshotRepository(this.store).listForConversation(id)

    return {
      conversation,
      rounds,
      ...chatHistoryState(this.directoryRepo, saved, rounds, hidden),
      canvases: saved.chatReset ? canvases.filter(c => !c.inheritedFromBranch) : canvases,
      setupProposals,
      setupReceipts,
      structuredInputs,
      firstRunShapingState,
      contextSession,
      handoffDraft: latestHandoff,
    }
  }

  readonly chatView = chatView

  save(input: unknown) {
    const request = draft.safeParse(input)
    if (!request.success) {
      if (object(input).action === 'saveDraft') throw request.error
      throw new WorkbenchError('NOT_READY', '此操作需要已接管 Bot 办理能力的工作台服务。', 409)
    }
    const fields = request.data
    if (fields.text.includes('\0') || Buffer.byteLength(fields.text) > 32_768)
      throw new WorkbenchError('INVALID_INPUT', '任务草稿过长或格式无效。')
    const view = this.conversation(fields.id)
    const conversation = view.conversation
    if (conversation.archived) throw new WorkbenchError('CONFLICT', '归档会话仅供查看。', 409)
    // FR-02.3: Block saving pre-invalidation round reference (including FR-13 prepared continuation) on Category B invalidated sessions!
    const sessRow = this.directoryRepo.find(BOT_SESSION_KIND, fields.id) as StoredConversationSession | null
    if (sessRow?.invalidatedNeedsFresh === true && (fields.reference || fields.prepared)) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发类别 B 敏感失效，禁止引用失效前轮次或准备续办，请新建干净会话继续。', 403)
    }
    if (fields.reference && !view.rounds.some(row =>
      row.id === fields.reference?.roundId && object(row.bot).contextStart === conversation.contextStart))
      throw new WorkbenchError('INVALID_INPUT', '只能引用本话题当前上下文中的轮次。')
    if (fields.prepared && !view.rounds.some(row => row.id === fields.prepared?.id &&
      object(row.bot).contextStart === conversation.contextStart))
      throw new WorkbenchError('INVALID_INPUT', '只能接续当前话题和上下文中的轮次。')
    for (const id of [fields.matterId, fields.replyMatterId]) {
      if (id && this.directoryRepo.find('botChannelMatter', id)?.conversationId !== fields.id)
        throw new WorkbenchError('NOT_FOUND', '该事项不属于当前频道对话。', 404)
    }
    const current: ModelRow = fields.matterId
      ? { version: 0, ...object(object(conversation.matterDrafts)[fields.matterId]) }
      : conversation.draft
    const selected = !!fields.selectRecipient || (fields.assistantId ?? null) !== (current.assistantId ?? null)
    if (selected) {
      const catalog = this.records()
      const channel = catalog.channels.find(item => item.id === conversation.ownerId)
      const channelSettings = object(channel?.settings)
      const recipient = fields.assistantId ?? (channel ? channelSettings.defaultAssistantId : conversation.ownerId)
      if (!catalog.assistants.some(row => row.id === recipient && !row.archived) ||
          (channel ? !Array.isArray(channelSettings.memberIds) || !channelSettings.memberIds.includes(recipient)
            : recipient !== conversation.ownerId)) {
        throw new WorkbenchError('INVALID_INPUT', '接手助手已变化，请重新选择。')
      }
    }
    const version = z.int().min(0).max(Number.MAX_SAFE_INTEGER - 1).parse(current.version)
    if (version !== fields.version) throw versionConflict()
    const nextImages = fields.images !== undefined
      ? (this.chatMedia
          ? this.chatMedia.validateDraftAttachments(fields.id, fields.images.map(i => i.mediaId))
          : fields.images)
      : (Array.isArray(current.images) ? current.images : [])
    // Clarification can save several revisions of one unsent request. Consuming or
    // clearing the draft starts a new selection budget, independent of matter drafts.
    const routed = !fields.matterId && fields.text.trim() && object(object(this.records().channels
      .find(channel => channel.id === conversation.ownerId)?.settings).routing).enabled
    const routingStart = String(current.text ?? '').trim() ? current.routingStart ?? version : version + 1
    const nextDraft = { version: version + 1, text: fields.text, assistantId: fields.assistantId ?? null,
      ...(fields.previewOnly && fields.text.trim() ? { previewOnly: true } : {}),
      ...(fields.prepared && fields.text.trim() ? { prepared: fields.prepared } : {}),
      ...(routed ? { routingStart } : {}),
      ...(current.intakeId && (fields.text.trim() || nextImages.length)
        ? { intakeId: current.intakeId, taskAccess: current.taskAccess, continuation: current.continuation } : {}),
      needsRecipient: current.needsRecipient === true && !selected, reference: fields.reference ?? null,
      ...(fields.recipientIds ? { recipientIds: [...new Set(fields.recipientIds)] } : {}),
      ...(fields.replyMatterId ? { replyMatterId: fields.replyMatterId } : {}),
      ...(fields.newMatter ? { newMatter: true } : {}),
      expectedDelivery: [...new Set(fields.expectedDelivery)],
      composerReferences: fields.composerReferences ?? current.composerReferences ?? [],
      images: nextImages }
    const source = this.directoryRepo.findForWrite('botConversation', fields.id)
    if (!source) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    this.directoryRepo.save('botConversation', fields.id, { ...source,
      ...(fields.matterId ? { matterDrafts: { ...object(source.matterDrafts), [fields.matterId]: nextDraft } } : { draft: nextDraft }),
      ...(selected ? { grant: null } : {}) })
    return this.conversation(fields.id)
  }

  /** Collects all mediaIds actively attached to non-archived, non-invalidated conversation drafts. */
  activeDraftMediaIds(): Set<string> {
    const active = new Set<string>()
    const catalog = this.records()
    const archivedOwners = new Set(
      [...catalog.assistants, ...catalog.channels].filter(o => o.archived === true).map(o => String(o.id)),
    )
    for (const conv of this.directoryRepo.list('botConversation')) {
      const convId = String(conv.id)
      if (conv.archived === true || archivedOwners.has(String(conv.ownerId))) continue
      const sess = this.directoryRepo.find(BOT_SESSION_KIND, convId) as StoredConversationSession | null
      if (sess?.invalidatedNeedsFresh === true) continue
      for (const raw of [conv.draft, ...Object.values(object(conv.matterDrafts)),
        ...intakeList(this.directoryRepo, convId, conv.contextStart).map(item => item.draft)]) {
        const d = object(raw)
        if (!Array.isArray(d.images)) continue
        for (const item of d.images) {
          const mid = item && typeof item === 'object' ? (item as Record<string, unknown>).mediaId : null
          if (typeof mid === 'string' && mid) active.add(mid)
        }
      }
    }
    return active
  }

  archivedConversationIds(): Set<string> {
    const archived = new Set<string>()
    const catalog = this.records()
    const archivedOwners = new Set(
      [...catalog.assistants, ...catalog.channels].filter(o => o.archived === true).map(o => String(o.id)),
    )
    for (const conv of this.directoryRepo.list('botConversation')) {
      if (conv.archived === true || archivedOwners.has(String(conv.ownerId))) {
        archived.add(String(conv.id))
      }
    }
    return archived
  }

  /** Returns allowed branch lineage source conversation IDs that still exist (for read-only media access). */
  branchLineageSourceIds(conversationId: string): string[] {
    const saved = this.directoryRepo.find('botConversation', opaqueId.parse(conversationId))
    if (!saved) return []
    const ids = new Set<string>()
    const branchSource = saved.branchSource && typeof saved.branchSource === 'object' && !Array.isArray(saved.branchSource)
      ? (saved.branchSource as ModelRow)
      : null
    if (typeof branchSource?.conversationId === 'string' && this.store.hasExtension('botConversation', branchSource.conversationId)) {
      ids.add(branchSource.conversationId)
    }
    if (Array.isArray(saved.branchHistory)) {
      for (const item of saved.branchHistory) {
        const src = item && typeof item === 'object' ? (item as Record<string, unknown>).sourceConversationId : null
        if (typeof src === 'string' && this.store.hasExtension('botConversation', src)) {
          ids.add(src)
        }
      }
    }
    return [...ids]
  }

  /** Resolves upload ownership metadata & verifies the conversation can accept draft image uploads. */
  assertDraftUploadEligible(conversationId: string): {
    conversationId: string
    ownerId: string
    channelId?: string
    assistantId?: string
  } {
    const id = opaqueId.parse(conversationId)
    const saved = this.directoryRepo.find('botConversation', id)
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const catalog = this.records()
    const channel = catalog.channels.find(c => c.id === saved.ownerId)
    const assistant = catalog.assistants.find(a => a.id === saved.ownerId)
    const owner = channel ?? assistant
    if (saved.archived === true || owner?.archived === true) {
      throw new WorkbenchError('CONFLICT', '归档会话仅供查看，禁止上传图片。', 409)
    }
    const sess = this.directoryRepo.find(BOT_SESSION_KIND, id) as StoredConversationSession | null
    if (sess?.invalidatedNeedsFresh === true) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发敏感失效，请新建干净会话后再上传图片。', 403)
    }
    return {
      conversationId: id,
      ownerId: String(saved.ownerId),
      ...(channel ? { channelId: String(channel.id) } : {}),
      ...(assistant ? { assistantId: String(assistant.id) } : {}),
    }
  }

  /** Resolves bound project checkout root & effective folderScope for controlled workspace image reading. */
  workspaceImageScope(conversationId: string): {
    projectId: string | null
    projectRoot: string | null
    folderScope: BotFolderScope | null
    forbiddenByPermission: boolean
    isChannel: boolean
    conversation: ModelRow
  } {
    const id = opaqueId.parse(conversationId)
    const saved = this.directoryRepo.find('botConversation', id)
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const catalog = this.records()
    const channel = catalog.channels.find(c => c.id === saved.ownerId)
    const assistantId = channel
      ? String(object(saved.draft).assistantId ?? object(channel.settings).defaultAssistantId ?? '')
      : String(saved.ownerId)
    if (memberUnassigned(object(channel?.settings), assistantId))
      return { projectId: null, projectRoot: null, folderScope: null, forbiddenByPermission: true, isChannel: true, conversation: saved }
    const opts = assistantId
      ? parseBotAssistantOptions(this.directoryRepo.find('botAssistantOptions', assistantId))
      : null
    const forbiddenByPermission = saved.forbidProjectFiles === true || saved.permission === 'noAccess'
    const storedCheckout = object(saved.checkout)
    const projectId = typeof storedCheckout.projectId === 'string' && storedCheckout.projectId ? storedCheckout.projectId : null
    if (!projectId) {
      return { projectId: null, projectRoot: null, folderScope: null, forbiddenByPermission, isChannel: Boolean(channel), conversation: saved }
    }
    try {
      const project = this.workbench.project(projectId)
      if (!project || project.active !== true) {
        return { projectId, projectRoot: null, folderScope: null, forbiddenByPermission, isChannel: Boolean(channel), conversation: saved }
      }
      const root = typeof project.rootPath === 'string'
        ? project.rootPath
        : typeof project.root === 'string'
          ? project.root
          : typeof project.path === 'string'
            ? project.path
            : null
      const folderScope = root && opts ? computeBotFolderScope(opts, projectId, root) : null
      return { projectId, projectRoot: root, folderScope, forbiddenByPermission, isChannel: Boolean(channel), conversation: saved }
    } catch {
      return { projectId, projectRoot: null, folderScope: null, forbiddenByPermission, isChannel: Boolean(channel), conversation: saved }
    }
  }

  attention() { return attentionItems(this.directoryRepo, this.jobLedger, this.catalog()) }

  needsReview(id: string) {
    const job = this.jobLedger.findJob(id)
    return !!job && shouldNotify(this.directoryRepo, job)
  }

  removeAttention(itemId: string) { return removeAttention(this.directoryRepo, this.jobLedger, itemId) }

  review(id: string) {
    const job = readJob(this.store, id)
    if (!job.bot || !terminalJobStatus(String(job.status)) || (!needsResultReview(this.directoryRepo, job) && !this.directoryRepo.has(attentionKind, id)))
      throw new WorkbenchError('CONFLICT', '仅可关闭已到达中断终态的提醒。', 409)
    if (!this.directoryRepo.has(attentionKind, id))
      this.directoryRepo.save(attentionKind, id, { reviewed: true })
    return { reviewed: true }
  }

  dismissReminders(body: unknown, currentIds: ReadonlySet<string>) {
    const input = z.object({
      reminderIds: z.array(z.string().regex(/^(?:[a-f0-9]{64}|local:(?:receipt|stop):[a-f0-9]{32}:[a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$/)).min(1),
    }).strict().parse(body)
    // A changed or already resolved event must never dismiss its replacement.
    const ids = [...new Set(input.reminderIds)].filter(id => {
      if (currentIds.has(id)) return true
      if (!id.startsWith('local:')) return false
      // The UI also projects unacknowledged receipts and in-flight stops before server reconciliation.
      const [, kind, conversationId, requestId] = id.split(':')
      const conversation = this.directoryRepo.find('botConversation', conversationId)
      if (!conversation || conversation.archived || conversation.delegationIsolated === true) return false
      return kind === 'receipt' || this.jobLedger.listJobsByConversationId(conversationId)
        .some(job => job.id === requestId && historicalJob(job) && !terminalJobStatus(String(job.status)))
    })
    this.directoryRepo.dismissReminders(ids)
    return { ok: true }
  }

  setOverviewCardState(itemId: string, action: 'archive' | 'restore' | 'dismiss') {
    const id = z.string().trim().min(1).max(320).parse(itemId)
    if (action === 'restore') {
      this.directoryRepo.delete(overviewDispositionKind, id)
      return { itemId: id, state: 'active' as const }
    }
    const state = action === 'archive' ? 'archived' as const : 'dismissed' as const
    this.directoryRepo.save(overviewDispositionKind, id, {
      id,
      state,
      updatedAt: new Date().toISOString(),
    })
    return { itemId: id, state }
  }

  receipt(conversation: string, requestId: string, withdraw = false) {
    const convId = opaqueId.parse(conversation)
    const { rounds, conversation: current } = this.conversation(convId)
    const id = identifier.parse(requestId)
    const job = rounds.find(row => row.requestId === id) ??
      (current.chatReset ? this.jobLedger.listJobsByConversationId(convId).filter(historicalJob)
        .find(row => row.requestId === id) : undefined)
    if (job) return { state: 'accepted', job }
    if (this.isPendingRequest?.(convId, id)) return { state: 'pending' }
    if (this.records().channels.some(c => c.id === current.ownerId))
      return { job: undefined, ...checkChannelReceipt({
        store: this.store, directoryRepo: this.directoryRepo, jobLedger: this.jobLedger, chatMedia: this.chatMedia,
      }, convId, id, withdraw) }
    return { state: 'notAccepted' }
  }

  async messages(conversation: string, id: string, query: unknown, signal: AbortSignal) {
    const job = readJob(this.store, id)
    if (object(job.bot).conversationId !== opaqueId.parse(conversation))
      throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
    const { before } = z.object({ before: z.string().optional() }).strict().parse(query)
    const { items, hasOlder, cursor, terminal, process } = await localActivities(this.store, id, { before, view: 'conversation' }, signal)
    return { items, hasOlder, cursor, terminal, process }
  }

  canvasesForConversation(id: string) {
    const convId = opaqueId.parse(id)
    const saved = this.directoryRepo.find('botConversation', convId)
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const hidden = hiddenChatRounds(this.directoryRepo, convId)
    return new BotCanvasSnapshotRepository(this.store).listForConversation(convId)
      .filter(c => !hidden.has(c.roundId) && !(saved.chatReset && c.inheritedFromBranch))
  }

  canvasesForRound(jobId: string) {
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    const bot = object(job.bot)
    const conversationId = typeof bot.conversationId === 'string' ? bot.conversationId : null
    const items = new BotCanvasSnapshotRepository(this.store).listForRound(id)
    return {
      jobId: id,
      conversationId,
      items,
    }
  }
}
