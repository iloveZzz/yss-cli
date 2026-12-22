import { retiredDelivery } from '../../../protocol/retired-delivery.js'
import { z } from 'zod'
import { digest, identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId } from '../../../store.js'
import type { AutomationOutcome, AutomationPermit } from '../../../protocol/contracts/automation.js'
import { occurrence, previewTimes, timingSchema } from '../domain/schedule-clock.js'
import {
  AutomationRepository, planInput, limitsSchema,
  type Schedule, type ScheduleRun, type AutomationGrant, type ExecutionClaim,
} from '../infrastructure/automation-repository.js'
import { AutomationTargets, type AutomationDeps } from './automation-targets.js'
import type { StoredMandate } from './bot-mandate-types.js'

const target = { id: opaqueId, version: z.int().positive() }
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('reschedule'), ...target, timing: timingSchema }),
  z.strictObject({ action: z.literal('create'), requestId: identifier, plan: planInput }),
  z.strictObject({ action: z.literal('grant'), ...target, bindingDigest: digest, budget: limitsSchema, expiresAt: z.iso.datetime({ offset: true }) }),
  z.strictObject({ action: z.enum(['pause', 'resume', 'stop', 'revoke', 'run']), ...target }),
  z.strictObject({ action: z.enum(['read', 'reconcile']), runId: opaqueId }),
])

function conflict(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }
const stamp = (time = Date.now()) => new Date(time).toISOString()
const reason = (e: unknown) => e instanceof WorkbenchError ? e.message.slice(0, 512) : '未能核实原任务状态，请在原任务检查。'
const sourceKey = (source: Schedule['source']) => sha256(JSON.stringify([source.kind, source.id]))

/** One schedule is a clock for one existing business target. No additional write queue or fallback runner. */
export class AutomationService {
  private readonly repo
  private readonly targets
  private readonly pending = new Map<string, { controller: AbortController, result: Promise<void> }>()
  private readonly deadlines = new Map<string, NodeJS.Timeout>()
  private timer?: NodeJS.Timeout
  private ticking?: Promise<void>
  private closing = false
  private lastCheck = 0

  constructor(private readonly deps: AutomationDeps) {
    this.repo = new AutomationRepository(deps.store)
    this.targets = new AutomationTargets(deps)
  }

  private schedule(id: string, version?: number) {
    const item = this.repo.schedules.findByIdForWrite(id)
    if (!item) throw new WorkbenchError('NOT_FOUND', '定时计划不存在。', 404)
    if (version !== undefined && item.version !== version) conflict('计划已变化，请刷新后重试。')
    return item
  }

  private save(schedule: Schedule) {
    schedule.version++
    this.repo.schedules.writeInTx(schedule.id, schedule)
  }

  private grantOf(plan: Schedule) {
    return plan.grantId ? this.repo.grants.findByIdForWrite(plan.grantId) : null
  }

  private claimOf(plan: Schedule) {
    const claim = this.repo.claims.findByIdForWrite(sourceKey(plan.source))
    return claim && !claim.releasedAt ? claim : null
  }

  private inspectGrant(plan: Schedule, grant: AutomationGrant | null, active?: ScheduleRun) {
    if (!grant || grant.status !== 'active' || plan.grantId !== grant.id || plan.grantRevision !== grant.revision ||
        grant.scheduleId !== plan.id || sourceKey(plan.source) !== sourceKey(grant.source)) conflict('没有匹配的有效授权。')
    if (Date.parse(grant.expiresAt) <= Date.now()) conflict('限时授权已到期。')
    const charged = grant.usedMs + (active ? Math.max(0, Date.now() - Date.parse(active.startedAt)) : 0)
    if (charged >= grant.budget.maxActiveDurationMs || (!active && grant.roundKeys.length >= grant.budget.maxRounds) ||
        grant.sameBlocks >= grant.budget.sameErrorThreshold) conflict('累计时长、轮次或连续阻塞次数已达到上限。')
    const current = this.targets.inspect(plan, !!active)
    if (current.bindingDigest !== grant.bindingDigest || current.scopeDigest !== grant.scopeDigest ||
        current.executorId !== grant.executorId || current.actions.join() !== grant.actions.join() ||
        current.actions.length !== grant.actions.length || plan.requiredVerifierIds.join() !== grant.requiredVerifierIds.join()) {
      conflict('执行人、模型、范围、动作或必跑验证项已变化，请重新授权。')
    }
    return grant
  }

