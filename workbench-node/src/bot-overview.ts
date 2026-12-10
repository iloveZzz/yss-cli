import { isBotAvatar, type BotAvatarChoice } from './protocol/bot-avatar.js'
import type { BotCognitiveReviewService } from './contexts/bot-cognition/index.js'
import type { BotCoordinatorMandateService } from './contexts/delivery-autonomy/index.js'
import {
  asDeliveryTask, DELIVERY_FROZEN_KIND, DELIVERY_TASK_KIND,
  type AcceptanceEntry, type BotDeliveryService, type StoredDeliveryTask,
} from './bot-delivery.js'
import type { BotL1DraftService } from './contexts/delivery-autonomy/index.js'
import type { BotMandateService, StoredMandate, StoredMandateCycle } from './bot-mandate.js'
import type { BotMemoryFactsService } from './contexts/bot-cognition/index.js'
import type { BotQueuedNotesService } from './contexts/bot-cognition/index.js'
import type { TeamOverviewContext } from './bot-team-bridge.js'
import type { BotWatcherService } from './contexts/bot-cognition/index.js'
import { historicalJob, recordedJob, terminalJobStatus } from './kernel/storage/history.js'
import type { LocalBots } from './local-bots.js'
import type { MrTriageService } from './mr-triage.js'
import type { ScopedVerifierService } from './contexts/execution-sandbox/index.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { StoredQueueItem, UnifiedQueueService } from './contexts/delivery-autonomy/index.js'

export type OverviewSection = 'attention' | 'running' | 'recent'
export type OverviewKind = 'conversation' | 'channel' | 'engineering'
export type OverviewTone = 'attention' | 'running' | 'success' | 'neutral'

export interface BotOverviewTriageSummary {
  mergeRequest: string
  itemCount: number
  latestTitle: string
  checkedAt: string
  stale: boolean
}

export interface BotOverviewTriageOnlyItem {
  deliveryId: string
  specId: string
  title: string
  botId: string | null
  botName: string
  projectId: string | null
  projectName: string | null
  triage: BotOverviewTriageSummary
}

export type BotOverviewTarget =
  | {
    kind: 'conversation'
    conversationId: string
    roundId: string | null
    jobId: string | null
    requestId: string | null
    state: string
    questionId?: string
  }
  | {
    kind: 'engineering'
    deliveryId: string
    specId: string
    frozenId: string | null
    mandateId: string | null
    queueItemId: string | null
    requestId: string | null
    record?: 'cancel' | 'mandate' | 'rounds'
    view: 'task' | 'queue' | 'spec' | 'triage' | 'team'
    teamSpecId?: string
    teamRoundId?: string
    teamStepId?: string
  }

export interface BotOverviewInlineProposal {
  kind: 'solo_readonly_question' | 'l1_draft' | 'candidate_memory' | 'candidate_project_fact'
  targetId: string
  revision: number
  questionId?: string
  prompt?: string
  questionCardType?: string
  assistantId?: string
  projectId?: string
  deliveryId?: string | null
  draftAction?: 'update_existing' | 'new_delivery' | 'fix_in_spec' | 'rebind_resume'
  adoptedSpecClauses?: string[]
  untrustedExternalExcerpts?: string[]
  suggestedAllowedPaths?: string[]
  recommendedBudget?: { maxRounds: number, maxActiveDurationMinutes: number }
  teamContext?: {
    bindingId?: string | null
    roundId?: string | null
    stepId?: string | null
    online?: boolean
  } | null
  availableVerifiers?: Array<{ id: string, name: string, command: string }>
}

export interface BotOverviewItem {
  id: string
  section: OverviewSection
  kind: OverviewKind
  stateCode: string
  stateLabel: string
  tone: OverviewTone
  title: string
  description: string
  context: string | null
  botId: string | null
  botName: string
  botProfile: string | null
  ownerId: string | null
  ownerName: string | null
  projectId: string | null
  projectName: string | null
  host: string
  updatedAt: string
  sortTime: string
  actionLabel: string
  target: BotOverviewTarget
  triage: BotOverviewTriageSummary | null
  localOnly?: boolean
  teamSync?: { status: 'online' | 'cached', readAt: string }
  inlineProposal?: BotOverviewInlineProposal | null
  unconsumedQueuedCount?: number
  disagreementBadge?: string | null
  archivedAt?: string
}

export interface BotOverviewSnapshot {
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  archivedRecent: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  restartPausedWatchers: {
    count: number
    items: Array<{
      id: string
      kind: string
      title: string
      projectId: string | null
      conversationId: string | null
      expiresAt: string
    }>
  }
  pendingProposals: {
    memories: Array<{
      assistantId: string
      assistantName: string
      memoryId: string
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
    projectFacts: Array<{
      projectId: string
      projectName: string
      factId: string
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
  }
  bots: Array<{ id: string, name: string, title: string, profile: string, avatar?: BotAvatarChoice }>
  projects: Array<{ id: string, name: string }>
}

const ATTENTION_REVIEWED_KIND = 'botAttentionReviewed'
const OVERVIEW_DISPOSITION_KIND = 'botOverviewDisposition'
const MAX_RECENT_PER_CONVERSATION = 3
const MAX_TOTAL_RECENT = 40
const MAX_ARCHIVED_RECENT = 80

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function hostLabel(raw: unknown): string {
  const value = asString(raw).trim().toLowerCase()
  if (value === 'pi') return 'Pi'
  if (value === 'dsh') return 'DeepSeek Harness'
  if (value === 'grok') return 'Grok Build'
  return value ? String(raw) : '宿主待核对'
}

type EngineeringTarget = Extract<BotOverviewTarget, { kind: 'engineering' }>
type EngineeringRow = Pick<BotOverviewItem,
  'id' | 'section' | 'stateCode' | 'stateLabel' | 'tone' | 'description' | 'context' | 'updatedAt' | 'sortTime' | 'actionLabel'
> & { target: EngineeringTarget; host?: string; localOnly?: boolean; teamSync?: { status: 'online' | 'cached', readAt: string } }

function recoveryLabel(status: string, queue?: StoredQueueItem | null) {
  if (status === 'revoking_paused') return '撤权中断待核对'
  if (status === 'revoking') return '撤权封闭中'
  if (queue?.pauseCategory === 'readonly_reconcile') return '只读轮待核对'
  if (queue?.pauseCategory === 'was_queued') return '重启后待恢复排队'
  if (queue?.closureVerified) return '封闭已核对 · 待恢复'
  return '重启后暂停'
}

function suspendReasonText(mandate: StoredMandate, cycle: StoredMandateCycle | null) {
  if (cycle?.pendingQuestion && !cycle.pendingQuestion.answeredAt) return cycle.pendingQuestion.prompt
  return cycle?.suspendedMessage || mandate.terminatedReason || '等待操作者处置原挂起记录。'
}

export class BotOverviewService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly bots: LocalBots,
    private readonly delivery: BotDeliveryService,
    private readonly mandates: BotMandateService,
    private readonly queue: UnifiedQueueService,
    private readonly triage: MrTriageService,
    private readonly l1Drafts?: BotL1DraftService,
    private readonly coordinatorMandates?: BotCoordinatorMandateService,
    private readonly watchers?: BotWatcherService,
    private readonly cognitiveReviews?: BotCognitiveReviewService,
    private readonly memoryFacts?: BotMemoryFactsService,
    private readonly queuedNotes?: BotQueuedNotesService,
    private readonly verifiers?: ScopedVerifierService,
  ) {}

