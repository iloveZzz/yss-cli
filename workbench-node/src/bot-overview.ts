import {
  asDeliveryTask, DELIVERY_FROZEN_KIND, DELIVERY_TASK_KIND,
  type AcceptanceEntry, type BotDeliveryService, type StoredDeliveryTask,
} from './bot-delivery.js'
import type { BotMandateService, StoredMandate, StoredMandateCycle } from './bot-mandate.js'
import { historicalJob, recordedJob, terminalJobStatus } from './history.js'
import type { LocalBots } from './local-bots.js'
import type { MrTriageService } from './mr-triage.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { StoredQueueItem, UnifiedQueueService } from './unified-queue.js'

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
    view: 'task' | 'queue' | 'spec' | 'triage'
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
}

export interface BotOverviewSnapshot {
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  bots: Array<{ id: string, name: string, title: string, profile: string }>
  projects: Array<{ id: string, name: string }>
}

const ATTENTION_REVIEWED_KIND = 'botAttentionReviewed'
const MAX_RECENT_PER_CONVERSATION = 3
const MAX_TOTAL_RECENT = 40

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
> & { target: EngineeringTarget; host?: string; localOnly?: boolean }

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
  ) {}

  snapshot(entry: AcceptanceEntry = 'workbench'): BotOverviewSnapshot {
    const generatedAt = new Date().toISOString()
    const revision = this.store.revision()
    const { catalog, conversations, projects } = this.bots.catalog()
    const assistants = new Map(catalog.assistants.map(row => {
      const id = String(row.id)
      const settings = asObject(row.settings)
      return [id, { id, name: asString(settings.name) || id, title: asString(settings.title), profile: asString(settings.profile) || 'custom' }]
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
        const questions = asObject(asObject(waiting?.payload.request).params).questions
        const prompt = Array.isArray(questions) ? asString(asObject(questions[0]).question) : ''
        items.push({
          ...common, title: prompt.slice(0, 160) || title,
          section: 'attention', stateCode: 'answer', stateLabel: '待你答复', tone: 'attention',
          description: '原轮次正在等待你的答复。', sortTime: waiting?.createdAt ?? updatedAt, actionLabel: '查看原问题',
          target: { ...target, state: 'answer', ...(questionId ? { questionId } : {}) },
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
    const recentByConversation = new Map<string, number>()
    const recent = items.filter(row => row.section === 'recent').sort((a, b) => b.sortTime.localeCompare(a.sortTime))
      .filter(row => {
        if (row.target.kind !== 'conversation') return true
        const id = row.target.conversationId
        const seen = recentByConversation.get(id) ?? 0
        recentByConversation.set(id, seen + 1)
        return seen < MAX_RECENT_PER_CONVERSATION
      }).slice(0, MAX_TOTAL_RECENT)
    return {
      generatedAt, revision, attentionCount: attention.length, items: [...attention, ...running, ...recent], triageOnly,
      bots: [...assistants.values()], projects: [...projectNames].map(([id, name]) => ({ id, name })),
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
