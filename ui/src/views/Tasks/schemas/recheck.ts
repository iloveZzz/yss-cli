import type { BoardSnapshot, Work } from '@/services/acceptance-board'
import { hasPendingRequest } from '@/features/acceptance-board'
import type { Clause, Reader } from '@/services/spec-reader'
import type { ProgressView, ProjectRecheck } from '@yss/protocol/board-progress'
import { canRecheckWithBot, reviewedBySelf } from '@yss/protocol/acceptance-board'
import { currentPreview, readyPreview } from './evidence-preview'
import { describe, trialLabels, verificationContext } from './acceptance'

type Scope = {
  group: ProjectRecheck
  task: Work
  checks: (ProjectRecheck['checks'][number] & { ac: Clause })[]
  sources: string[]
  requirements: string[]
}

// Group after filtering. Only mention sources and dependencies that belong
// to a visible check, and name the checks if the note applies to a subset.
function groupedNotes(checks: ProjectRecheck['checks'], notes: (c: ProjectRecheck['checks'][number]) => string[]) {
  const affected = new Map<string, Set<string>>()
  for (const check of checks) for (const note of notes(check)) {
    const ids = affected.get(note) ?? new Set<string>()
    ids.add(check.clause)
    affected.set(note, ids)
  }
  return [...affected].map(([note, ids]) =>
    ids.size === checks.length ? note : [...ids].join('、') + ' · ' + note)
}

// A list or search narrows the operation, never the original assignment.
// Both sides of the projection can refresh independently after a task edit.
export function recheckScope(reader: Reader, view: Pick<ProgressView, 'rechecks' | 'inspection'> | undefined,
  tasks: Work[], visible: Set<string>) {
  if (!reader.version || !view?.rechecks?.length || !visible.size) return
  const clauses = new Map(reader.acs.map(c => [c.id, c]))
  const inventory = new Map(view.inspection?.map(item => [item.clause, item]))
  const work = new Map(tasks.map(t => [t.id, t]))
  const seen = new Set<string>()
  const affected: Scope[] = [], unavailable: Scope[] = []
  for (const group of view.rechecks) {
    const task = work.get(group.task)
    if (!task || task.revision !== group.revision || task.scope?.spec !== reader.specId ||
        task.scope.version !== reader.version || task.hidden || task.unsynced || task.originLink || task.blocked) continue
    const checks = group.checks.flatMap(check => {
      const {clause} = check
      const item = inventory.get(clause)
      const ac = clauses.get(clause)
      if (!ac || !visible.has(clause) || seen.has(clause) || !task.scope?.clauses.includes(clause) ||
          !item?.recheck || item.reviewedAt || item.reviewAvailable || item.experience || item.run ||
          (item.action === 'create' ? !reviewedBySelf(task) : !currentPreview(task, item))) return []
      seen.add(clause)
      return [{ ac, ...check }]
    })
    if (checks.length) {
      const destination = group.unavailable.length ? unavailable : affected
      destination.push({ group, task, checks,
        sources: groupedNotes(checks, c => [c.source ?? group.source]),
        requirements: groupedNotes(checks, c => c.requirements ?? []) })
    }
  }
  if (!seen.size) return
  return { affected, unavailable, ids: affected.flatMap(g => g.checks.map(c => c.ac.id)), seen }
}
export type RecheckScope = NonNullable<ReturnType<typeof recheckScope>>

export type TrialBatch = {
  task: Work
  checks: { ac: Clause; trial: NonNullable<ProjectRecheck['checks'][number]['trial']> }[]
}

// The same task can have many source manifests. Its owner should still see
// one action, without swallowing a check which needs another kind of proof.
export function splitRechecks(scope: RecheckScope) {
  const batches = new Map<string,TrialBatch>()
  const affected = scope.affected.flatMap(group=>{
    const {task} = group
    const checks = group.checks.filter(({trial,ac,capture})=>{
      if (!trial || trial.state==='blocked' && capture) return true
      const batch = batches.get(task.id) ?? {task,checks:[]}
      batch.checks.push({ac,trial})
      batches.set(task.id,batch)
      return false
    })
    return checks.length ? [{...group, checks, sources:groupedNotes(checks,c=>[c.source ?? group.group.source]),
      requirements:groupedNotes(checks,c=>c.requirements ?? [])}] : []
  })
  const ids = affected.flatMap(g=>g.checks.map(c=>c.clause))
  const seen = new Set([...ids,...scope.unavailable.flatMap(g=>g.checks.map(c=>c.clause))])
  return {trials:[...batches.values()], remaining:{affected,unavailable:scope.unavailable,ids,seen}}
}