  snapshot(entry: AcceptanceEntry = 'workbench', teamContext?: TeamOverviewContext): BotOverviewSnapshot {
    const generatedAt = new Date().toISOString()
    const revision = this.store.revision()
    const { catalog, conversations, projects } = this.bots.catalog()
    const assistants = new Map(catalog.assistants.map(row => {
      const id = String(row.id)
      const settings = asObject(row.settings)
      return [id, {
        id, name: asString(settings.name) || id, title: asString(settings.title), profile: asString(settings.profile) || 'custom',
        ...(isBotAvatar(settings.avatar) ? { avatar: settings.avatar } : {}),
      }]
    }))
    const channels = new Map(catalog.channels.map(row => [String(row.id), asString(asObject(row.settings).name)]))
    const projectNames = new Map(projects.map(row => [String(row.id), asString(row.name) || String(row.id)]))
    const conversationMap = new Map(conversations.map(row => [String(row.id), row]))
    const items: BotOverviewItem[] = []
    const triageOnly: BotOverviewTriageOnlyItem[] = []
    const jobs = new Map(this.store.extensionRows('job').map(row => [String(row.id), recordedJob(row)]))

    for (const [jobId, job] of jobs) {
      if (!historicalJob(job)) continue
      const bot = asObject(job.bot)
      const conversationId = asString(bot.conversationId)
      const conversation = conversationMap.get(conversationId)
      if (!conversation) continue
      const ownerId = String(conversation.ownerId)
      const channel = channels.get(ownerId)
      const botId = asString(bot.assistantId) || (channel ? null : ownerId)
      const botOwner = botId ? assistants.get(botId) : undefined
      const projectId = asString(asObject(bot.checkout).projectId) || null
      if (projectId && !projectNames.has(projectId)) continue
      const updatedAt = asString(job.updatedAt) || asString(job.createdAt) || generatedAt
      const status = asString(job.status)
      const requestId = asString(job.requestId) || null
      const title = asString(bot.prompt).slice(0, 160) || asString(conversation.title) || '未命名任务'
      const error = asString(asObject(job.error).message) || asString(job.error)
      const common = {
        id: `conv:${conversationId}:job:${jobId}`,
        kind: channel ? 'channel' as const : 'conversation' as const,
        title,
        context: null,
        botId,
        botName: asString(bot.assistantName) || botOwner?.name || '接手助手',
        botProfile: asString(bot.assistantProfile) || botOwner?.profile || null,
        ownerId,
        ownerName: channel || asString(conversation.title) || null,
        projectId,
        projectName: projectId ? projectNames.get(projectId)! : null,
        host: hostLabel(job.agentHost ?? asObject(bot.runtime).host),
        updatedAt,
        triage: null,
      }
      const target = { kind: 'conversation' as const, conversationId, roundId: jobId, jobId, requestId }
      if (status === 'waitingInput' && !conversation.archived) {
        const waiting = this.store.latestJobEvent(jobId, 'inputRequested')
        const questionId = asString(waiting?.payload.requestId)
        const structuredCardType = asString(waiting?.payload.structuredCardType) || null
        const request = asObject(waiting?.payload.request)
        const writeApproval = request.protocolMethod === 'bot/requestWrite'
        const guiApproval = request.protocolMethod === 'bot/requestGuiApproval'
        const questions = asObject(request.params).questions
        const prompt = Array.isArray(questions) ? asString(asObject(questions[0]).question) : ''
        // FR-03.1 & FR-05.1 & FR-04.3 (GUI): ONLY solo read-only Bot rounds with legacy single-question, `choice`, or `confirm` qualify inline!
        // Multi-field `form`, `draft`, edit-granted solo rounds, GUI approval cards, and ALL channel cards MUST redirect to origin conversation.
        const structuredInlineAllowed = !structuredCardType || structuredCardType === 'choice' || structuredCardType === 'confirm'
        const canInlineAnswer = !writeApproval && !guiApproval && !channel && bot.edit !== true && bot.homeWorkspace !== true && Boolean(questionId) && structuredInlineAllowed
        const waitDesc = guiApproval
          ? '本轮触发受控桌面/浏览器单次审批（切前台或跨边界上传），请返回原会话在本机核对后答复。'
          : writeApproval
            ? '请返回原会话核对并答复写入范围。'
            : bot.edit === true
              ? '本轮已授权编辑，请返回原会话核对范围后答复。'
              : !structuredInlineAllowed
                ? '本轮包含多字段表单或可编辑草稿收集卡，请前往原会话填写。'
                : '原轮次正在等待你的答复。'
        items.push({
          ...common, title: prompt.slice(0, 160) || title,
          section: 'attention', stateCode: 'answer', stateLabel: guiApproval ? '待你答复 · 桌面控制确认' : writeApproval ? '待你答复 · 写入确认' : '待你答复', tone: 'attention',
          description: waitDesc,
          sortTime: waiting?.createdAt ?? updatedAt,
          actionLabel: guiApproval ? '前往原会话审批' : writeApproval ? '查看写入确认' : canInlineAnswer && entry !== 'dsh' ? '原地答复 / 查看原问题' : (structuredInlineAllowed ? '查看原问题' : '前往原会话填写'),
          target: { ...target, state: 'answer', ...(questionId ? { questionId } : {}) },
          inlineProposal: canInlineAnswer
            ? {
                kind: 'solo_readonly_question',
                targetId: jobId,
                revision: 1,
                questionId,
                prompt: prompt || title,
                ...(structuredCardType ? { questionCardType: structuredCardType } : {}),
              }
            : null,
        })
      } else if (status === 'stopping') {
        items.push({
          ...common, section: 'attention', stateCode: 'stop', stateLabel: '停止待核对', tone: 'attention',
          description: '已提交停止请求，等待确认原轮停止结果。', sortTime: updatedAt, actionLabel: '查看停止记录',
          target: { ...target, state: 'stop' },
        })
      } else if (['interrupted', 'recoveryRequired'].includes(status) && !this.store.hasExtension(ATTENTION_REVIEWED_KIND, jobId)) {
        items.push({
          ...common, section: 'attention', stateCode: 'interrupted', tone: 'attention',
          stateLabel: status === 'recoveryRequired' ? '结果待核对' : '中断待核对',
          description: error || '请核对原轮已有写入与结论。', sortTime: this.store.latestJobEvent(jobId, 'finished')?.createdAt ?? updatedAt,
          actionLabel: '查看中断结果', target: { ...target, state: 'interrupted' },
        })
      } else if (status === 'queued' || status === 'preparing' || status === 'running') {
        const stateLabel = status === 'queued' ? '排队中' : status === 'preparing' ? '准备中' : '运行中'
        items.push({
          ...common, section: 'running', stateCode: status, stateLabel, tone: 'running',
          description: '', sortTime: updatedAt, actionLabel: '查看原轮次', target: { ...target, state: status },
        })
      } else if (terminalJobStatus(status)) {
        const completed = status === 'completed' || status === 'succeeded'
        const stateLabel = completed ? '已结束' : status === 'failed' ? '执行失败'
          : ['canceled', 'cancelled', 'stopped'].includes(status) ? '已停止' : '已中断'
        const finishedAt = this.store.latestJobEvent(jobId, 'finished')?.createdAt || updatedAt
        items.push({
          ...common, section: 'recent', stateCode: status, stateLabel, tone: completed ? 'success' : 'neutral',
          description: asString(job.summary) || error, updatedAt: finishedAt, sortTime: finishedAt,
          actionLabel: '查看原回报', target: { ...target, state: status },
        })
      }
    }

    const queues = this.queue.allItems()
    const queuesByDelivery = new Map<string, StoredQueueItem[]>()
    for (const item of queues) {
      if (!item.ref.deliveryId) continue
      const related = queuesByDelivery.get(item.ref.deliveryId) ?? []
      related.push(item)
      queuesByDelivery.set(item.ref.deliveryId, related)
    }
    const claimedQueues = new Set<string>()
    const deliveries = this.store.extensionRows(DELIVERY_TASK_KIND).map(asDeliveryTask)
    for (const task of deliveries) {
      const scope = task?.scopes.at(-1)
      if (!scope || !task) continue
      const related = queuesByDelivery.get(task.id) ?? []
      for (const queue of related) claimedQueues.add(queue.id)
      const projectId = scope.implement.projectId
      const projectName = projectNames.get(projectId)
      if (!projectName) continue

      const teamBinding = task.teamBinding?.mode === 'teamBound' ? task.teamBinding : undefined
      // Account-switch & view-revocation isolation for team-bound tasks (FR-08.2 / AC-12).
      if (teamBinding) {
        if (!teamContext?.configured || !teamContext.accountId) continue
        if (!teamBinding.projectId || !teamContext.permissionsByProject.has(teamBinding.projectId)) continue
        if (teamBinding.accountId && teamBinding.accountId !== teamContext.accountId) continue
      }

      const botId = scope.implement.assistantId || null
      const bot = botId ? assistants.get(botId) : undefined
      const title = scope.draft.goal || task.source.title
      const common = {
        kind: 'engineering' as const, title, botId, botName: bot?.name || scope.implement.assistantName || '工程 Bot',
        botProfile: bot?.profile ?? null, ownerId: null, ownerName: task.source.title || null, projectId, projectName,
      }
      const triage = this.triageSummary(task.id)
      const mandate = this.mandates.listForDelivery(task.id).at(-1) ?? null
      let detail: ReturnType<BotMandateService['getMandate']> | undefined
      if (mandate) {
        try { detail = this.mandates.getMandate(mandate.id) } catch { /* The queue may outlive its cycle record. */ }
      }
      const queue = [detail?.queueItem, ...related.slice().reverse()].find(row => row
        && !['completed', 'terminated'].includes(row.status)
        && (!row.ref.mandateId || row.ref.mandateId === mandate?.id)) ?? null
      const frozen = task.freezes.findLast(row => row.revision === scope.revision)
      const attempts = task.attempts.filter(row => row.revision === scope.revision && !row.withdrawn)
      const currentAttempt = attempts.find(row => row.requestId === task.dispatchRequestId)
        ?? attempts.findLast(row => row.jobId && !row.settledLocallyAt) ?? attempts.at(-1)
      const jobFor = (attempt?: typeof currentAttempt) => attempt?.jobId ? jobs.get(attempt.jobId) : undefined
      const acceptedHost = jobFor(currentAttempt)?.agentHost
      const host = hostLabel(queue?.status === 'queued' ? null : (mandate?.implement.runtimeHost ?? acceptedHost))
      const target: EngineeringTarget = {
        kind: 'engineering', deliveryId: task.id, specId: task.source.specId, frozenId: frozen?.id ?? null,
        mandateId: mandate?.id ?? null, queueItemId: queue?.id ?? null, requestId: null, view: 'task',
      }
      const revisionLabel = `修订 R${scope.revision} · Spec ${task.source.version.slice(0, 12)}`
      const recovery = [queue?.status, mandate?.status].find(status =>
        status === 'revoking' || status === 'revoking_paused' || status === 'paused')
      const openRequests = this.delivery.acceptanceRequests(task, entry)
      const currentRequest = openRequests.find(row => row.frozenId === frozen?.id)
      const relevantReceipts = task.receipts.filter(row => row.source.specId === task.source.specId)
      const currentReceipt = relevantReceipts.findLast(row => row.frozen.id === frozen?.id)
      const add = (row: EngineeringRow) => items.push({ ...common, host, triage, ...row })
      const makeCandidateContext = (ref: (typeof task.freezes)[number], specVersion = task.source.version) =>
        `修订 R${ref.revision} · 冻结 ${ref.digest.slice(0, 12)} · Spec ${specVersion.slice(0, 12)}`
      const candidateId = frozen ? `delivery:${task.id}:candidate:${frozen.id}` : ''
      const waitTime = queue?.updatedAt || mandate?.updatedAt || task.updatedAt
      const countBeforeTask = items.length

      // Original recovery and job operations take precedence over working on a frozen candidate.
      const operation = task.status === 'canceling' ? 'cancel' : task.status === 'stopPending' ? 'stop'
        : task.status === 'admissionPending' || (jobFor(currentAttempt)?.agentDispatchUncertain === true
          && !currentAttempt?.settledLocallyAt && ['preparing', 'recoveryRequired'].includes(asString(jobFor(currentAttempt)?.status))) ? 'dispatch'
          : null
      for (const request of openRequests) {
        if (request.state === 'failed') continue
        const original = task.freezes.find(row => row.id === request.frozenId && row.revision === request.revision)
        if (request.frozenId === frozen?.id && (operation || recovery || mandate?.status === 'suspended')) continue
        add({
          id: `delivery:${task.id}:candidate:${request.frozenId}`, section: 'attention', stateCode: 'accept_pending',
          stateLabel: '验收结果待核对', tone: 'attention', localOnly: true,
          description: `原验收决定为「${request.passed ? '通过' : '退回'}」，请核对原请求。`,
          context: original ? makeCandidateContext(original, request.specVersion) : `修订 R${request.revision} · Spec ${request.specVersion.slice(0, 12)}`,
          updatedAt: request.createdAt, sortTime: request.createdAt, actionLabel: '核对验收结果',
          target: { ...target, view: 'spec', frozenId: request.frozenId, requestId: request.requestId },
        })
      }

      if (operation) {
        const unresolved = attempts.filter(row => !row.settledLocallyAt)
        const attempt = operation === 'stop' ? unresolved.findLast(row => row.stopRequested) ?? unresolved.at(-1) : currentAttempt
        const stateLabel = operation === 'cancel' ? '取消待核对' : operation === 'stop' ? '停止待核对' : '受理待核对'
        add({
          id: `delivery:${task.id}:op:${operation === 'cancel' ? 'cancel' : attempt?.requestId || operation}`,
          section: 'attention', stateCode: `op_${operation}`, stateLabel, tone: 'attention',
          description: operation === 'cancel' ? `父任务取消中，${unresolved.length} 个子请求待核对。`
            : operation === 'stop' ? '等待原轮回报停止及封闭结果。' : '请核对原轮受理状态与写入占用。',
          context: operation === 'cancel' || !attempt ? revisionLabel : `${revisionLabel} · 原请求 ${attempt.requestId}`,
          host: hostLabel(jobFor(attempt)?.agentHost),
          updatedAt: task.updatedAt, sortTime: task.updatedAt,
          actionLabel: operation === 'cancel' ? '查看父任务取消' : '核对原请求',
          target: { ...target, record: operation === 'cancel' ? 'cancel' : 'rounds',
            requestId: operation === 'cancel' ? null : attempt?.requestId ?? null },
        })
      } else if (recovery) {
        add({
          id: `delivery:${task.id}:recovery`, section: 'attention', stateCode: 'recovery',
          stateLabel: recoveryLabel(recovery, queue), tone: 'attention',
          description: queue?.pauseReason || '请在原位置核对进程封闭与恢复条件。',
          context: revisionLabel, updatedAt: waitTime, sortTime: waitTime, actionLabel: queue ? '查看原队列' : '查看原任务',
          target: { ...target, view: queue ? 'queue' : 'task' },
        })
      } else if (mandate && (mandate.status === 'suspended' || (mandate.status === 'manual_handoff' && !frozen))) {
        const question = detail?.cycle.pendingQuestion
        const awaitingAnswer = Boolean(question && !question.answeredAt)
        add({
          id: `delivery:${task.id}:mandate:${mandate.id}`, section: 'attention', stateCode: 'mandate_suspended',
          stateLabel: awaitingAnswer ? '待你答复' : mandate.status === 'manual_handoff' ? '待人工接管' : '挂起待处置',
          tone: 'attention', description: suspendReasonText(mandate, detail?.cycle ?? null),
          context: `Mandate R${mandate.revisionNo} · ${revisionLabel}`, updatedAt: mandate.updatedAt,
          sortTime: mandate.updatedAt, actionLabel: '查看原挂起记录', target: { ...target, record: 'mandate' },
        })
      } else if (teamBinding && teamContext) {
        const teamProjectId = teamBinding.projectId!
        const teamSpecId = teamBinding.teamSpecId!
        const teamRoundId = teamBinding.roundId!
        const teamStepId = teamBinding.stepId!
        const perms = teamContext.permissionsByProject.get(teamProjectId) ?? []
        const canReport = perms.includes('report')
        const roundKey = `${teamProjectId}:${teamSpecId}:${teamRoundId}`
        const roundEntry = teamContext.roundsBySpecKey.get(roundKey)
        const teamRound = roundEntry?.detail.round ?? null
        const teamSync: { status: 'online' | 'cached', readAt: string } = roundEntry
          ? { status: roundEntry.freshness, readAt: roundEntry.readAt }
          : { status: teamContext.freshness === 'online' ? 'online' : 'cached', readAt: teamContext.readAt ?? generatedAt }
        const syncSuffix = teamSync.status === 'cached' ? `（上次同步 ${teamSync.readAt} · 待更新）` : ''
        const teamTargetBase: EngineeringTarget = {
          ...target,
          teamSpecId,
          teamRoundId,
          teamStepId,
        }
        const pendingItems = teamContext.pendingByDelivery.get(task.id) ?? []
        const unknownPending = pendingItems.findLast(p => p.state === 'unknown')
        const actionablePending = pendingItems.findLast(p => p.state === 'saved' || p.state === 'review')
        const acceptedPending = pendingItems.findLast(p => p.state === 'accepted')
        const stepItems = teamRound?.progress.items.filter(item => item.step === teamStepId) ?? []
        const returnedItems = stepItems.filter(item => item.state === 'returned')
        const ownReports = teamRound?.reports.filter(r =>
          r.input.step === teamStepId && r.actor === teamContext.accountId && r.attribution === 'current') ?? []
        const latestOwnReport = ownReports.at(-1)
        const latestReportInvalidated = Boolean(
          latestOwnReport && (latestOwnReport.invalidated
            || teamRound?.invalidations.some(inv => inv.reportId === latestOwnReport.id)),
        )
        const allStepPassed = stepItems.length > 0 && stepItems.every(item => item.passed)
        const passedCount = stepItems.filter(item => item.passed).length
        const requiredStepItems = stepItems.filter(item => item.required)
        const requiredPassedCount = requiredStepItems.filter(item => item.passed).length

        if (unknownPending) {
          add({
            id: `delivery:${task.id}:team:unknown:${unknownPending.action.operationId}`,
            section: 'attention',
            stateCode: 'team_report_unknown',
            stateLabel: '团队上报结果待核对',
            tone: 'attention',
            localOnly: true,
            teamSync,
            description: `本入口待核对：${unknownPending.message || '发出后断线或超时，重连后先按原 operationId 核对回执。'}${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: unknownPending.savedAt,
            sortTime: unknownPending.savedAt,
            actionLabel: '核对上报回执',
            target: { ...teamTargetBase, view: 'task' },
          })
        } else if (actionablePending) {
          const reason = !canReport
            ? '当前账号已失去 report 权限，本地草稿仅可只读查阅或放弃，不可提交。'
            : actionablePending.state === 'review'
              ? (actionablePending.message || '团队版本漂移、原件复检失败或权限变更，待核对处置。')
              : '已落盘离线待提交队列，连网后可核对并提交。'
          add({
            id: `delivery:${task.id}:team:pending:${actionablePending.action.operationId}`,
            section: 'attention',
            stateCode: 'team_report_pending',
            stateLabel: '待上送团队轮次',
            tone: 'attention',
            teamSync,
            description: `${reason}${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: actionablePending.savedAt,
            sortTime: actionablePending.savedAt,
            actionLabel: canReport ? '核对并上送' : '只读查看草稿',
            target: { ...teamTargetBase, view: 'task' },
          })
        } else if (teamRound && !teamRound.active) {
          const cancelled = teamRound.outcomes.at(-1)?.kind === 'cancelled'
          add({
            id: `delivery:${task.id}:team:ended:${teamRound.id}`,
            section: 'recent',
            stateCode: 'team_settled',
            stateLabel: cancelled ? '团队轮次已取消' : '团队轮次已结案',
            tone: cancelled ? 'neutral' : 'success',
            teamSync,
            description: (teamRound.outcomes.at(-1)?.reason || '团队轮次已结束。') + syncSuffix,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: teamRound.outcomes.at(-1)?.at || task.updatedAt,
            sortTime: teamRound.outcomes.at(-1)?.at || task.updatedAt,
            actionLabel: '只读回看',
            target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
          })
        } else if (returnedItems.length > 0 || latestReportInvalidated) {
          const isReturned = returnedItems.length > 0
          const summary = isReturned
            ? returnedItems.map(i => `${i.id}：${i.decision?.input.reason || '已退回'}`).join('；')
            : (teamRound?.invalidations.findLast(inv => inv.reportId === latestOwnReport?.id)?.reason || '已上送证据被负责人作废，请重新补证。')
          add({
            id: `delivery:${task.id}:team:${isReturned ? 'returned' : 'invalidated'}`,
            section: 'attention',
            stateCode: isReturned ? 'team_returned' : 'team_invalidated',
            stateLabel: isReturned ? '团队已退回 · 待修复' : '证据已作废 · 待补证',
            tone: 'attention',
            teamSync,
            description: `${summary}${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: task.updatedAt,
            sortTime: task.updatedAt,
            actionLabel: '起草修复',
            target: { ...teamTargetBase, view: 'task' },
          })
        } else if (allStepPassed) {
          add({
            id: `delivery:${task.id}:team:passed:${teamStepId}`,
            section: 'recent',
            stateCode: 'team_settled',
            stateLabel: '团队已签收',
            tone: 'success',
            teamSync,
            description: `步骤 ${teamStepId} 全部 ${passedCount} 项适用 AC 已获团队签收通过。${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: task.updatedAt,
            sortTime: task.updatedAt,
            actionLabel: '只读回看',
            target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
          })
        } else if (
          (acceptedPending && (!frozen || acceptedPending.frozenId === frozen.id))
          || (latestOwnReport && !latestReportInvalidated)
        ) {
          // Always classified under `running` (NEVER counted in `attentionCount` on Electron or DSH — FR-08 / AC-12).
          const countText = requiredStepItems.length > 0
            ? `已通过 ${requiredPassedCount}/${requiredStepItems.length} 必验 AC`
            : `已通过 ${passedCount}/${stepItems.length} 适用 AC`
          add({
            id: `delivery:${task.id}:team:awaiting:${teamStepId}`,
            section: 'running',
            stateCode: 'team_awaiting_accept',
            stateLabel: '等待团队签收',
            tone: 'running',
            teamSync,
            description: `${countText}${entry === 'dsh' ? '；团队逐 AC 签收请至 Electron 桌面或浏览器办理' : ''}${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: latestOwnReport?.at || acceptedPending?.savedAt || task.updatedAt,
            sortTime: latestOwnReport?.at || acceptedPending?.savedAt || task.updatedAt,
            actionLabel: entry === 'dsh' ? '请至 Electron/浏览器签收' : '前往团队生命周期页',
            target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
          })
        } else if (frozen && !['canceled', 'passed', 'returned'].includes(task.status)
          && teamBinding.bindingState !== 'exitedReadOnly'
          && this.store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
          add({
            id: candidateId,
            section: 'attention',
            stateCode: 'team_report_pending',
            stateLabel: '待上送团队轮次',
            tone: 'attention',
            teamSync,
            description: `冻结候选已生成未入队待核对草稿，请核对脱敏与受控原件后显式上送团队轮次。${syncSuffix}`,
            context: `步骤 ${teamStepId} · ${makeCandidateContext(frozen)}`,
            updatedAt: frozen.createdAt,
            sortTime: frozen.createdAt,
            actionLabel: '核对并上送',
            target: { ...teamTargetBase, view: 'task' },
          })
        } else if (task.status === 'running' || queue?.status === 'queued'
          || queue?.status === 'running' || ['queued', 'running', 'frozen', 'auto_review'].includes(mandate?.status ?? '')) {
          const currentJob = jobFor(currentAttempt)
          const verifierRunning = queue?.status === 'running' && this.queue.leasesForItem(queue).some(lease => lease.kind === 'verifier')
          const phase = queue?.status === 'queued' || mandate?.status === 'queued' ? '排队中'
            : mandate?.status === 'auto_review' ? '独立只读核对中'
              : mandate?.status === 'frozen' ? '候选已冻结，准备核对'
                : verifierRunning ? '受控验证中'
                  : currentJob?.status === 'preparing' ? '已受理 · 准备中' : '执行中'
          add({
            id: `delivery:${task.id}:running`, section: 'running', stateCode: 'running', stateLabel: phase, tone: 'running',
            teamSync,
            description: mandate ? `Mandate R${mandate.revisionNo}${syncSuffix}` : syncSuffix, context: `步骤 ${teamStepId} · ${revisionLabel}`,
            updatedAt: waitTime, sortTime: waitTime, actionLabel: '查看执行进度',
            target: { ...teamTargetBase, record: mandate ? 'mandate' : 'rounds', requestId: currentAttempt?.requestId ?? null },
          })
        }
      } else if ((!currentRequest || currentRequest.state === 'failed') && frozen && !currentReceipt
        && !['canceled', 'passed', 'returned'].includes(task.status) && this.store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
        const basis = this.delivery.acceptanceBasis(task, frozen)
        const candidateMandate = mandate?.frozenId === frozen.id ? mandate : null
        const reviewAttempt = attempts.findLast(row => row.input.role === 'review' && row.frozenId === frozen.id
          && Boolean(jobFor(row)) && !terminalJobStatus(asString(jobFor(row)?.status)))
        const autoReviewStatus = candidateMandate?.autoReviewStatus
        const reviewInFlight = autoReviewStatus === 'running' || Boolean(reviewAttempt)
        const currentJob = jobFor(currentAttempt)
        const otherRun = task.status === 'running' && currentJob && !reviewAttempt && !terminalJobStatus(asString(currentJob.status))
        const awaitingOther = Boolean(otherRun || queue?.status === 'queued' || ['queued', 'running'].includes(mandate?.status ?? ''))
        const canAddBasis = !task.blocked && ['draft', 'review'].includes(task.status) && !awaitingOther
          && attempts.some(attempt => attempt.readable && (attempt.frozenId === frozen.id
            || (attempt.input.role === 'implement' && attempt.frozenId === null))
            && terminalJobStatus(asString(jobFor(attempt)?.status)))
        const missing = basis.missing.map(item => `${item.id}（${item.reason}）`)
        if (basis.reviewRequired && !basis.reviewClear && !reviewInFlight) {
          const reason = autoReviewStatus === 'failed' ? '独立只读核对失败'
            : autoReviewStatus === 'timeout' ? '独立只读核对超时'
              : autoReviewStatus === 'stopped' ? '独立只读核对已停止'
                : autoReviewStatus === 'skipped_drift' ? '独立只读核对因漂移中止'
                  : basis.review ? '独立只读核对尚未确认无阻塞' : '缺少独立只读核对回报'
          missing.push(reason)
        }
        if (task.blocked) missing.push(task.blocked)
        const waiting = awaitingOther || (reviewInFlight && !(canAddBasis && basis.missing.length))
          || (mandate?.status === 'frozen' && !canAddBasis)
        const ready = !missing.length && !reviewInFlight && !waiting
        const shortMissing = missing.join('、')
        const waitingFor = reviewInFlight ? '等待独立只读核对回报'
          : queue?.status === 'queued' ? '等待工程队列启动'
            : currentJob?.status === 'preparing' ? '正在准备工程执行轮' : '等待当前工程执行收尾'
        const failedDecision = currentRequest?.state === 'failed'
          ? `原决定「${currentRequest.passed ? '通过' : '退回'}」未写回：${currentRequest.failure || '请核对原请求'}。` : ''
        add({
          id: candidateId,
          section: waiting ? 'running' : 'attention',
          stateCode: waiting ? 'evidence_waiting' : ready ? 'ready_accept' : 'evidence_missing',
          stateLabel: waiting ? (reviewInFlight ? '等待在途核对' : waitingFor) : ready ? '待人工验收' : '待补验收依据',
          tone: waiting ? 'running' : 'attention',
          description: [
            shortMissing ? `尚缺有效依据：${shortMissing}。` : '',
            waiting ? `${waitingFor}，此步骤完成后可继续办理。` : reviewInFlight ? '同时等待独立只读核对回报。' : '',
            ready && !failedDecision ? '请在原 Spec 核对凭证并提交验收决定。' : '',
            failedDecision,
          ].filter(Boolean).join(' '),
          context: makeCandidateContext(frozen),
          host: reviewInFlight ? hostLabel(candidateMandate?.autoReview.runtimeHost ?? jobFor(reviewAttempt)?.agentHost) : host,
          updatedAt: task.updatedAt, sortTime: ready ? basis.readyAt : task.updatedAt,
          actionLabel: waiting ? '查看核对进度' : ready ? '回原 Spec 验收' : '查看缺项',
          target: { ...target, view: ready ? 'spec' : 'task', requestId: currentRequest?.requestId ?? null },
        })
      } else if (!currentReceipt && !currentRequest && (task.status === 'running' || queue?.status === 'queued'
        || queue?.status === 'running' || ['queued', 'running', 'frozen', 'auto_review'].includes(mandate?.status ?? ''))) {
        const currentJob = jobFor(currentAttempt)
        const verifierRunning = queue?.status === 'running' && this.queue.leasesForItem(queue).some(lease => lease.kind === 'verifier')
        const phase = queue?.status === 'queued' || mandate?.status === 'queued' ? '排队中'
          : mandate?.status === 'auto_review' ? '独立只读核对中'
            : mandate?.status === 'frozen' ? '候选已冻结，准备核对'
              : verifierRunning ? '受控验证中'
                : currentJob?.status === 'preparing' ? '已受理 · 准备中' : '执行中'
        add({
          id: `delivery:${task.id}:running`, section: 'running', stateCode: 'running', stateLabel: phase, tone: 'running',
          description: mandate ? `Mandate R${mandate.revisionNo}` : '', context: revisionLabel,
          updatedAt: waitTime, sortTime: waitTime, actionLabel: '查看执行进度',
          target: { ...target, record: mandate ? 'mandate' : 'rounds', requestId: currentAttempt?.requestId ?? null },
        })
      }

      for (const receipt of relevantReceipts) {
        const current = receipt === currentReceipt
        if (!current && receipt.frozen.id === frozen?.id) continue
        if (current && items.slice(countBeforeTask).some(row => row.id === candidateId)) continue
        items.push({
          ...common, host,
          triage: current && items.length === countBeforeTask ? triage : null,
          id: current ? candidateId : `delivery:${task.id}:receipt:${receipt.requestId}`,
          section: 'recent', stateCode: receipt.passed ? 'passed' : 'returned',
          stateLabel: receipt.passed ? '验收通过' : '验收退回', tone: receipt.passed ? 'success' : 'neutral',
          description: receipt.reason, context: (current ? '' : '历史记录 · ') + makeCandidateContext(receipt.frozen, asString(receipt.source.version) || task.source.version),
          updatedAt: receipt.createdAt, sortTime: receipt.createdAt, actionLabel: '查看原回执',
          target: { ...target, view: 'spec', frozenId: receipt.frozen.id, requestId: receipt.requestId },
        })
      }
      if (triage && !items.slice(countBeforeTask).some(row => row.triage)) {
        triageOnly.push({ deliveryId: task.id, specId: task.source.specId, title, botId, botName: common.botName, projectId, projectName, triage })
      }
    }

    for (const queue of queues) {
      const projectName = projectNames.get(queue.projectId)
      if (!projectName || claimedQueues.has(queue.id) || ['completed', 'terminated'].includes(queue.status)) continue
      const isAttention = queue.status !== 'running' && queue.status !== 'queued'
      const stateLabel = queue.status === 'queued' ? '排队中' : queue.status === 'running' ? '执行中'
        : queue.status === 'suspended' ? '挂起待处置' : queue.status === 'manual_handoff' ? '待人工接管' : recoveryLabel(queue.status, queue)
      items.push({
        id: `queue:${queue.id}`, section: isAttention ? 'attention' : 'running', kind: 'engineering',
        stateCode: queue.status, stateLabel, tone: isAttention ? 'attention' : 'running',
        title: queue.title, description: queue.pauseReason || '', context: queue.writesProject ? '写入占位' : '只读任务',
        botId: null, botName: '工作台队列', botProfile: null, ownerId: null, ownerName: null,
        projectId: queue.projectId, projectName, host: '工作台', updatedAt: queue.updatedAt, sortTime: queue.updatedAt,
        actionLabel: '查看原队列', triage: null,
        target: {
          kind: 'engineering', deliveryId: queue.ref.deliveryId || '', specId: queue.ref.specId || '',
          frozenId: null, mandateId: queue.ref.mandateId ?? null, queueItemId: queue.id, requestId: null, view: 'queue',
        },
      })
    }

    const attention = items.filter(row => row.section === 'attention').sort((a, b) => a.sortTime.localeCompare(b.sortTime))
    const running = items.filter(row => row.section === 'running').sort((a, b) => b.sortTime.localeCompare(a.sortTime))
    const recentPool: BotOverviewItem[] = items.filter(row => row.section === 'recent')

    // Track projects/deliveries covered by attention Coordinator Mandates so child Watchers/L1-Drafts dedupe into the parent (FR-07.1).
    const attentionCoordinatorProjects = new Set<string>()
    const attentionCoordinatorDeliveries = new Set<string>()
    if (this.coordinatorMandates) {
      for (const coord of this.coordinatorMandates.list({ includeSuperseded: false })) {
        if (coord.status === 'completed' || coord.status === 'revoked') continue
        const attentionChildren = coord.children.filter(c =>
          ['blockedByDependency', 'upstreamChanged', 'paused', 'failedOrSuspended', 'revoking_paused'].includes(c.status),
        )
        const needsAttention = attentionChildren.length > 0
        if (needsAttention) {
          for (const ch of coord.children) {
            attentionCoordinatorProjects.add(ch.projectId)
            if (ch.deliveryId) attentionCoordinatorDeliveries.add(ch.deliveryId)
          }
        }
        const primaryProject = coord.children[0]?.projectId ?? null
        const row: BotOverviewItem = {
          id: `coordinator:${coord.id}`,
          section: needsAttention ? 'attention' : 'running',
          kind: 'engineering',
          stateCode: needsAttention ? 'coordinator_attention' : 'coordinator_running',
          stateLabel: needsAttention
            ? `跨仓 Mandate 待处置（${attentionChildren.length} 仓）`
            : `跨仓 Mandate 推进中（v${coord.version}）`,
          tone: needsAttention ? 'attention' : 'running',
          title: `跨仓协同 Mandate v${coord.version}（${coord.children.length} 仓）`,
          description: needsAttention
            ? `需处置子仓：${attentionChildren.map(c => `${projectNames.get(c.projectId) ?? c.projectId}(${c.status})`).join('、')}`
            : `全局已用轮次 ${coord.usedTotalRounds}/${coord.globalBudget.maxTotalRounds}`,
          context: coord.specId,
          botId: null,
          botName: '跨仓协同',
          botProfile: null,
          ownerId: null,
          ownerName: null,
          projectId: primaryProject,
          projectName: primaryProject ? (projectNames.get(primaryProject) ?? primaryProject) : null,
          host: 'Coordinator',
          updatedAt: coord.updatedAt,
          sortTime: coord.updatedAt,
          actionLabel: needsAttention ? '处置跨仓异常' : '查看拓扑进度',
          target: {
            kind: 'engineering',
            deliveryId: coord.children[0]?.deliveryId ?? coord.id,
            specId: coord.specId,
            frozenId: null,
            mandateId: coord.id,
            queueItemId: null,
            requestId: null,
            view: 'task',
          },
          triage: null,
          inlineProposal: null,
        }
        if (needsAttention) attention.push(row)
        else running.push(row)
      }
    }

    // Wave 3 FR-06.1 & Iteration FR-03/FR-07.1: Merge active L1-Drafts (deduped against team_returned & attention Coordinator Mandate)
    const activeL1DraftIds = new Set<string>()
    if (this.l1Drafts) {
      const existingTeamReturnKeys = new Set(
        attention
          .filter(item => item.stateCode === 'team_returned' && item.target.kind === 'engineering' && item.target.teamRoundId && item.target.teamStepId)
          .map(item => `${(item.target as EngineeringTarget).teamRoundId}:${(item.target as EngineeringTarget).teamStepId}`),
      )
      for (const draft of this.l1Drafts.list({ includeStale: false })) {
        activeL1DraftIds.add(draft.id)
        if (draft.deliveryId && attentionCoordinatorDeliveries.has(draft.deliveryId)) continue
        if (attentionCoordinatorProjects.has(draft.projectId)) continue
        if (draft.sourceKind === 'team_return' && draft.teamContext?.roundId && draft.teamContext?.stepId) {
          const key = `${draft.teamContext.roundId}:${draft.teamContext.stepId}`
          if (existingTeamReturnKeys.has(key)) continue
        }
        attention.push({
          id: `l1-draft:${draft.id}`,
          section: 'attention',
          kind: 'engineering',
          stateCode: 'l1_draft_pending',
          stateLabel: draft.sourceKind === 'mr_triage' ? 'MR 失败待核对草稿'
            : draft.sourceKind === 'team_return' ? '团队退回待核对草稿' : '团队换版待核对草稿',
          tone: 'attention',
          title: draft.title,
          description: draft.goalSummary,
          context: draft.sourceId,
          botId: null,
          botName: 'L1-Draft 自动起草',
          botProfile: null,
          ownerId: null,
          ownerName: null,
          projectId: draft.projectId,
          projectName: projectNames.get(draft.projectId) ?? draft.projectId,
          host: '只读起草',
          updatedAt: draft.updatedAt,
          sortTime: draft.updatedAt,
          actionLabel: entry === 'dsh' ? '查看草稿' : '原地微调并签发',
          target: {
            kind: 'engineering',
            deliveryId: draft.deliveryId ?? draft.id,
            specId: draft.specId,
            frozenId: null,
            mandateId: null,
            queueItemId: null,
            requestId: null,
            view: draft.sourceKind === 'mr_triage' ? 'triage' : 'team',
            ...(draft.teamContext?.roundId ? { teamRoundId: draft.teamContext.roundId } : {}),
            ...(draft.teamContext?.stepId ? { teamStepId: draft.teamContext.stepId } : {}),
          },
          triage: null,
          inlineProposal: {
            kind: 'l1_draft',
            targetId: draft.id,
            revision: draft.revision,
            projectId: draft.projectId,
            deliveryId: draft.deliveryId,
            draftAction: draft.draftAction,
            adoptedSpecClauses: draft.adoptedSpecClauses,
            untrustedExternalExcerpts: draft.untrustedExternalExcerpts,
            suggestedAllowedPaths: draft.suggestedAllowedPaths,
            recommendedBudget: draft.recommendedBudget,
            teamContext: draft.teamContext
              ? {
                  bindingId: draft.teamContext.bindingId ?? null,
                  roundId: draft.teamContext.roundId ?? null,
                  stepId: draft.teamContext.stepId ?? null,
                  online: Boolean(draft.teamContext.bindingId),
                }
              : null,
            availableVerifiers: (() => {
              if (!this.verifiers) return []
              try {
                return this.verifiers.listProjectVerifiers(draft.projectId).items
                  .filter(v => v.enabled !== false)
                  .map(v => ({
                    id: v.id,
                    name: v.name,
                    command: v.command.join(' '),
                  }))
              } catch {
                return []
              }
            })(),
          },
        })
      }
    }

    // Iteration FR-02 & FR-07.1: Merge active Watchers/Heartbeats & unified cold-restart paused summary (1 count)
    const restartPausedList: BotOverviewSnapshot['restartPausedWatchers']['items'] = []
    if (this.watchers) {
      for (const w of this.watchers.list({ includeTerminal: false })) {
        if (w.status === 'paused' && w.pauseReason === 'restart_paused') {
          restartPausedList.push({
            id: w.id,
            kind: w.kind,
            title: w.title,
            projectId: w.projectId,
            conversationId: w.conversationId,
            expiresAt: w.expiresAt,
          })
          continue
        }
        if (w.status === 'paused') continue // Manual pause does NOT enter attentionCount
        if (w.status === 'alerted') {
          // Dedupe alerted Watcher linked to same-source active L1-Draft or attention Coordinator Mandate
          if (w.linkedL1DraftId && activeL1DraftIds.has(w.linkedL1DraftId)) continue
          if (w.deliveryId && attentionCoordinatorDeliveries.has(w.deliveryId)) continue
          if (w.projectId && w.kind !== 'conversation_heartbeat' && attentionCoordinatorProjects.has(w.projectId)) continue
          attention.push({
            id: `watcher:${w.id}`,
            section: 'attention',
            kind: w.kind === 'conversation_heartbeat' ? 'conversation' : 'engineering',
            stateCode: 'watcher_alerted',
            stateLabel: w.kind === 'conversation_heartbeat' ? '会话跟进提醒' : '主动盯盘命中变化',
            tone: 'attention',
            title: w.title,
            description: w.lastChangeSummary || '盯盘对象已检测到新变化（仅只读摘要，未写盘）。',
            context: `${w.checksUsed}/${w.maxChecks} 次检查`,
            botId: w.assistantId,
            botName: w.kind === 'conversation_heartbeat' ? '会话跟进' : '主动盯盘',
            botProfile: null,
            ownerId: null,
            ownerName: null,
            projectId: w.projectId,
            projectName: w.projectId ? (projectNames.get(w.projectId) ?? w.projectId) : null,
            host: '只读盯盘',
            updatedAt: w.updatedAt,
            sortTime: w.updatedAt,
            actionLabel: '查看并标记已阅',
            target: w.kind === 'conversation_heartbeat'
              ? { kind: 'conversation', conversationId: w.conversationId ?? '', roundId: null, jobId: null, requestId: null, state: 'heartbeat' }
              : { kind: 'engineering', deliveryId: w.deliveryId ?? w.id, specId: w.specId ?? '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' },
            triage: null,
            inlineProposal: null,
          })
        } else if (w.status === 'active') {
          running.push({
            id: `watcher:${w.id}`,
            section: 'running',
            kind: w.kind === 'conversation_heartbeat' ? 'conversation' : 'engineering',
            stateCode: 'watcher_active',
            stateLabel: w.kind === 'conversation_heartbeat' ? '会话跟进中' : '外部盯盘中',
            tone: 'running',
            title: w.title,
            description: `已检查 ${w.checksUsed}/${w.maxChecks} 次 · 截止 ${w.expiresAt}`,
            context: null,
            botId: w.assistantId,
            botName: w.kind === 'conversation_heartbeat' ? '会话跟进' : '主动盯盘',
            botProfile: null,
            ownerId: null,
            ownerName: null,
            projectId: w.projectId,
            projectName: w.projectId ? (projectNames.get(w.projectId) ?? w.projectId) : null,
            host: '只读盯盘',
            updatedAt: w.updatedAt,
            sortTime: w.updatedAt,
            actionLabel: '管理盯盘',
            target: w.kind === 'conversation_heartbeat'
              ? { kind: 'conversation', conversationId: w.conversationId ?? '', roundId: null, jobId: null, requestId: null, state: 'heartbeat' }
              : { kind: 'engineering', deliveryId: w.deliveryId ?? w.id, specId: w.specId ?? '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' },
            triage: null,
            inlineProposal: null,
          })
        }
      }
      if (restartPausedList.length > 0) {
        attention.unshift({
          id: 'watchers:restart_paused_summary',
          section: 'attention',
          kind: 'engineering',
          stateCode: 'watchers_restart_paused',
          stateLabel: `重启待恢复盯盘（${restartPausedList.length} 项）`,
          tone: 'attention',
          title: `工作台冷重启已暂停 ${restartPausedList.length} 条未过期盯盘/会话跟进`,
          description: '为遵守零静默后台重启红线，请展开按工程/单聊逐项一键恢复或关闭。',
          context: null,
          botId: null,
          botName: '主动盯盘',
          botProfile: null,
          ownerId: null,
          ownerName: null,
          projectId: restartPausedList[0]?.projectId ?? null,
          projectName: restartPausedList[0]?.projectId ? (projectNames.get(restartPausedList[0].projectId) ?? restartPausedList[0].projectId) : null,
          host: '只读盯盘',
          updatedAt: generatedAt,
          sortTime: generatedAt,
          actionLabel: '逐项恢复或关闭',
          target: { kind: 'engineering', deliveryId: '', specId: '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'queue' },
          triage: null,
          inlineProposal: null,
        })
      }
    }

    // Iteration FR-05 & FR-07.1: Merge Advisor/Committee reviews (running -> running; terminal -> recent, splitVerdict badged without adding to attentionCount)
    if (this.cognitiveReviews) {
      for (const rev of this.cognitiveReviews.list().slice(0, 20)) {
        const isRunning = rev.status === 'blindReview' || rev.status === 'debateR1' || rev.status === 'debateR2'
        const row: BotOverviewItem = {
          id: `cognitive:${rev.id}`,
          section: isRunning ? 'running' : 'recent',
          kind: 'engineering',
          stateCode: `cognitive_${rev.status}`,
          stateLabel: isRunning
            ? (rev.mode === 'committee' ? '双模型辩论中' : '顾问二审中')
            : rev.status === 'converged'
              ? '协同复核已收敛'
              : rev.status === 'splitVerdict'
                ? '存在未收敛分歧待裁决'
                : '协同复核部分中断',
          tone: isRunning ? 'running' : rev.status === 'converged' ? 'success' : 'neutral',
          title: `${rev.mode === 'committee' ? 'Committee 辩论' : 'Advisor 二审'} · ${rev.targetKind} (${rev.targetId.slice(0, 12)})`,
          description: rev.degradedHomogeneous
            ? `单模型降级盲审 · ${rev.consensus.length} 项共识 / ${rev.disagreements.length} 项分歧`
            : rev.failureReason || `${rev.rounds.length} 轮只读复核 · ${rev.consensus.length} 项共识 / ${rev.disagreements.length} 项分歧`,
          context: rev.targetVersion,
          botId: null,
          botName: rev.mode === 'committee' ? 'Committee 协同' : 'Advisor 二审',
          botProfile: null,
          ownerId: null,
          ownerName: null,
          projectId: rev.projectId,
          projectName: rev.projectId ? (projectNames.get(rev.projectId) ?? rev.projectId) : null,
          host: rev.degradedHomogeneous ? '单模型降级' : '异构只读',
          updatedAt: rev.updatedAt,
          sortTime: rev.updatedAt,
          actionLabel: '查看复核结论',
          target: { kind: 'engineering', deliveryId: rev.targetId, specId: rev.targetKind === 'spec' ? rev.targetId : '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'task' },
          triage: null,
          inlineProposal: null,
          disagreementBadge: rev.status === 'splitVerdict' ? '存在未收敛分歧待裁决' : null,
        }
        if (isRunning) running.push(row)
        else recentPool.push(row)
      }
    }

    const archivedMap = new Map<string, string>()
    const dismissedSet = new Set<string>()
    for (const disp of this.store.extensionRows(OVERVIEW_DISPOSITION_KIND)) {
      const dispId = asString(disp.id)
      const dispState = asString(disp.state)
      if (!dispId) continue
      if (dispState === 'dismissed') dismissedSet.add(dispId)
      else if (dispState === 'archived') archivedMap.set(dispId, asString(disp.updatedAt) || generatedAt)
    }

    const sortedRecentPool = recentPool
      .filter(row => !dismissedSet.has(row.id))
      .sort((a, b) => b.sortTime.localeCompare(a.sortTime))

    const recentByConversation = new Map<string, number>()
    const recent: BotOverviewItem[] = []
    const archivedRecent: BotOverviewItem[] = []
    for (const row of sortedRecentPool) {
      const archivedAt = archivedMap.get(row.id)
      if (archivedAt) {
        archivedRecent.push({ ...row, archivedAt })
        continue
      }
      if (row.target.kind === 'conversation') {
        const id = row.target.conversationId
        const seen = recentByConversation.get(id) ?? 0
        if (seen >= MAX_RECENT_PER_CONVERSATION) continue
        recentByConversation.set(id, seen + 1)
      }
      if (recent.length < MAX_TOTAL_RECENT) recent.push(row)
    }
    archivedRecent.sort((a, b) =>
      (b.archivedAt ?? b.sortTime).localeCompare(a.archivedAt ?? a.sortTime)
      || b.sortTime.localeCompare(a.sortTime),
    )
    const boundedArchivedRecent = archivedRecent.slice(0, MAX_ARCHIVED_RECENT)

    // Iteration FR-04.3 & FR-07.1: Attach unconsumed_retained badge onto matching cards without adding to attentionCount
    if (this.queuedNotes) {
      const retainedCounts = this.queuedNotes.countRetainedByTarget()
      for (const row of [...attention, ...running, ...recent, ...boundedArchivedRecent]) {
        const key = row.target.kind === 'conversation'
          ? `conversation:${row.target.conversationId}`
          : (row.target.mandateId ? `mandate:${row.target.mandateId}` : '')
        const count = key ? (retainedCounts.get(key) ?? 0) : 0
        if (count > 0) row.unconsumedQueuedCount = count
      }
    }

    // Iteration FR-03 & FR-07.1: Collect pending personal memory & project fact proposals into separate group (NOT counted in attentionCount)
    const pendingMemories: BotOverviewSnapshot['pendingProposals']['memories'] = []
    for (const assistant of catalog.assistants) {
      if (assistant.archived === true) continue
      const aid = String(assistant.id)
      const rawOpts = this.store.extensionById('botAssistantOptions', aid)
      const rev = typeof rawOpts?.revision === 'number' ? rawOpts.revision : 0
      const memories = Array.isArray(rawOpts?.memories) ? (rawOpts.memories as Array<Record<string, unknown>>) : []
      const assistantName = asString(asObject(assistant.settings).name) || aid
      for (const mem of memories) {
        if (mem.state !== 'candidate' || mem.archived === true) continue
        pendingMemories.push({
          assistantId: aid,
          assistantName,
          memoryId: asString(mem.id),
          text: asString(mem.text),
          topic: asString(mem.topic) || '默认',
          revision: rev,
          updatedAt: asString(mem.updatedAt) || generatedAt,
        })
      }
    }
    const pendingProjectFacts: BotOverviewSnapshot['pendingProposals']['projectFacts'] = []
    if (this.memoryFacts) {
      for (const fact of this.memoryFacts.listPendingFactCandidates()) {
        const doc = this.memoryFacts.getProjectFacts(fact.projectId).doc
        pendingProjectFacts.push({
          projectId: fact.projectId,
          projectName: projectNames.get(fact.projectId) ?? fact.projectId,
          factId: fact.id,
          text: fact.text,
          topic: fact.topic,
          revision: doc.revision,
          updatedAt: fact.updatedAt,
        })
      }
    }

    return {
      generatedAt,
      revision,
      attentionCount: attention.length,
      items: [...attention, ...running, ...recent],
      archivedRecent: boundedArchivedRecent,
      triageOnly,
      restartPausedWatchers: {
        count: restartPausedList.length,
        items: restartPausedList,
      },
      pendingProposals: {
        memories: pendingMemories,
        projectFacts: pendingProjectFacts,
      },
      bots: [...assistants.values()],
      projects: [...projectNames].map(([id, name]) => ({ id, name })),
    }
  }

  private triageSummary(deliveryId: string): BotOverviewTriageSummary | null {
    const { binding, items } = this.triage.getForDelivery(deliveryId)
    if (binding?.status !== 'active') return null
    const active = items.filter(item => item.lifecycle === 'active')
    if (!active.length && !binding.lastSuccessAt) return null
    return {
      mergeRequest: `${binding.slug} #${binding.mrNumber}`,
      itemCount: active.length,
      latestTitle: active[0]?.summary || active[0]?.untrustedPayload.title || '',
      checkedAt: binding.lastSuccessAt || '',
      stale: Boolean(binding.lastPollError),
    }
  }
}