  private authority(runId: string, grantId: string) {
    if (this.closing || this.deps.stalled()) conflict('工作台暂不能启动或继续自动执行。')
    const run = this.repo.runs.findByIdForWrite(runId)
    if (!run || !['claimed', 'running'].includes(run.status) || run.grantId !== grantId) conflict('执行认领已失效。')
    const plan = this.schedule(run.scheduleId)
    const claim = this.claimOf(plan)
    if (plan.status === 'stopped' || plan.grantRevision !== run.grantRevision || claim?.runId !== run.id ||
        claim.requestId !== run.requestId || claim.grantId !== grantId || plan.grantId !== grantId) conflict('执行权已撤销或移交。')
    const grant = this.inspectGrant(plan, this.grantOf(plan), run)
    return { run, plan, grant }
  }

  private consume(runId: string, grantId: string, key: string, inTransaction = false) {
    const charge = () => {
      const { grant } = this.authority(runId, grantId)
      const id = sha256(JSON.stringify([runId, key]))
      if (grant.roundKeys.includes(id)) return
      if (!key || grant.roundKeys.length >= grant.budget.maxRounds) conflict('自动化累计轮次已用完。')
      grant.roundKeys.push(id)
      this.repo.grants.writeInTx(grant.id, grant)
    }
    if (inTransaction) charge()
    else this.repo.transaction(charge)
  }

  assertMandate(mandate: StoredMandate, round?: number) {
    if (!mandate.automation) return
    const { runId, grantId } = mandate.automation
    const { plan, grant, run } = this.authority(runId, grantId)
    if (plan.source.kind !== 'delivery' || plan.source.id !== mandate.deliveryId || plan.mode !== 'candidateWrite' ||
        grant.executorId !== mandate.implement.assistantId || run.refId && run.refId !== mandate.id ||
        (mandate.queueItemId && this.deps.queue.findByRequestId(run.requestId)?.ref.mandateId !== mandate.id)) conflict('原委托与授权不匹配。')
    if (round) this.consume(runId, grantId, mandate.id + '/' + round)
  }

  private permit(run: ScheduleRun, grant: AutomationGrant): AutomationPermit {
    const deadline = Math.min(Date.parse(grant.expiresAt), Date.parse(run.startedAt) + grant.budget.maxActiveDurationMs - grant.usedMs)
    return {
      runId: run.id, requestId: run.requestId, grantId: grant.id, scopeDigest: grant.scopeDigest,
      verifierTimeoutMs: grant.budget.verifierTimeoutMs,
      expiresAt: stamp(deadline), actions: grant.actions, requiredVerifierIds: grant.requiredVerifierIds,
      assertActive: () => { this.authority(run.id, grant.id) },
      stageRound: (key, records) => {
        const current = this.authority(run.id, grant.id).grant
        const kind = this.repo.grants.kind
        const staged = records.find(rec => rec.kind === kind && rec.id === current.id)
        const charged = staged ? staged.payload as AutomationGrant : current
        const id = sha256(JSON.stringify([run.id, key]))
        if (charged.roundKeys.includes(id)) return
        if (!key || charged.roundKeys.length >= charged.budget.maxRounds) conflict('自动化累计轮次已用完。')
        charged.roundKeys.push(id)
        if (!staged) records.push({ kind, id: current.id, payload: current })
      },
      consumeRound: (key, inTransaction) => this.consume(run.id, grant.id, key, inTransaction),
    }
  }

  preview(body: unknown) {
    const rule = timingSchema.parse(body)
    const dates = previewTimes(rule)
    if (!dates.length) conflict('请选择将来的执行时间。')
    return { dates }
  }

  attention() {
    const unread = this.repo.runs.listAll().filter(row => !row.read && ['completed', 'blocked', 'unknown'].includes(row.status))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    const first = unread[0]
    return { count: unread.length, title: first ? this.schedule(first.scheduleId).title : '' }
  }

  snapshot() {
    const schedules = this.repo.schedules.listAll().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const grants = this.repo.grants.listAll().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const history = this.repo.runs.listAll().sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    const runs = history.filter((r, index) => index < 100 || !r.read || !r.endedAt)
    return {
      schedules, grants: grants.map(({ roundKeys, ...g }) => ({ ...g, usedRounds: roundKeys.length })),
      runs, sources: [],
    }
  }

