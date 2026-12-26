import {
  attemptFinished,
  isPrivatePlan,
  reviewConflict,
  type BoardDelivery,
  type BoardState,
  type Work,
} from '../../../protocol/acceptance-board.js'
import { applyBoard } from './acceptance-board.js'
import { pending, permitted, type BoardContext } from './board-context.js'
import { bind, subset } from './board-scope.js'
import { conflict, fingerprint, inaccessible } from './team-protocol.js'

export type DeliveryTarget = { spec: string; version: string; clause: string; primary?: string }
export type DeliveryInspection = {
  action: 'create' | 'resume' | 'done' | 'blocked'
  task?: string
  reason?: string
  run?: string
  existing?: boolean
}
type Start = DeliveryTarget & {
  run: string
  channel: string
  bot: string
  projects: string[]
  /** Internal only. The controller reconciled prior jobs and started a new cycle after manual handoff. */
  carry?: true
}
type Finish = {
  task: string
  run: string
  clause: string
  status: Exclude<BoardDelivery['status'], 'running'>
  evidence?: string[]
  reason?: string
}

function blocked(reason: string, task?: string, run?: string): DeliveryInspection {
  return { action: 'blocked', task, reason, run }
}

function owned(ctx: BoardContext, task: Work) {
  return (
    !ctx.shared &&
    !task.shared &&
    !task.originLink &&
    !task.remoteOrigin &&
    !task.unsynced &&
    !task.hidden &&
    !isPrivatePlan(task) &&
    task.owner === ctx.actor &&
    task.creator === ctx.actor &&
    permitted(ctx, task, 'view') &&
    permitted(ctx, task, 'manage')
  )
}

function obstacle(ctx: BoardContext, state: BoardState, task: Work) {
  if (task.blocked || task.needsAcceptance || task.signoffs || task.completion || task.responsibility === '独立审查')
    return '原任务另有验收或交付约定，请先核对。'
  if (task.dispatchRequest || task.dispatchTarget || task.question || task.decisions.some((d) => pending(d, ctx.now)))
    return '原任务仍有待核实的派发、确认或答复。'
  if (task.attempts.some((a) => !attemptFinished(a.status) || a.cleared)) return '原作业未结束或退出情况无法核实。'
  if (task.parent || state.tasks.some((t) => t.parent === task.id && t.stage !== '已结束'))
    return '原任务有上下级分工，请先核对交付范围。'
  if (task.manualActor && task.manualActor !== ctx.actor) return '原人工执行者已变化。'
  const scope = task.scope
  if (!scope || ctx.reader(scope.spec)?.version !== scope.version || bind(ctx, scope, '')?.basis !== scope.basis)
    return '原任务条款或版本已变化。'
}

// Resolve one AC at a time. A linked FR is a way to find it, never a second execution identity.
function inspect(ctx: BoardContext, state: BoardState, target: DeliveryTarget, start?: Start): DeliveryInspection {
  const { spec, version, clause } = target
  if (ctx.shared) return blocked('请在本机工程推进。')
  const view = ctx.reader(spec)
  if (!view || view.specId !== spec || !version || view.version !== version)
    return blocked('规格版本已变化，请重新核对。')
  const primary = target.primary || view.acs.find((c) => c.id === clause)?.frRefs?.[0] || ''
  const scope = bind(ctx, { spec, version, clauses: [clause], primary }, '')
  if (!scope) return blocked('无法核对条款归属。')
  const matches = state.tasks.filter(
    (t) =>
      !isPrivatePlan(t) &&
      t.scope?.spec === spec &&
      t.scope.version === version &&
      t.scope.path === scope.path &&
      t.scope.clauses.includes(clause)
  )
  const open = matches.filter((t) => t.stage !== '已结束')
  if (open.length > 1) return blocked('同一条款有多个未结束任务，请先核对分工。')
  const row = (t: Work) => t.delivery?.find((d) => d.version === version && d.clause === clause)
  const passed = (t: Work) => row(t)?.status === 'passed' && !!row(t)?.evidence.length
  const current = open[0] ?? matches.findLast((t) => owned(ctx, t) && t.result === '成功' && passed(t))
  if (!current) return { action: 'create' }
  if (!owned(ctx, current)) return blocked('已有任务不在本次接续权限内。')
  const prior = row(current)
  const reason = obstacle(ctx, state, current)
  if (reason) return blocked(reason, current.id, prior?.run)
  if (passed(current)) return { action: 'done', task: current.id, run: prior!.run }
  if (prior?.status === 'running' && start?.run !== prior.run)
    return blocked('Bot 已在推进该条款。', current.id, prior.run)
  if (start) {
    if (
      !subset(current.projects, start.projects) ||
      (current.channel && current.channel !== start.channel) ||
      (current.executor && current.executor !== 'human' && current.executor !== start.bot) ||
      reviewConflict(state.tasks, current, start.bot)
    )
      return blocked('原任务的工程、频道或执行者与本次分工不同。', current.id, prior?.run)
  }
  return { action: 'resume', task: current.id, run: prior?.run, existing: prior?.status === 'running' }
}

