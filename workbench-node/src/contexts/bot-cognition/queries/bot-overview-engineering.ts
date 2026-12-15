import { terminalJobStatus } from '../../../kernel/storage/history.js'
import { sha256 } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  asDeliveryTask,
  type AcceptanceEntry,
  type AcceptanceRequest,
  type StoredDeliveryTask,
  type StoredFrozenRef,
  type StoredMandate,
  type StoredMandateCycle,
  type StoredQueueItem,
} from '../../delivery-autonomy/index.js'
import { bindingBlocker, type StoredTriageBinding, type StoredTriageItem, type TeamOverviewContext } from '../../team-forge/index.js'
import {
  asObject,
  asString,
  hostLabel,
  type BotOverviewItem,
  type BotOverviewTriageOnlyItem,
  type BotOverviewTriageSummary,
  type EngineeringRow,
  type EngineeringTarget,
} from './bot-overview-types.js'

const DELIVERY_FROZEN_KIND = 'botDeliveryFrozen'
const EVIDENCE_BASIS_KIND = 'botDeliveryEvidenceBasis'
const MAX_BASIS_BYTES = 96 * 1024
const VALID_BASIS_KINDS = new Set(['commandOutput', 'ciResult', 'manualObservation'])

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
  readonly triageBindingsByDelivery: ReadonlyMap<string, StoredTriageBinding>
  readonly triageItemsByDelivery: ReadonlyMap<string, readonly StoredTriageItem[]>
  readonly evidenceBasisById: ReadonlyMap<string, ModelRow>
}