  history(id: string) {
    const plan = this.schedule(opaqueId.parse(id))
    return this.repo.runs.listAll().filter(r => r.scheduleId === plan.id).sort((a,b) => b.startedAt.localeCompare(a.startedAt))
  }

  revokeGrant(id: string, version: unknown) {
    const grant = this.repo.grants.findByIdForWrite(opaqueId.parse(id))
    if (!grant) throw new WorkbenchError('NOT_FOUND', '授权不存在。', 404)
    const plan = this.schedule(grant.scheduleId)
    if (plan.grantId !== id || plan.grantRevision !== grant.revision) conflict('该授权已变更，不能撤回另一版授权。')
    return this.command({action:'revoke', id:plan.id, version})
  }

  inspect(id: string) {
    const plan = this.schedule(opaqueId.parse(id))
    return this.targets.inspect(plan)
  }

  private create(input: Extract<z.infer<typeof command>, { action: 'create' }>) {
    const { plan } = input
    const id = sha256('schedule/' + input.requestId).slice(0, 32)
    const existing = this.repo.schedules.findByIdForWrite(id)
    if (existing) {
      if (Object.keys(plan).some(k => JSON.stringify(plan[k as keyof typeof plan]) !== JSON.stringify(existing[k as keyof typeof plan]))) {
        conflict('该请求标识已用于其他定时计划。')
      }
      return existing
    }
    if (plan.source.kind === 'delivery') return retiredDelivery()
    this.targets.inspect(plan)
    const nextAt = this.preview(plan.timing).dates[0]!
    const schedule: Schedule = { ...plan, id, version: 1, ruleVersion: 1, nextAt, createdAt: stamp(), grantId: null, grantRevision: 0,
      status: plan.mode === 'reminder' ? 'active' : 'paused', reason: plan.mode === 'reminder' ? '' : '等待单独授权。' }
    return this.repo.schedules.save(id, schedule)
  }

  async command(body: unknown) {
    const input = command.parse(body)
    if (input.action === 'create') return this.create(input)
    if ('runId' in input) {
      const run = this.repo.runs.findByIdForWrite(input.runId)
      if (!run) conflict('执行记录不存在。')
      if (input.action === 'read') return this.repo.runs.save(run.id, { ...run, read: true })
      if (!run.endedAt) await this.reconcile(run)
      return this.repo.runs.findById(run.id)
    }
    const plan = this.schedule(input.id, input.version)
    const grant = this.grantOf(plan)
    const claim = this.claimOf(plan)
    const own = claim?.scheduleId === plan.id ? claim : null
    if (input.action === 'stop' || input.action === 'revoke') {
      if (input.action === 'revoke' && !grant) conflict('当前没有授权。')
      await this.endGrant(plan, 'revoked', input.action === 'stop' ? '已停止计划并撤回授权。' : '已撤回授权。', input.action === 'stop')
      return this.schedule(plan.id)
    }
    if (plan.source.kind === 'delivery' && input.action !== 'pause') return retiredDelivery()
    if (plan.status === 'stopped') conflict('该计划已停止。')
    if (input.action === 'reschedule') {
      if (own || plan.status === 'completed') conflict('请先核对未结束的执行。已完成的计划不能重新排期。')
      const nextAt = this.preview(input.timing).dates[0]!
      if (JSON.stringify(plan.timing) === JSON.stringify(input.timing)) conflict('执行时间未变化。')
      plan.timing = input.timing
      plan.ruleVersion = (plan.ruleVersion ?? 1) + 1
      plan.nextAt = nextAt
      plan.status = 'paused'
      plan.reason = '已更新执行时间，保留原授权期限和累计消耗。请核对后启用。'
      this.repo.transaction(() => this.save(plan))
      return plan
    }
    if (input.action === 'run') {
      if (claim || plan.status !== 'active') conflict('计划未启用或原任务已有在途执行。')
      return this.claim(plan, Date.now(), true, false)
    }
    if (input.action === 'grant') {
      if (plan.mode === 'reminder' || own || grant?.status === 'active' || plan.status === 'completed') conflict('请先核对在途执行及原授权。')
      const expires = Date.parse(input.expiresAt)
      if (expires <= Date.now() || !plan.nextAt || Date.parse(plan.nextAt) >= expires) conflict('授权有效期须覆盖下一次执行。')
      const scope = this.targets.inspect(plan)
      if (input.bindingDigest !== scope.bindingDigest) conflict('授权范围已变化，请重新核对。')
      if (plan.source.kind === 'matter' && (input.budget.maxRounds > 12 || input.budget.maxActiveDurationMs > 1_800_000 ||
          input.budget.sameErrorThreshold > 2)) conflict('事项授权上限为 12 轮、30 分钟、连续同一阻塞 2 次。')
      const next: AutomationGrant = {
        id: newId(), revision: plan.grantRevision + 1, scheduleId: plan.id, source: plan.source,
        createdAt: stamp(), expiresAt: stamp(expires), scopeDigest: scope.scopeDigest, bindingDigest: scope.bindingDigest,
        executorId: scope.executorId, actions: scope.actions, summary: scope.target, requiredVerifierIds: plan.requiredVerifierIds,
        budget: input.budget, usedMs: 0, roundKeys: [], sameBlocks: 0, lastBlock: '', reason: '', status: 'active', endedAt: null,
      }
      this.repo.transaction(() => {
        this.repo.grants.writeInTx(next.id, next)
        plan.grantId = next.id
        plan.grantRevision = next.revision
        plan.reason = '已授权，启用后按计划执行。'
        this.save(plan)
      })
    } else {
      if (input.action === 'resume') {
        if (plan.status !== 'paused' || own && this.repo.runs.findById(own.runId)?.status === 'unknown') conflict('请核对原执行后再恢复。')
        if (plan.mode !== 'reminder') this.inspectGrant(plan, grant, own ? this.repo.runs.findById(own.runId) ?? undefined : undefined)
        plan.nextAt = this.preview(plan.timing).dates[0]!
        if (grant && Date.parse(plan.nextAt) >= Date.parse(grant.expiresAt)) conflict('授权期限未覆盖下次执行，请重新核对。')
        plan.status = 'active'
        plan.reason = ''
      } else {
        if (plan.status !== 'active') conflict('当前计划未在运行。')
        plan.status = 'paused'
        plan.reason = '已暂停后续触发，在途执行继续。'
      }
      this.repo.transaction(() => this.save(plan))
    }
    return plan
  }

