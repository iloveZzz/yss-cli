import type { Express, Request } from 'express'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'
import { conflict, finishDelivery, id, inaccessible, startDelivery } from '../../../contexts/team-forge/index.js'
import type { ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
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
import { assignments, bind, options, progressRequest } from './board-progress-config.js'
import { advance, attest, runId } from './board-progress-runner.js'
import { receiptOf } from './board-progress-bots.js'
import { inputs } from './board-progress-verification.js'

type Key = Pick<Session, 'spec' | 'version' | 'identity'>
const find = (b: Board, k: Key) => b.progress?.find((p) => p.spec === k.spec && p.version === k.version)
const bookId = (k: Key) => hash([k.identity, k.spec, k.version])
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
  channel: s.binding.targets[0].host.channel,
  bot: s.binding.targets[0].host.bot,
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
      d.bot === task.executor &&
      d.channel === task.channel
  )
}

function validPass(board: Board, s: Session, run: State, combination: string) {
  const entry = attached(board, run)
  if (
    entry?.status !== 'passed' ||
    !entry.evidence.length ||
    run.validated !== combination ||
    run.binding !== hash(s.binding)
  )
    return false
  try {
    attest(s, run, combination)
    return true
  } catch {
    return false
  }
}

function result(ctx: Services, allowed: Set<string>, board: Board, run: State) {
  const status = run.phase === 'stopped' ? 'paused' : run.phase
  if (!run.task || !['paused', 'blocked', 'failed', 'passed'].includes(status)) return
  const entry = attached(board, run)
  if (entry?.status !== 'running' && !(status === 'blocked' && entry?.status === 'passed')) return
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

function prepareResume(run: State, s: Session, carry: boolean) {
  // Keep any request whose original result may become available after answering a
  // question. Only a known, terminal failure may open another dispatch cycle.
  const current = run.jobs.filter((j) => j.key === hash([run.id, run.cycle, run.step, run.round, j.project, j.stage]))
  const settled = current.every((j) => !!j.job && attemptFinished(j.status))
  reconcile(s.ctx, run)
  const changed = run.binding !== hash(s.binding)
  if (changed || carry || run.phase === 'failed') {
    if (run.jobs.some((j) => j.job && !attemptFinished(j.status))) conflict('原作业未退出。')
    if (changed) run.previous = {}
    resetForCheck(run)
    return
  }
  if (current.some((j) => j.job && !attemptFinished(j.status))) return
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
}

// Local, explicitly launched work only. The persisted book contains no authority.
// The execution survives closing a view, never a change of local identity.
export function registerBoardProgress(app: Express, ctx: Services) {
  const grants = new Map<string, string>()
  const pending = new Map<string, { session: Session; controller: AbortController }>()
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
        grants.get(bookId(s)) !== run.binding
      )
        inaccessible()
      const board = load(ctx, identity)
      const book = find(board, s)
      const index = book?.runs.findIndex((r) => r.id === run.id) ?? -1
      if (!book || book.binding !== run.binding || index < 0 || !active(book.runs[index]))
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
      if (
        !t ||
        t.stage !== '进行中' ||
        t.executor !== s.binding.targets[0].host.bot ||
        t.channel !== s.binding.targets[0].channel ||
        !t.delivery?.some((d) => d.run === run.id && d.status === 'running')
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
    if (book?.binding !== completed.binding || grants.get(bookId(s)) !== completed.binding) return
    const queue: State[] = []
    for (const r of book.runs) {
      if (
        r.phase !== 'passed' ||
        !s.batch.selected.has(r.id) ||
        r.validated === completed.validated ||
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

  function pump() {
    // Disjoint groups may run together. Within a requirement, non-conflicting
    // implementation lanes run concurrently, with joint acceptance serialized.
    for (const [key, { session: s, controller }] of pending) {
      if (running.size >= 3 || running.has(key)) continue
      const resources = new Set([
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
          run.phase = 'blocked'
          run.reason = message(err)
          execution.save()
        }
      })()
        .catch(() => {
          // A changed owner / stopped server cannot be written through the old lease.
          // The next read projects a suspended run and offers explicit reconciliation.
        })
        .finally(() => {
          if (pending.get(key)?.controller === controller) pending.delete(key)
          running.delete(key)
          pump()
        })
    }
  }

  function suspend(s: Key, allowed: Set<string>, ids: string[], stop: boolean) {
    const board = load(ctx, s.identity)
    const book = find(board, s)
    if (!book || ids.some((id) => !book.runs.some((r) => r.id === id))) inaccessible()
    const selected = book.runs.filter((r) => ids.includes(r.id) && r.phase !== 'passed')
    for (const run of selected) {
      if (!run.projects.every((p) => allowed.has(p))) inaccessible()
      const activeController = pending.get(run.id)?.controller
      activeController?.abort()
      pending.delete(run.id)
      // The local read-only check was explicitly cancelled. A later resume
      // waits for this controller to drain. Never clear a lost process's marker.
      if (activeController && run.pendingCheck && !run.pendingCheck.receipt) delete run.pendingCheck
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
      run.reason = uncertain || run.jobs.some((j) => j.job && !attemptFinished(j.status))
        ? '已停止后续操作，原作业退出待核实。'
        : stop
          ? '已停止，保留原改动和记录。'
          : '已暂停，继续时先核对原回执。'
      result(ctx, allowed, board, run)
    }
    if (stop && !book.runs.some(active)) grants.delete(bookId(s))
    save(ctx, board)
    pump()
  }

  async function submit(req: Request, key: Key, allowed: Set<string>, command: ProgressRequest, source: string) {
    const { identity, spec, version } = key
    const { action, scope } = command
    if (action === 'pause' || action === 'stop') return suspend(key, allowed, command.runs!, action === 'stop')
    const access = interactiveWorkspaceAccess(ctx, req)
    if (!access) inaccessible()
    const previous = find(load(ctx, identity), key)
    const config = command.config ?? previous?.config
    if (!config) conflict('请先配置本机研发与独立验收。')
    const draft = { ...key, source, ctx, allowed, config, access }
    const s: Session = { ...draft, binding: await bind(draft) }
    const binding = hash(s.binding)
    if (!command.config && grants.get(bookId(key)) !== binding) conflict('本机授权已失效，请核对后重新授权。')
    const combination = (await inputs(s)).digest
    if (identity !== authorize(ctx, req)) inaccessible()
    const board = load(ctx, identity)
    const book = find(board, key) ?? { spec, version, binding, config, runs: [] }
    if (
      book.binding !== binding &&
      book.runs.some(
        (r) =>
          pending.has(r.id) ||
          r.step === 'write' ||
          (r.step === 'actual' && r.phase !== 'passed' && r.phase !== 'failed')
      )
    )
      conflict('原配置有在途操作或写回待核实，请先继续原任务。')
    if (book.binding !== binding && previous?.binding !== book.binding) conflict('配置已更新，请刷新后重试。')
    const local = localContext(ctx, allowed)
    const view = local.reader(spec)
    if (!view || view.version !== version || source !== view.projectId) conflict('规格已变化，请重新核对。')
    if (command.runs?.some((id) => !book.runs.some((r) => r.id === id))) inaccessible()
    if (command.runs?.some((id) => running.has(id) && !pending.has(id)))
      conflict('正在结束上次操作，请稍后继续。')
    const requested = scope
      ? scopeRows(view, scope).map((c) => c.id)
      : book.runs.filter((r) => command.runs?.includes(r.id)).map((r) => r.clause)
    s.batch = { selected: new Set(requested.map((c) => runId(s, c))), observations: new Map() }
    const queue: State[] = []
    for (const clause of requested) {
      const current = book.runs.find((r) => r.clause === clause)
      if (current && (pending.has(current.id) || running.has(current.id))) continue
      const run = current ?? proposal(s, clause)
      const prior = board.tasks.find(
        (t) => t.delivery?.some((d) => d.run === run.id) || t.log.some((l) => l.delivery?.run === run.id)
      )
      const carry = !!prior && prior.id === run.task && !prior.delivery?.some((d) => d.run === run.id)
      if (current && run.phase === 'passed') {
        if (validPass(board, s, run, combination)) continue
        run.phase = 'blocked'
        run.reason = '受测版本、任务或证据已变化，需重新复验。'
        result(ctx, allowed, board, run)
        if (!carry && run.binding === binding) resetForCheck(run)
      } else if (current && action === 'start' && !carry) continue
      if (!current) book.runs.push(run)
      try {
        if ((prior?.id ?? '') !== run.task) conflict('原执行记录与任务不一致，未重新派发。')
        if (current) prepareResume(run, s, carry)
        run.binding = binding
        run.projects = projects(s)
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
        queue.push(run)
      } catch (err) {
        run.phase = 'blocked'
        run.reason = message(err)
        result(ctx, allowed, board, run)
      }
      run.updated = now()
    }
    if (!find(board, key)) (board.progress ??= []).push(book)
    Object.assign(book, { binding, config })
    save(ctx, board)
    grants.set(bookId(s), binding)
    for (const run of queue) pending.set(run.id, { session: s, controller: new AbortController() })
    pump()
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
      if (command) await submit(req, key, allowed, command, view.projectId)
      const book = find(load(ctx, identity), key)
      const response: ProgressView = {
        options: await options(ctx, identity, allowed, book ? undefined : view.projectId),
        authorized: false,
        runs: [],
      }
      if (identity !== authorize(ctx, req)) inaccessible()
      if (!book) return response
      if (![book.config.jointProject, ...book.config.targets.map((t) => t.project)].every((p) => allowed.has(p)))
        return { ...response, notice: '原执行工程不可访问，请核实授权。' }
      response.config = book.config
      let current: string | undefined
      let session: Session | undefined
      try {
        const access = interactiveWorkspaceAccess(ctx, req)
        if (!access) inaccessible()
        const draft = { ...key, config: book.config, ctx, allowed, source: view.projectId, access }
        const binding = await bind(draft)
        if (hash(binding) === book.binding) {
          response.authorized = grants.get(bookId(key)) === book.binding
          session = { ...draft, binding }
          if (book.runs.some((r) => r.phase === 'passed')) current = (await inputs(session)).digest
        }
      } catch (err) {
        response.notice = message(err)
      }
      if (identity !== authorize(ctx, req)) inaccessible()
      const board = load(ctx, identity)
      const latest = find(board, key)
      if (!latest || latest.binding !== book.binding) conflict('工程配置有变化，请刷新。')
      response.runs = latest.runs
        .filter((r) => r.projects.every((p) => allowed.has(p)))
        .map((r) => {
          const run = projectRun(r)
          if (active(r) && !pending.has(r.id)) {
            try {
              reconcile(ctx, r)
              run.jobs = projectRun(r).jobs
            } catch {
              /* keep the original reference */
            }
            run.phase = 'blocked'
            run.reason = '执行已中断，请核对原作业并恢复授权。已写回的工程不重复写入。'
          } else if (r.phase === 'passed' && (!session || !current || !validPass(board, session, r, current))) {
            run.phase = 'blocked'
            run.reason = '受测版本、任务或验收依据有变化，需要重新复验。'
          }
          return run
        })
      return response
    })
  app.get(path, route(false))
  app.post(path, route(true))
}