export function inspectDelivery(ctx: BoardContext, state: BoardState, target: DeliveryTarget): DeliveryInspection {
  try {
    return inspect(ctx, state, target)
  } catch (error) {
    return blocked(error instanceof Error ? error.message : '当前条款无法核实。')
  }
}

// The owning store serializes this transition together with the corresponding run record.
// History is append-only. The compact per-clause projection only shows the latest run.
function record(task: Work, entry: BoardDelivery, label: string) {
  task.delivery = [...(task.delivery ?? []).filter((d) => d.clause !== entry.clause), entry]
  const total = task.scope!.clauses.length
  const passed = task.delivery.filter((d) => d.status === 'passed').length
  const running = task.delivery.some((d) => d.status === 'running')
  const issue = task.delivery.find((d) => d.status !== 'running' && d.status !== 'passed')
  const count = passed + '/' + total + ' 条已通过'
  task.revision++
  task.log.push({ at: entry.at, by: entry.bot, label: entry.clause + ' · ' + label, delivery: entry })
  if (passed === total) {
    task.stage = '已结束'
    task.result = '成功'
    task.next = 'Bot 复验通过 · ' + count
    task.delivered = entry.at
    task.lastEndedRevision = task.revision
    if (task.personal) task.reminderDone = true
  } else {
    delete task.result
    delete task.delivered
    task.stage = running || !issue ? '进行中' : '等待中'
    task.next = (running ? 'Bot 推进中' : issue?.reason || (issue ? '等待恢复推进' : '其余条款待推进')) + ' · ' + count
  }
}