  /** Advance the occurrence, claim the business target and insert the run in the same SQLite transaction. */
  private claim(plan: Schedule, now: number, manual: boolean, missed: boolean) {
    if (plan.source.kind === 'delivery') return retiredDelivery()
    const prior = plan.nextAt
    const dueAt = manual ? stamp(now) : stamp(occurrence(plan.timing, now, -1) ?? now)
    const scheduleVersion = plan.ruleVersion ?? 1
    const id = sha256(JSON.stringify([plan.id, scheduleVersion, manual ? 'manual' : 'timer', dueAt])).slice(0, 32)
    const previous = this.repo.runs.findById(id)
    if (previous) return previous
    const next = manual ? null : occurrence(plan.timing, now)
    const grant = this.grantOf(plan)
    const run: ScheduleRun = {
      id, scheduleId: plan.id, scheduleVersion, requestId: 'scheduled_' + id, grantId: plan.grantId, grantRevision: plan.grantRevision,
      dueAt, firstMissedAt: missed ? prior : null, startedAt: stamp(now), endedAt: null, status: 'claimed',
      source: plan.source, reason: '', refId: null, read: false,
    }
    const blocked = (message: string) => {
      run.status = 'blocked'
      run.reason = message
      plan.status = 'paused'
      plan.reason = message
    }
    this.repo.transaction(() => {
      this.schedule(plan.id, plan.version)
      const active = this.claimOf(plan)
      if (!manual) {
        plan.nextAt = next === null ? null : stamp(next)
        if (!plan.nextAt) plan.status = 'completed'
      }
      if (plan.mode === 'reminder') {
        run.status = 'completed'
        run.reason = (missed ? '已合并错过的提醒 · ' : '定时提醒 · ') + plan.title
      } else if (missed && plan.mode !== 'read') {
        blocked('已错过验证或写入时间，计划暂停。请核对原任务，不会自动补跑。')
      } else if (active) {
        run.linkedRunId = active.runId
        run.status = 'skipped'
        run.reason = '原任务已有未结束或待核对的执行，本次不重叠派发。'
      } else {
        try { this.inspectGrant(plan, grant) } catch (e) { blocked(reason(e)) }
      }
      if (run.status === 'claimed') {
        const claim: ExecutionClaim = { id: sourceKey(plan.source), scheduleId: plan.id, runId: id,
          requestId: run.requestId, source: plan.source, grantId: plan.grantId, claimedAt: run.startedAt, releasedAt: null }
        this.repo.claims.writeInTx(claim.id, claim)
      } else run.endedAt = stamp()
      this.repo.runs.writeInTx(id, run)
      this.save(plan)
    })
    if (run.status === 'claimed' && grant) this.execute(plan, run, grant)
    return run
  }

