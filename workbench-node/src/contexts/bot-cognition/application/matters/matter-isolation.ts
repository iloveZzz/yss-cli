import { sha256, WorkbenchError } from '../../../../protocol.js'
import { currentTask, isolationPlan, isolatedReview, returnedReview, reviewFailure, permitsStep, selectedIsolationSteps } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { ChannelMatter, MatterCommand, IsolationPreview } from '../../../../protocol/contracts/bot-matter.js'
import type { AutomationPermit } from '../../../../protocol/contracts/automation.js'
import { frozenCombination, measurements, verifyStored } from './matter-combination.js'
import { budgetStop, closed, inFlight, unprocessed } from './matter-state.js'
import { experienceItems } from '../../../../protocol/contracts/bot-matter-experience.js'
import { inspectLocalApplication } from '../../../execution-sandbox/index.js'
import { BOT_DELEGATION_TASK_KIND, type DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import { currentMatterSpec } from './matter-spec.js'
import { checkHome } from './matter-home.js'
import type { IsolationRuntime, MatterRuntimePorts } from './matter-runtime-ports.js'

function deny(message: string): never { throw new WorkbenchError('CONFLICT',message,409) }
const digest = (value: unknown) => sha256(JSON.stringify(value))
const period = 30 * 60_000
type Grant = NonNullable<ChannelMatter['isolation']>
type Selection = Pick<Grant, 'scopeIds' | 'independent'>

/** One local, bounded continuation per matter. No schedule or future version
 * inherits this permission. A foreground heartbeat never starts a job. */
export class MatterIsolation {
  private sessions = new Map<string, { grantId:string; permit:AutomationPermit; fingerprint:string; seen:number; controller:AbortController; timer:NodeJS.Timeout }>()
  private readonly resuming = new Set<string>()
  constructor(private runtime: IsolationRuntime, private ports: MatterRuntimePorts) {}

  private policy(m: ChannelMatter) {
    if (!isolationPlan(m) || !m.plan || !m.specSource || closed(m) || m.status === 'stopping' ||
        m.isolation?.revokedAt || m.proposedGoal || m.readOnly || m.sourceChange || m.writeHolds?.length ||
        m.takenOver || m.deferred || m.hostUnavailable || this.ports.isStalled())
      deny('事项已暂停、结束或范围有变化，请先核对。')
    const ctx = this.runtime.context(m.conversationId)
    const source = currentMatterSpec(ctx, m)
    if (!source || source.specId !== m.specSource.specId || source.version !== m.specSource.version ||
        source.projectId !== m.projectId || digest(source.acceptance) !== digest(m.specSource.acceptance))
      deny('本次确认版或验收范围已变化，请核对差异。')
    if (ctx.channelReadOnly || ctx.projectId !== m.projectId || !ctx.canHost?.(m.hostId) || ctx.matchingDeliveries?.(m.goal).length)
      deny('主持、工程权限或关联交付已变化，不能继续写入。')
    const reviewer = m.plan.steps.filter(s => s.independent)
    const writers = m.plan.steps.filter(s => s.write)
    if (reviewer.length !== 1 || reviewer[0].assistantId === m.hostId || reviewer[0].write ||
        writers.some(s => s.assistantId === reviewer[0].assistantId || !reviewer[0].needs.includes(s.key)))
      deny('需要独立验收成员，且主持不能向自己派发。请在频道补足或移交。')
    if (new Set(writers.map(w => w.projectId)).size !== writers.length)
      deny('同一仓有多份候选，请先核对同仓组合和贡献范围。')
    // A missing recipient may be skipped only for an unapproved writer.
    // The host, shared Home and existing recipients are still pinned.
    const unavailableWriters = new Set<string>()
    const members = [this.runtime.assertRecipient(m,m.hostId).digest]
    for (const step of m.plan.steps) {
      const id = step.assistantId
      try {
        if (id === m.hostId && step.write || m.unavailableMemberIds.includes(id) || step.projectChanged ||
            !step.projectId || ctx.projectsByMember?.[id] !== step.projectId || !checkHome(m,step.projectId,step.write))
          deny('请先核对成员分工、Home 和当前工程。')
        members.push(this.runtime.assertRecipient(m,id).digest)
      } catch (error) {
        if (!step.write || m.scopes.some(s => s.assistantId === id && s.status === 'approved' && !s.withdrawnAt)) throw error
        unavailableWriters.add(id)
        members.push('unavailable:' + id)
      }
    }
    const verification = writers.flatMap(s => {
      if (unavailableWriters.has(s.assistantId)) return []
      const checks = this.ports.verifiers.listMatterVerifiers(s.projectId).items.filter(v => v.enabled && !v.reportsAcceptance)
      return checks.map(v => ({ projectId:s.projectId, id:v.id, name:v.name, config:v.configDigest, independent:false }))
    })
    const target = reviewer[0]
    const tests = this.ports.verifiers.listMatterVerifiers(target.projectId,true,
      writers.some(s=>s.role==='frontend') || !!m.repairSource?.retained.length).items.filter(v => v.enabled && v.reportsAcceptance)
    const test = tests.length === 1 ? tests[0] : undefined
    if (test) verification.push({ projectId:target.projectId,id:test.id,name:test.name,config:test.configDigest,independent:true })
    const scopes = m.scopes.filter(s => !s.withdrawnAt && ['pending','approved'].includes(s.status))
    // The preview covers all options. An active grant pins the shared plan,
    // host and approved actors, without depending on a pending sibling's setup.
    const steps = m.plan.steps
    // Application grants reserve a slot for retained sources. Existing
    // non-application grants keep their original ordered inputs.
    function fingerprint(selection?: Selection, application = !!m.isolation?.application) {
      const selected = selection && new Set(scopes.filter(s => selection.scopeIds.includes(s.id)).map(s => s.assistantId))
      const actors = members.filter((_,i) => {
        if (!selection || !selected || !i) return true
        const step = steps[i-1]!
        return selected.has(step.assistantId) || (step.independent ? selection.independent : !step.write)
      })
      const described = m.scopes.filter(s => !s.withdrawnAt && s.status !== 'revoked' &&
        (!selected || selected.has(s.assistantId)))
      const checks = verification.filter(v => !selection || !selected || (v.independent ? selection.independent :
        writers.some(w => w.projectId === v.projectId && selected.has(w.assistantId))))
      return digest([m.id,m.conversationId,m.goal,m.plan,m.home,m.specSource,...(application || m.repairSource ? [m.repairSource] : []),actors,m.roleRevision,
        described.map(s => [s.id,s.assistantId,s.projectId,s.checkout,s.scope,s.sharedFiles,s.impact]),checks,
        m.checks.map(c => [c.id,c.expected,c.requiredSources]),m.signoff])
    }
    return { verification, target, test, scopes, fingerprint, unavailableWriters }
  }

  private async inspect(m: ChannelMatter, expiresAt: string) {
    const { scopes, verification, target, fingerprint, unavailableWriters, test } = this.policy(m)
    if (m.plan!.confirmation === 'required') deny('等待确认规则，尚未授权修改。')
    await this.runtime.verifyHome(m)
    const ids = new Set([m.projectId,...m.plan!.steps.map(s => s.projectId),...m.repairSource?.retained.map(r=>r.projectId) ?? []])
    const projects = await Promise.all([...ids].map(id => this.ports.admin.checkout(id)))
    // A pending project without a verifier or an eligible scope must not
    // prevent an unrelated candidate. Never ignore a lost existing grant.
    const unavailable: NonNullable<IsolationPreview['unavailable']> = []
    const context = this.runtime.context(m.conversationId)
    for (const s of scopes) {
      const valid = projects.some(p => p.projectId === s.projectId && p.identity === s.checkout) && context.canWrite?.(s)
      const configured = verification.some(v => !v.independent && v.projectId === s.projectId)
      if (valid && configured) continue
      const reason = unavailableWriters.has(s.assistantId) ? '成员不可用或无法接受该分工。' :
        valid ? '需要启用候选验证器。' : '检出或个人许可已改变，请重新核对。'
      if (s.status === 'approved') deny(reason)
      unavailable.push({ scopeId:s.id, reason })
    }
    const reviewerHead = projects.find(p => p.projectId === target.projectId)?.head
    if (!reviewerHead || this.policy(m).fingerprint() !== fingerprint()) deny('验收工程或实际分工已变化。')
    const repositories = projects.map(p => ({ projectId:p.projectId, identity:digest([p.repositoryKey,p.worktreeKey]) }))
    const reusable = m.plan!.steps.flatMap(step => {
      const task = currentTask(m,step)
      const receipt = m.receipts.find(r => r.batchId === task?.batchId)
      const project = projects.find(p => p.projectId === step.projectId)
      const selected = scopes.filter(s => s.projectId === step.projectId && s.assistantId === step.assistantId)
      const files = [...new Set(selected.map(s => s.scope))]
      if (!step.write || unavailableWriters.has(step.assistantId) || !task?.readOnly || task.status !== 'completed' || !task.endedAt || !project?.head ||
          task.changedFiles.length || task.upstreamSnapshotIds?.length || !files.length || files.some(f => f.endsWith('/')) ||
          receipt?.status !== 'processed' || receipt.decisions[task.id]?.attempt !== task.attempt ||
          receipt.decisions[task.id]?.decision !== 'accepted' ||
          selected.some(s => s.sharedFiles && !s.sharedFiles.includes(s.scope)) ||
          !this.runtime.mayShareFiles(target.assistantId,step.projectId,files) ||
          !this.runtime.mayShareFiles(step.assistantId,step.projectId,files)) return []
      return [{ projectId:step.projectId, head:project.head, branch:project.branch, files }]
    })
    const sources=[...new Set([...m.plan!.steps.filter(s=>s.write).map(s=>s.projectId),
      ...m.repairSource?.retained.map(r=>r.projectId)??[]])].map(id=>{
      const p=projects.find(p=>p.projectId===id)!
      if (!p.head) deny('请先核对本次应用的工程基线。')
      return {projectId:id,path:p.path,head:p.head}
    })
    const reviewer=projects.find(p=>p.projectId===target.projectId)!
    const {app,issue:applicationIssue}=inspectLocalApplication(sources,reviewer.path,m.specSource!.version,
      m.checks.map(c=>c.id),!!test?.localBrowser)
    const application=app && {name:app.name,digest:app.digest,...app.recipe ? {preset:true as const} : {}}
    if (m.checks.length>96 || scopes.filter(s=>!s.scope.endsWith('/')).length>100)
      deny('本次超过单次受测范围，需拆分条款或文件范围。')
    const seal = (selection?: Selection) => digest([fingerprint(selection,!!application),projects.map(p => p.identity),expiresAt,
      ...((!selection || selection.independent) && application ? [application.digest] : [])])
    const matches = (grant: Grant) => grant.executionDigest ? seal(grant) === grant.executionDigest : seal() === grant.digest
    const preview: IsolationPreview = {
      application, applicationIssue, reusable, ...(unavailable.length ? { unavailable } : {}),
      reconfirm: !!m.isolation && !matches(m.isolation),
      digest:seal(), reviewerId:target.assistantId,
      expiresAt, reviewerHead, verification:verification.filter(v=>!v.independent || !applicationIssue).map(({config,...v}) => v),
    }
    return { preview, repositories, scopes, seal, fingerprint, app, sources }
  }

  async preview(m: ChannelMatter) {
    const previous = m.isolation
    const expiresAt = previous && !previous.suspended && Date.parse(previous.expiresAt) > Date.now()
      ? previous.expiresAt : new Date(Date.now() + period).toISOString()
    return (await this.inspect(m,expiresAt)).preview
  }

  async approval(m: ChannelMatter, cmd: Extract<MatterCommand,{ action:'approveScope' }>, principal: string): Promise<Grant> {
    const choice = cmd.isolation
    if (!choice || Date.parse(choice.expiresAt) <= Date.now() || Date.parse(choice.expiresAt) > Date.now() + period)
      deny('本次有效期已变化，请重新核对。')
    const { preview, repositories, scopes, seal } = await this.inspect(m,choice.expiresAt)
    if (preview.digest !== choice.digest || m.version !== cmd.version || inFlight(m) || unprocessed(m).length ||
        this.runtime.service.require(m.id).version !== cmd.version) deny('执行人、工程或回执已变化，请重新核对本次范围。')
    const renewing = m.isolation && (preview.reconfirm || m.isolation.suspended || Date.parse(m.isolation.expiresAt) <= Date.now())
    if (renewing && scopes.some(s => s.status === 'approved' && !choice.reconfirmScopeIds?.includes(s.id)))
      deny('原许可已失效，需逐项重新确认现有文件范围。')
    const approved = scopes.filter(s => s.status === 'approved' || cmd.scopeIds.includes(s.id))
    const unavailable = preview.unavailable?.find(row => approved.some(s => s.id === row.scopeId))
    if (unavailable) deny(unavailable.reason)
    if (choice.applicationDigest !== (choice.independent ? preview.application?.digest : undefined))
      deny('请核对本次本机应用运行、浏览器和受测版权限。')
    const verifier = preview.verification.find(v => v.independent)
    if (choice.independent && !verifier) deny(preview.applicationIssue ?? '请为独立验收工程指定一个启用的逐条验收验证器。')
    const reuse = choice.reuseProjectIds ?? []
    if (reuse.some(id => !preview.reusable.some(r => r.projectId === id) ||
        scopes.some(s => s.projectId === id && !approved.includes(s))) ||
        m.isolation?.reuseProjectIds?.some(id => !reuse.includes(id)))
      deny('未核实原分支或存在未授权的文件。复用分工不能自动改为写入。')
    const scopeIds = approved.map(s => s.id)
    const available = selectedIsolationSteps(m,scopeIds,choice.independent)
    if (!choice.independent && !cmd.scopeIds.length && !(choice.runSelected &&
        available.some(key => renewing || !m.isolation?.stepKeys?.includes(key))))
      deny('请至少选择一项必要许可。')
    const full = m.plan!.steps.every(s => available.includes(s.key))
    // Existing clients used partial approval as "save only". Never start those
    // selections unless the operator explicitly asked for this subset to run.
    const stepKeys = full || choice.runSelected || choice.background ? available : []
    if (choice.background && !m.plan!.steps.some(s => s.write && stepKeys.includes(s.key)))
      deny('所选范围尚无可独立推进的步骤。')
    if (choice.background && !full && !choice.runSelected)
      deny('请明确选择仅运行本次已确认的部分。')
    if (m.isolation && !m.isolation.suspended && Date.parse(m.isolation.expiresAt) > Date.now() &&
        (!renewing && m.isolation.independent && !choice.independent || choice.expiresAt !== m.isolation.expiresAt))
      deny('本次许可范围已变化，不能复用旧许可。')
    const executionDigest = seal({ scopeIds, independent:choice.independent })
    return { ...choice,application:choice.independent ? preview.application : undefined,id:cmd.requestId, approvedBy:principal, scopeIds, stepKeys, executionDigest, repositories,
      reviewerId:preview.reviewerId, reviewerHead:preview.reviewerHead, verifierId:verifier?.id }
  }

  heartbeat(m: ChannelMatter, grantId: string) {
    const session = this.sessions.get(m.id)
    if (!session || session.grantId !== grantId || m.isolation?.id !== grantId || m.isolation.background ||
        m.isolation.suspended || closed(m) || m.status === 'stopping' || Date.now() - session.seen > 15_000)
      deny('前台办理已暂停，请核对原执行。')
    session.seen = Date.now()
  }

  private guard(id: string, grant: Grant) {
    const session = this.sessions.get(id)
    const m = this.runtime.service.require(id)
    if (!session || session.grantId !== grant.id || session.controller.signal.aborted ||
        m.isolation?.id !== grant.id || m.isolation.suspended || m.isolation.revokedAt ||
        Date.parse(grant.expiresAt) <= Date.now()) deny('本次许可已到期或撤回，已停止自动推进。')
    if (!grant.background && Date.now() - session.seen > 15_000) deny('前台连接中断，已停止自动推进。')
    const elapsed = m.isolation.verifying ? Date.now() - Date.parse(m.isolation.verifying.startedAt) : 0
    if (m.budget.usedActiveMs + elapsed >= m.budget.maxActiveMs) deny('累计活跃时间已用完。')
    const policy = this.policy(m)
    if (policy.fingerprint(grant.executionDigest ? grant : undefined) !== session.fingerprint)
      deny('工程、成员或验证范围已变化，已停止本次执行。')
    const approved = policy.scopes.filter(s => s.status === 'approved')
    if (approved.some(s => !this.runtime.context(m.conversationId).canWrite?.(s)))
      deny('成员当前权限已失效，已停止自动推进。')
    if (approved.length !== grant.scopeIds.length || approved.some(s => !grant.scopeIds.includes(s.id)))
      deny('本次个人许可已变化。')
    return policy
  }

  active(m: ChannelMatter) {
    if (!m.isolation) return false
    try { this.guard(m.id,m.isolation); return true } catch { return false }
  }

  close() {
    for (const session of this.sessions.values()) {
      clearInterval(session.timer)
      session.controller.abort()
    }
    this.sessions.clear()
  }

  async cancel(id:string) {
    const session = this.sessions.get(id)
    if (!session) return
    clearInterval(session.timer)
    session.controller.abort()
    this.sessions.delete(id)
    await this.runtime.automation.revoke(id,session.grantId)
  }

  ready(m: ChannelMatter) {
    const grant = m.isolation
    if (!grant || grant.revokedAt || grant.suspended || Date.parse(grant.expiresAt) <= Date.now() ||
        m.takenOver || m.writeHolds?.length || budgetStop(m) || m.budget.blockReason) return false
    const allowed = selectedIsolationSteps(m,grant.scopeIds,grant.independent)
    return !!m.plan?.steps.some(s => s.write && allowed.includes(s.key) && permitsStep(m,s))
  }

  async resume(m: ChannelMatter) {
    const grant = m.isolation
    if (!grant || !this.ready(m) || this.recovering.has(m.id)) return
    const review = m.plan?.steps.some(s => s.independent && returnedReview(m,s))
    if (!review) await this.ports.delegation().resumeMatter(m.id)
    const current = this.runtime.service.require(m.id)
    if (current.isolation?.id !== grant.id || !this.ready(current) || inFlight(current) ||
        unprocessed(current).length || this.resuming.has(grant.id)) return
    const session = this.sessions.get(m.id)
    this.resuming.add(grant.id)
    const work = review && session?.grantId === grant.id ? this.resumeReview(current,session.permit) : this.start(current)
    void work.catch(error => {
      this.runtime.service.suspendIsolation(m.id,grant.id,
        error instanceof WorkbenchError ? error.message : '请核对本机验证条件与执行授权。')
    }).finally(() => this.resuming.delete(grant.id))
  }

  private async resumeReview(m: ChannelMatter, permit: AutomationPermit) {
    permit.assertActive()
    if (permit.signal?.aborted || !m.plan?.steps.some(s => s.independent && returnedReview(m,s)))
      deny('原许可或独立核对已变化，未重复派发。')
    const result = await this.runtime.automation.evaluate(m.id,permit)
    if (result.state === 'blocked' || result.state === 'unknown') deny(result.message)
  }

  private readonly recovering = new Set<string>()

  // Startup reconciles tasks and the delegation outbox synchronously first.
  // Never revive an interactive grant, replay an uncertain process, or use
  // a native subcheck in place of an authorized application run.
  recover(id: string, grantId: string) {
    if (this.recovering.has(id)) return
    this.recovering.add(id)
    setImmediate(() => {
      void this.reconcileSaved(id,grantId).catch(error => {
        this.runtime.service.suspendIsolation(id,grantId,error instanceof WorkbenchError ? error.message :
          '重启后无法核对原执行、授权或实测原件，未重放。')
      }).finally(() => this.recovering.delete(id))
    })
  }

  private async reconcileSaved(id:string, grantId:string) {
    const initial = this.runtime.service.require(id)
    if (initial.isolation?.id !== grantId || closed(initial) || this.sessions.has(id)) return
    const active = initial.isolation.verifying
    let finishedAt: string | null = null
    try {
      this.runtime.service.reconcile(this.runtime.context(initial.conversationId))
      const authorized = async () => {
        const m = this.runtime.service.require(id)
        const grant = m.isolation
        if (!grant?.background || grant.id !== grantId || !grant.executionDigest || !this.ready(m) ||
            m.rounds.some(r => !r.endedAt || r.pendingPaths?.length) ||
            m.tasks.some(t => t.status !== 'completed' || !t.endedAt) ||
            this.ports.invalidated(m.conversationId) || this.sessions.has(id))
          deny('当前执行、范围或后台许可不支持重启接续，未重放。')
        const { preview } = await this.inspect(m,grant.expiresAt)
        const current = this.runtime.service.require(id)
        const required = [...new Set(preview.verification.filter(v => !v.independent &&
          m.plan!.steps.some(s => s.write && s.projectId === v.projectId && permitsStep(m,s))).map(v => v.id))]
        const info = this.runtime.automation.inspect(id,required)
        if (!info.eligible || current.version !== m.version || !this.ready(current) || preview.reconfirm ||
            grant.reviewerHead !== preview.reviewerHead || grant.reviewerId !== preview.reviewerId ||
            m.rounds.some(r => r.automation?.grantId === grant.id && (r.automation.scopeDigest !== info.scopeDigest ||
              r.automation.expiresAt !== grant.expiresAt || r.automation.requestId !== 'isolation_' + grant.id)))
          deny(info.reason ?? '原工程、成员、额度或执行范围已变化，未恢复原许可。')
        return current
      }
      let m = await authorized()
      for (const receipt of unprocessed(m)) {
        if (!receipt.jobId || !await this.ports.delegation().reconcileProcessed(id,receipt.batchId,receipt.jobId))
          deny('原回执是否处理完毕仍待核对，未重复唤起。')
        m = await authorized()
      }
      if (!active) {
        if (!m.checkingSources && !inFlight(m) && !unprocessed(m).length) await this.start(m)
        return
      }
      const grant = m.isolation!
      const { test,target } = this.policy(m)
      const frozen = frozenCombination(this.runtime,this.ports,m)
      if (!test || test.id !== grant.verifierId || test.configDigest !== active.configDigest ||
          grant.verifying?.startedAt !== active.startedAt || grant.verifying.awaitingExit ||
          active.key !== 'joint/' + frozen.upstream.digest ||
          active.trialDigest !== digest(['home',m.conversationId,m.home?.id ?? m.projectId,target.projectId]))
        deny('受测版本、验证器或执行标识已变化，未重放。')
      const credentialId = this.ports.verifiers.findCombinationCredential(frozen.upstream.digest,test.configDigest,
        target.projectId,active.startedAt,grant.application?.digest)
      if (!credentialId || active.credentialId && active.credentialId !== credentialId)
        deny('原实测凭据缺失或无法唯一定位，请核对原执行，未重放。')
      const { credential } = this.ports.verifiers.getCredential(credentialId)
      if (credential.id !== credentialId || credential.application?.digest !== grant.application?.digest ||
          !(Date.parse(credential.startedAt) >= Date.parse(active.startedAt)) ||
          !(Date.parse(credential.finishedAt) >= Date.parse(credential.startedAt)) ||
          !(Date.parse(credential.finishedAt) <= Date.now()) || Date.parse(credential.finishedAt) > Date.parse(grant.expiresAt))
        deny('验证凭据与原执行时间或应用不一致，未补登。')
      finishedAt = credential.finishedAt
      const evidence = measurements(m,frozen,credential,test.configDigest)
      const applied = m.evidence.filter(e => e.combination?.credentialId === credentialId)
      if (!applied.length) this.runtime.service.recordCombination(id,m.version,evidence)
      else if (applied.length !== evidence.length || evidence.some(e => !applied.some(p =>
        p.checkId === e.checkId && p.jobId === e.jobId && p.passed === e.passed && p.steps === e.steps &&
        p.actual === e.actual && !p.stale && m.checks.some(c => c.evidenceId === p.id))))
        deny('原实测与已登记的回执不一致，未重复入账。')
      if (evidence.length !== m.checks.length || evidence.some(e => !e.passed))
        deny('已补核原凭据，实测未通过或仍缺依据，保留首败与待核对项。')
    } catch (error) {
      this.runtime.service.suspendIsolation(id,grantId,error instanceof WorkbenchError ? error.message : '重启后核对原件失败，未重放。')
    } finally {
      if (active) this.runtime.service.finishVerification(id,grantId,active.key,finishedAt)
    }
  }

  async start(m: ChannelMatter) {
    const grant = m.isolation
    if (!grant || !this.ready(m)) return
    if (this.sessions.has(m.id)) await this.cancel(m.id)
    const controller = new AbortController()
    const { preview, fingerprint } = await this.inspect(m,grant.expiresAt)
    if (this.runtime.service.require(m.id).version !== m.version || this.sessions.has(m.id))
      deny('原执行发生变化，请核对是否已受理。')
    if (preview.reconfirm) deny('许可或工程发生了变化，未启动隔离执行。')
    const projects = new Set(m.plan!.steps.filter(s => s.write && (!grant.stepKeys || grant.stepKeys.includes(s.key)))
      .map(s => s.projectId))
    const required = [...new Set(preview.verification.filter(v => !v.independent && projects.has(v.projectId)).map(v => v.id))]
    const info = this.runtime.automation.inspect(m.id,required)
    if (!info.eligible) deny(info.reason ?? '原许可不可用。')
    const key = 'isolation_' + grant.id
    const expected = fingerprint(grant.executionDigest ? grant : undefined)
    const guard = () => {
      this.guard(m.id,grant)
      const live = this.runtime.automation.inspect(m.id,required,true)
      if (!live.eligible || info.scopeDigest !== live.scopeDigest) deny(live.reason ?? '执行范围或验证条件已变化。')
    }
    const permit: AutomationPermit = {
      runId:key, grantId:grant.id, requestId:key, expiresAt:grant.expiresAt, scopeDigest:info.scopeDigest,
      signal:controller.signal, actions:['read','candidateWrite','verify'], requiredVerifierIds:required,
      verifierTimeoutMs:period, assertActive:guard, consumeRound:guard,
    }
    const timer = setInterval(() => {
      try {
        const live = this.runtime.service.require(m.id)
        if (closed(live) || live.status === 'stopping' || live.status === 'signoff' || live.takenOver || live.writeHolds?.length) {
          void this.cancel(m.id).catch(() => {})
          return
        }
        guard()
      } catch (e) {
        // Even if a project becomes unavailable, mark lost grants before a
        // later re-approval can make old inputs appear usable again.
        try { this.runtime.service.reconcile(this.runtime.context(m.conversationId)) } catch { /* Inaccessible context. */ }
        try {
          this.runtime.service.suspendIsolation(m.id,grant.id,e instanceof WorkbenchError ? e.message : '许可无法核对，已暂停。')
        } finally { void this.cancel(m.id).catch(() => {}) }
      }
    },1500).unref()
    this.sessions.set(m.id,{ grantId:grant.id,permit,fingerprint:expected,seen:Date.now(),controller,timer })
    try {
      for (const projectId of grant.reuseProjectIds ?? []) {
        if (!m.plan?.steps.some(s => s.write && s.projectId === projectId && permitsStep(m,s))) continue
        guard()
        await this.reuse(this.runtime.service.require(m.id),projectId,controller.signal,guard)
      }
      const outcome = await this.runtime.automation.evaluate(m.id,permit)
      if (outcome.state === 'blocked' || outcome.state === 'unknown') deny(outcome.message)
    } catch (error) {
      await this.cancel(m.id).catch(() => {})
      throw error
    }
  }

  // Reuse is a read-only outcome of a real, accepted location task. A
  // branch label, a Bot assertion or a successful build alone cannot open QA.
  private async reuse(m: ChannelMatter, projectId: string, signal: AbortSignal, guard: () => void) {
    const grant = m.isolation!
    const step = m.plan!.steps.find(s => s.write && s.projectId === projectId)
    const task = step && currentTask(m,step)
    const { preview } = await this.inspect(m,grant.expiresAt)
    const source = preview.reusable.find(row => row.projectId === projectId)
    if (!source || !task?.readOnly || preview.reconfirm)
      deny('原分支、授权文件或定位回执已变化。')
    const trees = this.ports.delegation().trees
    if (task.candidate === 'reused' && !task.validation?.snapshot?.stale &&
        task.validation?.snapshot?.baseline === source.head) {
      trees.frozenBaseline(task)
      return
    }
    const key = 'baseline/' + task.id
    const active = this.runtime.service.beginVerification(m.id,grant.id,key,
      digest(['home',m.conversationId,m.home?.id ?? m.projectId,projectId]))
    try {
      const recheck = async () => {
        guard()
        if (signal.aborted || this.runtime.service.require(m.id).version !== active.version ||
            (await this.inspect(active,grant.expiresAt)).preview.reconfirm)
          deny('原分支或授权变化，已停止复用核对。')
        return (await this.ports.admin.checkout(projectId)).path
      }
      const checkout = await this.ports.admin.checkout(projectId)
      const seal = trees.archiveBaseline(checkout,source.files)
      const checks: NonNullable<typeof task.validation>['checks'] = []
      for (const verifier of this.policy(m).verification.filter(v => v.projectId === projectId && !v.independent)) {
        const result = await trees.verifyHome({
          action:'run',projectId,conversationId:m.conversationId,homeId:m.home?.id ?? m.projectId,
          verifierId:verifier.id,configDigest:verifier.config,checkout:checkout.identity,
        },recheck,{ signal })
        if (!('id' in result) || !result.id || result.head !== source.head || result.status !== 'passed')
          deny('原分支未通过受控验证。本次只允许复用，未自动改写。')
        const { credential } = this.ports.verifiers.getCredential(result.id)
        if (credential.status !== 'passed' || credential.sideEffect.detected ||
            credential.projectId !== projectId || credential.verifierConfigDigest !== verifier.config)
          deny('分支验证依据不匹配。')
        checks.push({ id:'verifier:' + verifier.id, status:'passed', source:verifier.name, evidence:credential.id,
          at:credential.finishedAt, config:verifier.config })
      }
      await recheck()
      if (!checks.length || trees.archiveBaseline(checkout,source.files) !== seal) deny('原分支已变化，未采纳本次原件。')
      guard()
      const verificationDigest = digest(checks.map(c => [c.id,c.config,c.evidence,c.status,c.at]))
      const id = digest([m.id,projectId,task.id,task.attempt,source.head,seal,verificationDigest])
      this.runtime.service.recordBaseline(m.id,active.version,{ digest:id,verified:true,checks,snapshot:{
        id, sourceKind:'baseline',sourceTaskId:task.id,sourceAttempt:task.attempt,projectId,baseline:source.head,
        candidateRevision:source.head,contentDigest:seal,allowedFiles:source.files,verificationDigest,upstreamSnapshotIds:[],
      } })
    } finally {
      this.runtime.service.finishVerification(m.id,grant.id,key)
    }
  }

  async verify(m: ChannelMatter, signal: AbortSignal, guard: () => void) {
    const grant = m.isolation
    if (!grant || !isolatedReview(m) || m.budget.blockReason || m.checkingSources || m.ruleQuestion) return
    const frozen = frozenCombination(this.runtime,this.ports,m)
    const previous = m.evidence.filter(e => !e.stale && e.combination?.digest === frozen.upstream.digest &&
      e.jobId === frozen.task.jobId && m.checks.some(c => c.evidenceId === e.id && c.status !== 'returned'))
    if (previous.length === m.checks.length || previous.some(e => !e.passed)) return
    const { test,target } = this.policy(m)
    if (!test || grant.verifierId !== test.id) deny('独立验收验证器已变化，请重新核对。')
    const key = 'joint/' + frozen.upstream.digest
    const active = this.runtime.service.beginVerification(m.id,grant.id,key,
      digest(['home',m.conversationId,m.home?.id ?? m.projectId,target.projectId]),test.configDigest)
    try {
      const recheck = async () => {
        guard()
        const live = this.runtime.service.require(m.id)
        if (live.version !== active.version || (await this.inspect(live,grant.expiresAt)).preview.reconfirm)
          deny('独立验证前版本、授权或实际组合已有变化。')
        return (await this.ports.admin.checkout(target.projectId)).path
      }
      const checkout = await this.ports.admin.checkout(target.projectId)
      const result = test.localBrowser ? undefined : await this.ports.delegation().trees.verifyHome({
        action:'run',projectId:target.projectId,conversationId:m.conversationId,homeId:m.home?.id ?? m.projectId,
        verifierId:test.id,configDigest:test.configDigest,checkout:checkout.identity,
      },recheck,{ upstream:frozen.upstream,signal })
      if (result && (!('id' in result) || !result.id || result.head !== grant.reviewerHead || signal.aborted))
        deny('未取得本次验证凭据，请核对原执行。')
      await recheck()
      const native=result && 'id' in result && result.id ? this.ports.verifiers.getCredential(result.id).credential : undefined
      let credential=native
      if (grant.application) {
        const {app,sources}=await this.inspect(active,grant.expiresAt)
        if (!app || app.digest!==grant.application.digest || app.digest!==grant.applicationDigest)
          deny('应用入口、验收步骤或已授权版本不一致。')
        const review=this.ports.directory.find(BOT_DELEGATION_TASK_KIND,frozen.task.id) as DelegationTaskRecord|null
        if (!review || review.matterId!==m.id || review.attemptCount!==frozen.task.attempt ||
            review.calleeAssistantId!==frozen.reviewer.assistantId || review.status!=='completed')
          deny('无法核实本次独立验收成员与核对记录。')
        const steps=(review.structuredResult as {tests?:unknown}|null)?.tests
        const proof=await this.ports.verifiers.runApplication({projectId:target.projectId,plan:app,projects:sources,
          upstream:frozen.upstream,verifier:test,native,steps,reviewer:frozen.task.id,items:m.checks.map(c=>c.id),signal,recheck})
        await recheck()
        credential=this.ports.verifiers.getCredential(proof.id).credential
      }
      if (!credential) deny('没有取得独立实测依据。')
      guard()
      const live = this.runtime.service.require(m.id)
      const evidence = measurements(live,frozenCombination(this.runtime,this.ports,live),credential,test.configDigest)
      const observed = this.runtime.service.recordCombination(m.id,active.version,evidence)
      if (evidence.some(e => !e.passed) && !observed.plan?.steps.some(s => reviewFailure(observed,s)))
        deny('组合实测未通过。缺陷归属不唯一、重复失败或修复范围不足，已停止自动退修。')
      if (!evidence.some(e => !e.passed) && evidence.length !== m.checks.length)
        deny('组合实测缺少部分验收依据，补齐验证条件后才能继续。')
    } finally {
      this.runtime.service.finishVerification(m.id,grant.id,key)
    }
  }

  async inspectProof(m: ChannelMatter) {
    if (!m.isolation || !m.specSource || !m.isolation.repositories.length) deny('缺少本次隔离交付许可。')
    if (m.status !== 'completed') {
      if (budgetStop(m) && m.budget.usedActiveMs >= m.budget.maxActiveMs) deny('累计活跃时间已用完，请先核对。')
      if ((await this.inspect(m,m.isolation.expiresAt)).preview.reconfirm)
        deny('受测组合、原工程或许可已经变化。')
    } else {
      this.runtime.context(m.conversationId)
      for (const repo of m.isolation.repositories) {
        const current = await this.ports.admin.checkout(repo.projectId)
        if (digest([current.repositoryKey,current.worktreeKey]) !== repo.identity) deny('交付时的原工程已不可用。')
      }
    }
    const live = this.runtime.service.require(m.id)
    if (m.version !== live.version) deny('原事项已变化，请重新核对。')
    return verifyStored(this.runtime,this.ports,live)
  }

  async launch(m:ChannelMatter,signal:AbortSignal) {
    if (!m.isolation?.application || m.isolation.revokedAt || m.status!=='completed' &&
        (m.isolation.suspended || m.isolation.verifying || Date.parse(m.isolation.expiresAt)<=Date.now() ||
        !experienceItems(m).some(r=>r.who==='self' && r.proof && !r.observation)))
      deny('此交付没有可用的受测版运行授权。')
    const proof=await this.inspectProof(m)
    if (!proof.verified || !proof.combination?.credentialId) deny('受测原件不可核对。')
    const app=await this.ports.verifiers.launchApplication(proof.combination.credentialId,signal)
    try {
      signal.throwIfAborted()
      if (this.runtime.service.require(m.id).version!==m.version) deny('启动期间原事项已变化。')
      return {url:app.url,closed:app.closed,stop:app.stop}
    } catch(error) { await app.stop();throw error }
  }

  async artifacts(m: ChannelMatter) {
    if (!m.isolation || m.status !== 'completed') deny('本次尚未完成隔离交付。')
    const { verified,...files } = await this.inspectProof(m)
    if (!verified) deny('无法核实要求的全部受测原件，未提供部分或替代版本。')
    return { matterId:m.id, spec:m.specSource, ...files }
  }
}
