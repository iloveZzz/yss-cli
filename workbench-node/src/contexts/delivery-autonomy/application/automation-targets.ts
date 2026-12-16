import { sha256, WorkbenchError } from '../../../protocol.js'
import type { AutomationAction, AutomationOutcome, AutomationPermit, MatterAutomationPort } from '../../../protocol/contracts/automation.js'
import type { ChannelMatter } from '../../../protocol/contracts/bot-matter.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { assertNoStructuredSecrets } from '../../../kernel/runtime/memory-security.js'
import type { AgentRuntimeRegistry } from '../../agent-runtime/index.js'
import type { ScopedVerifierService } from '../../execution-sandbox/index.js'
import type { BotCoordinatorMandateService } from '../infrastructure/bot-coordinator-mandate.js'
import type { AutomationGrant, PlanInput, Schedule, ScheduleRun } from '../infrastructure/automation-repository.js'
import type { UnifiedQueueService } from '../infrastructure/unified-queue.js'
import type { BotDeliveryService } from './delivery/bot-delivery-service.js'
import type { BotMandateService } from './mandate/bot-mandate-service.js'
import type { MandateClosure } from './mandate/mandate-closure.js'

export interface AutomationDeps {
  store: WorkbenchStore
  stalled: () => boolean
  matters: MatterAutomationPort & { service: { list(): ChannelMatter[], require(id: string): ChannelMatter } }
  delivery: BotDeliveryService
  mandates: BotMandateService
  closure: MandateClosure
  coordinatorMandates: BotCoordinatorMandateService
  queue: UnifiedQueueService
  verifiers: ScopedVerifierService
  runtimes: AgentRuntimeRegistry
  actor: (id: string) => { name: string, runtime: ModelRow } | undefined
  analyze: (runtime: ModelRow, summary: string, instruction: string, signal: AbortSignal, verify: () => void) => Promise<string>
}

function deny(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }

export class AutomationTargets {
  constructor(private readonly deps: AutomationDeps) {}

  list() {
    const matters = this.deps.matters.service.list()
      .map(m => ({ kind: 'matter', id: m.id, title: m.goal.slice(0, 120), conversationId: m.conversationId,
        projectIds: [...new Set([m.projectId, ...m.plan?.steps.map(s => s.projectId) ?? []].filter(Boolean))],
        delegationIds: m.tasks.map(t => t.id), closed: ['completed', 'terminated'].includes(m.status) }))
    const deliveries = this.deps.delivery.list().filter(t => !['passed', 'returned', 'canceled'].includes(t.status))
      .map(t => ({ kind: 'delivery', id: t.id, title: t.title, specId: t.specId,
        projectIds: [this.deps.delivery.getTaskRecord(t.id).scope.implement.projectId], delegationIds: [] }))
    return [...matters, ...deliveries].map(({ projectIds, ...row }) => ({
      ...row, verifiers: projectIds.flatMap(project => {
        try {
          return this.deps.verifiers.listProjectVerifiers(project).items.filter(v => v.enabled)
            .map(v => ({ id: v.id, name: v.name, project }))
        } catch { return [] }
      }),
    }))
  }