export function recoveryLabel(status: string, queue?: StoredQueueItem | null) {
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

function isEvidenceBasisAvailableReadOnly(
  store: WorkbenchStore,
  basisMap: ReadonlyMap<string, ModelRow>,
  evidenceId: string,
  frozenDigest: string,
): boolean {
  const raw = basisMap.get(evidenceId)
  if (!raw || typeof raw.kind !== 'string' || !VALID_BASIS_KINDS.has(raw.kind)) return false
  if (typeof raw.digest !== 'string' || raw.frozenDigest !== frozenDigest) return false
  try {
    const blob = store.readArtifactBlob(raw.digest)
    if (blob.byteLength > MAX_BASIS_BYTES || sha256(blob) !== raw.digest) return false
    new TextDecoder('utf-8', { fatal: true }).decode(blob)
    return true
  } catch {
    return false
  }
}

function hasJobAgentMessageReport(store: WorkbenchStore, jobId: string): boolean {
  let cursor = 0
  for (;;) {
    const events = store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
    const last = events[events.length - 1]
    if (!last) return false
    if (events.some((evt) => {
      if (evt.kind !== 'item/completed') return false
      const item = evt.payload.item as Record<string, unknown> | undefined
      return item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim().length > 0
    })) {
      return true
    }
    cursor = last.id
  }
}

function computeAcceptanceBasisReadOnly(
  store: WorkbenchStore,
  basisMap: ReadonlyMap<string, ModelRow>,
  task: StoredDeliveryTask,
  frozen: StoredFrozenRef,
) {
  const scope = task.scopes[task.scopes.length - 1]
  const evidence = task.evidences.filter(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const missing: Array<{ id: string, reason: string }> = []
  let readyAt = frozen.createdAt
  for (const item of scope.items) {
    const rows = evidence.filter(row => row.input.itemId === item.id)
    const valid = rows.find(row => row.input.outcome === 'passed'
      && isEvidenceBasisAvailableReadOnly(store, basisMap, row.id, frozen.digest))
    if (valid) {
      if (valid.createdAt > readyAt) readyAt = valid.createdAt
      continue
    }
    const outcome = rows.at(-1)?.input.outcome
    const reason = outcome === 'passed' ? '凭证原件缺失'
      : outcome === 'failed' ? '验证失败'
        : outcome === 'unverified' ? '待核实'
          : outcome === 'notRun' ? '尚未执行'
            : task.evidences.some(row => row.frozenId !== frozen.id && row.input.itemId === item.id && row.input.outcome === 'passed')
              ? '仅有旧版凭证' : '尚未执行'
    missing.push({ id: item.id, reason })
  }
  const reviewRequired = Boolean(scope.review)
  const review = task.reviews.findLast(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const reviewClear = Boolean(review?.clear && hasJobAgentMessageReport(store, review.jobId))
  if (reviewClear && review && review.createdAt > readyAt) readyAt = review.createdAt
  return { missing, reviewRequired, reviewClear, review, readyAt }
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

function buildTriageSummary(
  ctx: EngineeringProjectionContext,
  deliveryId: string,
): BotOverviewTriageSummary | null {
  const binding = ctx.triageBindingsByDelivery.get(deliveryId)
  if (binding?.status !== 'active') return null
  const items = ctx.triageItemsByDelivery.get(deliveryId) ?? []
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

export function projectEngineeringItems(
  ctx: EngineeringProjectionContext,
  items: BotOverviewItem[],
  triageOnly: BotOverviewTriageOnlyItem[],
): void {
  const { store, entry, generatedAt, teamContext, assistants, projectNames, jobs, queues } = ctx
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
    if (!projectName) continue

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
    const triage = buildTriageSummary(ctx, task.id)
    const taskMandates = ctx.mandatesByDelivery.get(task.id) ?? []
    const mandate = taskMandates.at(-1) ?? null
    const cycle = mandate ? (ctx.cyclesByMandateId.get(mandate.id) ?? null) : null
    const mandateQueue = mandate?.queueItemId ? (queues.find(q => q.id === mandate.queueItemId) ?? null) : null
    const queue = [mandateQueue, ...related.slice().reverse()].find(row => row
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
    const add = (row: EngineeringRow) => items.push({ ...common, host, triage, ...row })
    const makeCandidateContext = (ref: (typeof task.freezes)[number], specVersion = task.source.version) =>
      `修订 R${ref.revision} · 冻结 ${ref.digest.slice(0, 12)} · Spec ${specVersion.slice(0, 12)}`
    const candidateId = frozen ? `delivery:${task.id}:candidate:${frozen.id}` : ''
    const waitTime = queue?.updatedAt || mandate?.updatedAt || task.updatedAt
    const countBeforeTask = items.length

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
      const question = cycle?.pendingQuestion
      const awaitingAnswer = Boolean(question && !question.answeredAt)
      add({
        id: `delivery:${task.id}:mandate:${mandate.id}`, section: 'attention', stateCode: 'mandate_suspended',
        stateLabel: awaitingAnswer ? '待你答复' : mandate.status === 'manual_handoff' ? '待人工接管' : '挂起待处置',
        tone: 'attention', description: suspendReasonText(mandate, cycle),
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
      const teamTargetBase: EngineeringTarget = { ...target, teamSpecId, teamRoundId, teamStepId }
      const pendingItems = teamContext.pendingByDelivery.get(task.id) ?? []
      const unknownPending = pendingItems.findLast(p => p.state === 'unknown')
      const actionablePending = pendingItems.findLast(p => p.state === 'saved' || p.state === 'review')
      const acceptedPending = pendingItems.findLast(p => p.state === 'accepted')
      const stepItems = teamRound?.progress.items.filter(item => item.step === teamStepId) ?? []
      const returnedItems = stepItems.filter(item => item.state === 'returned')
      const ownReports = teamRound?.reports.filter(r =>
        r.input.step === teamStepId && r.actor === teamContext.accountId &&
        (r.attribution === 'current' || (r.attribution === 'late' && r.reusable === true))) ?? []
      const latestOwnReport = ownReports.at(-1)
      const latestReportInvalidated = Boolean(
        latestOwnReport && (latestOwnReport.invalidated
          || teamRound?.invalidations.some(inv => inv.reportId === latestOwnReport.id)),
      )
      const allStepPassed = stepItems.length > 0 && stepItems.every(item => item.passed)
      const passedCount = stepItems.filter(item => item.passed).length
      const requiredStepItems = stepItems.filter(item => item.required)
      const requiredPassedCount = requiredStepItems.filter(item => item.passed).length

      const hasManual = stepItems.some(item => item.manual)
      const blocker = teamBinding.bindingState === 'exitedReadOnly' ? '已退出团队任务，当前仅保留原成果。'
        : !canReport ? '当前账号已失去上报权限，不能继续原任务。'
          : !teamRound ? '当前团队轮次无法读取，恢复连接后核对原任务。'
            : teamBinding.bindingId && teamBinding.goalVersion && teamBinding.roundCandidate && teamBinding.accountId
              ? bindingBlocker(teamRound, {
                bindingId: teamBinding.bindingId, step: teamStepId, goalVersion: teamBinding.goalVersion,
                candidate: teamBinding.roundCandidate, specDigest: teamBinding.specDigest,
              }, teamBinding.accountId, teamContext.delegatedBy)
              : '原作业尚未取得有效的团队绑定，请联网核对。'

      if (unknownPending) {
        add({
          id: `delivery:${task.id}:team:unknown:${unknownPending.action.operationId}`,
          section: 'attention', stateCode: 'team_report_unknown', stateLabel: '团队上报结果待核对',
          tone: 'attention', localOnly: true, teamSync,
          description: `本入口待核对：${unknownPending.message || '发出后断线或超时，重连后先按原 operationId 核对回执。'}${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: unknownPending.savedAt, sortTime: unknownPending.savedAt,
          actionLabel: '核对上报回执', target: { ...teamTargetBase, view: 'task' },
        })
      } else if (teamRound && !teamRound.active) {
        const cancelled = teamRound.outcomes.at(-1)?.kind === 'cancelled'
        add({
          id: `delivery:${task.id}:team:ended:${teamRound.id}`,
          section: 'recent', stateCode: 'team_settled', stateLabel: cancelled ? '团队轮次已取消' : '团队轮次已结案',
          tone: cancelled ? 'neutral' : 'success', teamSync,
          description: (teamRound.outcomes.at(-1)?.reason || '团队轮次已结束。') + syncSuffix,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: teamRound.outcomes.at(-1)?.at || task.updatedAt,
          sortTime: teamRound.outcomes.at(-1)?.at || task.updatedAt,
          actionLabel: '只读回看', target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
        })
      } else if (blocker) {
        const readOnly = teamBinding.bindingState === 'exitedReadOnly' || !canReport
        add({
          id: `delivery:${task.id}:team:paused:${teamStepId}`,
          section: readOnly ? 'recent' : 'attention', stateCode: 'team_paused',
          stateLabel: readOnly ? '原任务只读' : '团队步骤暂停',
          tone: readOnly ? 'neutral' : 'attention', teamSync, description: blocker + syncSuffix,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: task.updatedAt, sortTime: task.updatedAt,
          actionLabel: '查看原任务', target: { ...teamTargetBase, view: 'task' },
        })
      } else if (actionablePending) {
        const reason = actionablePending.state === 'review'
          ? (actionablePending.message || '团队版本漂移、原件复检失败或权限变更，待核对处置。')
          : '已保存为本机待提交报告，联网核对后可上送。'
        add({
          id: `delivery:${task.id}:team:pending:${actionablePending.action.operationId}`,
          section: 'attention', stateCode: 'team_report_pending', stateLabel: '待上送团队轮次',
          tone: 'attention', teamSync, description: `${reason}${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: actionablePending.savedAt, sortTime: actionablePending.savedAt,
          actionLabel: actionablePending.canSubmit ? '核对并上送' : '只读查看草稿', target: { ...teamTargetBase, view: 'task' },
        })
      } else if (returnedItems.length > 0 || latestReportInvalidated) {
        const isReturned = returnedItems.length > 0
        const summary = isReturned
          ? returnedItems.map(i => `${i.id}：${i.decision?.input.reason || '已退回'}`).join('；')
          : (teamRound?.invalidations.findLast(inv => inv.reportId === latestOwnReport?.id)?.reason || '已上送证据被负责人作废，请重新补证。')
        add({
          id: `delivery:${task.id}:team:${isReturned ? 'returned' : 'invalidated'}`,
          section: 'attention', stateCode: isReturned ? 'team_returned' : 'team_invalidated',
          stateLabel: isReturned ? '团队已退回 · 待修复' : '证据已作废 · 待补证',
          tone: 'attention', teamSync, description: `${summary}${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: task.updatedAt, sortTime: task.updatedAt,
          actionLabel: '起草修复', target: { ...teamTargetBase, view: 'task' },
        })
      } else if (allStepPassed) {
        add({
          id: `delivery:${task.id}:team:passed:${teamStepId}`,
          section: 'recent', stateCode: 'team_settled', stateLabel: hasManual ? '团队验收已通过' : '客观验收已通过',
          tone: 'success', teamSync,
          description: `步骤 ${teamStepId} 全部 ${passedCount} 项适用验收已通过。${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: task.updatedAt, sortTime: task.updatedAt,
          actionLabel: '只读回看', target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
        })
      } else if ((acceptedPending && (!frozen || acceptedPending.frozenId === frozen.id))
        || (latestOwnReport && !latestReportInvalidated)) {
        const countText = requiredStepItems.length > 0
          ? `已通过 ${requiredPassedCount}/${requiredStepItems.length} 必验 AC`
          : `已通过 ${passedCount}/${stepItems.length} 适用 AC`
        add({
          id: `delivery:${task.id}:team:awaiting:${teamStepId}`,
          section: 'running', stateCode: 'team_awaiting_accept',
          stateLabel: stepItems.some(item => item.state === 'awaitingAcceptance') ? '等待团队签收' : '待补验收依据',
          tone: 'running', teamSync,
          description: `${countText}${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: latestOwnReport?.at || acceptedPending?.savedAt || task.updatedAt,
          sortTime: latestOwnReport?.at || acceptedPending?.savedAt || task.updatedAt,
          actionLabel: entry === 'dsh' ? '查看验收进度' : '前往团队生命周期页',
          target: { ...teamTargetBase, view: entry === 'dsh' ? 'task' : 'team' },
        })
      } else if (frozen && !['canceled', 'passed', 'returned'].includes(task.status)
        && teamBinding.bindingState !== 'exitedReadOnly'
        && store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
        add({
          id: candidateId, section: 'attention', stateCode: 'team_report_pending', stateLabel: '待上送团队轮次',
          tone: 'attention', teamSync,
          description: `冻结候选已生成未入队待核对草稿，请核对脱敏与受控原件后显式上送团队轮次。${syncSuffix}`,
          context: `步骤 ${teamStepId} · ${makeCandidateContext(frozen)}`,
          updatedAt: frozen.createdAt, sortTime: frozen.createdAt,
          actionLabel: '核对并上送', target: { ...teamTargetBase, view: 'task' },
        })
      } else if (task.status === 'running' || queue?.status === 'queued'
        || queue?.status === 'running' || ['queued', 'running', 'frozen', 'auto_review'].includes(mandate?.status ?? '')) {
        const currentJob = jobFor(currentAttempt)
        const verifierRunning = queue?.status === 'running' && hasVerifierLeaseForQueue(ctx.activeLeases, queue)
        const phase = queue?.status === 'queued' || mandate?.status === 'queued' ? '排队中'
          : mandate?.status === 'auto_review' ? '独立只读核对中'
            : mandate?.status === 'frozen' ? '候选已冻结，准备核对'
              : verifierRunning ? '受控验证中'
                : currentJob?.status === 'preparing' ? '已受理 · 准备中' : '执行中'
        add({
          id: `delivery:${task.id}:running`, section: 'running', stateCode: 'running', stateLabel: phase, tone: 'running',
          teamSync, description: mandate ? `Mandate R${mandate.revisionNo}${syncSuffix}` : syncSuffix,
          context: `步骤 ${teamStepId} · ${revisionLabel}`,
          updatedAt: waitTime, sortTime: waitTime, actionLabel: '查看执行进度',
          target: { ...teamTargetBase, record: mandate ? 'mandate' : 'rounds', requestId: currentAttempt?.requestId ?? null },
        })
      }
    } else if ((!currentRequest || currentRequest.state === 'failed') && frozen && !currentReceipt
      && !['canceled', 'passed', 'returned'].includes(task.status) && store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
      const basis = computeAcceptanceBasisReadOnly(store, ctx.evidenceBasisById, task, frozen)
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
      const verifierRunning = queue?.status === 'running' && hasVerifierLeaseForQueue(ctx.activeLeases, queue)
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
}

export function parseDeliveryTasksStrict(rows: readonly ModelRow[]): StoredDeliveryTask[] {
  const out: StoredDeliveryTask[] = []
  for (const row of rows) {
    const task = asDeliveryTask(row)
    if (task) out.push(task)
  }
  return out
}

export { EVIDENCE_BASIS_KIND }