  private execute(plan: Schedule, run: ScheduleRun, grant: AutomationGrant) {
    const controller = new AbortController()
    const permit = { ...this.permit(run, grant), signal: controller.signal }
    this.arm(run, permit)
    const result = Promise.resolve().then(() => this.targets.execute(plan, grant, permit, controller.signal))
      .catch((e): AutomationOutcome => {
        if (plan.mode === 'read') return { state: 'blocked', message: reason(e) }
        const existing = this.targets.reconcile(plan, run)
        if (existing.state !== 'unknown') return existing
        return { state: e instanceof WorkbenchError ? 'blocked' : 'unknown', message: reason(e) }
      })
      .then(outcome => { this.settle(run.id, outcome) })
      .catch(() => { this.settle(run.id, { state: 'unknown', message: '执行结果待核对，禁止自动重试。' }) })
      .finally(() => this.pending.delete(run.id))
    this.pending.set(run.id, { controller, result })
  }

  private arm(run: ScheduleRun, permit: AutomationPermit) {
    if (this.deadlines.has(run.id)) return
    const timer = setTimeout(() => {
      this.deadlines.delete(run.id)
      void this.tick().catch(() => {})
    }, Math.max(10, Date.parse(permit.expiresAt) - Date.now())).unref()
    this.deadlines.set(run.id, timer)
  }

  private settle(id: string, outcome: AutomationOutcome) {
    const stored = this.repo.runs.findByIdForWrite(id)
    if (!stored || stored.endedAt) return
    const status = outcome.state
    if (stored.status === status && stored.reason === outcome.message && (!outcome.refId || stored.refId === outcome.refId)) return
    this.repo.transaction(() => {
      const plan = this.schedule(stored.scheduleId)
      const claim = this.claimOf(plan)
      if (!claim || claim.runId !== id) conflict('认领权已变更。')
      stored.refId = outcome.refId ?? stored.refId
      stored.status = status
      stored.reason = outcome.message.slice(0, 8192)
      stored.read = false
      if (status === 'unknown') {
        if (plan.status !== 'stopped') plan.status = 'paused'
        plan.reason = stored.reason
        this.save(plan)
      } else if (status !== 'running') {
        clearTimeout(this.deadlines.get(id))
        this.deadlines.delete(id)
        stored.endedAt = stamp()
        const grant = this.grantOf(plan)
        if (grant) {
          grant.usedMs += Math.max(0, Date.now() - Date.parse(stored.startedAt))
          grant.sameBlocks = status === 'blocked' ? (grant.lastBlock === stored.reason ? grant.sameBlocks + 1 : 1) : 0
          grant.lastBlock = status === 'blocked' ? stored.reason : ''
          if (grant.status !== 'active') stored.status = 'stopped'
          else if (grant.sameBlocks >= grant.budget.sameErrorThreshold || grant.roundKeys.length >= grant.budget.maxRounds ||
              grant.usedMs >= grant.budget.maxActiveDurationMs) {
            grant.status = 'exhausted'
            grant.reason = '授权累计预算已用完。'
            grant.endedAt = stamp()
            if (plan.status === 'active') { plan.status = 'paused'; plan.reason = grant.reason }
          }
          this.repo.grants.writeInTx(grant.id, grant)
        }
        if (plan.status === 'active' && (status === 'blocked' || plan.mode === 'candidateWrite' && plan.source.kind === 'delivery')) {
          plan.status = 'paused'
          plan.reason = stored.reason
        }
        claim.releasedAt = stored.endedAt
        this.repo.claims.writeInTx(claim.id, claim)
        this.save(plan)
      }
      this.repo.runs.writeInTx(id, stored)
    })
  }

  private async endGrant(plan: Schedule, status: AutomationGrant['status'], message: string, stop = false) {
    const grant = this.grantOf(plan)
    this.repo.transaction(() => {
      if (grant?.status === 'active') {
        grant.status = status
        grant.reason = message
        grant.endedAt = stamp()
        this.repo.grants.writeInTx(grant.id, grant)
      }
      if (stop) plan.status = 'stopped'
      else if (plan.status !== 'stopped' && plan.status !== 'completed') plan.status = 'paused'
      plan.reason = message
      this.save(plan)
    })
    const claim = this.claimOf(plan)
    if (claim?.scheduleId === plan.id) {
      const run = this.repo.runs.findById(claim.runId)
      if (run) await this.reconcile(run)
    }
  }

