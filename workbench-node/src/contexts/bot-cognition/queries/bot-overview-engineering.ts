import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  asDeliveryTask, computeAcceptanceBasis, createFrozenSnapshotCheck, hasDeliveryJobReport,
  type AcceptanceEntry,
  type AcceptanceRequest,
  type StoredDeliveryTask, type StoredMandate,
  type StoredMandateCycle,
  type StoredQueueItem
} from '../../delivery-autonomy/index.js'
import type { TeamOverviewContext } from '../../team-forge/index.js'
import {
  hostLabel,
  type BotOverviewItem, type EngineeringRow,
  type EngineeringTarget
} from './bot-overview-types.js'

export interface EngineeringProjectionContext {
  readonly store: WorkbenchStore
  readonly entry: AcceptanceEntry
  readonly generatedAt: string
  readonly teamContext?: TeamOverviewContext
  readonly assistants: ReadonlyMap<string, { id: string, name: string, title: string, profile: string }>
  readonly projectNames: ReadonlyMap<string, string>
  readonly jobs: ReadonlyMap<string, ModelRow>
  readonly deliveryTasks: readonly StoredDeliveryTask[]
  readonly acceptanceRequestsByDelivery: ReadonlyMap<string, readonly AcceptanceRequest[]>
  readonly mandatesByDelivery: ReadonlyMap<string, readonly StoredMandate[]>
  readonly cyclesByMandateId: ReadonlyMap<string, StoredMandateCycle>
  readonly queues: readonly StoredQueueItem[]
  readonly activeLeases: readonly ModelRow[]
}

export function recoveryLabel(status: string, queue?: StoredQueueItem | null) {
  if (status === 'revoking_paused') return '撤权中断待核对'
  if (status === 'revoking') return '撤权封闭中'
  if (queue?.pauseCategory === 'readonly_reconcile') return '只读轮待核对'
  if (queue?.pauseCategory === 'was_queued') return '原排队记录待收尾'
  if (queue?.closureVerified) return '封闭已核对 · 待收尾'
  return '重启后暂停'
}

function suspendReasonText(mandate: StoredMandate, cycle: StoredMandateCycle | null) {
  if (cycle?.pendingQuestion && !cycle.pendingQuestion.answeredAt) return cycle.pendingQuestion.prompt
  return cycle?.suspendedMessage || mandate.terminatedReason || '等待操作者处置原挂起记录。'
}

function hasVerifierLeaseForQueue(leases: readonly ModelRow[], queue: StoredQueueItem): boolean {
  return leases.some((lease) => {
    if (lease.closedAt || lease.kind !== 'verifier') return false
    if (lease.queueItemId && lease.queueItemId === queue.id) return true
    if (queue.ref.mandateId && lease.mandateId === queue.ref.mandateId) return true
    if (queue.ref.deliveryId && lease.deliveryId === queue.ref.deliveryId) return true
    return false
  })
}