// This shortcut ends the whole assignment. Partial selections can still
// record measurements, but can never complete an unseen part of the task.
export function readyToReview(task: Work, board: BoardSnapshot, view?: Pick<ProgressView,'inspection'>) {
  if (!task.scope?.clauses.length || !view?.inspection || (task.stage !== '进行中' && task.stage !== '待确认') ||
      task.owner !== board.actor || task.creator !== board.actor || hasPendingRequest(task) ||
      board.tasks.some(t => t.parent === task.id && t.stage !== '已结束')) return false
  const inventory = new Map(view.inspection.map(item => [item.clause, item]))
  return task.scope.clauses.every(id => readyPreview(task, inventory.get(id)))
}

export const finishForReview = {kind:'stage', stage:'已结束', result:'成功', reason:'本人完成任务，转到实测核对'} as const

export function canDelegate(scope: RecheckScope, receiver: ProgressView['receiver']) {
  const requested = new Set(scope.ids)
  return !!receiver && !!scope.ids.length && scope.ids.length <= 1000 &&
    scope.affected.every(({task}) => canRecheckWithBot(task, requested) &&
      (!task.channel || task.channel === receiver.channel))
}

export function inspectionSummary(view: ProgressView, ids: string[]) {
  const included = new Set(ids)
  const items = view.inspection?.filter(i => included.has(i.clause)) ?? []
  if (items.length !== included.size) return '验收范围已变化，请查看当前条件。'
  const counts = new Map<string,number>()
  for (const item of items) {
    const label = item.run ? '已有执行记录' : item.reviewedAt || item.experience ? '已采信' :
      item.trial ? trialLabels[item.trial] : item.reviewAvailable ? '可核对实测' : item.recheck === 'unavailable' ? '暂时无法核实' :
        item.recheck === 'failed' ? '未通过' :
        item.recheck ? '仍需复验' : item.preview?.state === 'current' || item.preview?.state === 'reuse' ?
          '可在任务完成后核对' : '尚无可采信的实测'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].map(([label, count]) => count + ' 条' + label).join('，') + '。'
}

// Missing input is a recovery request, not an instruction to rerun tests.
export function accessBrief(reader: Reader, scope: RecheckScope) {
  const lines = ['请协助恢复以下工程文件的读取。保留现有工作和实测记录，不改业务代码，不更新旧清单。',
    '规格「' + reader.title + '」', reader.sourcePath, '版本 ' + reader.version]
  for (const { group, task, checks, sources } of scope.unavailable) {
    lines.push('', '任务 #' + task.number + ' · ' + checks.map(c => c.ac.id).join('、'), ...sources.map(s => '原记录 ' + s),
      ...group.unavailable.map(p => '未能读取　' + p))
  }
  return lines.join('\n')
}

// Only include material already visible in this view. No environment dumps,
// private observations, absolute paths or unselected ACs in a handoff.
export function recheckBrief(reader: Reader, scope: RecheckScope) {
  const lines = [
    '请按当前工程版本复验以下 ' + scope.ids.length + ' 条验收条件，只做复验，不改业务代码，不代为签收。',
    '规格「' + reader.title + '」', reader.sourcePath, '规格 ID ' + reader.specId, '版本 ' + reader.version,
  ]
  for (const { group, task, checks, sources, requirements } of scope.affected) {
    lines.push('', '原任务 #' + task.number + ' · ' + task.scope!.primary, ...sources.map(s => '原记录 ' + s),
      ...group.changed.length ? ['与上次实测不同的文件', ...group.changed.map(p => '- ' + p)] : ['上次复验未通过，请先核对修复情况。'],
      ...requirements)
    for (const { ac, record, failure } of checks) {
      const { steps, method, boundary } = verificationContext(ac)
      lines.push('', ac.id + ' ' + ac.title, [method, boundary].filter(Boolean).join(' · '),
        steps && '操作　' + steps, '预期　' + describe(ac), failure && '上次实测未通过，先核对修复情况。', '原记录编号　' + record)
    }
  }
  lines.push('', '在授权环境执行。相同操作可共用，每条分别记录真实观察和适用范围。需要真实服务的条件不可用模拟代替。',
    '保留原记录和反例。仅在获准写入验收材料时，把本轮新记录、原件和 yss-evidence/1 清单保存到对应工程的 .yss/spec-evidence/，关联原记录和相关反例。',
    '不要仅替换旧清单摘要。无法实测时说明阻碍，完成后告知哪些条款可在原任务核对。')
  return lines.filter(line => line !== undefined).join('\n')
}
