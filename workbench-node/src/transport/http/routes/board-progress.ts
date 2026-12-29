import type { Express, Request } from 'express'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'
import { conflict, finishDelivery, id, inaccessible, inspectDelivery, startDelivery } from '../../../contexts/team-forge/index.js'
import type { ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
import { activeManualWork, attemptFinished } from '../../../protocol/acceptance-board.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { readableProjects } from './spec-reader.js'
import { authorize, load, save, localContext, now } from './acceptance-board-source.js'
import {
  active, attached, canInspectCurrent, verificationScope, hash, projectRun, validateRuns, recordControl,
  finishFirstCheck, startFirstChecks, progressMessage as message, scopeRows, previewFacts,
  type Board, type Execution, type Services, type Session, type State,
} from './board-progress-model.js'
import { assignments, bind, progressRequest } from './board-progress-config.js'
import { gapPreview, heldForRecheck, priorGap, reviewActions, renewal, testGroup, type HomeSnapshot } from './board-progress-renewal.js'
import { assertAutomatic, resolveAutomatic } from './board-progress-autonomy.js'
import { busyChannels, waitForChannel } from './board-progress-bots.js'
import { projectStatus, registerProgressDetails, verifyBindings } from './board-progress-detail.js'
import { advanceHome, homeVersion } from './board-progress-home-run.js'
import { followUp } from './board-progress-observations.js'
import { checkKey, savePreference, setup, visible } from './board-progress-preferences.js'
import { progressHome, applyProgressHome } from './board-progress-home.js'
import { changePreparation, checkPreparation, finishPreparation, preparationView } from './board-progress-preparation.js'
import { advance, host, projects, proposal, runId, target, validPass, workerResources } from './board-progress-runner.js'
import { reconcile, prepareResume, resetForCheck } from './board-progress-recovery.js'
import { inputs, unresolved, unresolvedCheck, VerificationUnavailable, waitForVerification } from './board-progress-verification.js'

type Key = Pick<Session, 'spec' | 'version' | 'identity'>
const find = (b: Board, k: Key) => b.progress?.find((p) => p.spec === k.spec && p.version === k.version)

function result(ctx: Services, allowed: Set<string>, board: Board, run: State) {
  const status = run.phase === 'stopped' ? 'paused' : run.phase
  if (!run.task || !['paused', 'blocked', 'failed', 'passed'].includes(status)) return
  finishFirstCheck(run)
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

type Pending = { session: Session; controller: AbortController; waiting?: boolean; waited?: string }

// Local, explicitly launched work only. The persisted book contains no authority.
// The execution survives closing a view, never a change of local identity.
export function registerBoardProgress(app: Express, ctx: Services, reserved = (_id: string) => false) {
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
      if (s.binding.home) {
        assertAutomatic(s)
        reader()
      } else if (hash({ ...assignments(ctx, identity, allowed, s.config), checkouts: s.binding.checkouts }) !== run.binding)
        conflict('执行者、频道或验证器有变化，请核对后续办。')
      const local = localContext(ctx, allowed)
      const t = board.tasks.find((t) => t.id === run.task)
      const entry = attached(board, run)
      if (
        !t ||
        entry?.status !== 'running' ||
        (entry.partial ? t.stage === '已结束' : t.stage !== '进行中') ||
        entry.bot !== host(s, run).bot ||
        entry.channel !== host(s, run).channel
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
    if (!s.batch) return
    const repair=s.binding.home ? !!completed.round : completed.step==='actual' && completed.phase==='passed'
    if (repair) s.batch.observations.clear()
    const board = load(ctx, s.identity)
    const book = find(board, s)
    if (!book || grants.get(completed.id) !== completed.binding) return
    const follow=followUp(s,completed,book.runs)
    if (!repair && !follow.size) return
    const queue: State[] = []
    for (const r of book.runs) {
      const original = s.batch.sessions?.get(r.binding) ?? s
      if (
        (!follow.has(r.id) && (!repair || r.phase!=='passed' || r.validated===completed.validated)) ||
        r.pendingCheck ||
        !s.batch.selected.has(r.id) ||
        grants.get(r.id)!==r.binding ||
        (s.binding.home ? !original.binding.home : grants.get(r.id) !== completed.binding) ||
        r.binding !== hash(original.binding) ||
        pending.has(r.id) ||
        heldForRecheck(r,board.tasks.find(t=>t.id===r.task)) || attached(board, r)?.status !== r.phase
      )
        continue
      const signal = follow.get(r.id)
      if (!signal) {
        r.phase = 'blocked'
        r.reason = '本批写回改变了受测内容，正在核对其他条款。'
        result(ctx, s.allowed, board, r)
      }
      const owned = startDelivery(localContext(ctx, s.allowed), board, target(original, r))
      if (owned.action !== 'resume' || owned.task !== r.task) {
        r.reason = owned.reason || '执行范围已变更，请核实。'
        continue
      }
      resetForCheck(r)
      if (r.firstCheck) r.firstCheck.extra++
      if (signal) {
        (s.batch.followed ??= new Set()).add(r.id)
        r.followUp = { at: now(), ...signal }
        r.reason = '已排入自动补验，等待执行。'
      }
      r.phase = 'queued'
      r.updated = now()
      queue.push(r)
    }
    if (queue.length || repair) save(ctx, board)
    for (const r of queue) {
      grants.set(r.id, r.binding)
      pending.set(r.id, { session: s.batch.sessions?.get(r.binding) ?? s, controller: new AbortController() })
    }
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

  async function wakeChannel(s: Session, rows: State[]) {
    // Different assignments can share a conversation but keep their own leases.
    const leases = new Map(rows.map(r => [r.id, pending.get(r.id)!]))
    const owns = (r: State) => leases.has(r.id) && pending.get(r.id) === leases.get(r.id)
    try {
      const ready = await waitForChannel(s)
      if (!rows.some(owns) || ctx.isClosing() || ctx.teamBridge.team.memoryIdentity() !== s.identity) return
      const board = load(ctx, s.identity)
      const current = find(board, s)?.runs.filter(r => owns(r) && r.phase === 'waiting') ?? []
      if (!current.length) return
      for (const r of current) {
        r.phase = ready ? 'queued' : 'paused'
        r.reason = ready ? '' : '未能确认原频道空闲，已暂停。可继续原委托。'
        r.updated = now()
        if (!ready) result(ctx, s.allowed, board, r)
      }
      save(ctx, board)
      if (ready) for (const r of current) pending.get(r.id)!.waiting = false
    } catch {
      // A failed save leaves the durable wait interrupted. Never dispatch from memory.
    } finally {
      for (const r of rows) if (owns(r) && pending.get(r.id)?.waiting) {
        pending.delete(r.id)
        grants.delete(r.id)
      }
    }
    pump()
  }

  function pump() {
    // Disjoint groups may run together. Within a requirement, non-conflicting
    // implementation lanes run concurrently, with joint acceptance serialized.
    for (const [key, lease] of pending) {
      const { session: s, controller } = lease
      if (lease.waiting || running.size >= 3 || running.has(key)) continue
      const resources = workerResources(s)
      if ([...running.values()].some((set) => [...resources].some((id) => set.has(id)))) continue
      running.set(key, resources)
      void (async () => {
        if (ctx.isClosing() || ctx.teamBridge.team.memoryIdentity() !== s.identity) return
        const run = find(load(ctx, s.identity), s)?.runs.find((r) => r.id === key)
        if (!run || !active(run)) return
        const execution = snapshot(s, run, controller)
        try {
          if (s.batch?.dispatchMismatch) {
            run.phase='paused'
            run.reason='本批验收作业与委托不符，已暂停后续派发。'
            execution.save()
            return
          }
          run.phase = s.binding.home ? await advanceHome(execution) : await advance(execution)
          if (!s.binding.home && run.phase === 'passed')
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
          if (s.binding.home) {
            run.needsDecision = err instanceof WorkbenchError &&
              (err.code === 'FORBIDDEN' || /权限|等待答复|需.*授权/.test(err.message))
            if (run.needsDecision) run.blocker = 'access'
          }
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
    if (stop && selected.some(r=>r.phase==='passed' || r.phase==='stopped'))
      conflict('原委托已结束，请核对当前状态。')
    const at = now()
    const batch = hash([at,command.action,command.runs])
    const targets = selected.filter(run => stop || active(run))
    for (const run of targets) {
      run.phase = stop ? 'stopped' : 'paused'
      run.updated = at
      run.reason = stop ? '已撤销，保留原改动和记录。' : '已暂停，保留已有证据。'
      recordControl(run,stop?'stop':'pause',at,batch)
      result(ctx, allowed, board, run)
    }
    // A durable stop always precedes cancellation. Late events cannot pass
    // snapshot.live(). A concurrent completion wins for that AC alone.
    if (targets.length) save(ctx,board)
    for (const run of targets) {
      pending.get(run.id)?.controller.abort()
      pending.delete(run.id)
      grants.delete(run.id)
      if (!stop && !run.config?.automatic) continue
      const copy=structuredClone(run)
      try { reconcile(ctx,copy) } catch { /* The read projection exposes unknown exits. */ }
      for (const job of copy.jobs) {
        if (!job.job || attemptFinished(job.status)) continue
        try { ctx.botRounds.cancelJob(job.job) } catch { /* verify on the next read */ }
      }
    }
    pump()
    return targets.map((r) => r.clause)
  }

  async function submit(req: Request, key: Key, allowed: Set<string>, command: ProgressRequest, source: string, skipped: string[], retained: string[]) {
    const { identity, spec, version } = key
    const { action, scope } = command
    if (action === 'prepare' || action === 'withdraw') return changePreparation(ctx, key, allowed, command)
    if (action === 'pause' || action === 'stop') return suspend(key, allowed, command)

    const access = interactiveWorkspaceAccess(ctx, req)
    if (!access) inaccessible()
    if (action === 'associate') {
      await applyProgressHome(ctx, identity, allowed, source, access, command.associations!, () => {
        const reader = localContext(ctx, allowed).reader(spec)
        if (reader?.version !== version || reader.projectId !== source || identity !== authorize(ctx, req))
          conflict('规格或身份已变化，请刷新后核对。')
      })
      return []
    }
    // Resolve ownership before asking for any execution capability. Pin the
    // selected work revisions while we asynchronously verify the environment.
    const before = load(ctx, identity)
    const previous = find(before, key)
    const initial = localContext(ctx, allowed)
    const reader = initial.reader(spec)
    if (!reader || reader.version !== version || reader.projectId !== source) conflict('规格已变化，请重新核对。')
    const selected = validateRuns(previous?.runs ?? [], command, allowed)
    const renewing = selected.some(r => r.homeScope && command.currentTargets?.[r.id])
    const filling = selected.some(r => command.currentTargets?.[r.id] && priorGap(r))
    const staleRenewal = filling || command.testGroup ? '补验范围或受测版本已变化，请刷新后再核对。' : '原委托或任务已变化，请重新核对后接续。'
    if (command.testGroup && selected.some(r=>!r.homeScope || !r.checkedInput || !r.config?.verificationOnly)) conflict(staleRenewal)
    if (filling && (action !== 'resume' || selected.some(r => !priorGap(r) || !command.currentTargets?.[r.id]))) conflict(staleRenewal)
    if (renewing && selected.some(r => !r.homeScope || !command.currentTargets?.[r.id])) conflict(staleRenewal)
    const requested = scope
      ? scopeRows(reader, scope).map((c) => c.id)
      : selected.map((r) => r.clause)
    checkPreparation(before, key, command, requested)
    const references = new Map<string, string>()
    const preparation = before.preparations?.find(p => p.spec === spec && p.version === version)
    const restricted = preparation?.verificationOnly
    const sources = new Map(preparation?.awaitingReceiver?.map(item => [item.clause, item.requirement]))
    const primary = (clause: string) => sources.get(clause) ?? scope?.requirement
    const freshVerification = action === 'auto' && command.verificationOnly && !command.channel
    const unassigned = new Set<string>()
    const choices = new Map<string, Parameters<typeof resolveAutomatic>[1]>()
    for (const clause of requested) {
      const prior = previous?.runs.find((r) => r.clause === clause)
      // A fresh verification is not permission to rerun a prior attempt.
      if (prior && freshVerification) continue
      const plan = inspectDelivery(initial, before, { spec, version, clause, primary: primary(clause) })
      if (prior && !prior.projects.every((p) => allowed.has(p))) {
        skipped.push(clause + ' · 原执行工程已不可访问。')
        continue
      }
      if (prior && (pending.has(prior.id) || running.has(prior.id))) {
        if (action === 'resume') skipped.push(clause + ' · 原作业尚未退出，未重复派发，请稍后继续。')
        continue
      }
      if (prior && unresolved(ctx, prior)) {
        skipped.push(clause + ' · ' + unresolvedCheck)
        continue
      }
      const task = before.tasks.find((t) => t.id === plan.task)
      if (freshVerification && task && activeManualWork(task) && scope?.kind !== 'selected') continue
      if (task && reserved(task.id)) {
        skipped.push(clause + ' · 原任务正在交办。')
        continue
      }
      if (prior && heldForRecheck(prior,task) && (action!=='resume' || requested.length!==1)) {
        skipped.push(clause+' · 已保留反例，修复后请单独复验。')
        continue
      }
      if (prior?.phase==='stopped' || (action==='auto' && prior?.phase==='paused')) {
        if (action!=='auto') skipped.push(clause + ' · 原委托已撤销。')
        continue
      }
      if (prior && action==='auto' && !prior.config?.automatic) {
        skipped.push(clause+' · 保留原自定义委托。')
        continue
      }
      if (prior?.config?.automatic && (action==='resume' || action==='auto')) {
        const old=projectRun(prior)
        if (old.needsDecision && !renewing || old.blocker==='receipt') continue
        if (!prior.checkedInput && (old.blocker==='evidence' || old.phase==='failed') &&
            !(action==='resume' && command.currentTargets?.[prior.id] && priorGap(prior))) continue
        if (command.channel && prior.config.reviewChannel!==command.channel) {
          skipped.push(clause+' · 原委托属于另一频道。')
          continue
        }
      }
      const carry = prior && task?.id === prior.task && !task.delivery?.some((d) => d.run === prior.id)
      if (carry && !command.config) {
        skipped.push(clause + ' · 原任务已移交，请在原任务核对范围。')
        continue
      }
      if (prior && action === 'start' && !carry && prior.phase !== 'passed') continue
      // A server restart may leave a live-looking assignment. Resume may only
      // reconcile that same assignment, never revive it through a fresh start.
      const resume = action === 'resume' || (action === 'auto' && prior?.config?.automatic && active(prior))
      if (plan.action === 'blocked' && !(prior && plan.run === prior.id && resume)) {
        skipped.push(clause + ' · ' + (plan.reason || '暂不可接续。'))
        continue
      }
      if (plan.action === 'done' && !prior) continue
      if (action === 'resume' && prior?.config?.automatic && command.config) {
        skipped.push(clause + ' · 原自动委托不支持更换分工后直接续办。')
        continue
      }
      if (action === 'auto' || (action === 'resume' && prior?.config?.automatic)) {
        if (freshVerification && plan.action === 'create') unassigned.add(clause)
        choices.set(clause, {
          channel: command.channel || task?.channel || prior?.config?.reviewChannel,
          reviewer: task?.executor && task.executor !== 'human' ? task.executor : prior?.config?.reviewer,
          verificationOnly: !!(restricted?.includes(clause) || prior?.config?.verificationOnly ||
            (command.verificationOnly ?? !prior)),
        })
      }
      references.set(clause, hash([plan.task, task?.revision, prior]))
    }
    if ((renewing || filling) && references.size !== selected.length) conflict(staleRenewal)
    if (!references.size && action !== 'configure') {
      if (skipped.length) conflict(skipped[0])
      return []
    }

    // Original channels and verification-only limits belong to individual
    // clauses. A single restricted AC must not downgrade the rest of the edition.
    // Resolve each identical assignment once per request, including failures.
    const resolutions = new Map<string, Promise<Session>>()
    const perClause = new Map<string, Session>()
    if (choices.size && references.size !== choices.size) conflict('自定义执行与自动执行请分别续办。')
    const currentHome = new Map<Session, HomeSnapshot>()
    const snapshot = async (session: Session) => {
      const value = currentHome.get(session) ?? await homeVersion(session)
      currentHome.set(session, value)
      return value
    }
    let renewalGroup: string | undefined
    for (const [clause, choice] of choices) {
      const k = hash(choice)
      try {
        const resolution = resolutions.get(k) ?? resolveAutomatic({ ...key, ctx, allowed, source, access }, choice)
        resolutions.set(k, resolution)
        const candidate = await resolution
        const prior = previous?.runs.find(r => r.clause===clause)
        // Resuming is consent to the original assignment, never to new Home
        // members, a different channel, or a replacement with write access.
        if (renewing) {
          const task = before.tasks.find(t => t.id === prior?.task)
          const input = (await snapshot(candidate)).digest
          const change = prior && task && attached(before, prior) &&
            renewal(prior,candidate,task,input,previous!.runs)
          if (!prior || !change?.token || change.token !== command.currentTargets?.[prior.id] ||
              renewalGroup && renewalGroup !== change.group) conflict(staleRenewal)
          renewalGroup = change.group
        } else if (prior && priorGap(prior)) {
          const task = before.tasks.find(t => t.id === prior.task)
          const preview = task && attached(before, prior) && gapPreview(prior, candidate, task, await snapshot(candidate))
          if (!filling || !preview || preview.currentTarget !== command.currentTargets?.[prior.id] ||
              renewalGroup && renewalGroup !== preview.gapUpdate.group) conflict(staleRenewal)
          renewalGroup = preview.gapUpdate.group
        } else if (prior?.config?.automatic && (prior.binding!==hash(candidate.binding) && !canInspectCurrent(prior,candidate,command) ||
            !!prior.config.verificationOnly!==!!candidate.config.verificationOnly))
          conflict('工程、分支或频道授权已变化，请核对原委托。')
        perClause.set(clause, candidate)
      } catch (error) {
        references.delete(clause)
        if (unassigned.has(clause) && error instanceof WorkbenchError && error.context?.receiver === 'missing') {
          retained.push(clause)
          continue
        }
        skipped.push(clause + ' · ' + message(error))
      }
    }
    if ((renewing || filling) && (!renewalGroup || perClause.size !== selected.length)) conflict(staleRenewal)
    if (choices.size && !references.size && !retained.length) conflict(skipped[0])
    // The preview may have gone stale. Keep only new, unassigned work.
    const keepWaiting = (board: Board) => {
      const latest = localContext(ctx, allowed)
      const view = latest.reader(spec)
      if (view?.projectId !== source || view.version !== version || identity !== authorize(ctx, req)) inaccessible()
      const tracked = new Set(find(board, key)?.runs.map(r => r.clause))
      if (retained.some(clause => tracked.has(clause) ||
          inspectDelivery(latest, board, {spec, version, clause, primary:primary(clause)}).action !== 'create'))
        conflict('待验范围已有新进展，请核对原任务。')
      checkPreparation(board, key, command, retained)
    }
    if (retained.length && !references.size) {
      const board = load(ctx, identity)
      keepWaiting(board)
      finishPreparation(board, key, command, [], retained)
      save(ctx, board)
      return []
    }
    const automatic = perClause.values().next().value
    const config = automatic?.config ?? command.config ?? selected[0]?.config ?? previous?.config
    if (!config || (!automatic && config.automatic)) conflict('请从当前版本的自动推进或自定义分工入口继续。')
    if (action !== 'configure' && config.targets.some(t => !t.files.length))
      conflict('请核对并明确授权每个研发工程的写回文件。')
    for (const input of config.inputs ?? []) {
      if (input.files?.length && (!input.clauses || requested.some(c => !input.clauses!.includes(c))))
        conflict('验收条款有变化，请重新核对选入的文件版本。')
    }
    const draft = { ...key, source, ctx, allowed, config, access }
    const s: Session = automatic ?? { ...draft, binding: await bind(draft) }
    const binding = hash(s.binding)
    if (!automatic && !command.config && !config.automatic &&
        [...references.keys()].some((clause) => grants.get(runId(key, clause)) !== binding))
      conflict('所选条款尚未按此范围授权，请核对后继续。')
    const combinations = new Map<string, string>()
    let clean: string | undefined
    for (const clause of references.keys()) {
      const prior = previous?.runs.find(r => r.clause === clause)
      // A crash after the physical write can leave a pending receipt and the
      // previous baseline on disk. The write step reconciles it before retry.
      if (prior?.step === 'write' && prior.binding === binding) {
        combinations.set(clause, '')
        continue
      }
      const ownSession=perClause.get(clause) ?? s
      if (ownSession.binding.home) {
        let digest=''
        if (prior && (prior.phase==='passed' || prior.checkedInput && ['failed','blocked'].includes(prior.phase))) {
          const input=await snapshot(ownSession)
          if (command.testGroup && command.testGroup!==testGroup(prior,ownSession,input)) conflict(staleRenewal)
          digest=input.digest
          if (prior.phase!=='passed' && prior.binding===hash(ownSession.binding) && digest===prior.checkedInput &&
              !(action==='resume' && projectRun(prior).blocker==='interrupted')) {
            references.delete(clause)
            continue
          }
        }
        combinations.set(clause,digest)
        continue
      }
      const own = prior && config.targets.length && prior.binding === binding
      combinations.set(clause, own ? (await inputs(s, undefined, prior)).digest : (clean ??= (await inputs(s)).digest))
    }
    const home = command.saveProduct || command.verificationKey ? await progressHome(ctx, identity, allowed, source) : undefined
    if (identity !== authorize(ctx, req)) inaccessible()
    const board = load(ctx, identity)
    const book = find(board, key) ?? { spec, version, binding, config, runs: [], temporary: true }
    if (command.verificationKey) checkKey(board, s, command.verificationKey, home)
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
    const common = s
    const resolved = new Set(perClause.values())
    common.batch = { selected: new Set(), observations: new Map(),
      sessions: new Map([...resolved].map(session => [hash(session.binding), session])) }
    for (const session of resolved) session.batch = common.batch
    const queue: State[] = []
    const revisions = new Map(board.tasks.map((task) => [task.id, task.revision]))
    for (const [clause, reference] of references) {
      const s = perClause.get(clause) ?? common
      const config = s.config
      const binding = hash(s.binding)
      const current = book.runs.find((r) => r.clause === clause)
      if (current && (pending.has(current.id) || running.has(current.id))) continue
      const plan = inspectDelivery(local, board, { spec, version, clause, primary: primary(clause) })
      // Earlier accepted ACs in this same transaction may have advanced the
      // task revision. Compare against the snapshot captured before the loop.
      const taskRevision = revisions.get(plan.task ?? '')
      if ((plan.task && reserved(plan.task)) || reference !== hash([plan.task, taskRevision, current])) {
        skipped.push(clause + ' · 原工作状态已变化，请核对后重试。')
        continue
      }
      const combination = combinations.get(clause)!
      const run = current ? structuredClone(current) : proposal(s, clause)
      const original = board.tasks.find(t => t.id === plan.task)
      if (current && heldForRecheck(current,original)) s.batch!.recheck=current.id
      const existing = s.binding.targets.find(t => t.host.channel === original?.channel &&
        (!original.executor || original.executor === 'human' || original.executor === t.host.bot))
      if (existing) run.owner = { channel: existing.host.channel, bot: existing.host.bot }
      else delete run.owner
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
        // Preserve the existing task coordinator even if only a downstream
        // repository needs a repair. It receives no development file grant.
        if (!existing && config.targets.length && original?.channel === config.reviewChannel) {
          const seat = assignments(ctx, identity, allowed, { ...config, targets: [] }).host!
          run.owner = { channel: seat.channel, bot: seat.bot }
        }
        if (current && run.phase === 'passed') {
          if (validPass(board, s, run, combination, view)) {
            s.batch!.selected.add(run.id)
            continue
          }
          if (action === 'start' && run.binding !== binding) continue
          run.phase = 'blocked'
          run.reason = '受测版本、任务或证据已变化，需重新复验。'
          result(ctx, allowed, board, run)
          resetForCheck(run)
        }
        if (current) {
          if (config.automatic && run.config?.automatic) {
            reconcile(ctx, run)
            if (run.jobs.some(j => j.job && !attemptFinished(j.status))) conflict('原作业仍在运行，未重复派发。')
            resetForCheck(run)
            run.round = 0
            delete run.needsDecision
          } else prepareResume(run, s, carry, combination, !!command.config)
        }
        run.binding = binding
        run.config = config
        run.homeScope = verificationScope(s)
        if (s.binding.home) delete run.homeProof
        // Never expose an older job or receipt after losing access to its tree.
        run.projects = [...new Set([...run.projects, ...projects(s)])]
        const started = startDelivery(local, board, {
          ...target(s, run),
          primary: primary(clause),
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
        recordControl(run,current?'resume':'start',issued,batch)
        run.updated = issued
        if (current) book.runs[book.runs.indexOf(current)] = run
        else book.runs.push(run)
        s.batch!.selected.add(run.id)
        queue.push(run)
      } catch (err) {
        // Expiring a stored pass may have reopened its task. An unaccepted
        // clause must not inherit that change when another clause succeeds.
        if (previousTask && prior) board.tasks[board.tasks.indexOf(prior)] = previousTask
        skipped.push(clause + ' · ' + message(err))
      }
    }
    if (renewing || filling) {
      if (queue.length !== selected.length) conflict(staleRenewal)
      for (const session of resolved) assertAutomatic(session)
    }
    if (!queue.length && !retained.length && action !== 'configure') {
      if (skipped.length) conflict(skipped[0])
      return []
    }
    const accepted = queue.map((r) => r.clause)
    // Only include active grants from this request. Stopping an AC removes
    // its class hints as well. No additional launch or review is scheduled.
    if (queue.length>1) common.batch.together = binding=>queue
      .filter(r=>r.binding===binding && grants.get(r.id)===binding && !r.counterexamples?.length && !r.followUp)
      .map(r=>r.clause)
    startFirstChecks(queue,batch)
    if (retained.length) keepWaiting(board)
    finishPreparation(board, key, command, accepted, retained)
    if (command.saveProduct) savePreference(board, s, command.productRevision!, home)
    if ((action === 'configure' && command.saveProduct) || (!queue.length && retained.length)) {
      save(ctx, board)
      return []
    }
    if (!find(board, key)) (board.progress ??= []).push(book)
    // Preserve the parameters of pre-upgrade runs before updating preferences.
    for (const r of book.runs) if (!r.config && r.binding === book.binding) r.config = book.config
    if (action === 'configure')
      Object.assign(book, { binding, config, temporary: false })
    const owner = (run: State) => perClause.get(run.clause) ?? common
    const waiting = busyChannels(queue, owner)
    save(ctx, board)
    for (const run of queue) {
      grants.set(run.id, run.binding)
      pending.set(run.id, { session:owner(run), controller:new AbortController(), waiting:run.phase==='waiting' })
    }
    for (const { session, rows } of waiting) void wakeChannel(session, rows)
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
      let allowed = await readableProjects(ctx, req)
      const view = localContext(ctx, allowed).reader(spec)
      if (!view?.projectId || view.version !== version) conflict('本机规格版本已变化，请刷新后核对。')
      if (ctx.bots.catalog().catalog.channels.some((c) => !c.archived)) await ctx.botMatters.capabilities.prepare()
      if (identity !== authorize(ctx, req)) inaccessible()
      const skipped: string[] = []
      const retained: string[] = []
      const accepted = command ? await submit(req, key, allowed, command, view.projectId, skipped, retained) : undefined
      if (command?.action === 'associate') allowed = await readableProjects(ctx, req)
      const access = interactiveWorkspaceAccess(ctx, req)
      if (!access) inaccessible()
      const response: ProgressView = {
        options: [],
        authorized: false,
        authorizedClauses: [],
        accepted,
        retained: retained.length ? retained : undefined,
        skipped: skipped.length ? skipped : undefined,
        runs: [],
      }
      const preview = previewFacts(ctx, view.projectId)
      await setup({ ...key, ctx, allowed, source: view.projectId, access }, response, preview)
      if (identity !== authorize(ctx, req)) inaccessible()
      const book = find(load(ctx, identity), key)
      if (!book) return Object.assign(response, preparationView(ctx, key, allowed))

      const {verified,digests,replacements,snapshots}=await verifyBindings({ctx,...key,allowed,source:view.projectId,access},book,pending,response,preview)
      if (identity !== authorize(ctx, req)) inaccessible()
      const board = load(ctx, identity)
      const latest = find(board, key)
      if (!latest || latest.binding !== book.binding) conflict('工程配置有变化，请刷新。')
      // Shared only inside this synchronous projection. Every original
      // receipt is checked separately and submit always resolves afresh.
      const comparisons = new Map<string, ReturnType<typeof ctx.botMatters.capabilities.compareDeliveryModel>>()
      response.runs = latest.runs
        .filter((r) => r.projects.every((p) => allowed.has(p)) && (!r.config || visible(r.config, allowed)))
        .map((r) => {
          const session = verified.get(r.binding)
          const current = digests.get(hash(r))
          const run = projectStatus(ctx,r,session,replacements.get(r.binding),current,pending.has(r.id),running.has(r.id))
          if (!pending.has(r.id) && unresolved(ctx, r, session?.binding)) {
            if (r.phase !== 'paused' && r.phase !== 'stopped') run.phase = 'blocked'
            run.reason = unresolvedCheck
            run.blocker = 'receipt'
            return run
          }
          const unchanged = !r.waitingFor || (r.step === 'current' && r.waitingFor === current)
          if (session && unchanged && grants.get(r.id) === r.binding && attached(board, r))
            response.authorizedClauses!.push(r.clause)
          const task = attached(board, r) && board.tasks.find(t => t.id === r.task)
          const idle = task && !reserved(task.id) && !pending.has(r.id) && !running.has(r.id)
          const home = idle ? replacements.get(r.binding) ?? session : undefined
          const input = current && home ? snapshots.get(home) : undefined
          const review = reviewActions(r, run, task, home, input, comparisons,latest.runs,view)
          if (run.blocker === 'access') return review
          if (active(r) && !pending.has(r.id)) {
            run.phase = 'blocked'
            run.blocker = 'interrupted'
            run.reason = '执行已中断，请核对原作业并恢复授权。已写回的工程不重复写入。'
          } else if (r.phase === 'passed' && (!session || !current || !validPass(board, session, r, current, view))) {
            run.phase = 'blocked'
            run.blocker = run.blocker==='changed' || (session && current && r.validated !== current) ? 'changed' : 'receipt'
            run.reason = '受测版本、任务或验收依据有变化，需要重新复验。'
          }
          return run
        })
      response.authorized = !!response.config && view.acs.length > 0 &&
        view.acs.every(c => response.authorizedClauses!.includes(c.id) &&
          hash(verified.get(grants.get(runId(key, c.id))!)?.config ?? null) === hash(response.config))
      return Object.assign(response, preparationView(ctx, key, allowed))
    })
  registerProgressDetails(app,ctx,path)
  app.get(path, route(false))
  app.post(path, route(true))
}
