import { join } from 'node:path'
import type { BoardGrant } from '../../../../protocol/acceptance-board.js'
import type { DelegationTaskRecord as Task } from '../../../../protocol/contracts/bot-delegation.js'
import { sha256 } from '../../../../protocol.js'
import { delegationTree as git } from '../../../execution-sandbox/index.js'
import { isDelegationNonTerminal } from '../../domain/delegation-state-machine.js'
import { currentAccess, savedAccess } from '../task-access.js'
import type { DelegationLedger, DelegationSharedState } from './delegation-types.js'
import type { DelegationWorktrees } from './delegation-worktrees.js'
import { deliveryBinding, digest, type IntegrationSnapshot, WorktreeRecords } from './worktree-records.js'

type Scope = BoardGrant & { key: string; project: string }
export type PreviousWrite = { job: string; id: string; digest: string }
export type DeliveryRequest = Scope & {
  job: string
  digest: string
  current: () => Promise<boolean>
  signal?: AbortSignal
}
type Receipt = { id: string; digest: string; head: string; evidence: string; at: string }

export function deliveryScope(job: string, grant: Scope) {
  return digest([job, grant.key, grant.project, grant.member, grant.verifier, grant.config, [...grant.files].sort()])
}

export class BoardDelivery {
  private readonly records: WorktreeRecords
  private readonly writes = new Map<string, Promise<Receipt>>()

  constructor(
    private state: DelegationSharedState,
    private ledger: DelegationLedger,
    private trees: DelegationWorktrees
  ) {
    this.records = new WorktreeRecords(state)
  }

