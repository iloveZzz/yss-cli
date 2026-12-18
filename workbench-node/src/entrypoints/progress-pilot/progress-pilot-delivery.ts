import { asDeliveryTask, type DeliveryScope, type StoredDeliveryTask, type StoredFrozenRef } from '../../contexts/delivery-autonomy/index.js'
const DELIVERY_TASK_KIND = 'botDelivery'
import { allowedSpec, fingerprint, localProjectVisible, pilotPath, row, str } from './progress-pilot-local.js'
import type { SharedPilot } from './progress-pilot-team.js'
import type { PilotBasis, PilotDeliveryAction, PilotEvidence, PilotFacts, PilotLink, PilotRoute } from '../../protocol/progress-pilot.js'
import type { ModelRow } from '../../store.js'
import type { SpecClausesService, SpecGovernanceRepository, Workbench } from '../../contexts/spec-governance/index.js'
import type { OpenUiModelExecutionPort } from '../../kernel/ports/openui-ports.js'

export interface PilotSessionView {
  readonly kind: string
  readonly readOnly: boolean
  readonly dsh?: boolean
  readonly specIds?: ReadonlySet<string>
  readonly projectIds?: ReadonlySet<string>
}

export interface PilotServerContext {
  readonly dataDir: string
  readonly databaseId: string
  readonly workbench: Workbench
  readonly specGovernance: SpecGovernanceRepository
  readonly specClauses: SpecClausesService
  readonly openUiModelPort: OpenUiModelExecutionPort
  readonly deliveryRepo: { list(kind: string): ModelRow[] }
  readonly delivery: {
    list(specId?: string): Array<{ id: string }>
    getTaskRecord(id: string): { task: StoredDeliveryTask; scope: DeliveryScope }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get(id: string, specId?: string, entry?: any): any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    frozen(taskId: string, frozenId: string): any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    evidence(taskId: string, evidenceId: string): any
  }
  readonly mandates: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listForDelivery(deliveryId: string): any[]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getMandate(mandateId: string): any
    hasOccupyingMandate(deliveryId: string): boolean
  }
  readonly queue: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    list(): { items: any[] }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    command(id: string, body: unknown): Promise<any>
  }
  assertActive(): void
}

