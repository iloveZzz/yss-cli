import type { Clause, Reader } from '@/services/spec-reader'
import { experienceRole, manualWork, type Row } from './acceptance'
import { removed } from './board'
import { isActive } from './delivery'

// A filter is a display and action scope. It cannot change a requirement's verdict.
function verdict(rows: Row[], blocked: boolean) {
  if (rows.some(r => r.outcome === '未通过' || r.run?.precheckHold)) return '未通过'
  if (rows.some(r => r.run && isActive(r.run) || manualWork(r)?.stage === '进行中')) return '验收中'
  const human = rows.filter(r => r.experience || r.run && experienceRole(r.run))
  if (human.length) return human.every(r => r.experience?.recorded || r.run?.experienceRecorded) ? '已记反馈' : '待体验'
  if (!blocked && rows.length && rows.every(r => r.outcome === '已通过')) return '已通过'
  return '待验收'
}

type Group = {
  fr: Clause
  rows: Row[]
  valid: boolean
  blocked: boolean
  state: ReturnType<typeof verdict> | ''
}

export const requirementStates = ['待验收', '验收中', '未通过', '待体验', '已记反馈', '已通过'] as const

export function requirementFilters(groups: Group[], selected: string) {
  return requirementStates.flatMap(state => {
    const value = 'fr:' + state
    const count = groups.filter(g => g.state === state).length
    return count || selected === value
      ? [{ value, group: '需求状态', label: state + ' · ' + count + ' 项' }] : []
  })
}

// Keep unmapped and conflicted requirements. A requirement is out of scope only
// when every linked condition has been explicitly excluded.
export function currentRequirements(reader: Reader) {
  const excluded = new Set<string>()
  const keep = new Set(reader.issues?.map(i => i.clauseId))
  for (const c of reader.acs) {
    const target = removed(c) ? excluded : keep
    c.frRefs?.forEach(id => target.add(id))
  }
  return reader.frs.filter(fr => !excluded.has(fr.id) || keep.has(fr.id))
}

export function requirementGroups(reader: Reader, entries: Row[]) {
  const byFr = new Map<string, Row[]>()
  const invalid = new Map<string, Row[]>()
  const blocked = new Set(reader.issues?.filter(i => i.dimension === 'fr').map(i => i.clauseId))
  for (const row of entries) {
    const index = row.valid ? byFr : invalid
    for (const id of row.valid ? new Set(row.c.frRefs) : [row.outcome]) {
      const rows = index.get(id) ?? []
      rows.push(row)
      index.set(id, rows)
    }
    if (!row.valid && !removed(row.c)) row.c.frRefs?.forEach(id => blocked.add(id))
  }
  const list: Group[] = currentRequirements(reader).map(fr => {
    const rows = byFr.get(fr.id) ?? []
    return { fr, rows, valid: true, blocked: blocked.has(fr.id), state: verdict(rows, blocked.has(fr.id)) }
  })
  for (const [id, rows] of invalid)
    list.push({ fr: { id, title: id, summary: id === '本期移出'
      ? '这些条件仅供回查，不参与本期验收。' : '请核对规格原文和对应需求。这些条件暂不参与验收。' },
      rows, valid: false, blocked: false, state: '' })
  return list
}
