import type { Reader } from '@/services/spec-reader'
import { branchKey, isPrivatePlan, type Work, type BoardSnapshot } from '@/services/acceptance-board'
import { actionable, canManage, decisionKey, hasPendingRequest } from '@/features/acceptance-board'
import { acceptanceMethod, resultChecks, verificationNeeds } from '@yss/protocol/acceptance-criteria'
import { experienceRole, precheckNote, type Row } from './acceptance'

// Always use the entire FR, including the other owners of a shared result.
// These labels explain the sources. They do not authorize a change of scope.
export function adoptionFor(reader: Reader, fr: string, rows: Row[]) {
  const scope = reader.adoption
  if (!scope || scope.kind === 'unknown') return '采用范围待核实'
  if (scope.kind === 'draft') return '未见采用记录'
  if (scope.kind === 'previous') return '当前稿与原采用版本不同'
  if (scope.kind === 'whole') return '本版整稿已采用'
  if (scope.kind !== 'partial') return '采用范围待核实'
  const ids = new Set([fr, ...rows.flatMap(r => [r.c.id, ...(r.c.frRefs ?? [])])])
  if (scope.unavailable.some(id => ids.has(id))) return '原采用依据待核实'
  if (scope.changed.some(id => ids.has(id))) return '本需求有未采用的修改'
  const adopted = new Set(scope.current)
  if (!adopted.has(fr)) return '本轮未采用此需求'
  const count = rows.filter(r => adopted.has(r.c.id) && r.c.frRefs?.every(id => adopted.has(id))).length
  return count === rows.length ? '本轮已采用此需求' : '本轮已采用 ' + count + ' 条，另有 ' + (rows.length - count) + ' 条待核对'
}

// A review prompt, never a quality gate. Do not manufacture a private AC for every owner.
export function designHints(rows: Row[]) {
  if (!rows.length) return ['还没有可核对的结果。先补一条能判断该需求是否成立的条件。']
  const hints = []
  if (rows.every(r => (r.c.frRefs?.length ?? 0) > 1))
    hints.push('全部条件与其他需求共享。若本需求单独失败，现有观察能否定位并单独复验？')
  const multiple = rows.filter(r => resultChecks(r.c).length > 1 && (r.c.frRefs?.length ?? 0) > 1)
  if (multiple.length) hints.push(multiple.map(r => r.c.id).join('、') +
    ' 既共享又含多项结果。能分别失败、换人或换环境验收时，按结果拆分。')
  const unclear = rows.filter(({ c }) => {
    const method = acceptanceMethod(c)
    return method.kind === 'unresolved' || ('role' in method && method.role === '体验人') || verificationNeeds(c).invalid
  })
  if (unclear.length) hints.push(unclear.map(r => r.c.id).join('、') + ' 的体验人、方式或验证范围待核对。')
  return hints
}

export function reviewLinks(row: Row, board: BoardSnapshot, reader: Reader) {
  return row.work.flatMap(task => {
    if (task.personal || task.deliveryHistory || task.hidden || task.unsynced || task.blocked || task.comparison ||
        !task.scope || task.scope.spec !== reader.specId || task.scope.version !== reader.version) return []
    const decisions = task.decisions.filter(d => d.review && !d.previousRound &&
      (!d.review.spec || d.review.spec === reader.specId) && d.review.version === reader.version &&
      d.review.clauses.includes(row.c.id) && actionable(task, d, board))
    if (decisions.length) return decisions.map(d => ({
      id: task.id, target: decisionKey(d), label: '处理签收 · ' + d.review!.branch,
    }))
    // Never submit or choose a signer here. Re-open the existing proof picker.
    const pending = task.confirmed && task.signoffs?.some(s => s.clauses.includes(row.c.id) && !task.confirmed?.includes(branchKey(s)))
    return pending && !hasPendingRequest(task) && canManage(task, board) && task.stage !== '已结束' &&
      board.teams.length && !task.delivery?.some(d => d.status === 'running')
      ? [{ id: task.id, target: 'signoff', label: '核对送验依据 · #' + task.number }] : []
  })
}