export function projectEngineeringItems(
  ctx: EngineeringProjectionContext,
  items: BotOverviewItem[],
): void {
  const { store, entry, teamContext, assistants, projectNames, jobs, queues } = ctx
  const hasSnapshot = createFrozenSnapshotCheck(store)
  const queuesByDelivery = new Map<string, StoredQueueItem[]>()
  for (const item of queues) {
    if (!item.ref.deliveryId) continue
    const related = queuesByDelivery.get(item.ref.deliveryId) ?? []
    related.push(item)
    queuesByDelivery.set(item.ref.deliveryId, related)
  }
  const claimedQueues = new Set<string>()

  for (const task of ctx.deliveryTasks) {
    const scope = task.scopes.at(-1)
    if (!scope) continue
    const related = queuesByDelivery.get(task.id) ?? []
    for (const queue of related) claimedQueues.add(queue.id)
    const projectId = scope.implement.projectId
    const projectName = projectNames.get(projectId)
    if (!projectName || (scope.review && !projectNames.has(scope.review.projectId))) continue

    const teamBinding = task.teamBinding?.mode === 'teamBound' ? task.teamBinding : undefined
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
    const taskMandates = ctx.mandatesByDelivery.get(task.id) ?? []
    const mandate = taskMandates.at(-1) ?? null
    const cycle = mandate ? (ctx.cyclesByMandateId.get(mandate.id) ?? null) : null
    const mandateQueue = mandate?.queueItemId ? (queues.find(q => q.id === mandate.queueItemId) ?? null) : null
    const queue = [mandateQueue, ...related.slice().reverse()].find(row => row
      && !['completed', 'terminated', 'manual_handoff'].includes(row.status)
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
    const openRequests = (ctx.acceptanceRequestsByDelivery.get(task.id) ?? [])
      .filter(req => req.entry === entry && req.specId === task.source.specId)
      .filter(req => !task.receipts.some(r => r.requestId === req.requestId && r.frozen.id === req.frozenId))
      .map(req => (req.state === 'prepared' && task.receipts.some(r => r.frozen.id === req.frozenId)
        ? { ...req, state: 'failed' as const, failure: '原决定尚未提交，该候选已有生效验收回执。' }
        : req))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const currentRequest = openRequests.find(row => row.frozenId === frozen?.id)
    const relevantReceipts = task.receipts.filter(row => row.source.specId === task.source.specId)
    const currentReceipt = relevantReceipts.findLast(row => row.frozen.id === frozen?.id)
    const add = (row: EngineeringRow) => items.push({ ...common, host, triage: null, ...row })
    const makeCandidateContext = (ref: (typeof task.freezes)[number], specVersion = task.source.version) =>
      `修订 R${ref.revision} · 冻结 ${ref.digest.slice(0, 12)} · Spec ${specVersion.slice(0, 12)}`
    const candidateId = frozen ? `delivery:${task.id}:candidate:${frozen.id}` : ''
    const waitTime = queue?.updatedAt || mandate?.updatedAt || task.updatedAt

    const operation = task.status === 'canceling' ? 'cancel' : task.status === 'stopPending' ? 'stop'
      : task.status === 'admissionPending' || (currentAttempt && !currentAttempt.settledLocallyAt &&
        (jobFor(currentAttempt)?.agentDispatchUncertain === true || jobFor(currentAttempt)?.status === 'recoveryRequired'
          || (currentAttempt.jobId && !jobFor(currentAttempt)))) ? 'dispatch'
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
        target: { ...target, view: 'task', frozenId: request.frozenId, requestId: request.requestId },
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
        description: queue?.pauseReason || '请核对原进程是否已结束。',
        context: revisionLabel, updatedAt: waitTime, sortTime: waitTime, actionLabel: queue ? '查看原队列' : '查看原任务',
        target: { ...target, view: queue ? 'queue' : 'task' },
      })
    } else if (mandate?.status === 'suspended') {
      add({
        id: `delivery:${task.id}:mandate:${mandate.id}`, section: 'attention', stateCode: 'mandate_suspended',
        stateLabel: '待人工接管或取消',
        tone: 'attention', description: suspendReasonText(mandate, cycle),
        context: `Mandate R${mandate.revisionNo} · ${revisionLabel}`, updatedAt: mandate.updatedAt,
        sortTime: mandate.updatedAt, actionLabel: '查看原挂起记录', target: { ...target, record: 'mandate' },
      })
    } else if (task.status === 'running' || queue?.status === 'running') {
      const verifying = queue && hasVerifierLeaseForQueue(ctx.activeLeases, queue)
      add({
        id: 'delivery:' + task.id + ':finishing', section: 'running', stateCode: 'finishing',
        stateLabel: verifying ? '本轮验证中' : '本轮执行中', tone: 'running',
        description: '本轮结束后停止派发。', context: revisionLabel, updatedAt: waitTime, sortTime: waitTime,
        actionLabel: '查看本轮记录', target: { ...target, record: 'rounds' },
      })
    } else if (queue || ['queued', 'running', 'frozen', 'auto_review'].includes(mandate?.status ?? '')) {
      add({
        id: 'delivery:' + task.id + ':close', section: 'attention', stateCode: 'closure_required',
        stateLabel: '原执行待核对', tone: 'attention', description: '请核对原授权与工程占用。', context: revisionLabel,
        updatedAt: waitTime, sortTime: waitTime, actionLabel: queue ? '查看原队列' : '查看原授权',
        target: { ...target, view: queue ? 'queue' : 'task', record: 'mandate' },
      })
    } else if (!teamBinding && (!currentRequest || currentRequest.state === 'failed') && frozen && !currentReceipt
      && !task.blocked && ['draft', 'review'].includes(task.status) && hasSnapshot(task.id, frozen)) {
      const basis = computeAcceptanceBasis({ store }, task, frozen)
      const report = attempts.findLast(row => row.readable && row.frozenId === frozen.id && row.input.role === 'review')
      const reviewable = basis.reviewRequired && !basis.reviewClear &&
        (report?.jobId && jobFor(report)?.status === 'completed' && jobFor(report)?.agentStartedAt
          && hasDeliveryJobReport({ store }, report.jobId) ||
          basis.review && hasDeliveryJobReport({ store }, basis.review.jobId))
      if (!basis.missing.length && (!basis.reviewRequired || basis.reviewClear || reviewable)) add({
        id: candidateId, section: 'attention', stateCode: 'ready_accept', stateLabel: reviewable ? '待核认复核报告' : '待人工验收', tone: 'attention',
        description: '请核对原冻结版本的凭证并提交验收决定。', context: makeCandidateContext(frozen),
        updatedAt: task.updatedAt, sortTime: basis.readyAt, actionLabel: reviewable ? '核对原报告' : '查看凭证并验收', target,
      })
    }
  }

  for (const queue of queues) {
    const projectName = projectNames.get(queue.projectId)
    if (!projectName || claimedQueues.has(queue.id) || ['completed', 'terminated', 'manual_handoff'].includes(queue.status)) continue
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
}

export function parseDeliveryTasksStrict(rows: readonly ModelRow[]): StoredDeliveryTask[] {
  const out: StoredDeliveryTask[] = []
  for (const row of rows) {
    const task = asDeliveryTask(row)
    if (task) out.push(task)
  }
  return out
}
