import { actionable, assigned, executionIssue, hasPendingRequest, linkedTasks } from '@/features/acceptance-board'
import { isPrivatePlan, observationResult, workStatus } from '@/services/acceptance-board'
import type { Work, Decision, Stage, BoardSnapshot, Proof } from '@/services/acceptance-board'
import type { Clause, Evidence, Reader } from '@/services/spec-reader'

export const stages: Stage[] = ['待开始', '进行中', '等待中', '待确认', '已结束']
export const coverage = ['有在办', '本版未关联', '工作已结束', '本期移出']
export const choices = (items: string[]) => items.map((value) => ({ value, label: value }))
export const names = (items: { id: string; name: string }[]) => items.map((p) => ({ value: p.id, label: p.name }))
export const person = (id: string) => (id === 'local' ? '我' : id)
export const executor = (t: Work, b: BoardSnapshot) =>
  t.delivery?.some(d => d.partial) ? '人工 · Bot 分项接手' : t.delivery?.length ? ('Bot · ' + (b.channels.find(c => c.id===t.channel)?.members.find(m => m.id===t.executor)?.name || '协作执行'))
    : t.personal ? t.responsibility === '本人处理' ? '本人处理' : '由我跟进' : t.executor === 'human'
    ? '人工'
    : (b.channels.find((c) => c.id === t.channel)?.members.find((m) => m.id === t.executor)?.name ??
      t.attempts.find((r) => r.bot === t.executor)?.actor ??
      (t.executor ? '已关联' : '未配置'))
export const removed = (c: Clause) =>
  /^(?:本期)?(?:移出|已移出|裁剪|延后|不纳入本期)(?:[\s·：:，、（]|$)/.test(c.title.trim()) ||
  c.cells?.some((v, i) => /^(本期范围|状态|适用性)$/.test(c.headers?.[i] ?? '') && /^(移出|裁剪|延后|不适用)$/.test(v))
