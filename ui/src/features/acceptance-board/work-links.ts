import type { BoardSnapshot, BoardRound, Work } from '@/services/acceptance-board'
import { actionable } from './decisions'

// Only name actors who took the work. A proposed assignee may never have started.
export function workActors(t: Work) {
  const ids = new Set<string>()
  if (t.responsibility === '本人处理' || t.executor === 'human' || t.delivery?.some(d => d.partial)) ids.add('human')
  for (const d of t.delivery ?? []) if (d.bot && d.version === t.scope?.version) ids.add(d.bot)
  for (const a of t.attempts) if (a.bot) ids.add(a.bot)
  return ids
}

export function workActorOptions(work: Work[], board: BoardSnapshot) {
  const counts = new Map<string, number>()
  const names = new Map<string, string>([['human','人工']])
  for (const t of work) {
    for (const id of workActors(t)) counts.set(id, (counts.get(id) ?? 0) + 1)
    for (const a of t.attempts) if (a.actor) names.set(a.bot, a.actor)
  }
  for (const c of board.channels) for (const m of c.members) names.set(m.id, m.name)
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const id of counts.keys()) {
    const name = names.get(id)
    if (name && seen.has(name)) repeated.add(name)
    if (name) seen.add(name)
  }
  return [...counts].map(([value, count]) => {
    const name = names.get(value)
    const suffix = !name || repeated.has(name) ? ' · ' + value.slice(-8) : ''
    return { value, label: (name ?? '已接手助手') + suffix, count }
  }).sort((a,b) => b.count-a.count || a.label.localeCompare(b.label,'zh'))
}

export function workNext(t: Work, b: BoardSnapshot, now: number) {
  const fallback = { text: t.blocked || t.next, count: 0, request: undefined }
  if (t.hidden || t.unsynced || t.blocked || t.stage === '已结束' || t.personal) return fallback
  const mine = t.decisions.filter(d => actionable(t,d,b,now))
  if (mine.length) {
    const review = mine.filter(d => d.review).length
    const label = !review ? '等我答复' : review === mine.length ? '等我验收' : '等我决定'
    return { text: label + ' ' + mine.length + ' 项', count: mine.length, request: mine[0] }
  }
  const open = t.decisions.filter(d => !d.invalid && !d.receivedAt && (!d.expires || Date.parse(d.expires)>now))
  const waiting = open.filter(d => !d.answer)
  if (waiting.length) {
    const names = [...new Set(waiting.map(d => d.to === 'local' ? '本机负责人' : d.to))]
    return { ...fallback, text: waiting.some(d=>d.to===b.actor) ? '当前不可办理，请核对权限' :
      '等' + names.join('、') + (waiting.every(d=>d.review) ? '验收' : '答复') }
  }
  const saved = open.filter(d=>d.answer && !d.review && !d.reuseAfterExit)
  return saved.length ? { ...fallback, text: '已答复 ' + saved.length + ' 项，待原端接收' } : fallback
}

// A managed inspection is linked only by an exact original delivery in the
// currently readable snapshot. It is not an additional task attempt.
export function verifiedDelivery(board: BoardSnapshot | undefined, task: Work | undefined, round: BoardRound | undefined) {
  const check = round?.verification
  if (!board || !task?.scope || !round || !check || round.team || task.hidden || task.remoteOrigin ||
      task.originLink || task.unsynced || task.id !== round.task.id || round.identity !== board.identity ||
      task.executor !== round.attempt.bot || task.scope.version !== round.edition?.version ||
      !task.scope.clauses.includes(check.clause) || !round.edition.clauses.includes(check.clause)) return
  const matches = task.delivery?.filter(d => d.run === check.run && d.clause === check.clause &&
    !d.partial && d.version === task.scope?.version && d.channel === task.channel && d.bot === round.attempt.bot)
  if (matches?.length === 1) return check
}

// Keep the verified round separate from the editable actor filter. A link
// must never silently resolve to the latest run after a permission change.
export function taskBoardLocation(round: BoardRound, request?: string) {
  return {
    path: '/tasks',
    query: {
      view: 'board',
      boardRange: 'all',
      assignedBot: round.attempt.bot,
      team: round.team || undefined,
      work: round.task.id,
      request: request || undefined,
      boardJob: round.attempt.job,
      boardRun: round.verification?.run,
      boardConversation: round.attempt.conversation,
    },
    state: { fromBot: true, boardOwner: round.identity },
  }
}