export function feedbackReference(row: Row, reader: Reader) {
  const run = row.run
  if (!run?.experienceRecorded || run.clause !== row.c.id || !reader.version) return
  const method = acceptanceMethod(row.c)
  if (!('role' in method) || method.role !== experienceRole(run)) return
  const task = row.work.find(w => w.id === run.task && !w.hidden && !w.unsynced && !w.shared && !w.deliveryHistory &&
    !w.blocked && !w.comparison && w.scope?.version === reader.version && w.scope?.spec === reader.specId)
  if (!task?.scope?.clauses.includes(row.c.id) || task.scope.path !== (reader.sourcePath ?? reader.title)) return
  const note = precheckNote(run, task)
  if (note?.category !== 'observation' || note.at < run.updated || !note.text.trim()) return
  const last = run.evidence.at(-1)
  const need = verificationNeeds(row.c)
  return [
    '体验反馈（待正式核对）', reader.sourcePath ?? reader.title, '原版 ' + reader.version,
    row.c.frRefs?.join('、') + ' / ' + row.c.id + ' · ' + row.c.title,
    '任务 #' + task.number + ' · ' + run.id, '约定体验人 ' + method.role,
    need.environment && '约定环境 ' + need.environment,
    last?.combination && '受测组合 ' + last.combination, last?.receipt && '实测原件 ' + last.receipt,
    '记录时间 ' + note.at, '观察 ' + note.text,
    '请按约定范围核对身份、实际环境与原件。反馈本身不构成业务签收。',
  ].filter(Boolean).join('\n')
}

export function deliveryFacts(rows: Row[], board: BoardSnapshot, reader: Reader, fr: string) {
  const ids = new Set(rows.map(r => r.c.id))
  const relevant = board.tasks.filter(t => !t.hidden && !t.unsynced && !isPrivatePlan(t) &&
    (!t.personal || t.owner === board.actor) && !t.deliveryHistory && t.scope && t.scope.spec === reader.specId &&
    t.scope.path === (reader.sourcePath ?? reader.title) &&
    (t.scope.clauses.some(id => ids.has(id)) || (!t.scope.clauses.length && t.scope.requirements.includes(fr))))
  const earlier = relevant.filter(t => t.scope!.version !== reader.version && t.comparison)
  const tasks = relevant.filter(t => t.scope!.version === reader.version)
  const complete = (t: Work) => !t.blocked && !t.comparison && t.stage === '已结束' && t.result === '成功'
  const finished = tasks.filter(complete).length
  const endpoints = tasks.filter(t => t.completion)
  const targets = endpoints.map(t => '#' + t.number + ' ' + (t.completion === 'candidate' ? '候选验证' : '写回') +
    (complete(t) && t.delivered && Number.isFinite(Date.parse(t.delivered)) ? '已核实' : '待核实'))
  const evidence = reader.evidence.filter(e => e.version && e.version === reader.version &&
    e.stages.includes('delivery') && e.clauses.some(id => ids.has(id) || id === fr))
  const sources = reader.evidence.filter(e => e.kind === '引用文档' && e.target && /(?:^|\/)wiki\/.*\.(?:md|markdown)$/i.test(e.target) &&
    e.clauses.some(id => ids.has(id) || id === fr))
  const signed = tasks.flatMap(t => (t.signoffs ?? []).filter(s => s.clauses.some(id => ids.has(id)))
    .map(s => t.blocked || t.comparison ? undefined : t.confirmed?.includes(branchKey(s))))
  return {
    earlier, tasks, evidence, targets, sources,
    work: tasks.length ? '关联任务成功 ' + finished + '/' + tasks.length :
      earlier.some(t => t.stage !== '已结束') ? '有原版任务未结束' : '暂无本版任务',
    signoff: signed.includes(undefined) ? '签收情况待核实' :
      signed.length ? '业务签收 ' + signed.filter(Boolean).length + '/' + signed.length : '',
    endpoint: targets.length ? targets.join('，') : '未核实交付终点',
  }
}
