import { branchKey, supersedes, type BoardState, type Decision, type Scope, type Signoff, type Work } from '../../../protocol/acceptance-board.js'
import { active, pending, permitted, type BoardContext } from './board-context.js'
import { subset } from './board-scope.js'
import { conflict } from './team-protocol.js'

export function validateScope(items: Signoff[], scope?: Scope) {
  if (!scope || items.some(i => !i.clauses.length || !subset(i.clauses, scope.clauses)) ||
      new Set(items.map(branchKey)).size !== items.length) conflict('签收分支重复或不在交付范围内。')
  return items
}

export function confirmed(ctx: BoardContext, tasks: Work[], t: Work) {
  // A clause can only be signed against one tested combination at a time.
  // Disjoint clauses may belong to different projects and combinations.
  const latest = new Map<string, string>()
  const agreed = t.signoffs && new Set(t.signoffs.map(branchKey))
  const reviews = new Map<string, NonNullable<Decision['review']>>()
  for (const d of t.decisions) {
    const r = d.review
    if (!r || d.previousRound || d.invalid || !d.receivedAt || r.version !== t.scope?.version || (r.spec && r.spec !== t.scope.spec)) continue
    const key = branchKey(r)
    if (agreed && !agreed.has(key)) continue
    for (const id of r.clauses) latest.set(id, r.combination)
    if (d.answer === '确认此分支') reviews.set(key, r)
    else reviews.delete(key)
  }
  const valid: string[] = []
  for (const [key, r] of reviews) {
    if (r.clauses.some(id => latest.get(id) !== r.combination)) continue
    const p = currentProof(ctx, tasks, t, r.proof, r.clauses)
    if (p && p.scenario === r.branch && p.combination === r.combination) valid.push(key)
  }
  return valid
}

export function fullySigned(t: Work, keys: string[]) {
  return !!t.signoffs?.length && t.signoffs.every(item => keys.includes(branchKey(item)))
}

export function settle(ctx: BoardContext, state: BoardState, t: Work) {
  const keys = confirmed(ctx, state.tasks, t)
  const left = t.signoffs?.filter(i => !keys.includes(branchKey(i)))
  const openChild = state.tasks.some(w => w.parent === t.id && w.stage !== '已结束')
  const done = !openChild && fullySigned(t, keys) && !active(t) && !t.decisions.some(d => pending(d, ctx.now))
  t.stage = done ? '已结束' : '待确认'
  t.result = done ? '成功' : undefined
  t.next = done ? '约定分支已全部签收' : left?.length === 0 ? (openChild ? '签收已齐，仍有下级工作未结束' : '签收已齐，请先处理剩余请求') : left ? '仍需签收或核实 ' + left.length + ' 个分支' : '结案前请补明签收范围'
}

export function currentProof(ctx: BoardContext, tasks: Work[], task: Work, id: string, clauses?: string[]) {
  const source = tasks.find(
    (t) =>
      permitted(ctx, t, 'view') &&
      t.proofs.some((p) => p.id === id && (!clauses || subset(clauses,p.clauses)) && ctx.verify(p, t)) &&
      (t.id === task.id || t.parent === task.id) &&
      t.scope?.spec === task.scope?.spec,
  )
  const p = source?.proofs.find((p) => p.id === id)
  const tested = p && clauses ? {...p, clauses} : p
  if (
    !source ||
    !p ||
    !ctx.verify(p, source) ||
    p.result !== 'passed' ||
    !['实测', '联调', '复验'].includes(p.kind) ||
    !task.scope ||
    p.version !== task.scope.version ||
    !tested?.clauses.length || !subset(tested.clauses,p.clauses) ||
    !subset(p.clauses, task.scope.clauses) ||
    !p.combination ||
    !Number.isFinite(Date.parse(p.at)) ||
    ctx.reader(task.scope.spec)?.evidence.some((row) => supersedes(row, tested)) ||
    tasks.some(
      (w) =>
        (w.id === task.id || w.parent === task.id) &&
        w.scope?.spec === task.scope?.spec &&
        permitted(ctx, w, 'view') &&
        w.proofs.some((other) => supersedes(other, tested) && ctx.verify(other, w)),
    )
  )
    return undefined
  return p
}
