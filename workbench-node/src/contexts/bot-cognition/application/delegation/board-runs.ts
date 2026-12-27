import { WorkbenchError, sha256 } from '../../../../protocol.js'
import type { BoardGrant, CandidateSummary } from '../../../../protocol/acceptance-board.js'
import type { DelegationTaskRecord as Task } from '../../../../protocol/contracts/bot-delegation.js'
import type { DelegationSharedState, DelegationLedger } from './delegation-types.js'
import type { DelegationWorktrees } from './delegation-worktrees.js'
import { digest, TREE, WRITE } from './worktree-records.js'
import { BoardDelivery, deliveryScope, type DeliveryRequest, type PreviousWrite } from './board-delivery.js'

type Grant = BoardGrant & {
  key: string; project: string; used: number
  current: () => Promise<boolean>
  delivery?: boolean
  repairRound?: number
  previous?: PreviousWrite
}
function stop(reason: string): never {
  throw new WorkbenchError('CONFLICT', reason + '，请回原任务核实。', 409)
}

// Live permission never survives a restart. Only attempts, checks and writeback receipts do.
export class BoardRuns {
  private readonly grants = new Map<string, Grant>()
  private readonly delivery: BoardDelivery
  constructor(private state: DelegationSharedState, private ledger: DelegationLedger, private trees: DelegationWorktrees) {
    this.delivery = new BoardDelivery(state,ledger,trees)
  }

  candidateFiles(request:DeliveryRequest) { return this.delivery.candidateFiles(request) }
  previousFiles(request:DeliveryRequest, prior:PreviousWrite) { return this.delivery.previousFiles(request,prior) }
  checkWritten(request:DeliveryRequest & {id:string}) { return this.delivery.checkWritten(request) }
  writeVerified(request:DeliveryRequest) { return this.delivery.writeVerified(request) }

  // Round zero owns the initial candidate and its three verifier retries. Once
  // written, the joint runner alone advances rounds 1..3, once per repository.
  // The ledger survives restarting the app or creating a new channel request.
  checkDeliveryRound(key:string, round:number) {
    return this.checkRound(this.ledger.allTasks().filter(t=>t.boardRun?.key===key),round)
  }

  private checkRound(related:Task[], round:number) {
    if (!Number.isSafeInteger(round) || round<0 || round>3) stop('写回后返修轮次超限')
    let attempts=0
    for (const task of related) {
      const prior=(task.boardRun as {repairRound?:number}).repairRound ?? 0
      if (!Number.isSafeInteger(prior) || prior<0 || prior>round || round>0 && prior===round ||
          !round && task.worktreeResult==='written')
        stop('此写后轮次已经派发或原轮次已更新')
      if (!prior) attempts+=task.attemptCount
    }
    if (!round && attempts>=4) stop('首次候选的三轮返修已用尽')
    return attempts
  }

  bind(job: string, grant: Grant) {
    if (!this.grants.has(job)) this.grants.set(job, grant)
    for (const id of this.grants.keys()) if (this.state.jobLedger.findJob(id)?.status !== 'running' && id !== job) this.grants.delete(id)
  }

