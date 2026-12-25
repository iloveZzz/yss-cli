import { actionable, assigned, executionIssue, hasPendingRequest } from '@/features/acceptance-board'
import { observationResult } from '@/services/acceptance-board'
import type { Work, Decision, Stage, BoardSnapshot, Proof } from '@/services/acceptance-board'
import type { Clause, Evidence, Reader } from '@/services/spec-reader'

export const stages: Stage[] = ['待开始', '进行中', '等待中', '待确认', '已结束']
export const coverage = ['有在办', '本版未关联', '工作已结束', '本期移出']
export const choices = (items: string[]) => items.map((value) => ({ value, label: value }))
export const names = (items: { id: string; name: string }[]) => items.map((p) => ({ value: p.id, label: p.name }))
export const person = (id: string) => (id === 'local' ? '我' : id)
export const executor = (t: Work, b: BoardSnapshot) =>
  t.personal ? '由我跟进' : t.executor === 'human'
    ? '人工'
    : (b.channels.find((c) => c.id === t.channel)?.members.find((m) => m.id === t.executor)?.name ??
      t.attempts.find((r) => r.bot === t.executor)?.actor ??
      (t.executor ? '已关联' : '未配置'))
export const removed = (c: Clause) =>
  /^(?:本期)?(?:移出|已移出|裁剪|延后|不纳入本期)(?:[\s·：:，、（]|$)/.test(c.title.trim()) ||
  c.cells?.some((v, i) => /^(本期范围|状态|适用性)$/.test(c.headers?.[i] ?? '') && /^(移出|裁剪|延后|不适用)$/.test(v))
export function progress(tasks: Work[], reader: Reader) {
  const links = new Map<string, Work[]>()
  for (const t of tasks) {
    if (!t.shared || t.hidden || t.unsynced || t.personal || t.scope?.spec !== reader.specId || t.scope.version !== reader.version) continue
    for (const id of t.scope.clauses) links.set(id, [...(links.get(id) ?? []), t])
  }
  return reader.acs.map((c) => {
    const work = links.get(c.id) ?? []
    const status = removed(c)
      ? coverage[3]
      : !work.length
        ? coverage[1]
        : work.some((t) => t.stage !== '已结束')
          ? coverage[0]
          : coverage[2]
    const fr = work.find((t) => c.frRefs?.includes(t.scope!.primary))?.scope?.primary ?? c.frRefs?.[0] ?? ''
    return { c, work, status, fr }
  })
}
export type Todo = { task: Work; kind: string; label: string; done: boolean; request?: Decision }
export function inbox(board: BoardSnapshot) {
  const out: Todo[] = []
  for (const t of board.tasks) {
    if (t.personal) {
      out.push({ task: t, label: t.title, kind: '个人提醒', done: t.reminderDone })
      continue
    }
    for (const d of t.decisions)
      if (d.answer ? assigned(d, board) : actionable(t, d, board))
        out.push({ task: t, label: d.question, kind: d.review ? '业务验收' : '答复', done: !!d.answer, request: d })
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
    if (t.stage === '已结束')
      out.push({ task: t, label: t.next, kind: t.result ?? '执行异常', done: true })
  }
  return out
}
export function match(t: Work, q: string, b: BoardSnapshot) {
  if (/^#?\d+$/.test(q)) return t.number === Number(q.replace('#', ''))
  return [
    t.title,
    t.owner,
    t.next,
    t.product,
    t.responsibility,
    executor(t, b),
    ...t.projects,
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
