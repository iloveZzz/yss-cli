import type { Express, Request } from 'express'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'
import { conflict, finishDelivery, id, inaccessible, inspectDelivery, startDelivery } from '../../../contexts/team-forge/index.js'
import type { ProgressConfig, ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import { attemptFinished } from '../../../protocol/acceptance-board.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { readableProjects } from './spec-reader.js'
import { authorize, load, save, localContext, now } from './acceptance-board-source.js'
import {
  active,
  hash,
  projectRun,
  scopeRows,
  type Board,
  type Execution,
  type Services,
  type Session,
  type State,
} from './board-progress-model.js'
import { assignments, bind, options, progressRequest, recommend } from './board-progress-config.js'
import { changePreparation, checkPreparation, finishPreparation, preparationView } from './board-progress-preparation.js'
import { advance, attest, runId } from './board-progress-runner.js'
import { receiptOf } from './board-progress-bots.js'
import { inputs, unresolved, unresolvedCheck, VerificationUnavailable, waitForVerification } from './board-progress-verification.js'

type Key = Pick<Session, 'spec' | 'version' | 'identity'>
const find = (b: Board, k: Key) => b.progress?.find((p) => p.spec === k.spec && p.version === k.version)
// The primary action shows an already confirmed test setup. A click is a
// new request, restricted to the visible ACs. It cannot reuse a write grant.
function verificationKey(board: Board, key: Key) {
  const book = find(board, key)
  if (!book || book.config.targets.length ||
      board.preparations?.some(p => p.spec === key.spec && p.version === key.version)) return
  const work = board.tasks.filter(t => t.scope?.spec === key.spec && t.scope.version === key.version)
  return hash([key.identity, key.spec, key.version, book.binding, book.config, work.map(t => [t.id, t.revision])])
}
const host = (s: Session) => s.binding.targets[0]?.host ?? s.binding.host!
const message = (err: unknown) =>
  err instanceof WorkbenchError ? err.message.slice(0, 400) : '无法核实本次执行。请检查原任务和工程设置。'
const projects = (s: Session) => [
  ...new Set([s.source, s.config.jointProject, ...s.binding.targets.map((t) => t.project)]),
]
const target = (s: Session, run: State) => ({
  spec: s.spec,
  version: s.version,
  clause: run.clause,
  run: run.id,
  projects: projects(s),
  channel: host(s).channel,
  bot: host(s).bot,
})
const proposal = (s: Session, clause: string): State => ({
  spec: s.spec,
  version: s.version,
  id: runId(s, clause),
  clause,
  task: '',
  phase: 'queued',
  reason: '',
  binding: hash(s.binding),
  config: s.config,
  updated: now(),
  round: 0,
  cycle: 0,
  step: 'current',
  projects: projects(s),
  candidates: {},
  previous: {},
  jobs: [],
  evidence: [],
})

function attached(board: Board, run: State) {
  const task = board.tasks.find((t) => t.id === run.task)
  if (task?.scope?.spec !== run.spec || task.scope.version !== run.version || !task.scope.clauses.includes(run.clause))
    return
  return task.delivery?.find(
    (d) =>
      d.run === run.id &&
      d.version === run.version &&
      d.clause === run.clause &&
      (d.partial
        ? (!task.executor || task.executor === 'human' || (task.executor === d.bot && task.channel === d.channel)) &&
          !!d.projects?.length && d.projects.every((project) => run.projects.includes(project))
        : d.bot === task.executor && d.channel === task.channel)
  )
}

function validPass(board: Board, s: Session, run: State, combination: string, view: SpecReader) {
  const entry = attached(board, run)
  if (
    entry?.status !== 'passed' ||
    entry.bot !== host(s).bot ||
    entry.channel !== host(s).channel ||
    !entry.evidence.length ||
    run.validated !== combination ||
    run.binding !== hash(s.binding)
  )
    return false
  try {
    attest(s, run, combination, false, view)
    return true
  } catch {
    return false
  }
}

function result(ctx: Services, allowed: Set<string>, board: Board, run: State) {
  const status = run.phase === 'stopped' ? 'paused' : run.phase
  if (!run.task || !['paused', 'blocked', 'failed', 'passed'].includes(status)) return
  const entry = attached(board, run)
  const withdrawn = run.phase === 'stopped' && entry && ['paused', 'blocked', 'failed'].includes(entry.status)
  if (!withdrawn && entry?.status !== 'running' && !(status === 'blocked' && entry?.status === 'passed')) return
  finishDelivery(localContext(ctx, allowed), board, {
    task: run.task,
    run: run.id,
    clause: run.clause,
    status: status as 'paused' | 'blocked' | 'failed' | 'passed',
    reason: run.reason,
    evidence: run.evidence
      .filter((p) => p.receipt)
      .slice(-2)
      .map((p) => p.receipt!),
  })
}

// Never resubmit an unacknowledged request on a refresh. Only recover receipts
// that match the original channel, request, actor, workspace and exact prompt.
function reconcile(ctx: Services, run: State) {
  for (const item of run.jobs) {
    if (attemptFinished(item.status)) continue
    const r = ctx.bots.receipt(item.conversation, item.request)
    if (r.state === 'accepted' && r.job?.id) {
      if (item.job && item.job !== r.job.id) conflict('原回执与作业不一致，请核实。')
      item.job = String(r.job.id)
      item.status = receiptOf({ ctx }, item).status
    } else if (item.job || !('unreserved' in r) || !r.unreserved) {
      conflict('原频道仍在核对接收情况，请稍后继续。')
    }
  }
}

function prepareResume(run: State, s: Session, carry: boolean, combination: string, reauthorized: boolean) {
  // Keep any request whose original result may become available after answering a
  // question. Only a known, terminal failure may open another dispatch cycle.
  const current = run.jobs.filter((j) => j.key === hash([run.id, run.cycle, run.step, run.round, j.project, j.stage]))
  const settled = current.every((j) => !!j.job && attemptFinished(j.status))
  reconcile(s.ctx, run)
  if (run.jobs.some((j) => j.job && !attemptFinished(j.status)))
    conflict('原作业尚未确认退出，未派发新工作。请在原执行记录核实后继续。')
  const changed = run.binding !== hash(s.binding)
  if (changed || carry || run.phase === 'failed') {
    if (run.step === 'write' ||
      (run.step === 'actual' && run.phase !== 'failed' && run.phase !== 'passed'))
      conflict('原核验或写回待核实，请先按原授权范围接续。')
    if (changed) run.previous = {}
    resetForCheck(run)
    return
  }
  // Only an explicit resume gets here. Automatic recovery retains the digest
  // barrier, and a changed baseline requires confirmation before a fresh check.
  if (run.waitingFor && !run.pendingCheck) {
    if (!reauthorized && run.step === 'current' && run.waitingFor !== combination)
      conflict('等待期间受测内容已变更，请核对新版本并重新授权验收。')
    if (reauthorized || run.step === 'current') delete run.waitingFor
  }
  const rejected = current.some((j) => j.job && j.status !== 'completed')
  if (run.pendingCheck?.receipt && (rejected || (settled && run.phase === 'blocked'))) {
    run.cycle++
    delete run.pendingCheck
  } else if (
    run.step === 'develop' &&
    (rejected || (settled && run.phase === 'blocked' && current.some((j) => !run.candidates[j.project])))
  ) {
    run.cycle++
  }
}

function resetForCheck(run: State) {
  run.cycle++
  run.step = 'current'
  run.candidates = {}
  delete run.pendingCheck
  delete run.validated
  delete run.failures
  delete run.baseline
  delete run.waitingFor
}

type Pending = { session: Session; controller: AbortController; waiting?: boolean; waited?: string }

function validateRuns(runs: State[], command: ProgressRequest, allowed: Set<string>) {
  const ids = new Set(command.runs)
  const selected = runs.filter((r) => ids.has(r.id))
  if (selected.length !== ids.size || selected.some((r) => !r.projects.every((p) => allowed.has(p)))) inaccessible()
  if (selected.some((r) => command.tokens?.[r.id] !== hash(r))) conflict('执行状态已变化，请核对最新进度后再操作。')
  return selected
}

// Local, explicitly launched work only. The persisted book contains no authority.
// The execution survives closing a view, never a change of local identity.
export function registerBoardProgress(app: Express, ctx: Services) {
  const grants = new Map<string, string>()
  const pending = new Map<string, Pending>()
  const running = new Map<string, Set<string>>()
  const path = '/api/acceptance-board/progress'

  function snapshot(s: Session, run: State, controller: AbortController) {
    const { identity, allowed } = s
    const signal = controller.signal
    const reader = () => {
      const view = localContext(ctx, allowed).reader(s.spec)
      if (!view || view.version !== s.version || view.projectId !== s.source)
        conflict('规格或版本有变化，请核对当前范围。')
      return view
    }
    const live = () => {
      signal.throwIfAborted()
      ctx.assertActive()
      if (
        ctx.teamBridge.team.memoryIdentity() !== identity ||
        pending.get(run.id)?.controller !== controller ||
        grants.get(run.id) !== run.binding
      )
        inaccessible()
      const board = load(ctx, identity)
      const book = find(board, s)
      const index = book?.runs.findIndex((r) => r.id === run.id) ?? -1
      if (!book || index < 0 || book.runs[index].binding !== run.binding || !active(book.runs[index]))
        conflict('原推进已暂停或目标变化。')
      return { board, book, index }
    }
    const check = async () => {
      live()
      for (const p of projects(s)) await s.access(p, s.config.targets.some((t) => t.project === p) ? 'write' : 'read')
      const { board } = live()
      if (hash({ ...assignments(ctx, identity, allowed, s.config), checkouts: s.binding.checkouts }) !== run.binding)
        conflict('执行者、频道或验证器有变化，请核对后续办。')
      const local = localContext(ctx, allowed)
      const t = board.tasks.find((t) => t.id === run.task)
      const entry = attached(board, run)
      if (
        !t ||
        entry?.status !== 'running' ||
        (entry.partial ? t.stage === '已结束' : t.stage !== '进行中') ||
        entry.bot !== host(s).bot ||
        entry.channel !== host(s).channel
      )
        conflict('原任务负责人、状态或范围已变化。')
      const test = startDelivery(local, board, target(s, run))
      if (!test.existing || test.task !== run.task) conflict(test.reason || '原任务已变化。')
    }
    function persist() {
      const { board, book, index } = live()
      run.updated = now()
      book.runs[index] = run
      if (!active(run)) result(ctx, allowed, board, run)
      save(ctx, board)
    }
    return { ...s, signal, reader, check, run, save: persist } satisfies Execution
  }

  // A later repair in this batch can invalidate an earlier AC. Put the
  // affected ACs behind the remaining work. Never expand the selected scope.
  function recheckBatch(s: Session, completed: State) {
    if (!s.batch || completed.step !== 'actual' || completed.phase !== 'passed') return
    s.batch.observations.clear()
    const board = load(ctx, s.identity)
    const book = find(board, s)
    if (!book || grants.get(completed.id) !== completed.binding) return
    const queue: State[] = []
    for (const r of book.runs) {
      if (
        r.phase !== 'passed' ||
        r.pendingCheck ||
        !s.batch.selected.has(r.id) ||
        r.validated === completed.validated ||
        grants.get(r.id) !== completed.binding ||
        r.binding !== completed.binding ||
        pending.has(r.id) ||
        attached(board, r)?.status !== 'passed'
      )
        continue
      r.phase = 'blocked'
      r.reason = '本批写回改变了受测内容，正在核对其他条款。'
      result(ctx, s.allowed, board, r)
      const owned = startDelivery(localContext(ctx, s.allowed), board, target(s, r))
      if (owned.action !== 'resume' || owned.task !== r.task) {
        r.reason = owned.reason || '执行范围已变更，请核实。'
        continue
      }
      resetForCheck(r)
      r.phase = 'queued'
      r.updated = now()
      queue.push(r)
    }
    save(ctx, board)
    for (const r of queue) pending.set(r.id, { session: s, controller: new AbortController() })
  }

  // An unavailable verifier has not started a process. Preserve the original
  // authorization and release the worker slot while waiting for a real signal.
  async function waitForEnvironment(e: Execution, lease: Pending) {
    const { run } = e
    try {
      const ready = await waitForVerification(ctx, e.signal)
      await e.check()
      reconcile(ctx, run)
      if (run.jobs.some((j) => j.job && !attemptFinished(j.status))) conflict('原作业退出待核实。')
      run.phase = ready ? 'queued' : 'paused'
      run.reason = ready ? '环境已恢复，正在重新核对受测版本。' : '环境尚未就绪，已暂停。恢复后可继续原工作。'
      e.save()
    } catch (err) {
      if (e.signal.aborted || ctx.isClosing()) return
      run.phase = 'blocked'
      run.reason = message(err)
      e.save()
    } finally {
      lease.waiting = false
      if (pending.get(run.id) === lease && run.phase !== 'queued') pending.delete(run.id)
      pump()
    }
  }

  function pump() {
    // Disjoint groups may run together. Within a requirement, non-conflicting
    // implementation lanes run concurrently, with joint acceptance serialized.
    for (const [key, lease] of pending) {
      const { session: s, controller } = lease
      if (lease.waiting || running.size >= 3 || running.has(key)) continue
      const resources = new Set([
        ...(s.binding.worktrees ?? []),
        host(s).bot,
        host(s).channel,
        ...s.binding.targets.flatMap((t) => [t.project, t.channel, t.member, t.host.bot]),
        s.binding.review.channel,
        s.binding.review.bot,
        s.config.jointProject,
      ])
      if ([...running.values()].some((set) => [...resources].some((id) => set.has(id)))) continue
      running.set(key, resources)
      void (async () => {
        if (ctx.isClosing() || ctx.teamBridge.team.memoryIdentity() !== s.identity) return
        const run = find(load(ctx, s.identity), s)?.runs.find((r) => r.id === key)
        if (!run || !active(run)) return
        const execution = snapshot(s, run, controller)
        try {
          run.phase = await advance(execution)
          if (run.phase === 'passed')
            run.reason = run.step === 'actual' ? '已写回本地工程并通过独立复验' : '当前工程已通过独立实测，无需写回'
          execution.save()
          recheckBatch(s, run)
        } catch (err) {
          if (controller.signal.aborted || ctx.isClosing() || s.identity !== ctx.teamBridge.team.memoryIdentity())
            return
          if (err instanceof VerificationUnavailable && run.waitingFor &&
              lease.waited !== run.waitingFor && !run.pendingCheck) {
            run.phase = 'waiting'
            run.reason = err.message
            execution.save()
            lease.waiting = true
            lease.waited = run.waitingFor
            void waitForEnvironment(execution, lease).catch(() => {
              // A revoked lease may not update a stopped or reassigned run.
            })
            return
          }
          const unknown = unresolved(ctx, run, s.binding)
          run.phase = !unknown && err instanceof VerificationUnavailable ? 'paused' : 'blocked'
          run.reason = unknown ? unresolvedCheck : err instanceof VerificationUnavailable
            ? '环境再次不可用，已暂停。环境稳定后可继续原委托。'
            : message(err)
          execution.save()
        }
      })()
        .catch(() => {
          // A changed owner / stopped server cannot be written through the old lease.
          // The next read projects a suspended run and offers explicit reconciliation.
        })
        .finally(() => {
          if (!lease.waiting && pending.get(key) === lease) pending.delete(key)
          running.delete(key)
          pump()
        })
    }
  }

  function suspend(s: Key, allowed: Set<string>, command: ProgressRequest) {
    const board = load(ctx, s.identity)
    const book = find(board, s)
    if (!book) inaccessible()
    const stop = command.action === 'stop'
    const selected = validateRuns(book.runs, command, allowed)
    if (selected.some((r) => r.phase === 'passed' || r.phase === 'stopped' || (!stop && !active(r))))
      conflict('原轮次已结束或暂停，请核对当前状态。')
    for (const run of selected) {
      pending.get(run.id)?.controller.abort()
      pending.delete(run.id)
      if (stop) grants.delete(run.id)
      let uncertain = false
      try {
        reconcile(ctx, run)
        if (stop)
          for (const job of run.jobs) {
            if (job.job && !attemptFinished(job.status)) ctx.botRounds.cancelJob(job.job)
          }
      } catch {
        uncertain = true
      }
      run.phase = stop ? 'stopped' : 'paused'
      run.updated = now()
      run.reason = unresolved(ctx, run)
        ? unresolvedCheck
        : uncertain || run.jobs.some((j) => j.job && !attemptFinished(j.status))
          ? '已停止后续操作，原作业退出待核实。'
          : stop
            ? '已停止，保留原改动和记录。'
            : '已暂停，继续时先核对原回执。'
      result(ctx, allowed, board, run)
    }
    save(ctx, board)
    pump()
    return selected.map((r) => r.clause)
  }

  async function submit(req: Request, key: Key, allowed: Set<string>, command: ProgressRequest, source: string) {
    const { identity, spec, version } = key
    const { action, scope } = command
    if (action === 'prepare' || action === 'withdraw') return changePreparation(ctx, key, allowed, command)
    if (action === 'pause' || action === 'stop') return suspend(key, allowed, command)

    // Resolve ownership before asking for any execution capability. Pin the
    // selected work revisions while we asynchronously verify the environment.
    const before = load(ctx, identity)
    const previous = find(before, key)
    if (command.verificationKey && command.verificationKey !== verificationKey(before, key))
      conflict('验收设置或原任务已变化，请刷新后重新核对。')
    const initial = localContext(ctx, allowed)
    const reader = initial.reader(spec)
    if (!reader || reader.version !== version || reader.projectId !== source) conflict('规格已变化，请重新核对。')
    const selected = validateRuns(previous?.runs ?? [], command, allowed)
    const requested = scope
      ? scopeRows(reader, scope).map((c) => c.id)
      : selected.map((r) => r.clause)
    checkPreparation(before, key, command, requested)
    const references = new Map<string, string>()
    const skipped: string[] = []
    for (const clause of requested) {
      const prior = previous?.runs.find((r) => r.clause === clause)
      const plan = inspectDelivery(initial, before, { spec, version, clause, primary: scope?.requirement })
      if (prior && !prior.projects.every((p) => allowed.has(p))) continue
      if (prior && (pending.has(prior.id) || running.has(prior.id))) {
        if (action === 'resume') skipped.push(clause + ' · 原作业尚未退出，未重复派发，请稍后继续。')
        continue
      }
      if (prior && unresolved(ctx, prior)) {
        skipped.push(clause + ' · ' + unresolvedCheck)
        continue
      }
      const task = before.tasks.find((t) => t.id === plan.task)
      const carry = prior && task?.id === prior.task && !task.delivery?.some((d) => d.run === prior.id)
      if (carry && !command.config) conflict('原任务已移交，请重新核对并授权本条范围。')
      if (prior && action === 'start' && !carry && prior.phase !== 'passed') continue
      // A server restart may leave a live-looking assignment. Resume may only
      // reconcile that same assignment, never revive it through a fresh start.
      if (plan.action === 'blocked' && !(prior && plan.run === prior.id && action === 'resume')) {
        skipped.push(clause + ' · ' + (plan.reason || '暂不可接续。'))
        continue
      }
      if (plan.action === 'done' && !prior) continue
      references.set(clause, hash([plan.task, task?.revision, prior]))
    }
    if (!references.size && action !== 'configure') {
      if (skipped.length) conflict(skipped[0])
      return []
    }

    const access = interactiveWorkspaceAccess(ctx, req)
    if (!access) inaccessible()
    const config = command.config ?? selected[0]?.config ?? previous?.config
    if (!config) conflict('已核对条款。请先准备受控实测和独立验收。')
    const draft = { ...key, source, ctx, allowed, config, access }
    const s: Session = { ...draft, binding: await bind(draft) }
    const binding = hash(s.binding)
    if (!command.config && [...references.keys()].some((clause) => grants.get(runId(key, clause)) !== binding))
      conflict('所选条款尚未按此范围授权，请核对后继续。')
    const combination = action === 'configure' ? '' : (await inputs(s)).digest
    if (identity !== authorize(ctx, req)) inaccessible()
    const board = load(ctx, identity)
    const book = find(board, key) ?? { spec, version, binding, config, runs: [] }
    if (command.verificationKey && (binding !== book.binding || command.verificationKey !== verificationKey(board, key)))
      conflict('验收工程、人员或原任务已变化，请刷新后重新核对。')
    const local = localContext(ctx, allowed)
    const view = local.reader(spec)
    if (!view || view.version !== version || source !== view.projectId) conflict('规格已变化，请重新核对。')
    const latestConfig = find(board, key)?.config
    if (hash(previous?.config ?? null) !== hash(latestConfig ?? null) && hash(config) !== hash(latestConfig ?? null))
      conflict('配置已更新，请刷新后重试。')
    validateRuns(book.runs, command, allowed)
    checkPreparation(board, key, command, requested)
    const issued = now()
    const batch = hash([identity, spec, version, issued, [...references.keys()]])
    s.batch = { selected: new Set(), observations: new Map() }
    const queue: State[] = []
    const revisions = new Map(board.tasks.map((task) => [task.id, task.revision]))
    for (const [clause, reference] of references) {
      const current = book.runs.find((r) => r.clause === clause)
      if (current && (pending.has(current.id) || running.has(current.id))) continue
      const plan = inspectDelivery(local, board, { spec, version, clause, primary: scope?.requirement })
      // Earlier accepted ACs in this same transaction may have advanced the
      // task revision. Compare against the snapshot captured before the loop.
      const taskRevision = revisions.get(plan.task ?? '')
      if (reference !== hash([plan.task, taskRevision, current])) {
        skipped.push(clause + ' · 原工作状态已变化，请核对后重试。')
        continue
      }
      const run = current ? structuredClone(current) : proposal(s, clause)
      const prior = board.tasks.find(
        (t) => t.delivery?.some((d) => d.run === run.id) || t.log.some((l) => l.delivery?.run === run.id)
      )
      const carry = !!prior && prior.id === run.task && !prior.delivery?.some((d) => d.run === run.id)
      const previousTask = prior && run.phase === 'passed' ? structuredClone(prior) : undefined
      try {
        // Recheck after asynchronous binding, before any reset, handover or
        // renewal can discard an outstanding check or reopen its delivery.
        if (unresolved(ctx, run, run.binding === binding ? s.binding : undefined)) conflict(unresolvedCheck)
        if ((prior?.id ?? '') !== run.task) conflict('原执行记录与任务不一致，未重新派发。')
        if (current && run.phase === 'passed') {
          if (validPass(board, s, run, combination, view)) {
            s.batch.selected.add(run.id)
            continue
          }
          if (action === 'start' && run.binding !== binding) continue
          run.phase = 'blocked'
          run.reason = '受测版本、任务或证据已变化，需重新复验。'
          result(ctx, allowed, board, run)
          resetForCheck(run)
        }
        if (current) prepareResume(run, s, carry, combination, !!command.config)
        run.binding = binding
        run.config = config
        // Never expose an older job or receipt after losing access to its tree.
        run.projects = [...new Set([...run.projects, ...projects(s)])]
        const started = startDelivery(local, board, {
          ...target(s, run),
          primary: scope?.requirement,
          carry: carry || undefined,
        })
        if (!started.task || started.action === 'blocked' || started.action === 'done')
          conflict(started.reason || '原任务需要核对。')
        run.task = started.task
        run.phase = 'queued'
        run.reason = ''
        if (!current || !current.task) {
          run.batch = batch
          run.issued = issued
        }
        run.updated = issued
        if (current) book.runs[book.runs.indexOf(current)] = run
        else book.runs.push(run)
        s.batch.selected.add(run.id)
        queue.push(run)
      } catch (err) {
        // Expiring a stored pass may have reopened its task. An unaccepted
        // clause must not inherit that change when another clause succeeds.
        if (previousTask && prior) board.tasks[board.tasks.indexOf(prior)] = previousTask
        skipped.push(clause + ' · ' + message(err))
      }
    }
    if (!queue.length && action !== 'configure') {
      if (skipped.length) conflict(skipped[0])
      return []
    }
    const accepted = queue.map((r) => r.clause)
    finishPreparation(board, key, command, accepted)
    if (!find(board, key)) (board.progress ??= []).push(book)
    // Preserve the parameters of pre-upgrade runs before updating preferences.
    for (const r of book.runs) if (!r.config && r.binding === book.binding) r.config = book.config
    Object.assign(book, { binding, config })
    save(ctx, board)
    for (const run of queue) {
      grants.set(run.id, binding)
      pending.set(run.id, { session: s, controller: new AbortController() })
    }
    pump()
    return accepted
  }

  const route = (write: boolean) =>
    ctx.localRead(async (req): Promise<ProgressView> => {
      const identity = authorize(ctx, req)
      const command = write ? progressRequest(req.body) : undefined
      const spec = command?.spec ?? id.parse(req.query.spec)
      const version = command?.version ?? digest.parse(req.query.version)
      const key = { identity, spec, version }
      if (req.query.team || (command && command.identity !== sha256(identity + ':'))) inaccessible()
      const allowed = await readableProjects(ctx, req)
      const view = localContext(ctx, allowed).reader(spec)
      if (!view?.projectId || view.version !== version) conflict('本机规格版本已变化，请刷新后核对。')
      if (ctx.bots.catalog().catalog.channels.some((c) => !c.archived)) await ctx.botMatters.capabilities.prepare()
      if (identity !== authorize(ctx, req)) inaccessible()
      const accepted = command ? await submit(req, key, allowed, command, view.projectId) : undefined
      const response: ProgressView = {
        options: await options(ctx, identity, allowed, view.projectId),
        authorized: false,
        authorizedClauses: [],
        accepted,
        runs: [],
      }
      response.recommended = await recommend(ctx, identity, allowed, response.options)
      if (identity !== authorize(ctx, req)) inaccessible()
      const book = find(load(ctx, identity), key)
      if (!book) return Object.assign(response, preparationView(ctx, key, allowed))

      // The last saved preference is not the grant for the entire edition.
      // Validate each distinct binding once; one repair must not invalidate
      // another AC's independent inspection-only receipt or extend its scope.
      const visible = (config: ProgressConfig) => allowed.has(config.jointProject) &&
        config.targets.every((t) => allowed.has(t.project))
      const bindings = new Map<string, ProgressConfig>()
      if (visible(book.config)) {
        response.config = book.config
        bindings.set(book.binding, book.config)
      } else response.notice = '原执行工程不可访问，请核实授权。'
      for (const run of book.runs) {
        if (run.projects.every((p) => allowed.has(p)) && run.config && visible(run.config))
          bindings.set(run.binding, run.config)
      }
      const verified = new Map<string, { session: Session; current?: string }>()
      for (const [signature, config] of bindings) {
        try {
          const access = interactiveWorkspaceAccess(ctx, req)
          if (!access) inaccessible()
          const draft = { ...key, config, ctx, allowed, source: view.projectId, access }
          const binding = await bind(draft)
          if (hash(binding) !== signature) continue
          const session = { ...draft, binding }
          const current = book.runs.some((r) => r.binding === signature &&
            (r.phase === 'passed' || (r.step === 'current' && r.waitingFor && !pending.has(r.id))))
            ? (await inputs(session)).digest : undefined
          verified.set(signature, { session, current })
        } catch (err) {
          response.notice ??= message(err)
        }
      }
      if (identity !== authorize(ctx, req)) inaccessible()
      const board = load(ctx, identity)
      const latest = find(board, key)
      if (!latest || latest.binding !== book.binding) conflict('工程配置有变化，请刷新。')
      if (response.config && verified.has(latest.binding)) response.verificationKey = verificationKey(board, key)
      response.runs = latest.runs
        .filter((r) => r.projects.every((p) => allowed.has(p)) && (!r.config || visible(r.config)))
        .map((r) => {
          const run = projectRun(r)
          const { session, current } = verified.get(r.binding) ?? {}
          if (!pending.has(r.id) && unresolved(ctx, r, session?.binding)) {
            if (r.phase !== 'paused' && r.phase !== 'stopped') run.phase = 'blocked'
            run.reason = unresolvedCheck
            return run
          }
          const unchanged = !r.waitingFor || (r.step === 'current' && r.waitingFor === current)
          if (session && unchanged && grants.get(r.id) === r.binding && attached(board, r))
            response.authorizedClauses!.push(r.clause)
          if (!pending.has(r.id) && r.jobs.some((j) => !attemptFinished(j.status))) {
            try {
              const copy = structuredClone(r)
              reconcile(ctx, copy)
              run.jobs = projectRun(copy).jobs
              if (['paused', 'stopped'].includes(r.phase) && run.jobs.every((j) => attemptFinished(j.status)))
                run.reason = '已核实原作业退出，保留原改动和记录。'
            } catch {
              /* keep the original reference */
            }
          }
          if (active(r) && !pending.has(r.id)) {
            run.phase = 'blocked'
            run.reason = '执行已中断，请核对原作业并恢复授权。已写回的工程不重复写入。'
          } else if (r.phase === 'passed' && (!session || !current || !validPass(board, session, r, current, view))) {
            run.phase = 'blocked'
            run.reason = '受测版本、任务或验收依据有变化，需要重新复验。'
          }
          return run
        })
      response.authorized = !!response.config && view.acs.length > 0 &&
        view.acs.every((c) => response.authorizedClauses!.includes(c.id) && grants.get(runId(key, c.id)) === latest.binding)
      return Object.assign(response, preparationView(ctx, key, allowed))
    })
  app.get(path, route(false))
  app.post(path, route(true))
}
