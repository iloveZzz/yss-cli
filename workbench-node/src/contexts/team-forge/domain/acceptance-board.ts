import { active, canFinishManually, delivering, deliveryProjection, pending, permitted, type BoardContext } from './board-context.js'
import { confirmed, currentProof, fullySigned, settle, validateScope } from './board-signoff.js'
export { pending, permitted, type BoardContext } from './board-context.js'
import { linkReferencedProducts } from './board-adoption.js'
export { command } from './board-command.js'
import { awaitingBotStart, attemptFinished, attemptHalted, repairCount, reviewConflict, branchKey, isAdoptionProduct, supersedes, previewableSelf, resumeBeforeFinish } from '../../../protocol/acceptance-board.js'
import type { BoardCommand, BoardState, Decision, Scope, Work } from '../../../protocol/acceptance-board.js'
import { bind, conditionsChanged, currentScope, impact, precheckFinding, subset } from './board-scope.js'
import { available, claimScope, isDeliveryHistory, overlapReason, owned } from './board-ownership.js'
export { impact, removed } from './board-scope.js'
import { conflict, fingerprint, inaccessible } from './team-protocol.js'

function contains(parent: Work, child: Work) {
  const a = parent.scope,
    b = child.scope
  return (
    parent.personal === child.personal &&
    parent.channel === child.channel &&
    subset(child.projects, parent.projects) &&
    (!a
      ? !parent.personal || !b
      : b &&
        a.spec === b.spec &&
        a.version === b.version &&
        (!parent.personal || a.primary === b.primary) &&
        (a.clauses.length
          ? subset(b.clauses, a.clauses) && b.clauses.length
          : b.primary === a.primary &&
            b.lines.filter((line) => b.clauses.includes(line.id)).every((line) => line.frRefs?.includes(a.primary))))
  )
}
// Persist invalidation so that restoring an older file cannot reactivate a saved answer.
export function reconcileRequests(ctx: BoardContext, state: BoardState) {
  let changed = false
  for (const t of state.tasks) {
    const requests = t.decisions.filter((d) => (!d.invalid || d.reuseAfterExit) && !d.receivedAt)
    if (!requests.length || !permitted(ctx, t, 'view')) continue
    const { blocked } = impact(ctx, t.scope)
    let updated = false
    for (const d of requests) {
      if (d.reuseAfterExit) {
        if (blocked !== conditionsChanged && (!d.expires || Date.parse(d.expires) > Date.parse(ctx.now)) &&
          permitted(ctx, t, 'decide', d.to)) continue
        delete d.reuseAfterExit
        d.invalid = '中断后的答复已不适用'
      } else if (!pending(d, ctx.now)) d.invalid = '已过期'
      else if (blocked === conditionsChanged) d.invalid = '适用条件已变化'
      else if (d.review && t.scope && !blocked) {
        const proof = state.tasks
          .filter((w) => (w === t || w.parent === t.id) && permitted(ctx, w, 'view'))
          .flatMap((w) => w.proofs)
          .find((p) => p.id === d.review!.proof)
        if (proof && ctx.reader(t.scope.spec)?.evidence.some((row) => supersedes(row, {...proof, clauses:d.review!.clauses}))) d.invalid = '受测材料已更新'
      }
      if (d.invalid) updated = true
    }
    if (!updated) continue
    changed = true
    t.revision++
    t.stage = '待确认'
    t.next = '重新核实业务请求'
    waiting(t, ctx.now)
  }
  return changed
}