export type PilotLocalActionTarget = {
  readonly linkId: string
  readonly actionType: 'resume_delivery' | 'open_delivery'
  readonly queueItemId?: string
  readonly queueVersion?: number
  readonly route: PilotRoute
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DeliveryView = any
type DeliverySelection = { task: DeliveryView; project: string; scope: DeliveryScope; specId: string; dispatchRequestId?: string }
export type PilotDeliveryAccess = {
  observations: Map<string, string>
  readableTasks: Set<string>
  localActions: Map<string, PilotLocalActionTarget>
}
const acceptedStatus = new Set(['queued', 'running', 'paused', 'suspended', 'revoking', 'revoking_paused'])
const liveJob = new Set(['preparing', 'queued', 'starting', 'running', 'stopping', 'cancelling', 'canceling', 'dispatching', 'awaitingInput', 'waitingForInput'])

export function pilotDelivery(ctx: PilotServerContext, view: PilotSessionView, localId: string | undefined,
  basis: PilotBasis, facts: Partial<PilotFacts>, canContinue: boolean, evidence: Map<string, PilotEvidence>,
  links: Map<string, PilotRoute>, selected?: PilotBasis, team?: SharedPilot['team']) {
  const access: PilotDeliveryAccess = { observations: new Map(), readableTasks: new Set(), localActions: new Map() }
  if (view.readOnly || basis.source === 'issue' || (!localId && !team)) return { facts, ...access }
  const items = facts.items ?? []
  const state = facts.delivery ?? []
  const compare = facts.comparisons ?? []
  const fallback = localId ? pilotPath('local', localId) : pilotPath('team', basis.original)
  const fallbackQuery: Record<string, string> = localId ? { tab: 'delivery' } : { round: basis.round }
  const entry = view.kind === 'dsh' ? 'dsh' : 'workbench'
  const action = (label: string, identity: unknown, path: string, query: Record<string, string>): PilotLink => {
    const id = fingerprint([basis.source, basis.original, basis.round, basis.target, basis.adopted, identity])
    links.set(id, { path, query })
    return { id, label }
  }
  const fallbackState = (label: string) => {
    state.push({ label, link: action(localId ? '打开 Spec 原交付页' : '打开原团队轮次', 'delivery-list', fallback, fallbackQuery) })
    return { ...access, facts: { ...facts, delivery: state } }
  }
  if (!selected && !canContinue) return facts.state === 'conflict'
    ? fallbackState('任务归属或候选待核对') : { facts, ...access }

  const projectsVisible = (scope: DeliveryScope) => localProjectVisible(ctx.specGovernance, scope.implement.projectId) &&
    (!scope.review || localProjectVisible(ctx.specGovernance, scope.review.projectId))
  const taskKey = ({ task, project, scope }: DeliverySelection) => fingerprint([
    task.id, project, scope.implement.projectId, scope.review?.projectId,
  ])
  const taskQuery = (task: DeliveryView) => ({ tab: 'delivery', delivery: task.id, from: 'progress-pilot' })
  const frozenReadable = (taskId: string, frozen: StoredFrozenRef) => {
    try {
      const snapshot = ctx.delivery.frozen(taskId, frozen.id)
      return snapshot.deliveryId === taskId && snapshot.version.digest === frozen.digest
    } catch { return false }
  }
  const readProof = ({ task, specId }: DeliverySelection, frozen: string, id: string, itemId: string): PilotEvidence | undefined => {
    try {
      const proof = ctx.delivery.evidence(task.id, id)
      if (proof.frozenId !== frozen || proof.itemId !== itemId) return
      const key = fingerprint([task.id, frozen, id, proof.basis.digest])
      const link = action('打开 Bot 原凭证', [task.id, frozen, id], pilotPath('local', specId),
        { ...taskQuery(task), frozen, evidence: id })
      const result: PilotEvidence = { id: key, label: 'Bot ' + proof.basis.kind, at: proof.basis.createdAt, state: 'available', link }
      evidence.set(key, result)
      return result
    } catch {
      return
    }
  }
  const selectable: DeliverySelection[] = []
  const historicalCandidates = new Set(basis.candidate)
  let uncertain = false
  try {
    const tasks = team ? ctx.deliveryRepo.list(DELIVERY_TASK_KIND).map(asDeliveryTask).flatMap(task =>
      task && !task.trash && row(task.teamBinding).teamSpecId === basis.original ? [task.id] : [])
      : ctx.delivery.list(localId).map(summary => summary.id)
    for (const id of tasks) {
      const { task, scope } = ctx.delivery.getTaskRecord(id)
      if (!projectsVisible(scope)) continue
      try { allowedSpec(ctx.workbench, task.source.specId) } catch { continue }
      const pin = row(task.source.lifecycle)
      const shared = row(task.teamBinding)
      if (shared.mode === 'teamBound' && (!team?.account || shared.accountId !== team.account || shared.projectId !== team.project)) continue
      // Keep the original task visible. Its evidence and local commands never move to the new version.
      const original = team?.continuations.get(str(shared.bindingId))
      if (original && !selected && shared.mode === 'teamBound' && shared.bindingState === 'bound' &&
        shared.teamSpecId === basis.original && shared.roundId === basis.round && shared.accountId === original.actor &&
        shared.stepId === original.step && shared.goalVersion === original.goalVersion && shared.roundCandidate === original.candidate &&
        shared.specDigest === original.specDigest && task.source.version === original.specDigest) {
        const delivery = ctx.delivery.get(task.id, task.source.specId, entry)
        const project = str(shared.repository)
        const link = action('查看原版本任务', [task.id, original.id], pilotPath('local', task.source.specId), taskQuery(delivery))
        access.observations.set(link.id, taskKey({ task: delivery, project, scope, specId: task.source.specId }))
        const allowed = original.items?.length ? '独立条目 ' + original.items.join('、') : '独立步骤'
        state.push({ project, label: original.step, state: allowed + ' · 原版本 ' + original.goalVersion, link })
        continue
      }
      const explicitScope = team ? shared.mode === 'teamBound' && shared.teamSpecId === basis.original &&
        shared.roundId === basis.round && shared.goalVersion === basis.target && shared.specDigest === basis.adopted &&
        basis.candidate.includes(str(shared.roundCandidate)) && team.bindings.has(str(shared.bindingId)) &&
        ['bound', ...(selected ? ['drifted', 'ended', 'exitedReadOnly'] : [])].includes(str(shared.bindingState))
        : (!pin.roundId || pin.roundId === basis.round) && pin.goalVersion === basis.target &&
          pin.source === basis.source && pin.specId === basis.original && task.source.specId === basis.original
      if (task.source.version !== basis.adopted || !explicitScope) {
        uncertain ||= task.source.version === basis.adopted
        continue
      }
      const delivery = ctx.delivery.get(task.id, task.source.specId, entry)
      const selection = { task: delivery, project: team ? str(shared.repository) : scope.implement.projectId,
        scope, specId: task.source.specId, dispatchRequestId: task.dispatchRequestId }
      if (selected) {
        access.readableTasks.add(taskKey(selection))
        for (const frozen of task.freezes.filter(ref => selected.candidate.includes(ref.id))) {
          const originalScope = task.scopes.find(scope => scope.revision === frozen.revision)
          if (!originalScope || !projectsVisible(originalScope) || !frozenReadable(task.id, frozen)) continue
          historicalCandidates.add(frozen.id)
          const allowedItems = new Set(originalScope.items.map(item => item.id))
          for (const proof of delivery.evidence) {
            if (proof.frozenId === frozen.id && allowedItems.has(proof.input.itemId)) readProof(selection, frozen.id, proof.id, proof.input.itemId)
          }
        }
        continue
      }
      if (!team && basis.candidate.length && !basis.candidate.some(candidate => [
        delivery.frozen?.version.id, delivery.frozen?.version.digest, delivery.frozen?.version.anchor, delivery.frozen?.worktreeDigest,
        delivery.frozen?.losslessTreeOid,
      ].includes(candidate))) {
        uncertain = true
        continue
      }
      selectable.push(selection)
    }
  } catch {
    uncertain = true
  }
  if (selected) return { ...access, facts: { ...facts, basis: { ...basis, candidate: [...historicalCandidates] } } }
  if (selectable.length > 1) return fallbackState('多个任务符合范围，请核对原列表')
  const selection = selectable[0]
  if (!selection) {
    if (uncertain) return fallbackState('任务归属或候选待核对')
    if (localId && !state.length && items.some(item => item.state !== 'passed')) return fallbackState('本轮暂无已核对的可接续任务')
    return { facts, ...access }
  }
  const { task, project, scope, specId, dispatchRequestId } = selection
  const allowedItems = new Set(scope.items.map(item => item.id))
  const destination = pilotPath('local', specId)
  const running = task.rounds.findLast((attempt: { revision: number; readable: boolean; withdrawn?: boolean; job?: { status: string } }) => attempt.revision === scope.revision && attempt.readable && !attempt.withdrawn &&
    attempt.job && liveJob.has(attempt.job.status))
  const assignee = running?.job?.assistant
  const original = taskQuery(task)
  const latest = task.frozen?.version
  const related = [...new Set([...basis.candidate, ...(latest ? [latest.id] : [])])]
  for (const proof of task.evidence) {
    if (proof.frozenId !== latest?.id || !allowedItems.has(proof.input.itemId)) continue
    const record = readProof(selection, proof.frozenId, proof.id, proof.input.itemId)
    const item = items.find(item => item.id === proof.input.itemId)
    // Frozen delivery evidence is an observation. The lifecycle/acceptance projection owns the item state.
    if (item && item.state !== 'restricted') item.evidence.push(record ?? {
      id: fingerprint([task.id, proof.frozenId, proof.id]), label: 'Bot 原凭证待核对', state: 'unavailable',
    })
  }
  if (latest) {
    const prior = task.freezes.findLast((frozen: { revision: number; id: string }) => frozen.revision === latest.revision && frozen.id !== latest.id)
    if (prior && !frozenReadable(task.id, prior)) facts = { ...facts, comparisonProblem: '上一冻结候选的原记录暂时无法核对。' }
    else if (prior) {
      const link = action('打开上一冻结候选', [task.id, prior.id], destination, { ...original, frozen: prior.id })
      compare.unshift({
        basis: { ...basis, candidate: [prior.id], revision: prior.digest, readAt: prior.createdAt, status: 'historical' },
        stages: facts.stages ?? [], items: items.filter(item => allowedItems.has(item.id)).map(item => ({
          ...item, state: 'review', evidence: task.evidence.filter((proof: { frozenId: string; input: { itemId: string } }) => proof.frozenId === prior.id && proof.input.itemId === item.id)
            .flatMap((proof: { frozenId: string; id: string; input: { itemId: string } }) => readProof(selection, proof.frozenId, proof.id, proof.input.itemId) ?? []),
        })),
        origin: link, problem: '上一冻结候选的凭证仅供原版本核对。',
      })
    }
  }
  const receipt = task.receipts.findLast((receipt: { frozen: { id: string } }) => receipt.frozen.id === latest?.id)
  const receiptText = receipt ? (receipt.passed ? '原验收回执已通过' : '原验收回执已退回') + ' · ' + receipt.createdAt : undefined
  const add = (label: string, status: string, identity: unknown, path: string,
    query: Record<string, string>, handler = assignee, detail = receiptText, localAction?: PilotDeliveryAction, actionMeta?: { queueItemId?: string; queueVersion?: number }) => {
    const link = action(label, identity, path, query)
    access.observations.set(link.id, taskKey(selection))
    if (localAction && !view.readOnly) {
      access.localActions.set(link.id, {
        linkId: link.id,
        actionType: localAction.type,
        queueItemId: actionMeta?.queueItemId,
        queueVersion: actionMeta?.queueVersion,
        route: { path, query },
      })
    }
    state.push({ project, label, state: status, assignee: handler, receipt: detail, link, ...(localAction ? { localAction } : {}) })
  }
  const mandates = ctx.mandates.listForDelivery(task.id).filter(value => !value.supersededById &&
    value.specId === specId && value.specVersion === basis.adopted && value.implement.projectId === scope.implement.projectId)
  const queue = ctx.queue.list().items.filter(item => item.ref.deliveryId === task.id && item.ref.specId === specId &&
    item.projectId === scope.implement.projectId && acceptedStatus.has(item.status) && mandates.some(value =>
      value.queueItemId === item.id && item.ref.mandateId === value.id && item.ref.mandateRevision === value.revisionNo))
  const pending = mandates.findLast(value => ['suspended', 'paused'].includes(value.status))
  let question
  if (pending) {
    try { question = ctx.mandates.getMandate(pending.id).cycle.pendingQuestion } catch { /* Original request needs checking. */ }
  }
  if (pending && question && !question.answeredAt) {
    add('定位 Bot 原问题', '待答', [pending.id, question], destination,
      { ...original, mandate: pending.id, record: 'mandate' }, pending.implement.assistantName)
  } else if (['admissionPending', 'stopPending', 'canceling'].includes(task.status)) {
    const attempt = task.status === 'admissionPending' ? task.rounds.find((value: { requestId?: string }) => value.requestId === dispatchRequestId)
      : task.rounds.findLast((value: { revision: number; stopRequested?: boolean; settledLocallyAt?: string | null }) => value.revision === scope.revision && value.stopRequested && !value.settledLocallyAt)
    const request = attempt?.requestId
    add(task.status === 'canceling' ? '核对原取消请求' : '定位原受理请求', '受理结果待核对', [task.id, request], destination,
      { ...original, ...(request && { request }), ...(task.status === 'canceling' && { record: 'cancel' }) })
  } else if (queue.length > 1) {
    add('查看原交付任务', '多个队列记录待核对', [task.id, 'queue'], destination, original)
  } else if (queue[0]) {
    const queued = queue[0]
    const resumable = !team && !view.readOnly && queued.status === 'paused' && typeof queued.version === 'number'
    const localAction: PilotDeliveryAction | undefined = resumable
      ? {
          type: 'resume_delivery',
          label: '一键恢复本机任务',
          deliveryId: task.id,
          requiresConfirm: true,
          confirmSummary: `将恢复当前暂停的本机交付队列任务（${task.id}）并继续执行。`,
        }
      : undefined
    add('打开原队列项', queued.status === 'queued' ? '排队中' : queued.status === 'paused' ? '已暂停' : '已受理', [queued.id, queued.status], '/jobs',
      { queue: queued.id }, mandates.find(value => value.id === queued.ref.mandateId)?.implement.assistantName,
      receiptText, localAction, resumable ? { queueItemId: queued.id, queueVersion: queued.version } : undefined)
  } else {
    const request = task.acceptanceRequests?.find((value: { frozenId: string; revision: number; specVersion: string; state: string }) => value.frozenId === latest?.id && value.revision === scope.revision &&
      value.specVersion === basis.adopted && value.state !== 'failed')
    if (running) {
      add('打开原 Bot 执行轮', '执行中', [running.id, running.job?.status], destination, { ...original, deliveryRound: running.id })
    } else if (!team && latest && !receipt && request?.state === 'pending') {
      add('核对原验收请求', '验收回执待核对', [latest.id, request.requestId], destination,
        { ...original, frozen: latest.id, request: request.requestId })
    } else if (!team && latest && !receipt && !task.blocked && !ctx.mandates.hasOccupyingMandate(task.id) &&
        ['draft', 'review'].includes(task.status) && task.acceptanceBasis?.missing.length === 0 &&
        (!task.acceptanceBasis.reviewRequired || task.acceptanceBasis.reviewClear)) {
      add('打开冻结候选验收区', '待验收', [latest.id, request?.requestId], destination,
        { ...original, frozen: latest.id, ...(request && { request: request.requestId }) })
    } else {
      add('打开原交付任务', '核对候选与缺项', [task.id, latest?.id], destination, { ...original, ...(latest && { frozen: latest.id }) },
        undefined, receiptText || str(task.blocked) || undefined)
    }
  }
  return { ...access, facts: { ...facts, basis: { ...basis, candidate: related },
    delivery: state, comparisons: compare } }
}