  private async reconcile(run: ScheduleRun) {
    if (run.endedAt) return
    const plan = this.schedule(run.scheduleId)
    const grant = this.grantOf(plan)
    const pending = this.pending.get(run.id)
    if (!grant || grant.status !== 'active' || plan.status === 'stopped') {
      pending?.controller.abort()
      try { await this.targets.revoke(plan, run) }
      catch { this.settle(run.id, { state: 'unknown', message: '已撤权，原执行尚未核实封闭。' }); return }
    } else this.arm(run, this.permit(run, grant))
    if (pending) return
    try { this.settle(run.id, this.targets.reconcile(plan, run)) }
    catch (error) { this.settle(run.id, { state: 'unknown', message: reason(error) }) }
  }

  private async sweep() {
    const now = Date.now()
    const waking = !this.lastCheck || now - this.lastCheck > 15_000
    this.lastCheck = now
    await this.deps.coordinatorMandates.reconcileRevocations()
    for (const claim of this.repo.claims.listAll()) {
      if (claim.releasedAt || this.closing) continue
      const run = this.repo.runs.findById(claim.runId)
      if (!run || run.endedAt) continue
      const plan = this.schedule(run.scheduleId)
      const grant = this.grantOf(plan)
      if (grant?.status === 'active') {
        try { this.inspectGrant(plan, grant, run) }
        catch (error) {
          await this.endGrant(plan, Date.parse(grant.expiresAt) <= Date.now() ? 'expired' : 'invalidated', reason(error))
          continue
        }
      }
      await this.reconcile(run)
    }
    for (const plan of this.repo.schedules.listAll()) {
      if (this.closing) return
      const grant = this.grantOf(plan)
      if (grant?.status === 'active' && Date.parse(grant.expiresAt) <= Date.now()) {
        await this.endGrant(plan, 'expired', '限时授权已到期。')
        continue
      }
      if (plan.source.kind === 'delivery') {
        if (plan.status === 'active') {
          // Only suspend future occurrences. Grant expiry and in-flight reconciliation stay intact.
          this.repo.transaction(() => {
            const current = this.schedule(plan.id, plan.version)
            current.status = 'paused'
            current.reason = '工程任务已退役，不再触发后续执行。'
            this.save(current)
          })
        }
        continue
      }
      if (this.deps.stalled() || plan.status !== 'active' || !plan.nextAt || Date.parse(plan.nextAt) > now) continue
      const late = now - Date.parse(plan.nextAt)
      this.claim(plan, now, false, waking || late > 15_000)
    }
    if (!this.closing && !this.deps.stalled()) this.deps.mandates.settleRetiredQueues()
  }

  private tick() {
    if (this.closing) return Promise.resolve()
    this.ticking ??= this.sweep().finally(() => { this.ticking = undefined })
    return this.ticking
  }

  async start() {
    await this.tick()
    this.timer ??= setInterval(() => {
      void this.tick().catch(error => console.warn('[schedule]', reason(error)))
    }, 5000).unref()
  }

  impact() {
    const tasks = this.repo.schedules.listAll().filter(s => s.status === 'active').map(s => ({
      kind: 'schedule' as const, id: s.id, jobId: s.id, title: '定时计划 · ' + s.title, status: 'active',
    }))
    const claims = this.repo.claims.listAll().filter(c => !c.releasedAt).map(c => ({
      kind: 'automation' as const, id: c.runId, jobId: c.runId, title: '自动化执行 · ' + this.schedule(c.scheduleId).title,
      status: this.repo.runs.findById(c.runId)?.status ?? 'unknown',
    }))
    return [...tasks, ...claims]
  }

  outcome(id: string) {
    const run = this.repo.runs.findById(id)
    return run?.endedAt ? run.status : 'pending'
  }

  async close() {
    this.closing = true
    clearInterval(this.timer)
    for (const timer of this.deadlines.values()) clearTimeout(timer)
    this.deadlines.clear()
    for (const pending of this.pending.values()) pending.controller.abort()
    await Promise.allSettled([this.ticking, ...[...this.pending.values()].map(pending => pending.result)])
  }
}