export function visible(ctx: BoardContext, state: BoardState): Work[] {
  const allowed = state.tasks.filter((t) => permitted(ctx, t, 'view'))
  const ids = new Set(allowed.map((t) => t.id))
  const verified = new Map(allowed.map((t) => [t.id, t.proofs.filter((p) => ctx.verify(p, t))]))
  const findings = new Set([...verified.values()].flat().map((p) => p.id))
  return allowed.map((t) => {
    const manage = permitted(ctx, t, 'manage') && [t.owner, t.creator].includes(ctx.actor)
    const status = impact(ctx, t.scope)
    const parallel = t.stage === '等待中' && !status.blocked && allowed.some(w =>
      w.parent === t.id && w.stage === '进行中' && !w.hidden && !impact(ctx,w.scope).blocked)
    const rows = t.scope && verified.get(t.id)!.length ? ctx.reader(t.scope.spec)?.evidence : undefined
    const proofs = verified.get(t.id)!.map((p) => {
      const target = rows?.find((r) => r.id === p.id && r.version === p.version)?.target
      return target ? { ...p, target } : p
    })
    const reviewed = (d: NonNullable<Decision['review']>) =>
      allowed.some(
        (w) =>
          (w === t || w.parent === t.id) &&
          w.scope?.spec === t.scope?.spec &&
          verified.get(w.id)?.some((p) => p.id === d.proof && p.version === d.version && subset(d.clauses, p.clauses)),
      )
    const decisions = t.decisions
      .filter((d) =>
        d.review
          ? reviewed(d.review) && (manage || d.to === ctx.actor || !!d.answer)
          : manage || (d.to === ctx.actor && permitted(ctx, t, 'decide')),
      )
      .map((d) => (d.expires && Date.parse(d.expires) <= Date.parse(ctx.now) && !d.receivedAt ? { ...d, invalid: '已过期' } : d))
    const links = t.links
      .filter((l) => findings.has(l.finding) && proofs.some((p) => p.id === l.product && p.job === l.job))
      .map((l) => (manage ? l : { ...l, changes: [] }))
    return {
      ...t,
      ...status,
      ...(parallel ? {stage:'进行中' as const, next:'下级工作进行中 · 另有待处理事项'} : {}),
      shared: ctx.shared,
      deliveryHistory: isDeliveryHistory(ctx, state, t) || undefined,
      dispatchTarget: t.creator === ctx.actor ? t.dispatchTarget : undefined,
      dispatchRequest: t.creator === ctx.actor ? t.dispatchRequest : undefined,
      manualActor: undefined,
      canResumeSelf: manage && !status.blocked && canResumeSelf(ctx, t) && available(ctx, state, t),
      canDispatch: manage && t.stage === '待开始' && t.creator === ctx.actor && !!t.executor && t.executor !== 'human' &&
        !t.hidden && !status.blocked && !active(t) && !t.decisions.some(d => pending(d,ctx.now)) &&
        !reviewConflict(state.tasks,t,t.executor) && available(ctx, state, t),
      signoffs: manage ? t.signoffs : undefined,
      confirmed: manage && t.needsAcceptance && !status.blocked ? confirmed(ctx, allowed, t) : undefined,
      parent: ids.has(t.parent) ? t.parent : '',
      decisions,
      // Let the owner withdraw an open review even if its supporting material is no longer readable.
      unavailableReview: manage ? t.decisions.find((d) => d.review && pending(d, ctx.now) && !reviewed(d.review))?.id : undefined,
      links,
      proofs,
      ...deliveryProjection(ctx, t, manage),
      attempts: t.attempts.map((a) =>
        ctx.shared && t.creator !== ctx.actor ? { ...a, conversation: '', skills: [], delegation: undefined } : a,
      ),
    }
  })
}
function checkParent(ctx: BoardContext, tasks: Work[], task: Work, parent: string) {
  const visited = new Set([task.id])
  while (parent) {
    const up = tasks.find((t) => t.id === parent)
    if (
      !up ||
      visited.has(parent) ||
      !permitted(ctx, up, 'manage') ||
      !contains(up, task) ||
      ![up.owner, up.creator].includes(ctx.actor)
    )
      conflict('上级不可承接、范围越界或存在循环。')
    visited.add(parent)
    parent = up.parent
  }
}
function checkMove(ctx: BoardContext, tasks: Work[], root: Work, move: Extract<BoardCommand['action'], { kind: 'move' }>) {
  if (move.parent === root.parent) conflict('位置未变化。')
  const target = tasks.find(w => w.id === move.parent)
  if (move.parent && (!target || !permitted(ctx, target, 'manage') || !target.personal ||
      impact(ctx, target.scope).blocked || (move.targetRevision !== undefined && move.targetRevision !== target.revision)))
    conflict('上级已变化或不可用，请重新选择。')
  checkParent(ctx, tasks, root, move.parent)
  const children = new Map<string, Work[]>()
  for (const t of tasks) {
    if (!children.has(t.parent)) children.set(t.parent, [])
    children.get(t.parent)!.push(t)
  }
  const seen = new Set([root.id])
  const pending = [root]
  while (pending.length) {
    const parent = pending.pop()!
    for (const child of children.get(parent.id) ?? []) {
      if (seen.has(child.id) || !permitted(ctx, child, 'manage') || !contains(parent, child) ||
          impact(ctx, child.scope).blocked || (target && !contains(target, child)))
        conflict('下级范围已变化或不可用，请重新核对。')
      seen.add(child.id)
      pending.push(child)
    }
  }
  seen.delete(root.id)
  const expected = move.descendants && new Set(move.descendants)
  if (expected && (seen.size !== expected.size || [...seen].some(id => !expected.has(id))))
    conflict('随行下级已变化，请重新核对。')
}
function checkReviewer(state: BoardState, t: Work, executor: string) {
  if (reviewConflict(state.tasks,t,executor)) conflict('同一交付范围的实现者不能独立审查。')
}
function canResumeSelf(ctx: BoardContext, t: Work) {
  // In a shared board the creator may change the owner while a human
  // is working. Assignment alone does not prove who actually took over.
  return t.stage === '已结束' && t.owner === ctx.actor && t.executor === 'human' &&
    (!ctx.shared || t.manualActor === ctx.actor) &&
    !t.hidden && !t.unsynced && !t.blocked && !t.dispatchRequest && !t.question &&
    !active(t) && !t.decisions.some(d => pending(d, ctx.now)) && currentScope(ctx, t)
}
function reopen(t: Work, actor: string, now: string) {
  t.lastEndedRevision = t.revision
  delete t.delivery
  if (t.delivered) t.log.push({ at: now, by: actor, label: '上轮工程交付 · ' + t.delivered })
  delete t.delivered
  delete t.result
  for (const d of t.decisions) if (d.review) d.previousRound = true
}
function invalidate(task: Work, reason: string) {
  for (const d of task.decisions) if (!d.receivedAt && !d.invalid) d.invalid = reason
}
function waiting(task: Work, now: string) {
  const open = task.decisions.filter((d) => pending(d, now))
  const request = open.find((d) => d.review) ?? open[0]
  if (!request) return
  if (!request.review && task.attempts.some(a => ['running','queued'].includes(a.status))) {
    task.stage = '进行中'
    task.next = '执行中 · 另有待处理问题'
    return
  }
  if (!request.review && task.stage === '待确认' && ['interrupted', 'failed', 'stopped', 'recoveryRequired', 'canceled'].includes(task.attempts.at(-1)?.status ?? '')) return
  task.stage = request.review ? '待确认' : '等待中'
  task.next = request.answer ? '已保存，等待原端接收' : request.to + (request.review ? ' · 业务验收' : ' · 待答复')
}
/** Call inside the owning store's write transaction. The actor always comes from the session. */
export function applyBoard(ctx: BoardContext, state: BoardState, cmd: BoardCommand) {
  const { actor, now } = ctx
  const a = cmd.action
  const digest = fingerprint(cmd)
  const seen = state.receipts.find((r) => r.key === cmd.key && r.actor === actor)
  let t = state.tasks.find((t) => t.id === (seen?.task ?? cmd.task))
  if (seen) {
    if (!t || !permitted(ctx, t, 'view')) inaccessible()
    if (seen.digest !== digest) conflict('原请求与本次内容不同。')
    if (a.kind === 'answer' || a.kind === 'receive') {
      const d = t.decisions.find((q) => q.id === a.id && q.revision === a.decision)
      if (
        !d ||
        d.invalid ||
        (!d.receivedAt && !pending(d, now)) ||
        !permitted(ctx, t, d.review ? 'accept' : 'decide', d.to, d.review?.clauses)
      )
        inaccessible()
    }
    return seen.task
  }
  let label: string
  let finding: Work['log'][number]['finding']
  if (a.kind === 'create') {
    if (
      cmd.task ||
      cmd.revision ||
      !a.projects.length ||
      (ctx.shared && (a.personal || !a.channel)) ||
      (!ctx.shared && a.needsAcceptance) ||
      (a.personal && (a.owner !== actor || a.channel || a.needsAcceptance))
    )
      inaccessible()
    const parent = a.personal && a.parent ? state.tasks.find(w => w.id === a.parent) : undefined
    if (a.personal && a.parent && (!parent?.personal || !permitted(ctx, parent, 'manage'))) inaccessible()
    if (parent && (parent.stage === '已结束' || impact(ctx, parent.scope).blocked ||
        parent.scope?.primary !== a.primary || !a.clauses.length)) conflict('上级已变化，请核对上级范围。')
    const scope = bind(ctx, a, a.title + ' ' + a.product, !!parent)
    if (!scope?.clauses.length && a.needsAcceptance) conflict('工程维护按成果交接，业务签收须指定验收条款。')
    if (a.signoffs && !a.needsAcceptance) inaccessible()
    if (!!a.dispatchRequest !== !!a.dispatchTarget) inaccessible()
    if (a.dispatchRequest && (a.dispatchRequest !== cmd.key.replaceAll('-', '') || !a.initialBot || a.personal || a.startSelf)) inaccessible()
    if (a.completion && (a.startSelf || a.dispatchRequest || a.personal || a.needsAcceptance || a.responsibility !== '实现' ||
        scope?.clauses.length !== 1 || ctx.shared)) inaccessible()
    if (a.startSelf) {
      if (a.owner !== actor || a.parent || a.initialBot || a.needsAcceptance ||
          !scope?.clauses.length || ctx.reader(scope.spec)?.version !== scope.version) inaccessible()
    }
    const existing = claimScope(ctx, state, a, scope, cmd.key)
    if (existing) {
      state.receipts.push({ key: cmd.key, actor, digest, task: existing.id })
      return existing.id
    }
    t = {
      ...(a.dispatchRequest ? {dispatchRequest:a.dispatchRequest,dispatchTarget:a.dispatchTarget} : {}),
      ...(a.completion ? {completion:a.completion} : {}),
      signoffs: a.signoffs && validateScope(a.signoffs,scope),
      id: cmd.key,
      number: state.tasks.length + 1,
      revision: 0,
      parent: a.parent,
      title: a.title,
      product: a.product,
      owner: a.owner,
      projects: a.projects,
      personal: a.personal,
      reminderDone: false,
      channel: a.channel,
      scope,
      creator: actor,
      created: now,
      stage: '待开始',
      next: a.personal ? '个人提醒' : '待配置执行者',
      executor: '',
      needsAcceptance: a.needsAcceptance,
      responsibility: a.responsibility,
      attempts: [],
      decisions: [],
      proofs: [],
      links: [],
      log: [],
    }
    if (!permitted(ctx, t, 'manage') || !permitted(ctx, t, 'manage', a.owner) || !permitted(ctx, t, 'view', a.owner) || state.tasks.some((w) => w.id === cmd.key))
      inaccessible()
    checkParent(ctx, state.tasks, t, t.parent)
    label = '登记交付目标'
    if (a.initialBot) {
      if (!a.channel || a.personal || a.initialBot === 'human') inaccessible()
      checkReviewer(state, t, a.initialBot)
      t.executor = a.initialBot
      t.next = '待派发'
      label += ' · 已关联 ' + a.initialBot
    }
    if (a.startSelf) {
      t.executor = 'human'
      t.manualActor = actor
      t.stage = '进行中'
      t.next = '核对验收条件并记录结果'
      t.reminderDone = true
      label = '本人开始处理'
    }
    state.tasks.push(t)
  } else {
    if (!t || !permitted(ctx, t, 'view')) inaccessible()
    const manage = permitted(ctx, t, 'manage') && [t.creator, t.owner].includes(actor)
    if (a.kind !== 'answer' && !manage) inaccessible()
    if (t.hidden && a.kind !== 'share') inaccessible()
    if (t.personal && !['move', 'remind', 'stage', 'resumeSelf'].includes(a.kind)) inaccessible()
    if (delivering(t) && !['evidence', 'adopt', 'correct', 'remind'].includes(a.kind))
      conflict('Bot 正在推进该任务，请先暂停推进再调整。')
    const blocked = impact(ctx, t.scope).blocked
    if (
      blocked &&
      a.kind !== 'verifyExit' &&
      !(a.kind === 'attempt' && t.attempts.some((r) => r.job === a.attempt.job) && attemptHalted(a.attempt.status)) &&
      !['bind', 'share', 'evidence', 'redirect', 'remind'].includes(a.kind) &&
      !(a.kind === 'stage' && (a.result === '取消' || a.stage === '等待中'))
    )
      conflict(blocked)
    if (a.kind !== 'answer' && cmd.revision !== t.revision) conflict('任务已变化，请重新核对。')
    const live = t.decisions.filter((d) => pending(d, now))
    const ended = t.stage === '已结束'
    if (
      ended &&
      !(a.kind === 'attempt' && attemptHalted(a.attempt.status)) &&
      a.kind !== 'verifyExit' &&
      !['stage', 'resumeSelf', 'submit', 'share', 'correct', 'evidence', 'adopt', 'remind', 'move'].includes(a.kind)
    )
      conflict('请先明确续办原目标。')
    // Existing receipts may still arrive while resolving a legacy overlap.
    // Only taking on new work or reviving a finished inspection needs a slot.
    const claim = a.kind === 'resumeSelf' || a.kind === 'assign' || a.kind === 'attachBot' ||
      (a.kind === 'stage' && (a.stage === '待开始' || a.stage === '进行中')) ||
      (a.kind === 'attempt' && !t.attempts.some(r => r.job === a.attempt.job)) ||
      ((a.kind === 'submit' || a.kind === 'ask') && (ended || isDeliveryHistory(ctx, state, t)))
    if (claim && !available(ctx, state, t)) conflict(overlapReason)
    for (const d of t.decisions) {
      if (a.kind === 'owner' || a.kind === 'finding') continue
      if (!d.reuseAfterExit) continue
      const last = t.attempts.at(-1)
      if (a.kind === 'verifyExit' || (a.kind === 'assign' && a.executor === last?.bot) ||
          ['evidence', 'correct'].includes(a.kind)) continue
      delete d.reuseAfterExit
    }
    switch (a.kind) {
      case 'owner': {
        if (!ctx.shared || t.personal || t.hidden || t.dispatchRequest || t.owner === a.owner || live.length ||
            active(t) || !permitted(ctx,t,'manage',a.owner) || !permitted(ctx,t,'view',a.owner))
          conflict('请核对负责人权限、待处理请求及执行状态。')
        label = '变更负责人 · ' + t.owner + ' → ' + a.owner
        t.owner = a.owner
        delete t.manualActor
        break
      }
      case 'defineSignoffs': {
        if (!ctx.shared || !t.needsAcceptance || t.signoffs || active(t) || live.length || t.owner !== actor) inaccessible()
        t.signoffs = validateScope(a.signoffs,t.scope)
        settle(ctx,state,t)
        label = '补明签收范围'
        break
      }
      case 'move':
        if (!t.personal) inaccessible()
        checkMove(ctx, state.tasks, t, a)
        t.parent = a.parent
        label = '调整个人计划上级'
        break
      case 'remind':
        if (!t.personal || ended) inaccessible()
        t.reminderDone = a.done
        label = a.done ? '已处理提醒' : '恢复提醒'
        break
      case 'bind': {
        if (active(t)) conflict('请先核实原执行退出。')
        const scope = bind(ctx, a, '')
        if (!scope) conflict('请核实新范围。')
        // Validate the complete proposed tree before mutating even one record.
        const changes = new Map<Work, Scope>([[t,scope]])
        const entries = a.descendants ?? []
        if (entries.length) {
          if (scope.spec !== t.scope?.spec || scope.version !== ctx.reader(scope.spec)?.version)
            conflict('子树只能更正至同一规格的当前版。')
          for (const node of changes.keys()) {
            for (const child of state.tasks.filter(c=>c.parent===node.id)) {
              const entry=entries.find(d=>d.id===child.id)
              if (!child.scope || changes.has(child) || child.scope.spec!==scope.spec ||
                  !entry || entry.revision!==child.revision || active(child) || child.stage==='已结束' ||
                  !permitted(ctx,child,'manage') || ![child.owner,child.creator].includes(actor))
                conflict('下级范围、权限或执行状态已变化，请重新核实。')
              const target = bind(ctx, { ...child.scope, version: scope.version }, '', child.personal)
              if (!target) conflict('请核实下级范围。')
              changes.set(child,target)
            }
          }
          if(entries.length!==changes.size-1) conflict('更正预览已变化。')
        }
        const proposed = state.tasks.map(w=> changes.has(w) ? {...w,scope:changes.get(w)} : w)
        for(const [original,value] of changes) {
          const next={...original,scope:value}
          if (!available(ctx, { ...state, tasks: proposed }, next)) conflict(overlapReason)
          if(original.signoffs) validateScope(original.signoffs,value)
          checkParent(ctx,proposed,next,next.parent)
          if(proposed.some(c=>c.parent===next.id && !contains(next,c))) conflict('新范围不能承接已有子项。')
        }
        for(const [original,value] of changes) {
          original.log.push({ at: now, by: actor, label:'原范围', scope:original.scope })
          invalidate(original,'范围已变化')
          original.scope=value
          original.executor=''
          delete original.manualActor
          delete original.delivery
          original.next='重新核实执行与授权'
          original.stage='待开始'
          if(original!==t) {
            original.revision++
            original.log.push({at:now,by:actor,label:'更正范围 · '+a.reason,scope:value})
          }
        }
        label = '更正范围 · ' + a.reason
        break
      }
      case 'resumeSelf':
        if (!canResumeSelf(ctx, t)) conflict('负责人、执行状态或原范围已变化，请重新核对。')
        reopen(t, actor, now)
        t.stage = '进行中'
        t.next = '本人继续处理，核对范围并记录本轮结果'
        label = '由本人继续处理'
        break
      case 'attachBot':
        if (ctx.shared || t.creator !== actor || t.channel || t.executor || t.parent ||
            state.tasks.some(w => w.parent === cmd.task) || t.stage !== '待开始' || t.dispatchRequest ||
            t.attempts.length || live.length || t.unsynced || t.completion || a.executor === 'human' ||
            !currentScope(ctx, t) || !/^[a-f0-9]{32}$/.test(cmd.key.replaceAll('-', '')))
          conflict('请核对原任务、上下级范围、待处理请求及执行状态。')
        checkReviewer(state, t, a.executor)
        t.channel = a.channel
        t.executor = a.executor
        t.next = '待确认只读执行'
        label = '关联频道与助手 · ' + a.channel + ' · ' + a.executor
        break
      case 'finding':
        if (!owned(ctx, t)) inaccessible()
        finding = precheckFinding(ctx, t, a)
        label = a.clause + (a.category === 'counterexample' ? ' · 预验收反例 · ' : ' · 补充实测 · ') + a.observation
        break
      case 'stage':
        if (a.stage === t.stage && previewableSelf(t) && t.manualActor === actor)
          conflict('任务已经是「' + t.stage + '」，请选择其他状态。')
        if (a.result === '成功' && !canFinishManually(ctx, t))
          conflict('仍有未通过的验收条款，请先完成复验。')
        if (awaitingBotStart(t) && a.result !== '取消' && a.result !== '未达成')
          conflict('Bot 还未开始执行。请先确认派发，或在配置与派发中选择人工接管。')
        if (a.result === '成功' && t.completion && (!ctx.verifiedJob || ctx.verifiedJob !== t.attempts.at(-1)?.job))
          conflict('还未取得本轮约定的核验凭证。')
        if (resumeBeforeFinish(t) && a.result === '成功') conflict('请先解除等待，再确认完成。')
        if (active(t) && a.result !== '取消' && (a.stage !== '等待中' || t.attempts.some(r =>
            attemptHalted(r.status) && !attemptFinished(r.status)))) conflict('原执行尚未核清退出。')
        if ((ended && a.stage !== '待开始') || (a.stage === '已结束') !== !!a.result) conflict('请核实结束原因或明确续办。')
        if (a.result === '成功' && (live.length || (t.needsAcceptance && state.tasks.some(w => w.parent === cmd.task && w.stage !== '已结束')) || (t.needsAcceptance &&
            (t.stage !== '待确认' || !fullySigned(t, confirmed(ctx, state.tasks, t))))))
          conflict('仍需完成人工验收或处理有效请求。')
        if (live.length && !a.result) conflict('请先处理有效请求。')
        if (a.result) invalidate(t, a.result)
        if (ended) {
          reopen(t, actor, now)
          t.executor = ''
          delete t.manualActor
        }
        if (t.executor === 'human' && a.stage === '进行中') t.manualActor = actor
        t.result = a.result
        if (a.result === '成功' && !t.needsAcceptance) t.delivered = now
        t.stage = a.stage
        t.next = a.reason
        label = (a.result ?? a.stage) + ' · ' + a.reason
        break
      case 'verifyExit': {
        const old = t.attempts.find((r) => r.job === a.job)
        if (actor !== t.creator) inaccessible()
        if (!old || old.status !== 'interrupted') conflict('请在原工作台核对已中断的尝试。')
        old.status = 'verifiedExit'
        for (const d of live) if (d.job === a.job) d.invalid = '原轮次已核实退出'
        if (!ended) {
          t.stage = '待确认'
          t.next = '确认接手或续办'
        }
        label = '核实退出和影响 · ' + a.reason
        break
      }
      case 'assign':
        checkReviewer(state, t, a.executor)
        if (active(t) || live.length) conflict('原执行退出、结果或请求尚未核清。')
        t.executor = a.executor
        delete t.manualActor
        delete t.delivery
        t.stage = '待开始'
        t.next = a.executor === 'human' ? '由负责人安排人工处理' : '待派发'
        label = '交接给 ' + a.executor + ' · ' + a.reason
        break
      case 'attempt': {
        if (actor !== t.creator || !a.attempt.projects.length || !subset(a.attempt.projects, t.projects)) inaccessible()
        const previous = t.attempts.find((r) => r.job === a.attempt.job)
        if (previous && (previous.bot !== a.attempt.bot || previous.conversation !== a.attempt.conversation)) inaccessible()
        const clause = a.attempt.repairClause
        const rounds = a.attempt.repairRounds
        if ((rounds !== undefined || previous?.repairRounds !== undefined) &&
            (rounds === undefined || !clause || rounds < (previous?.repairRounds ?? 0) ||
              repairCount(t, clause) - (previous?.repairRounds ?? 0) + rounds > 3))
          conflict('返修轮次与原任务不一致。')
        if (previous && previous.repairClause !== clause) conflict('原轮次的返修范围不能更改。')
        if (clause && !previous && (t.responsibility !== '实现' || !t.scope?.clauses.includes(clause) ||
            repairCount(t,clause) >= 3 || a.attempt.permission !== 'requestEdit')) conflict('返修范围、权限或剩余次数不符，请人工核实。')
        if (!previous) checkReviewer(state,t,a.attempt.bot)
        if (!previous && (t.stage !== '待开始' || active(t) || live.length || !t.executor || t.executor !== a.attempt.bot))
          conflict('执行者、授权或原尝试待核实。')
        if (previous && attemptFinished(previous.status)) conflict('原执行已留存。')
        if (previous?.status === 'recoveryRequired' && !['interrupted', 'failed'].includes(a.attempt.status))
          conflict('请在原工作台先核实待恢复作业。')
        if (previous?.status === 'interrupted') conflict('请先核实已中断尝试的实际结果。')
        if (previous) Object.assign(previous, a.attempt)
        else t.attempts.push(a.attempt)
        label = a.attempt.actor + ' · ' + a.attempt.status
        if (attemptHalted(a.attempt.status)) {
          for (const d of live) if (d.job === a.attempt.job) {
            d.invalid = '原轮次已结束或中断'
            if (a.attempt.status === 'interrupted' && d.answer && !ended && !blocked &&
                permitted(ctx, t, 'decide', d.to)) d.reuseAfterExit = true
          }
        }
        if (ended) break
        const failed = attemptHalted(a.attempt.status) && a.attempt.status !== 'completed'
        const complete = a.attempt.status === 'completed'
        t.stage = failed || complete ? '待确认' : a.attempt.status === 'waitingInput' ? '等待中' : '进行中'
        t.next = failed ? '核实执行异常与退出' : complete ? '审阅成果并交接' : t.stage === '等待中' ? '等待原轮次输入' : '执行中'
        if (complete && t.completion) t.next = t.completion==='writeback' ? '核对候选验证与写回回执' : '核对候选验证凭证'
        if (clause && (complete || failed) && repairCount(t,clause) >= 3)
          t.next = failed ? '返修次数已用尽，请人工核实退出与影响' : '请核实复验结果，仍未通过请转人工'
        break
      }
      case 'ask': {
        if (
          (ctx.shared && actor !== t.creator) ||
          !permitted(ctx, t, 'decide', a.to) ||
          (a.expires && Date.parse(a.expires) <= Date.parse(now)) ||
          !!a.job !== !!a.input ||
          (a.job && !t.attempts.some((r) => r.job === a.job && r.status === 'waitingInput'))
        )
          inaccessible()
        const prior = t.decisions.filter((d) => d.id === a.id)
        if (prior.some((d) => d.review || pending(d, now)) || live.some((d) =>
          a.input ? d.input === a.input : !d.input && !d.review && d.question === a.question &&
            d.to === a.to && JSON.stringify(d.options) === JSON.stringify(a.options)))
          conflict('已有相同请求。')
        t.decisions.push({
          id: a.id,
          to: a.to,
          revision: prior.length + 1,
          question: a.question,
          options: a.options,
          at: now,
          expires: a.expires,
          job: a.job,
          input: a.input,
        })
        label = '转问 ' + a.to
        break
      }
      case 'redirect': {
        const d = live.find((q) => q.id === a.id)
        if (!d || (d.review && a.to) || (a.to && !permitted(ctx, t, 'decide', a.to))) inaccessible()
        d.invalid = a.to ? '已改派' : '已撤回'
        if (a.to)
          t.decisions.push({
            ...d,
            revision: d.revision + 1,
            at: now,
            to: a.to,
            answer: undefined,
            reason: undefined,
            answeredAt: undefined,
            invalid: undefined,
          })
        t.stage = '待确认'
        t.next = '重新核对请求'
        label = d.invalid
        break
      }
      case 'answer':
      case 'receive': {
        const d = t.decisions.find((q) => q.id === a.id && q.revision === a.decision)
        if (
          !d ||
          d.invalid ||
          (d.expires && Date.parse(d.expires) <= Date.parse(now)) ||
          !permitted(ctx, t, d.review ? 'accept' : 'decide', d.to, d.review?.clauses)
        )
          inaccessible()
        if (a.kind === 'receive') {
          if (
            !d.answer ||
            d.review ||
            actor !== t.creator ||
            d.receivedAt ||
            (d.job && !t.attempts.some((r) => r.job === d.job && r.status === 'waitingInput'))
          )
            conflict('原请求不可接续。')
          d.receivedAt = now
          t.stage = d.job ? '进行中' : '待确认'
          t.next = d.job ? '已接续原轮次' : '已收到答复，核对下一步'
          if (!d.job && t.needsAcceptance && fullySigned(t, confirmed(ctx, state.tasks, t))) settle(ctx,state,t)
          label = '原端已接收'
          break
        }
        if (actor !== d.to || !d.options.includes(a.answer)) inaccessible()
        if (d.answer) {
          if (d.answer === a.answer && d.reason === a.reason) {
            state.receipts.push({ key: cmd.key, actor, digest, task: t.id })
            return t.id
          }
          conflict('已有有效答复，不能覆盖。')
        }
        if (d.review) {
          if (cmd.revision !== t.revision || d.review.version !== t.scope?.version) conflict('送验内容已变化。')
          const p = currentProof(ctx, state.tasks, t, d.review.proof,d.review.clauses)
          if (!p || p.scenario !== d.review.branch || p.combination !== d.review.combination) conflict('受测组合已变化。')
          const pass = a.answer === '确认此分支'
          if (!pass && !a.reason) conflict('请填写退回理由。')
          d.receivedAt = now
          d.answer = a.answer
          if (pass) settle(ctx,state,t)
          else {
            t.stage = '待确认'
            t.result = undefined
            t.next = '补充材料并重新送验'
          }
        }
        d.answer = a.answer
        d.reason = a.reason
        d.answeredAt = now
        label = d.review ? a.answer : '答复已保存'
        break
      }
      case 'submit': {
        if (active(t) || live.length || (ended && t.result !== '成功')) conflict('请先核实当前交付与请求。')
        const p = currentProof(ctx, state.tasks, t, a.proof, a.clauses)
        if (!p) conflict('缺少当前组合、场景和条款可核实的实测通过记录。')
        const clauses = a.clauses ?? p.clauses
        const item = {branch:a.branch, clauses}
        const target = branchKey(item)
        if (p.scenario !== a.branch || !permitted(ctx, t, 'accept', a.to, clauses)) inaccessible()
        if (t.signoffs && !t.signoffs.some(i => branchKey(i) === target) && !ended)
          conflict('送验范围与约定分支不一致。')
        if (!ctx.verify(p, t, a.to)) conflict('验收人无法核实该实测原件，请核对材料权限。')
        if (t.decisions.some((d) => d.id === cmd.key)) conflict('请求编号已使用，请重新核实。')
        const previous = t.decisions.filter((d) => d.review && branchKey(d.review) === target && d.review.version === p.version).at(-1)
        if (previous?.answer === '退回补充' && !a.supplement) conflict('请说明增补材料。')
        if (t.decisions.some((d) => d.review?.proof === p.id && branchKey(d.review) === target && d.answer === '确认此分支')) conflict('此分支已有意见。')
        if (!t.needsAcceptance) t.signoffs = [item]
        else if (ended && t.signoffs && !t.signoffs.some(i => branchKey(i)===target)) t.signoffs.push(item)
        t.decisions.push({
          id: cmd.key,
          to: a.to,
          revision: 1,
          at: now,
          question: a.branch,
          options: ['确认此分支', '退回补充'],
          review: {
            spec: t.scope?.spec,
            proof: p.id,
            branch: a.branch,
            combination: p.combination,
            uncovered: a.uncovered,
            supplement: a.supplement,
            clauses,
            version: p.version,
          },
        })
        t.needsAcceptance = true
        t.result = undefined
        label = '送验 · ' + a.branch
        break
      }
      case 'evidence':
        if (!permitted(ctx, t, 'report') || !ctx.verify(a.proof, t) || t.proofs.some((p) => p.id === a.proof.id)) inaccessible()
        t.proofs.push(a.proof)
        for (const owner of state.tasks.filter((w) => w.id === t!.id || w.id === t!.parent)) {
          for (const d of owner.decisions) {
            if (
              !d.review ||
              !pending(d, now) ||
              !state.tasks.some(
                (w) =>
                  (w === owner || w.parent === owner.id) && w.proofs.some((p) => p.id === d.review!.proof && supersedes(a.proof, {...p, clauses:d.review!.clauses})),
              )
            )
              continue
            d.invalid = '受测材料已更新'
            owner.stage = '待确认'
            owner.next = '核对新材料并重新送验'
            if (owner !== t) owner.revision++
          }
        }
        label = '关联原始观察'
        break
      case 'adopt': {
        const product = t.proofs.find((p) => p.job === a.job && p.id === a.product)
        const source = state.tasks.find((w) => w.proofs.some((p) => p.id === a.finding))
        if (
          ctx.shared ||
          !source ||
          !permitted(ctx, source, 'view') ||
          source.scope?.spec !== t.scope?.spec ||
          source.scope?.version !== t.scope?.version ||
          !source.proofs.some((p) => p.id === a.finding && p.job !== a.job && ctx.verify(p, source)) ||
          !t.attempts.some((r) => r.job === a.job && r.status === 'completed') ||
          !product || !isAdoptionProduct(product) || !ctx.verify(product, t)
        )
          conflict('须有明确引用和可核实成果。')
        if (t.links.some((l) => l.job === a.job && l.finding === a.finding && l.product === a.product)) return t.id
        t.links.push({ finding: a.finding, job: a.job, product: a.product, active: true, changes: [] })
        label = '关联采用'
        break
      }
      case 'correct': {
        const candidates = t.links.filter((l) => l.finding === a.finding && l.job === a.job && (!a.product || a.product === l.product))
        const link = candidates.length === 1 ? candidates[0] : undefined
        if (
          actor !== t.owner ||
          !link ||
          link.active === a.active ||
          !visible(ctx, state)
            .find((w) => w.id === cmd.task)
            ?.links.some((l) => l.finding === a.finding && l.job === a.job && l.product === link.product)
        )
          inaccessible()
        link.active = a.active
        link.changes.push({ at: now, by: actor, reason: a.reason })
        label = a.active ? '恢复采用' : '解除采用'
        break
      }
      case 'share':
        if (!ctx.shared || actor !== t.creator) inaccessible()
        t.hidden = !a.visible
        if (t.hidden) invalidate(t, '已撤回共享')
        label = a.visible ? '恢复共享' : '撤回共享'
        break
    }
    if (a.kind === 'attachBot') {
      t.dispatchTarget = { conversation: a.conversation, tag: a.tag }
      t.dispatchRequest = cmd.key.replaceAll('-', '')
    } else {
      delete t.dispatchTarget
      delete t.dispatchRequest
    }
    if (a.kind === 'bind' || ended) delete t.completion
    if (a.kind === 'stage' && a.stage === '已结束' && t.personal) t.reminderDone = true
    if (a.kind === 'evidence' || a.kind === 'attempt') linkReferencedProducts(ctx, state, t)
    // A referenced finding can arrive after its product. Only reconsider products
    // the reporter may manage, without overwriting any manual correction.
    if (a.kind === 'evidence' && ctx.shared && t.scope) {
      const products = new Set(ctx.reader(t.scope.spec)?.evidence.filter(r => r.related?.includes(a.proof.id)).map(r => r.id))
      for (const target of state.tasks) {
        if (target === t || target.hidden || !target.proofs.some(p => products.has(p.id)) || target.scope?.spec !== t.scope.spec ||
          target.scope.version !== t.scope.version || ![target.creator, target.owner].includes(actor) ||
          !permitted(ctx, target, 'manage') || !permitted(ctx, target, 'report')) continue
        const count = target.links.length
        linkReferencedProducts(ctx, state, target)
        if (target.links.length !== count) target.revision++
      }
    }
    if (a.kind !== 'owner') waiting(t, now)
  }
  if (t.parent && t.stage === '已结束') {
    const parent = state.tasks.find(w=>w.id===t?.parent)
    if (parent?.needsAcceptance && parent.stage==='待确认' && !parent.hidden && !impact(ctx,parent.scope).blocked &&
        permitted(ctx,parent,'manage') && !active(parent) && !parent.decisions.some(d=>pending(d,now)) &&
        !state.tasks.some(w=>w.parent===parent.id && w.stage!=='已结束') &&
        fullySigned(parent,confirmed(ctx,state.tasks,parent))) {
      settle(ctx,state,parent)
      parent.revision++
      parent.lastEndedRevision = parent.revision
      parent.log.push({at:now,by:actor,label:'下级任务结束，约定分支已全部签收'})
    }
  }
  t.revision++
  if (t.stage === '已结束') t.lastEndedRevision = t.revision
  t.log.push({ at: now, by: actor, label, finding, scope: a.kind === 'bind' || a.kind === 'create' ? t.scope : undefined })
  state.receipts.push({ key: cmd.key, actor, digest, task: t.id })
  return t.id
}