export function progress(tasks: Work[], reader: Reader, viewer?:string) {
  const links = linkedTasks(tasks, reader.specId, reader.version, reader.sourcePath ?? reader.title, viewer)
  const issues = new Set(reader.issues?.map(i => i.clauseId))
  const requirements = new Set(reader.frs.filter(f => !issues.has(f.id)).map(f => f.id))
  const unique = new Map<string, Clause>()
  for (const c of reader.acs) {
    if (unique.has(c.id)) issues.add(c.id)
    unique.set(c.id, c)
  }
  return [...unique.values()].map((c) => {
    const valid = !!reader.version && !removed(c) && !issues.has(c.id) && !!c.frRefs?.length &&
      c.frRefs.every(id => requirements.has(id))
    const visible = valid ? links.get(c.id) ?? [] : []
    // Private plans count for their owner only. They cannot claim an AC,
    // nominate a reviewer or contribute to an acceptance verdict.
    const plans = visible.filter(isPrivatePlan)
    const work = plans.length ? visible.filter(t=>!isPrivatePlan(t)) : visible
    const status = removed(c)
      ? coverage[3]
      : !valid ? '待核实归属' : !visible.length
        ? coverage[1]
        : visible.some((t) => !t.deliveryHistory && t.stage !== '已结束')
          ? coverage[0]
          : coverage[2]
    const fr = work.find((t) => c.frRefs?.includes(t.scope!.primary))?.scope?.primary ?? c.frRefs?.[0] ?? ''
    return { c, work, plans, status, fr, valid }
  })
}
export type Todo = { task: Work; kind: string; label: string; done: boolean; request?: Decision }
function isMyWork(task: Work, board: BoardSnapshot) {
  return task.owner === board.actor || task.creator === board.actor
}
export function inbox(board: BoardSnapshot) {
  const out: Todo[] = []
  for (const t of board.tasks) {
    if (t.hidden || t.unsynced) continue
    if (t.personal || t.hasReminder) {
      out.push({ task: t, label: t.title, kind: '个人提醒', done: t.reminderDone || t.stage === '已结束' })
    }
    // A result and a reminder are independently searchable, even for a private plan.
    if (t.stage === '已结束' && isMyWork(t, board))
      out.push({ task: t, label: t.next, kind: workStatus(t), done: true })
    if (t.personal) continue
    for (const d of t.decisions)
      if (d.answer ? assigned(d, board) : actionable(t, d, board))
        out.push({ task: t, label: d.question, kind: d.review ? '业务验收' : '答复', done: !!d.answer, request: d })
    if (t.delivery?.length || t.deliveryHistory) continue
    const pending = hasPendingRequest(t)
    const actualOwner = t.owner === board.actor
    const manager = board.members.some((m) => m.id === board.actor && m.roles.includes('manage'))
    const dispatch = t.stage === '待开始' && !!t.executor && t.executor !== 'human' && !t.blocked
    if (dispatch && !pending && !t.unsynced && !t.hidden && manager) {
      if (t.creator === board.actor && !t.remoteOrigin && t.canDispatch !== false)
        out.push({ task: t, kind: '配置与派发', label: t.next, done: false })
      else if (
        actualOwner &&
        (t.creator === board.actor || !board.members.some((m) => m.id === t.creator && m.roles.includes('manage')))
      )
        out.push({ task: t, kind: '核实交接', label: '核实原端、执行者和派发权限', done: false })
    }
    if (!actualOwner || !manager || t.unsynced || t.hidden) continue
    if (
      !dispatch && t.stage !== '已结束' &&
      (t.blocked ||
        (!pending && t.stage === '待开始') ||
        (t.stage === '待确认' && (!pending || executionIssue(t) || t.unavailableReview)))
    ) {
      const kind = t.blocked
        ? '范围核实'
        : t.stage === '待开始'
          ? t.executor === 'human'
            ? '人工处理'
            : '配置与派发'
          : executionIssue(t)
            ? '执行异常'
            : t.next.includes('补充')
              ? '补充'
              : '审阅'
      out.push({ task: t, kind, label: t.blocked || t.next, done: false })
    }
  }
  return out
}
// Filter by event first so a specific reply or reminder can still be found.
export function processed(items: Todo[]) {
  const rows = new Map<string, Todo>()
  for (const item of items) {
    if (!item.done) continue
    const { task } = item
    const row = rows.get(task.id)
    if (!row) rows.set(task.id, { ...item, label: task.title })
    else if (!item.request) rows.set(task.id, { ...item, label: task.title })
  }
  return [...rows.values()]
}
export const nextGroups = ['需要我处理','我正在做','我正在等待','已结束']
export function agenda(board:BoardSnapshot, todos:Todo[]) {
  const groups: Todo[][] = nextGroups.map(() => [])
  const seen = new Set<string>()
  // Keep every request accessible through its task and the pending filter.
  for (const item of todos.filter(i => !i.done).sort((a,b) =>
    Number(a.kind === '个人提醒') - Number(b.kind === '个人提醒'))) {
    if (!seen.has(item.task.id)) groups[0].push(item)
    seen.add(item.task.id)
  }
  for (const task of board.tasks) {
    if (seen.has(task.id) || task.deliveryHistory || task.hidden || task.unsynced || !isMyWork(task, board)) continue
    const group = task.stage === '已结束' ? 3 :
      task.blocked || task.stage === '等待中' || task.owner !== board.actor ||
      (!task.personal && task.executor !== 'human') ? 2 : 1
    groups[group].push({task, label:task.title, kind:workStatus(task), done:group === 3})
  }
  return groups
}
export function match(t: Work, q: string, b: BoardSnapshot) {
  if (/^#?\d+$/.test(q)) return t.number === Number(q.replace('#', ''))
  return [
    t.title,
    t.stage,
    workStatus(t),
    t.owner,
    t.next,
    t.product,
    t.responsibility,
    executor(t, b),
    ...t.projects,
    ...t.projects.map(id=>b.projects.find(p=>p.id===id)?.name ?? ''),
    b.specs.find(spec=>spec.id===t.scope?.spec)?.title ?? '',
    ...(t.scope?.requirements ?? []),
    ...(t.scope?.clauses ?? []),
    ...t.attempts.flatMap((a) => [a.actor, a.job, ...a.skills]),
    ...t.proofs.map((p) => p.scenario),
  ].some((s) => s.toLowerCase().includes(q.toLowerCase()))
}
export function hierarchy(tasks: Work[], matches: Work[], folded: Set<string>, tree: boolean) {
  const index = new Map(tasks.map((t) => [t.id, t]))
  const wanted = new Set(matches.map((t) => t.id))
  const shown = new Set(wanted)
  if (tree)
    for (const t of matches) {
      let parent = t.parent
      while (parent && !shown.has(parent) && index.has(parent)) {
        shown.add(parent)
        parent = index.get(parent)!.parent
      }
    }
  const children = new Map<string, Work[]>()
  for (const t of tasks) {
    const parent = index.has(t.parent) ? t.parent : ''
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(t)
  }
  const walk = (t: Work, depth: number, group: string) => {
    const direct = children.get(t.id) ?? []
    return { t, depth, group, context: !wanted.has(t.id), direct, success: direct.filter((c) => c.result === '成功').length }
  }
  if (!tree) return matches.map((t) => walk(t, 0, t.id))
  const flat: ReturnType<typeof walk>[] = []
  const visit = (t: Work, depth: number, group: string) => {
    if (!shown.has(t.id)) return
    const item = walk(t, depth, group)
    flat.push(item)
    if (!folded.has(t.id)) item.direct.forEach((c) => visit(c, depth + 1, group))
  }
  children.get('')?.forEach((t) => visit(t, 0, t.id))
  return flat
}
export function fromEvidence(f: Evidence, t: Work): Proof | undefined {
  const clauses = f.clauses.filter((c) => t.scope?.clauses.includes(c))
  if (
    !clauses.length ||
    !f.version ||
    f.version !== t.scope?.version ||
    !f.action ||
    !f.at ||
    !f.actor ||
    !f.scenario ||
    !f.environment ||
    !f.kind
  )
    return
  return {
    id: f.id,
    clauses,
    scenario: f.scenario,
    kind: f.kind,
    version: f.version,
    actor: f.actor,
    at: f.at,
    action: f.action,
    job: f.jobId ?? f.source.match(/^Bot 作业 (\S+)$/)?.[1],
    environment: f.environment,
    combination: f.environment,
    observation: f.observation,
    limits: f.limits ?? '',
    result: observationResult(f),
  }
}