  private grant(job: string) {
    const row = this.state.jobLedger.findJob(job)
    const grant = this.grants.get(job)
    if (!grant) {
      const prompt = (row?.bot as {prompt?: string} | undefined)?.prompt
      if (prompt?.trim().startsWith('【隔离研发 ')) stop('隔离任务授权已失效')
      return
    }
    if (this.state.closed || row?.status !== 'running') stop('原端已退出或中断')
    const spec = this.state.ports?.verifiers?.listProjectVerifiers(grant.project).items.find(v => v.id === grant.verifier)
    if (!spec?.enabled || spec.configDigest !== grant.config) stop('核验配置已变化')
    if (spec.command.some(arg => grant.files.includes(arg.replace(/^\.\//, '')))) stop('检查脚本不允许作为本次修改目标')
    return grant
  }

  // Called inside the existing acceptance transaction. A second tool call cannot
  // create a new writable branch or impersonate a verifier-driven continuation.
  accept(task: Task, automatic: boolean) {
    const grant = this.grant(task.parentJobId)
    if (!grant) {
      if (this.ledger.getTask(task.id)?.boardRun || (task.worktreeId && task.effectivePermission !== 'readOnly' &&
          this.ledger.getTask(task.worktreeId)?.boardRun)) stop('原隔离候选不能借其他消息续写')
      return
    }
    const prior = this.ledger.getTask(task.id)
    if (!task.worktreeId || task.worktreeId !== task.id || task.homeDelegation || task.parentDelegationId ||
        task.targetProjectId !== grant.project || task.calleeAssistantId !== grant.member ||
        task.effectivePermission !== 'requestEdit' || task.executionMode !== 'sync_wait' ||
        !this.ledger.verifyChannelTask(task)?.approvedCandidate || task.worktreeDependencies?.length ||
        task.worktreeChecks?.some(c => c !== 'verifier:' + grant.verifier)) stop('请只同步委派给已授权的隔离执行者')
    const related = this.ledger.allTasks().filter(t => t.boardRun?.key === grant.key)
    const repairRound=grant.repairRound ?? 0
    if (prior ? !automatic || prior.parentJobId !== task.parentJobId ||
        prior.boardRun?.checks.at(-1)?.status !== 'failed' || prior.boardRun.checks.length !== prior.attemptCount :
        automatic || related.some(t => t.parentJobId === task.parentJobId)) stop('当前轮次不可重复派发')
    if (grant.delivery) {
      const attempts=this.checkRound(related,repairRound)
      if (repairRound) {
        if (automatic || prior) stop('写后返修每轮只允许一次研发')
        if (grant.previous) this.delivery.resume(task,grant,grant.previous)
      } else {
        if (grant.previous || grant.used + (prior?.attemptCount ?? 0)>3) stop('初次候选不能复用写后返修额度')
        if (!prior) grant.used=Math.max(grant.used,attempts)
      }
    } else {
      const used=Math.max(grant.used,related.reduce((n,t)=>n+t.attemptCount-1,0))
      if (used>=3) stop('返修次数已用尽')
    }
    task.worktreeChecks = ['verifier:' + grant.verifier]
    task.boardRun = prior?.boardRun ?? { key: grant.key, verifier: grant.verifier, config: grant.config, checks: [],
      ...(grant.delivery ? {delivery:deliveryScope(task.parentJobId,grant),repairRound} : {}) }
  }

  async assertWrite(job: string, delegation: string | undefined, isolated: boolean, path?: string) {
    const task = delegation ? this.ledger.requireTask(delegation) : undefined
    const grant = this.grant(task?.parentJobId ?? job)
    if (!grant && !task?.boardRun) return
    if (!grant || !task?.boardRun || !isolated || !path || !grant.files.includes(path) ||
        task.attempts.at(-1)?.jobId !== job || task.status !== 'running' ||
        !this.ledger.verifyChannelTask(task)?.approvedCandidate || !await grant.current()) stop('文件或执行超出了隔离授权')
    this.grant(task.parentJobId)
  }

  async run(first: Task, resume: (task: Task, prompt: string, id: string) => Promise<Task>, signal?: AbortSignal) {
    let task = first
    while (task.boardRun && task.status === 'completed') {
      const grant = this.grant(task.parentJobId)
      if (!grant || !await grant.current() || !this.ledger.verifyChannelTask(task)?.approvedCandidate) stop('原授权已变化')
      const ids = [task.id]
      const plan = await this.trees.preview(ids, true, signal, false, undefined, [grant.verifier])
      if (plan.changes.some(c => !grant.files.includes(c.path))) stop('候选含有范围外文件')
      const result = await this.trees.verify(ids, plan.digest, [], signal, [grant.verifier])
      const check = result.results.find(c => c.id === 'verifier:' + grant.verifier && c.kind === 'automatic')
      signal?.throwIfAborted()
      const content = digest(plan.changes)
      let repeatEvidence: string | undefined
      if (check?.status === 'failed' && check.evidence && !grant.repairRound && grant.used + task.attemptCount <= 3 &&
          !task.boardRun.checks.some(c => c.content === content) && await grant.current()) {
        this.grant(task.parentJobId)
        const next = await this.trees.preview(ids, true, signal, false, undefined, [grant.verifier])
        if (next.digest !== plan.digest) stop('复验期间基线或候选已变化')
        const second = await this.trees.verify(ids, plan.digest, [], signal, [grant.verifier])
        const failure = second.results.find(c => c.id === check.id && c.kind === 'automatic' && c.status === 'failed')
        if (failure?.evidence !== check.evidence) repeatEvidence = failure?.evidence
      }
      if (!await grant.current()) stop('原任务已变化')
      signal?.throwIfAborted()
      const live = this.ledger.requireTask(task.id)
      if (!live.boardRun || live.status !== 'completed' || live.attemptCount !== task.attemptCount ||
          live.boardRun.checks.length !== task.attemptCount - 1 || !check || !check.evidence ||
          !this.grant(task.parentJobId) || !this.ledger.verifyChannelTask(live)?.approvedCandidate) stop('缺少当前候选的有效检查凭证')
      const status = check.status === 'passed' || check.status === 'failed' ? check.status : 'unavailable'
      const repeated = live.boardRun.checks.some(c => c.content === content || c.digest === plan.digest)
      live.boardRun.checks.push({ content, repeatEvidence, digest: plan.digest, head: plan.head, status, evidence: check.evidence, at: check.at })
      this.ledger.saveTask(live)
      if (status === 'passed') return live
      if (grant.repairRound) stop('本轮写后返修的单仓检查未通过，已保留隔离候选')
      if (status !== 'failed' || !repeatEvidence || repeated || grant.used + live.attemptCount > 3) stop('已达返修上限、失败未复现或候选未变化')
      const prompt = [
        '受管检查失败，凭证 ' + check.evidence + '。第 ' + (grant.used + live.attemptCount) + '/3 轮返修。',
        '在原隔离工作树修改候选，仅允许修改 ' + grant.files.join('、') + '。先核对前提和原反例，依据新的原因修复并回读。',
        '若没有新依据请交人工。禁止修改原工程。禁止提交、推送或发布。',
      ].join('\n')
      task = await resume(live, prompt, sha256(live.id + ':' + plan.digest + ':' + live.attemptCount))
    }
    return task
  }

  // Only the verifier ledger can attest a candidate. A conversation reply is never evidence.
  verified(job:string, key:string, project:string, member:string, verifier:string, config:string, writeback:boolean) {
    const run = this.ledger.allTasks().find(t=>t.parentJobId===job && t.boardRun)
    if (!run?.boardRun || run.status!=='completed' || run.boardRun.key!==key || run.targetProjectId!==project ||
        run.calleeAssistantId!==member || run.boardRun.verifier!==verifier || run.boardRun.config!==config) return
    const current = this.state.ports?.verifiers?.listProjectVerifiers(project).items.find(v=>v.id===verifier)
    if (!current?.enabled || current.configDigest!==config) return
    const summary = this.summary(job)
    const last = summary?.checks.at(-1)
    if (summary?.id!==run.id || !summary.passed || last?.status!=='passed' || !last.digest || !last.evidence ||
        (writeback && (!summary.written || !summary.writtenAt))) return
    return { digest:last.digest, evidence:last.evidence }
  }

  summary(job: string): CandidateSummary | undefined {
    const tasks = this.ledger.allTasks()
    const task = tasks.find(t => t.parentJobId === job && t.boardRun)
    if (!task?.boardRun) return
    const checks = task.boardRun.checks
    const tree = this.state.directoryRepo.find(TREE, task.worktreeId ?? task.id)
    const row = tree?.last && this.state.directoryRepo.find(WRITE, String(tree.last))
    const reviewers = tasks.filter(t => t.worktreeId === (task.worktreeId ?? task.id) &&
      t.rootConversationId === task.rootConversationId && t.calleeAssistantId !== task.calleeAssistantId &&
      t.status === 'completed' && t.effectivePermission === 'readOnly' &&
      t.worktreeReviewRevision && t.worktreeReviewRevision === tree?.revision)
      .map(t => ({ name: t.calleeAssistantNameSnapshot, version: t.worktreeReviewVersion!, id: t.id }))
    const written = !!row && typeof row === 'object' && 'status' in row && row.status === 'written' &&
      'digest' in row && row.digest === checks.at(-1)?.digest
    return { id: task.id, reviewers, rounds: task.attemptCount - 1, checks,
      passed: checks.length === task.attemptCount && checks.at(-1)?.status === 'passed',
      writtenAt: written && 'at' in row ? String(row.at) : undefined, written }
  }
}