export function startDelivery(ctx: BoardContext, state: BoardState, input: Start): DeliveryInspection {
  const { run, bot, channel, clause, spec, version } = input
  const projects = [...new Set(input.projects)]
  if (
    ctx.shared ||
    !run ||
    !bot ||
    bot === 'human' ||
    !channel ||
    !projects.length ||
    projects.some((p) => !ctx.can(ctx.actor, p, 'manage') || !ctx.can(ctx.actor, p, 'view'))
  )
    return blocked('请核对本机工程与 Bot 授权。')
  let plan: DeliveryInspection
  try {
    plan = inspect(ctx, state, input, input)
  } catch (error) {
    return blocked(error instanceof Error ? error.message : '当前条款无法核实。')
  }
  if (plan.action === 'blocked' || plan.action === 'done') return plan
  const view = ctx.reader(spec)!
  if (view.projectId && !projects.includes(view.projectId)) return blocked('本次授权未包含规格工程。')
  const taskKey = fingerprint(['board-delivery', ctx.actor, run])
  const prior = state.tasks.find(
    (t) => t.delivery?.some((d) => d.run === run) || t.log.some((l) => l.delivery?.run === run)
  )
  if (prior && prior.id !== plan.task) return blocked('原推进记录已变化，请刷新后再试。')
  if (prior && !prior.delivery?.some((d) => d.run === run && d.clause === clause)) {
    // Manual assignment clears the entire projection. Another AC on the same task
    // may already have restarted, so check the last entry for this clause alone.
    const last = prior.log.findLast((l) => l.delivery?.clause === clause)?.delivery
    if (
      !input.carry ||
      !last ||
      last.run !== run ||
      last.version !== version ||
      last.status === 'running' ||
      prior.delivery?.some((d) => d.clause === clause || d.run === run)
    )
      return blocked('原分工已变更，请核对原任务与作业后继续。')
  }
  if (plan.existing) return plan
  let task = state.tasks.find((t) => t.id === plan.task)
  if (plan.action === 'create') {
    if (state.tasks.some((t) => t.id === taskKey) || state.receipts.some((r) => r.key === taskKey))
      return blocked('原任务已经登记，请核实推进记录。')
    const ac = view.acs.find((c) => c.id === clause)!
    const title = /(?:AC|FR)-|旧版|上版|历史版本/i.test(ac.title)
      ? '推进并验收 ' + clause
      : clause + ' ' + ac.title.slice(0, 120)
    const id = applyBoard(ctx, state, {
      key: taskKey,
      task: '',
      revision: 0,
      action: {
        kind: 'create',
        spec,
        version,
        primary: input.primary || ac.frRefs![0],
        clauses: [clause],
        personal: false,
        owner: ctx.actor,
        projects,
        channel,
        initialBot: bot,
        parent: '',
        title,
        product: '按本版验收条件完成实现与复验，并保留验证依据。',
        responsibility: '实现',
        needsAcceptance: false,
      },
    })
    task = state.tasks.find((t) => t.id === id)!
  }
  if (!task) return blocked('原任务已变化。')
  const manual = task.executor === 'human'
  task.channel = channel
  task.executor = bot
  task.projects = projects
  delete task.manualActor
  record(
    task,
    { run, bot, channel, clause, version, status: 'running', at: ctx.now, evidence: [] },
    manual ? 'Bot 接续本人复验' : plan.action === 'create' ? 'Bot 开始推进' : 'Bot 继续推进'
  )
  return { action: plan.action, task: task.id, run }
}

/** Internal only. The route supplies verifier references from its trusted run ledger, never a browser command. */
export function finishDelivery(ctx: BoardContext, state: BoardState, input: Finish): Work {
  const { clause, run, status } = input
  const task = state.tasks.find((t) => t.id === input.task)
  if (!task || !owned(ctx, task)) inaccessible()
  const last = task.delivery?.find((d) => d.clause === clause)
  if (
    !last ||
    last.run !== run ||
    last.bot !== task.executor ||
    last.channel !== task.channel ||
    last.version !== task.scope?.version ||
    !task.scope.clauses.includes(clause)
  )
    conflict('推进任务、执行者或范围已变化，原结果不能写回。')
  const evidence = [...new Set(input.evidence?.map((e) => e.trim()).filter(Boolean) ?? [])]
  const reason = input.reason?.trim()
  if (last.status === status && last.reason === reason && fingerprint(last.evidence) === fingerprint(evidence))
    return task
  const expired = last.status === 'passed' && status === 'blocked'
  if ((!expired && last.status !== 'running') || (task.stage === '已结束' && (!expired || task.result !== '成功')))
    conflict('原推进已暂停或结束，请核对最新结果。')
  if (status === 'passed') {
    if (!evidence.length) conflict('缺少本条款的复验证据。')
    const reason = obstacle(ctx, state, task)
    if (reason) conflict(reason)
  }
  const labels = { passed: 'Bot 复验通过', blocked: '推进受阻', failed: '复验未通过', paused: '推进已暂停' }
  record(task, { ...last, status, at: ctx.now, evidence, reason }, labels[status] + (reason ? ' · ' + reason : ''))
  return task
}