  private source(plan: PlanInput, inFlight: boolean) {
    const { source, mode, requiredVerifierIds } = plan
    const controlled = mode === 'candidateWrite' || mode === 'verify'
    if (controlled !== !!requiredVerifierIds.length || new Set(requiredVerifierIds).size !== requiredVerifierIds.length) {
      deny('请为验证和候选修改指定不重复的必跑验证项。提醒和只读分析不执行验证。')
    }
    if (mode !== 'read' && plan.instruction) deny('仅只读分析可填写额外关注点。')
    if (source.kind === 'matter') {
      const m = this.deps.matters.service.require(source.id)
      if (!inFlight && ['completed', 'terminated'].includes(m.status)) deny('原事项已结束。')
      if (mode === 'reminder') return { summary: m.goal, executorId: m.hostId, scopeDigest: sha256(m.id), paths: [] }
      const info = this.deps.matters.inspectAutomation(source.id, requiredVerifierIds, inFlight)
      if (!info.eligible) deny(info.reason || '原事项暂不支持自动接续。')
      const paths = controlled ? m.scopes.filter(s => s.status === 'approved' && !s.withdrawnAt).map(s => {
        const actor = m.audience?.members.find(a => a.id === s.assistantId)
        return [actor?.name || s.assistantId, actor?.service, actor?.project || s.projectId, s.scope].filter(Boolean).join(' · ')
      }) : []
      return { ...info, executorId: info.executorId ?? m.hostId, paths }
    }
    const { task, scope, candidate } = this.deps.delivery.getTaskRecord(source.id)
    const { assistantId, projectId, paths } = scope.implement
    const summary = [task.source.title, scope.draft.goal, '交付状态 ' + task.status,
      '目标修订 ' + scope.revision, '冻结版本数 ' + task.freezes.length].join('\n')
    if (mode === 'reminder') return { summary, executorId: assistantId, scopeDigest: sha256(task.id), paths: [] }
    if (['stopPending', 'canceling', 'canceled', 'passed', 'returned'].includes(task.status)) deny('原交付已终止或等待撤回。')
    const inspected = this.deps.delivery.inspectAssistantConfig(assistantId, projectId, paths, mode === 'candidateWrite')
    if (controlled) {
      if (this.deps.coordinatorMandates.list().some(parent => parent.children.some(child => child.deliveryId === task.id))) {
        deny('这项交付由跨仓委托管理，请在原委托核对派发和撤权。')
      }
      if (!candidate || candidate.key !== scope.candidateKey || candidate.deliveryId !== source.id) deny('请先在原交付建立独立候选。')
      if (mode === 'candidateWrite' && !paths.length) deny('请先在原交付限定候选写入路径。')
    }
    const verifiers = controlled ? this.deps.verifiers.listProjectVerifiers(projectId).items : []
    const checks = requiredVerifierIds.map(id => verifiers.find(v => v.id === id && v.enabled)?.configDigest ?? deny('必跑验证项已变化或停用。'))
    const scopeDigest = sha256(JSON.stringify([task.id, task.source.version, task.source.artifactDigest,
      task.teamBinding, scope, controlled ? candidate : null, checks, inspected.effectiveConfigDigest]))
    return { summary, executorId: assistantId, scopeDigest, paths }
  }

  inspect(plan: PlanInput, inFlight = false) {
    const { executorId, summary, scopeDigest, paths } = this.source(plan, inFlight)
    const actions: AutomationAction[] = ['read']
    if (plan.mode === 'verify' || plan.mode === 'candidateWrite') actions.push('verify')
    if (plan.mode === 'candidateWrite') actions.push('candidateWrite')
    const actor = this.deps.actor(executorId)
    const runtime = actor?.runtime ?? {}
    const host = String(runtime.host ?? '')
    const port = this.deps.runtimes.get(host)
    const capabilities = port?.automation
    if (plan.mode !== 'reminder') {
      if (!actor || !capabilities?.readOnly || !capabilities.isolatedExecution ||
          (actions.includes('verify') && !capabilities.controlledVerify) ||
          (actions.includes('candidateWrite') && !capabilities.candidateWrite)) deny('原助手或宿主不支持所需的隔离自动化权限。')
      assertNoStructuredSecrets('automation-summary', summary)
      assertNoStructuredSecrets('automation-instruction', plan.instruction)
    }
    const target = [actor?.name || executorId, port?.displayName || host, (runtime.model as ModelRow | undefined)?.id || '当前默认模型'].join(' · ')
    const bindingDigest = sha256(JSON.stringify([scopeDigest, plan.source, plan.mode, plan.requiredVerifierIds,
      plan.instruction, executorId, runtime, port?.channelServiceTag?.(this.deps.store.directory), actions]))
    return { executorId, target, summary: summary.slice(0, 2000), scopeDigest, bindingDigest, paths, actions }
  }

