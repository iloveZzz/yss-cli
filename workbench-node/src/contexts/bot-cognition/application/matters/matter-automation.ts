import { sha256, WorkbenchError } from '../../../../protocol.js'
import { currentTask, locating } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { AutomationPermit, AutomationOutcome, AutomationInspection } from '../../../../protocol/contracts/automation.js'
import type { ChannelMatter, MatterRound, MatterTask } from '../../../../protocol/contracts/bot-matter.js'
import type { DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import type { ModelRow } from '../../../../store.js'
import { readyMembers } from './matter-plan.js'
import type { MatterAudience } from './matter-audience.js'
import type { ChannelMatterService } from './matter-service.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import type { ScopedVerifierService } from '../../../execution-sandbox/index.js'

interface AutomationRuntime extends MatterAudience {
  service: ChannelMatterService
  verifyHome(id: string): Promise<void>
  verifyScope(scope: ChannelMatter['scopes'][number], conversationId: string): Promise<void>
  assertStart(id: string, automatic: boolean): void
  continue(m: ChannelMatter, key: string, prompt: string, manual: boolean, expertId?: string, scheduled?: boolean): Promise<void>
}

interface ExecutionPorts {
  verifiers: ScopedVerifierService
  delegation(): BotDelegationService
  rounds(): { cancelJob(id: string): unknown; isJobActive(id: string): boolean }
}

type Binding = NonNullable<MatterRound['automation']>
type Lease = {
  permit: AutomationPermit
  checks: Record<string, string[]>
  correction?: MatterTask
  controller: AbortController
  evaluating: boolean
}
function deny(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }
const hash = (input: unknown) => sha256(JSON.stringify(input))
const openTask = (t: MatterTask) => !['completed','failed','canceled','timed_out','interrupted'].includes(t.status)
const approved = (m: ChannelMatter) => m.scopes.filter(s => s.status === 'approved')
  .map(s => [s.id, s.projectId, s.assistantId, s.checkout, s.scope, ...(s.sharedFiles ? [s.sharedFiles] : [])])

// One key for wakeup, command and clock. Progress logs, active time and matter.version are not inputs.
export function continuationKey(m: ChannelMatter) {
  return 'step_' + hash([m.id, m.hostId, m.goal, m.plan, approved(m), m.home, m.audience, m.versions,
    m.tasks.map(t => [t.id, t.attempt, t.status, t.candidate, t.validation?.digest, t.validation?.verified]),
    m.receipts.map(r => [r.batchId,r.status,r.decisions]),
    m.checks.map(c => [c.id, c.status, c.evidenceId]),
    m.history.findLast(h => h.action === 'decision')?.at])
}

function settled(m: ChannelMatter) {
  return !m.rounds.some(r => !r.endedAt) && !m.tasks.some(t => openTask(t) ||
    t.batchId && !m.receipts.some(r => r.batchId === t.batchId)) &&
    !m.receipts.some(r => !['processed','aborted'].includes(r.status))
}

export class MatterAutomation {
  private leases = new Map<string, Lease>()
  private outcomes = new Map<string, AutomationOutcome>()
  constructor(private runtime: AutomationRuntime, private ports: ExecutionPorts) {}

  private verifiers(m: ChannelMatter, required: string[]) {
    const checks: Record<string,string[]> = Object.create(null)
    const configs: string[][] = []
    if (required.length) {
      for (const project of new Set(m.plan?.steps.filter(s => s.write).map(s => s.projectId))) {
        const available = this.ports.verifiers.listProjectVerifiers(project).items
        const selected = available.filter(v => v.enabled && required.includes(v.id))
        if (!selected.length) deny('每个候选工程须指定至少一项已启用的验证器。')
        checks[project] = selected.map(v => v.id)
        configs.push(...selected.map(v => [project, v.id, v.configDigest]))
      }
      if (required.some(id => !configs.some(c => c[1] === id))) deny('请核对本次分工与验证器所属的工程。')
    }
    return { checks, configs }
  }

  inspect(id: string, required: string[] = [], inFlight = false): AutomationInspection {
    const m = this.runtime.service.require(id)
    const summary = [m.goal, '状态 ' + m.status, m.nextStep, ...m.tasks.map(t => t.title + ' · ' + t.status)].join('\n')
    const executorId = m.hostId
    try {
      const ctx = this.runtime.context(m.conversationId)
      if (m.proposedGoal || (m.takenOver && !inFlight) || m.hostUnavailable || m.writeHolds?.length ||
          ['completed','terminated','stopping','signoff'].includes(m.status)) deny('事项已暂停、接管或结束。')
      const actors = new Set([m.hostId, ...required.length ? m.plan?.steps.map(s => s.assistantId) ?? [] : []])
      const members = [...actors].map(actor => {
        const row = this.runtime.assertRecipient(m, actor)
        const options = this.runtime.options(actor)
        return [row.id, row.digest, options.permission, options.delegation]
      })
      if (required.length) {
        if (!m.plan || m.readOnly || m.deliveries.length || m.deliveryAmbiguous || ctx.matchingDeliveries?.(m.goal).length)
          deny('请先确认独立工程分工，已有正式交付时只跟踪。')
        const projects = new Set([m.projectId, ...m.plan.steps.map(s => s.projectId)])
        if (projects.size > 1 && !m.home) deny('跨仓自动化请先从一个 Home 明确选择工程。')
        if (m.plan.steps.some(s => s.write && (s.projectChanged || s.assistantId === m.hostId || s.independent ||
            !m.scopes.some(g => g.status === 'approved' && g.projectId === s.projectId && g.assistantId === s.assistantId))))
          deny('自动写入只适用于已逐项授权、可在独立工作树办理的分工。')
      }
      const { configs } = this.verifiers(m, required)
      const scopeDigest = hash([m.conversationId, id, m.goal, m.projectId, m.plan, m.home, members,
        m.readOnly, ctx.channelReadOnly, approved(m), configs,
        m.checks.map(c => [c.id, c.expected, c.purpose]), m.signoff])
      return { summary, scopeDigest, eligible: true, executorId }
    } catch (error) {
      return { summary, scopeDigest: '', executorId, eligible: false,
        reason: error instanceof WorkbenchError ? error.message : '事项授权或接收服务不可用。' }
    }
  }

  private active(id: string, requestId: string) {
    const lease = this.leases.get(id)
    if (!lease || lease.permit.requestId !== requestId || lease.controller.signal.aborted ||
        Date.parse(lease.permit.expiresAt) <= Date.now()) deny('自动执行已失效。请核对原任务，不会恢复旧许可。')
    lease.permit.assertActive()
    return lease
  }

  forJob(m: ChannelMatter, jobId: string) {
    const binding = m.rounds.find(r => r.jobId === jobId)?.automation
    return binding ? this.active(m.id, binding.requestId) : undefined
  }

  resolve(m: ChannelMatter, scheduled: boolean, taskId?: string, batchId?: string) {
    let lease: Lease | undefined
    if (scheduled) lease = this.active(m.id, this.leases.get(m.id)?.permit.requestId ?? '')
    else if (taskId || batchId) {
      const tasks = taskId ? [this.ports.delegation().getTask(taskId)] : m.tasks.filter(t => t.batchId === batchId)
      for (const task of tasks) {
        if (!task) deny('待接续的原分工不可用。')
        const next = this.forJob(m, task.parentJobId)
        if (next) lease = next
      }
    }
    if (!lease) return
    const { runId, grantId, requestId, scopeDigest, expiresAt } = lease.permit
    return { runId, grantId, requestId, scopeDigest, expiresAt }
  }

  stage(id: string, binding: Binding, jobId: string, records: { kind:string; id:string; payload: ModelRow }[]) {
    const { permit } = this.active(id, binding.requestId)
    if (permit.stageRound) permit.stageRound(jobId, records)
    else permit.consumeRound(jobId)
  }

  checkDispatch(m: ChannelMatter, task: DelegationTaskRecord, lease: Lease, phase: string) {
    const step = m.plan?.steps.find(s => s.assistantId === task.calleeAssistantId)
    if (!step || task.callerAssistantId !== m.hostId || step.projectId !== task.targetProjectId ||
        !lease.permit.actions.includes('candidateWrite') || task.parentDelegationId) deny('不允许自动执行计划外分工。')
    if (task.attemptCount > 1 && (lease.correction?.id !== task.id || lease.correction.attempt + 1 !== task.attemptCount ||
        task.attempts.at(-1)?.kind !== 'follow_up')) deny('只能沿验证失败的原委派修正。')
    if (phase === 'start' && step.write && (!task.worktreeId || task.homeDelegation ||
        lease.checks[step.projectId]?.some(id => !task.worktreeChecks?.includes('verifier:' + id))))
      deny('自动候选缺少隔离工作树或指定验证器。')
  }

  private async verify(m: ChannelMatter, lease: Lease) {
    const trees = this.ports.delegation().trees
    const permit = lease.permit
    let examined = 0
    for (const step of m.plan!.steps) {
      const t = currentTask(m, step)
      if (!t?.managed || t.candidate !== 'candidate' || t.status !== 'completed') continue
      const receipt = m.receipts.find(r => r.batchId === t.batchId)
      if (receipt?.status !== 'processed' || receipt.decisions[t.id]?.attempt !== t.attempt ||
          receipt.decisions[t.id]?.decision !== 'accepted') continue
      if (!permit.actions.includes('verify')) deny('缺少候选验证授权。')
      const checks = lease.checks[step.projectId] ?? []
      if (!checks.length) deny('请指定该工程的必跑验证器。')
      examined++
      if (t.validation?.verified && permit.actions.includes('candidateWrite') &&
          !t.validation.snapshot?.stale && checks.every(id => t.validation!.checks.some(c =>
            c.id === 'verifier:' + id && c.status === 'passed' && c.evidence && c.config))) {
        if (t.validation.snapshot) trees.frozen(t.id, t.validation.digest, t.upstreamSnapshotIds ?? [])
        continue
      }
      const signal = lease.controller.signal
      const preview = await trees.preview([t.id], false, signal, false, undefined, checks)
      if (preview.requirements.some(v => v.kind !== 'automatic' || !checks.includes(v.id.slice(9))) ||
          checks.some(id => !preview.requirements.some(v => v.id === 'verifier:' + id)))
        deny('候选验证要求与固定验证器不一致，手动检查请在原委派办理。')
      this.active(m.id, permit.requestId)
      const current = this.runtime.service.require(m.id)
      if (current.version !== m.version || !settled(current)) deny('原事项已变化，请核对最新候选。')
      if (!t.validation?.failed || t.validation.digest !== preview.digest || !permit.actions.includes('candidateWrite')) {
        permit.consumeRound('verify/' + t.id + '/' + t.attempt)
        const timeout = Math.max(1, Math.min(permit.verifierTimeoutMs ?? 1800000, Date.parse(permit.expiresAt)-Date.now()))
        const bounded = AbortSignal.any([signal,AbortSignal.timeout(timeout)])
        const trial = await trees.preview([t.id], true, bounded, false, undefined, checks)
        if (trial.digest !== preview.digest) deny('候选组合变化，未启动验证。')
        this.active(m.id, permit.requestId)
        await trees.verify([t.id], preview.digest, [], bounded, checks)
        this.active(m.id, permit.requestId)
        m = this.runtime.service.require(m.id)
      }
      const last = currentTask(m, step)
      if (!last?.validation || last.validation.digest !== preview.digest ||
          (!last.validation.verified && !last.validation.failed)) deny('未取得本次候选的完整验证结果，请核对验证器与凭据。')
      if (last.validation.failed && permit.actions.includes('candidateWrite')) {
        if (last.callerAssistantId !== m.hostId || last.validation.checks.some(c => !['failed','passed'].includes(c.status ?? '')))
          deny('需核对原发起人及验证失败原因。')
        const previous = m.tasks.find(row => row.id === t.id && row.attempt === t.attempt - 1)
        const failures = (task: MatterTask) => task.validation?.checks.filter(c => c.status === 'failed').map(c => c.id).sort().join(',')
        if (previous && failures(previous) === failures(last)) deny('连续两次相同验证未通过，请人工核对。')
        lease.correction = last
        return
      }
    }
    if (!examined && !permit.actions.includes('candidateWrite')) deny('暂无已采纳的候选可验证。')
  }

  async evaluate(id: string, permit: AutomationPermit): Promise<AutomationOutcome> {
    const existing = this.leases.get(id)
    if (existing && existing.permit.requestId !== permit.requestId) return { state:'blocked', message:'原事项已有在途执行。' }
    if (permit.signal?.aborted) deny('本次计划已取消。')
    if (existing?.evaluating) return { state:'running', message:'正在评估原事项。' }
    const current = this.runtime.service.require(id)
    if (!settled(current)) return existing ? this.status(id, permit.requestId) : { state:'blocked', message:'原分工、回执或轮次尚未结束。' }
    const info = this.inspect(id, permit.requiredVerifierIds)
    if (!info.eligible || !permit.requiredVerifierIds.length || info.scopeDigest !== permit.scopeDigest) deny(info.reason ?? '原授权已变化。')
    this.runtime.assertStart(id, true)
    const lease: Lease = existing ?? { permit, checks:this.verifiers(current,permit.requiredVerifierIds).checks, controller:new AbortController(), evaluating:false }
    lease.evaluating = true
    lease.correction = undefined
    this.leases.set(id, lease)
    if (!existing) permit.signal?.addEventListener('abort', () => lease.controller.abort(), { once:true })
    let dispatched = false
    try {
      await this.runtime.verifyHome(id)
      for (const scope of current.scopes.filter(s => s.status === 'approved')) await this.runtime.verifyScope(scope, current.conversationId)
      this.active(id, permit.requestId)
      await this.verify(current, lease)
      const m = this.runtime.service.require(id)
      this.active(id, permit.requestId)
      this.runtime.assertStart(id, true)
      if (!settled(m)) deny('其他入口已领取原分工。')
      // Accepting a review receipt acknowledges the finding, including a failed review.
      if (m.budget.blockReason && !lease.correction)
        return { state:'blocked', message:'原事项仍有未解决的阻塞，请核对分工与验收回执。', refId:id }
      const ready = readyMembers(m, this.runtime.context(m.conversationId))
      if (permit.actions.includes('candidateWrite') && (lease.correction || ready.length)) {
        if (ready.some(actor => m.plan!.steps.some(s => s.assistantId === actor && locating(m,s)))) deny('请先完成只读定位。')
        await this.runtime.continue(m, continuationKey(m), '仅接续原事项中已获准的隔离候选分工。禁止原工程写回。', false, undefined, true)
        dispatched = this.runtime.service.require(id).rounds.some(r => r.automation?.requestId === permit.requestId && !r.endedAt)
        if (dispatched) return { state:'running', message:'原事项已接续。', refId:id }
      }
      const failed = m.plan!.steps.some(step => {
        const task = currentTask(m,step)
        if (!task) return false
        const receipt = m.receipts.find(r => r.batchId === task.batchId)
        return task.status !== 'completed' || task.validation?.failed ||
          (receipt?.decisions[task.id]?.decision !== 'accepted' && task.candidate !== 'written')
      })
      return { state:failed ? 'blocked' : 'completed', message:failed ? '分工未采纳或验证未通过，请核对原委派。' : '原事项已核对，无新增可执行步骤。候选写回需逐仓确认。', refId:id }
    } finally {
      lease.evaluating = false
      if (!dispatched) this.leases.delete(id)
    }
  }

  continueAfterReceipt(id: string) {
    const m = this.runtime.service.require(id)
    const lease = this.leases.get(id)
    if (!lease) return !!m.rounds.at(-1)?.automation
    if (settled(m) && !lease.evaluating) void this.evaluate(id,lease.permit).then(result => {
      if (result.state !== 'running') this.outcomes.set(lease.permit.requestId, result)
    }).catch(e => {
      if (this.leases.get(id) === lease) this.leases.delete(id)
      const message = e instanceof WorkbenchError ? e.message : '需核对原计划。'
      this.outcomes.set(lease.permit.requestId, {state:'blocked', message, refId:id})
      this.runtime.service.noteBlockedPlan(id, message)
    })
    return true
  }

  status(id: string, requestId: string): AutomationOutcome {
    const m = this.runtime.service.require(id)
    const rounds = m.rounds.filter(r => r.automation?.requestId === requestId)
    const tasks = m.tasks.filter(t => rounds.some(r => r.jobId === t.parentJobId))
    const result = this.outcomes.get(requestId)
    if (result) {
      this.outcomes.delete(requestId)
      return result
    }
    const current = this.leases.get(id)
    const lease = current?.permit.requestId === requestId ? current : undefined
    if (lease?.evaluating) return { state:'running', message:'正在验证原事项候选。', refId:id }
    if (!rounds.length || rounds.some(r => r.status === 'unverifiable') || tasks.some(t => t.status === 'unverifiable'))
      return { state:'unknown', message:'原执行结果待核对。' }
    if (rounds.some(r => !r.endedAt) || tasks.some(openTask))
      return { state:'running', message:'原任务正在办理。', refId:id }
    const batches = new Set(tasks.map(t => t.batchId).filter(Boolean))
    if (m.receipts.some(r => batches.has(r.batchId) && r.status === 'unknown'))
      return { state:'unknown', message:'原回执是否已受理尚未确认，请先在原事项对账。', refId:id }
    if (tasks.length && lease && !m.takenOver && !lease.controller.signal.aborted &&
        rounds.every(r => r.status === 'completed') && tasks.every(t => t.status === 'completed') &&
        !m.receipts.some(r => batches.has(r.batchId) &&
          (r.recipientBlocked || r.status === 'aborted' || (r.status === 'pending' && r.reason)))) {
      // Polling can win the race against the deferred end-of-receipt callback.
      this.continueAfterReceipt(id)
      return { state:'running', message:'等待原批次回执和验证结果。', refId:id }
    }
    if (lease) this.leases.delete(id)
    const blocked = m.takenOver || !!m.budget.blockReason || !settled(m) || rounds.some(r => r.status !== 'completed') || !tasks.length ||
      tasks.some(t => t.status !== 'completed' || !m.receipts.some(r => r.batchId === t.batchId &&
        r.status === 'processed' && r.decisions[t.id]?.attempt === t.attempt && r.decisions[t.id]?.decision === 'accepted')) ||
      m.plan?.steps.some(s => {
        const task = currentTask(m,s)
        return task?.validation?.failed || (task?.candidate === 'candidate' &&
          (!task.validation?.verified || task.validation.snapshot?.stale))
      })
    return {state:blocked ? 'blocked':'completed', message:blocked ? '原分工需核对。':'原任务已交回结果，待人工核对。', refId:id}
  }

  async revoke(id: string, grantId: string) {
    const m = this.runtime.service.require(id)
    const lease = this.leases.get(id)
    if (lease?.permit.grantId === grantId) lease.controller.abort()
    const jobs = m.rounds.filter(r => r.automation?.grantId === grantId)
    for (const job of jobs) this.outcomes.delete(job.automation!.requestId)
    const tasks = m.tasks.filter(t => openTask(t) && jobs.some(j => j.jobId === t.parentJobId))
    await Promise.all(tasks.map(t => this.ports.delegation().cancel(t.id, '事项自动化已撤权')))
    const rounds = this.ports.rounds()
    for (const r of jobs) if (!r.endedAt && rounds.isJobActive(r.jobId)) rounds.cancelJob(r.jobId)
    if ((lease?.permit.grantId === grantId && lease.evaluating) || jobs.some(r => rounds.isJobActive(r.jobId)) ||
        this.runtime.service.require(id).tasks.some(t => openTask(t) && tasks.some(x => x.id === t.id))) deny('正在核对原执行是否已停止。')
    if (lease?.permit.grantId === grantId) this.leases.delete(id)
  }
}