  private proof(scope: Scope, evidence?: string) {
    const service = this.state.ports?.verifiers
    const verifier = service?.listProjectVerifiers(scope.project).items.find((v) => v.id === scope.verifier)
    const proof = evidence && service?.getCredential(evidence).credential
    if (
      !verifier?.enabled ||
      verifier.configDigest !== scope.config ||
      !proof ||
      proof.id !== evidence ||
      proof.projectId !== scope.project ||
      proof.verifierId !== scope.verifier ||
      proof.verifierConfigDigest !== scope.config ||
      proof.status !== 'passed' ||
      proof.sideEffect.detected ||
      proof.worktreeDigestBefore !== proof.worktreeDigestAfter ||
      proof.deliveryId ||
      proof.mandateId ||
      proof.filterTarget ||
      proof.upstreamDigest ||
      verifier.command.some((arg) => scope.files.includes(arg.replace(/^\.\//, '')))
    )
      return git.refuse('原工程验证器或检查凭证已失效。')
    return proof.id
  }

  private source(scope: Scope, job: string, fingerprint: string, resume = false) {
    const rows = this.ledger.allTasks().filter((t) => t.parentJobId === job && t.boardRun)
    const task = rows[0]
    const run = task?.boardRun
    const check = run?.checks.at(-1)
    const parent = this.state.jobLedger.findJob(job)
    const access = savedAccess((parent?.bot as { taskAccess?: unknown } | undefined)?.taskAccess)
    if (
      this.state.closed ||
      this.state.ports?.isStalled() ||
      !scope.key ||
      !scope.files.length ||
      rows.length !== 1 ||
      !task?.worktreeId ||
      task.targetProjectId !== scope.project ||
      task.calleeAssistantId !== scope.member ||
      !run ||
      run.key !== scope.key ||
      run.verifier !== scope.verifier ||
      run.config !== scope.config ||
      deliveryBinding(task) !== deliveryScope(job, scope) ||
      task.status !== 'completed' ||
      parent?.status !== 'completed' ||
      access?.conversationId !== task.parentConversationId ||
      access.permission !== 'requestEdit' ||
      currentAccess(this.state.directoryRepo, access) !== 'requestEdit' ||
      task.effectivePermission !== 'requestEdit' ||
      !this.ledger.verifyChannelTask(task)?.approvedCandidate ||
      run.checks.length !== task.attemptCount ||
      check?.status !== 'passed' ||
      check.digest !== fingerprint
    )
      return git.refuse('任务、频道授权或隔离候选凭证已变化。')
    this.proof(scope, check.evidence)
    const tree = this.records.tree(task.worktreeId)
    const snapshot = this.records.snapshot(fingerprint)
    if (
      !tree ||
      tree.removed ||
      tree.unconfirmed ||
      tree.review ||
      (!resume && tree.taskId !== task.id) ||
      !tree.revision ||
      !snapshot ||
      snapshot.target !== scope.project ||
      snapshot.head !== check.head ||
      check.head !== tree.binding.base ||
      snapshot.selected.length !== 1 ||
      snapshot.selected[0] !== tree.id ||
      Object.keys(snapshot.contributors).length !== 1 ||
      (!resume && snapshot.contributors[tree.id] !== tree.revision) ||
      snapshot.checks.length !== 1 ||
      snapshot.checks[0].id !== 'verifier:' + scope.verifier ||
      snapshot.checks[0].config !== scope.config ||
      !snapshot.files.length ||
      snapshot.files.some((f) => !scope.files.includes(f.path))
    )
      return git.refuse('原候选版本、工程基线或文件范围已变化。')
    return { task, tree, snapshot }
  }

  // A new parent round may continue its own written tree. Never import dirty
  // checkout files, another delivery's changes or an unconfirmed partial write.
  resume(task: Task, scope: Scope, previous: PreviousWrite) {
    task.worktreeId = this.verifiedBase(task, scope, previous).tree.id
  }

  private verifiedBase(task: Task, scope: Scope, previous: PreviousWrite) {
    const { task: prior, tree, snapshot } = this.source(scope, previous.job, previous.digest, true)
    const receipt = this.receipt(scope, tree.id, previous.id, previous.digest)
    // A later candidate can fail independent review without a write. Keep that
    // attempt in isolation only if its origin and grant match the original one.
    const owner = this.ledger.requireTask(tree.taskId)
    if (
      owner.status !== 'completed' ||
      owner.worktreeId !== tree.id ||
      deliveryBinding(owner) !== deliveryScope(owner.parentJobId, scope) ||
      !this.ledger.verifyChannelTask(owner)?.approvedCandidate ||
      tree.pending ||
      tree.last !== previous.id ||
      !snapshot.contributors[tree.id] ||
      receipt.candidates.length !== 1 ||
      receipt.candidates[0].id !== tree.id ||
      receipt.candidates[0].revision !== snapshot.contributors[tree.id] ||
      prior.worktreeResult !== 'written' ||
      task.parentChannelId !== prior.parentChannelId ||
      task.parentConversationId !== prior.parentConversationId ||
      task.callerAssistantId !== prior.callerAssistantId ||
      this.ledger
        .allTasks()
        .some(
          (t) =>
            t.worktreeId === tree.id &&
            (isDelegationNonTerminal(t.status) || t.status === 'unverifiable' || this.state.activeWriteClaims.has(t.id))
        )
    )
      return git.refuse('上轮写回归属或执行状态已变化，请核对原任务。')
    const root = receipt.root
    if (git.verifyTarget(tree.binding, root) !== receipt.head) return git.refuse('返修前原工程基线已变化。')
    git.assertUnstagedMany(
      root,
      receipt.changes.map((f) => f.path)
    )
    if (receipt.changes.some((f) => !git.sameImage(git.diskImage(root, f.path), f.after)))
      return git.refuse('上轮写回后目标文件已有其他改动，已保留现场。')
    return { tree, snapshot, receipt }
  }

  private receipt(scope: Scope, treeId: string, id: string, fingerprint: string) {
    const row = this.records.receipt(id)
    const tree = this.records.tree(treeId)
    const check = row?.results?.find((r) => r.kind === 'automatic' && r.id === 'verifier:' + scope.verifier)
    if (
      !tree ||
      !row ||
      row.id !== id ||
      row.target !== scope.project ||
      row.head !== tree.binding.base ||
      row.digest !== fingerprint ||
      row.ids.length !== 1 ||
      row.ids[0] !== treeId ||
      row.status !== 'written' ||
      row.results?.length !== 2 ||
      row.results.some((r) => r.status !== 'passed' || r.digest !== fingerprint) ||
      !check ||
      !row.changes.length ||
      row.changes.some((c) => !scope.files.includes(c.path))
    )
      return git.refuse('缺少本轮完整写回回执，保留原现场，请核实。')
    return {
      ...row,
      evidenceId: this.proof(scope, check.evidence),
      root: join(tree.binding.original, tree.binding.prefix),
    }
  }

  private async current(request: DeliveryRequest) {
    request.signal?.throwIfAborted()
    if (!(await request.current())) return git.refuse('任务授权、独立核验结果或工程范围已变化。')
    request.signal?.throwIfAborted()
    return this.source(request, request.job, request.digest)
  }

  private async verifyPlan(task: Task, request: DeliveryRequest) {
    const plan = await this.trees.preview([task.id], false, request.signal)
    if (plan.digest !== request.digest || !plan.changes.length) return git.refuse('候选内容已变化或没有新增成果。')
  }

  // A completed sibling repair may already own this tree when another project
  // resumes development. Pin both tasks and read only the LAST written snapshot.
  // This path never reconciles a pending write or authorizes the predecessor.
  async previousFiles(request: DeliveryRequest, previous: PreviousWrite) {
    const { task, tree, snapshot } = await this.current(request)
    if (previous.job === request.job || tree.pending || tree.last !== previous.id ||
        snapshot.previous[tree.id] !== previous.id || task.worktreeResult !== 'candidate')
      return git.refuse('本轮候选无法核对上轮写回。')
    await this.verifyPlan(task, request)
    const live = await this.current(request)
    const original = this.verifiedBase(live.task, request, previous)
    if (live.task.id !== task.id || live.tree.id !== original.tree.id || live.tree.id !== tree.id ||
        live.snapshot.previous[tree.id] !== previous.id || live.task.worktreeResult !== 'candidate')
      return git.refuse('返修候选与原回执的归属已变化。')
    const { id, digest, at, head, evidenceId } = original.receipt
    return { receipt: { id, digest, at, head, evidence: evidenceId }, files: this.files(original.snapshot) }
  }

  async candidateFiles(request: DeliveryRequest) {
    const { task, tree } = await this.current(request)
    const original = tree.pending ?? tree.last
    if (original && this.records.receipt(original)?.digest === request.digest) {
      await this.checkWritten({ ...request, id: original })
    } else {
      if (tree.pending) return git.refuse('原写回尚待核实。')
      await this.verifyPlan(task, request)
    }
    const { snapshot } = await this.current(request)
    return this.files(snapshot)
  }

  private files(snapshot: IntegrationSnapshot) {
    return snapshot.files.map(({ path, after }) => {
      const content = after ? Buffer.from(this.state.store.readArtifactBlob(after.sha256)) : null
      if (after && (!content || sha256(content) !== after.sha256)) return git.refuse('候选文件摘要不一致。')
      return { path, content, executable: !!after?.executable }
    })
  }

  async checkWritten(request: DeliveryRequest & { id: string }): Promise<Receipt> {
    const { task, tree } = await this.current(request)
    if (tree.pending ? tree.pending !== request.id : tree.last !== request.id)
      return git.refuse('写回回执与原任务不匹配。')
    const row = this.records.receipt(request.id)
    if (!row || row.digest !== request.digest || row.ids.length !== 1 || row.ids[0] !== tree.id)
      return git.refuse('写回内容与已核验候选不一致。')
    const result = await this.trees.reconcile(task.id, request.id)
    const live = await this.current(request)
    if (
      result.status !== 'written' ||
      live.tree.pending ||
      live.tree.last !== request.id ||
      live.task.worktreeResult !== 'written'
    )
      return git.refuse('写回未全部生效，请核实原回执，勿重复写入。')
    const receipt = this.receipt(request, tree.id, request.id, request.digest)
    return { id: receipt.id, at: receipt.at, digest: receipt.digest, head: receipt.head, evidence: receipt.evidenceId }
  }

  async writeVerified(request: DeliveryRequest): Promise<Receipt> {
    const { task } = await this.current(request)
    const pending = this.writes.get(task.id)
    if (pending) return this.checkWritten({ ...request, id: (await pending).id })
    const operation = this.write(request)
    this.writes.set(task.id, operation)
    try {
      return await operation
    } finally {
      this.writes.delete(task.id)
    }
  }

  private async write(request: DeliveryRequest) {
    const { task, tree } = await this.current(request)
    const original = tree.pending ?? tree.last
    if (original && this.records.receipt(original)?.digest === request.digest)
      return this.checkWritten({ ...request, id: original })
    if (tree.pending) return git.refuse('原工作树有待核实写回。')
    const ids = [task.id]
    const plan = await this.trees.preview(ids, true, request.signal)
    if (
      plan.digest !== request.digest ||
      !plan.changes.length ||
      plan.recovered !== undefined ||
      plan.changes.some((c) => !request.files.includes(c.path))
    )
      return git.refuse('独立核验后候选或写回范围已变化。')
    await this.current(request)
    const result = await this.trees.verify(ids, request.digest, [], request.signal)
    if (!result.token) return git.refuse('写回前复验未通过，未写入原工程。')
    const written = await this.trees.apply(ids, result.token, request.digest, {
      signal: request.signal,
      current: async (owner) => owner.id === task.id && (await this.current(request)).task.id === owner.id,
    })
    return this.checkWritten({ ...request, id: written.id })
  }
}