  async execute(
    plan: Schedule, grant: AutomationGrant, permit: AutomationPermit, signal: AbortSignal,
  ): Promise<AutomationOutcome> {
    const { delivery, mandates, matters, verifiers } = this.deps
    const id = plan.source.id
    permit.assertActive()
    if (plan.mode === 'read') {
      if (plan.source.kind === 'delivery') await delivery.verifySpecUnchanged(id)
      const { summary } = this.inspect(plan)
      const runtime = this.deps.actor(grant.executorId)?.runtime ?? deny('原助手已失效。')
      permit.consumeRound(permit.runId)
      const result = await this.deps.analyze(
        { ...runtime, model: runtime.model ?? null, thinkingLevel: runtime.thinkingLevel ?? undefined },
        summary, plan.instruction, signal, permit.assertActive)
      assertNoStructuredSecrets('automation-result', result)
      return { state: 'completed', message: result }
    }
    if (plan.source.kind === 'matter') return matters.evaluateContinuation(id, permit)
    if (delivery.hasActiveManualRound(id) || mandates.hasOccupyingMandate(id)) deny('原任务已有在途或待处置委托，请回到原任务核对。')
    if (plan.mode === 'verify') {
      permit.consumeRound(permit.runId)
      const checks = await delivery.verifyScheduledCandidate(id, verifiers, plan.requiredVerifierIds,
        grant.budget.verifierTimeoutMs, signal, permit.assertActive)
      return { state: checks.length && checks.every(v => v.status === 'passed') ? 'completed' : 'blocked',
        message: checks.map(v => v.name + ' · ' + v.status + ' · ' + v.id).join('\n'), refId: checks[0]?.id }
    }
    const { task, scope } = delivery.getTaskRecord(id)
    if (task.freezes.some(f => f.revision === scope.revision)) deny('当前交付修订已有冻结成果，请在原交付核对。')
    const paths = scope.implement.paths
    const result = await mandates.issue(id, {
      requestId: permit.requestId, readPaths: paths, writePaths: paths, requiredVerifierIds: grant.requiredVerifierIds,
      budget: { ...grant.budget, maxRounds: grant.budget.maxRounds - grant.roundKeys.length,
        maxActiveDurationMs: Math.min(grant.budget.maxActiveDurationMs - grant.usedMs, Date.parse(permit.expiresAt) - Date.now()) },
      acknowledgeExistingChanges: false, autoReview: { enabled: false },
    }, { automation: { runId: permit.runId, grantId: permit.grantId }, assertActive: permit.assertActive })
    return { state: 'running', message: '原委托已排队。', refId: result.mandate.id }
  }

  private original(run: ScheduleRun) {
    const id = this.deps.queue.findByRequestId(run.requestId)?.ref.mandateId
    if (!id || (run.refId && run.refId !== id)) return null
    const record = this.deps.mandates.getMandate(id)
    if (record.mandate.automation?.runId !== run.id || record.mandate.automation.grantId !== run.grantId ||
        record.mandate.deliveryId !== run.source.id) return null
    return record
  }

  reconcile(plan: Schedule, run: ScheduleRun): AutomationOutcome {
    const missing: AutomationOutcome = { state: 'unknown', message: '没有可核对的原执行回执，禁止自动重发。' }
    if (plan.mode === 'read' || plan.mode === 'reminder') return missing
    if (run.source.kind === 'matter') return this.deps.matters.inspectContinuation(run.source.id, run.requestId)
    if (plan.mode !== 'candidateWrite') return missing
    const result = this.original(run)
    if (!result) return missing
    const { mandate, cycle } = result
    const refId = mandate.id
    if (['frozen', 'ready_accept'].includes(mandate.status)) return { state: 'completed', message: '原委托已冻结候选，等待原交付确认。', refId }
    if (['running', 'queued', 'revoking', 'auto_review'].includes(mandate.status)) return { state: 'running', message: '原委托正在办理。', refId }
    if (mandate.status === 'suspended') return { state: 'unknown', message: cycle.suspendedMessage || '原委托挂起，须先核对接管或撤权。', refId }
    if (['paused', 'revoking_paused'].includes(mandate.status)) return { state: 'unknown', message: '原队列暂停，须核对旧进程封闭和候选。', refId }
    return { state: 'blocked', message: cycle.suspendedMessage || mandate.terminatedReason || '请回到原委托核对 ' + mandate.status, refId }
  }

  async revoke(plan: Schedule, run: ScheduleRun) {
    if (plan.mode === 'read' || plan.mode === 'reminder' || !run.grantId) return
    if (plan.source.kind === 'matter') return this.deps.matters.revokeAutomation(plan.source.id, run.grantId)
    if (plan.mode !== 'candidateWrite') return
    const original = this.original(run)
    if (original && !await this.deps.closure.request(original.mandate.id, run.source.id)) {
      deny('停止已请求，待原委托和在途进程封闭。')
    }
  }
}
