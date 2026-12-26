import { computed, ref } from 'vue'
import { requirements, type Clause } from './sample'
import type { usePilot } from './usePilot'

export const progressOnly = (c: Clause) => !c.refs.includes('FR-01')
const ids = (rows: Clause[]) => rows.map(c => c.id).join('、')

export function useProgress(pilot: ReturnType<typeof usePilot>) {
  const { active, unit, label, passed, stage, offline, paused, count } = pilot
  type Group = { number: number; title: string; rows: Clause[] }
  const groups = ref<Group[]>([])
  const concluded = (c: Clause) => passed(c) || stage(c) === 'demo'
  const groupTitle = (rows: Clause[]) => {
    if (rows.length === 1) return rows[0].id + ' ' + rows[0].title
    const shared = requirements.find(r => rows.every(c => c.refs.includes(r.id)))
    return shared ? shared.id + ' ' + shared.title : '跨需求验收'
  }
  function recordGroup(rows: Clause[]) {
    // Group only the ACs actually started. The unit remains the single source of status.
    groups.value.unshift({ number: groups.value.length + 1, title: groupTitle(rows), rows: [...rows] })
  }
  function breakdown(rows: Clause[]) {
    const buckets: [string, number][] = [
      ['待决定', rows.filter(c => stage(c) === 'wait').length],
      ['推进中', rows.filter(active).length],
      ['等环境', rows.filter(offline).length],
      ['已暂停', rows.filter(c => stage(c) === 'pause').length],
      ['已停止', rows.filter(c => stage(c) === 'stop').length],
      ['已通过', count(rows)],
      ['仅演示', rows.filter(c => stage(c) === 'demo').length],
    ]
    return buckets.filter(([,n]) => n).map(([title,n]) => title+' '+n+' 条').join(' · ')
  }
  function effects(rows: Clause[]) {
    const notes: string[] = []
    for (const c of rows) {
      const u = unit(c)
      if (!u) continue
      if (u.reused) notes.push(c.id+' 复用已有验收依据')
      if (u.tested) notes.push(c.id+' 补验后已清理虚拟记录')
      if (u.written) {
        const status = passed(c) ? '复验通过' : stage(c)==='recheck' ? '正在复验' :
          stage(c)==='stop' ? '复验已停止' : '复验已暂停'
        notes.push(c.id+' 已写回 ContactMatcher.java，'+status)
      }
    }
    return notes.join('。')
  }
  function highlights(rows: Clause[]) {
    const inFlight = rows.filter(active)
    const held = rows.filter(offline)
    const pending = rows.filter(paused)
    const impact = effects(rows)
    const notes: string[] = []
    if (held.length) notes.push(ids(held)+' 等待隔离环境恢复，Bot 会核对许可后自动补测，无需重新委托')
    if (impact) notes.push(impact)
    const other = pending.filter(c => !unit(c).written)
    for (const c of other) notes.push(c.id+' '+label(c))
    if (inFlight.length) {
      const actions = new Set(inFlight.map(label))
      const text = actions.size===1 ? label(inFlight[0]) : '分项核查与补测'
      const detail = inFlight.length===rows.length ? '完成后会汇总结果，无需在此等待' :
        inFlight.filter(c=>!unit(c).written).map(c=>c.id+' 正在'+label(c)).join('，')
      if(detail) notes.push(detail)
      return [text==='写回后复验'?'本机已写回，正在复验':'Bot 正在'+text, notes.join('。')+'。']
    }
    if (held.length) return ['测试环境暂不可用，已保留进度',notes.join('。')+'。']
    if (pending.length) {
      const written = pending.some(c=>unit(c).written)
      return [written?'本机已写回，复验尚未完成':'已保留工作和验收依据',notes.join('。')+'。']
    }
    if (rows.every(concluded)) {
      const demo = rows.filter(progressOnly)
      if (demo.length) {
        const prefix = count(rows) ? ids(rows.filter(passed))+' 已通过。' : ''
        return ['仍有 '+demo.length+' 条未验证',prefix+ids(demo)+' 只演示进度，缺少逐项实测依据。']
      }
      if(!rows.some(c=>unit(c).written)) notes.push('未修改源代码')
      else notes.push('未提交、推送或部署')
      return ['已通过独立验收 · '+count(rows)+'/'+rows.length+' 条',notes.join('。')+'。']
    }
    return null
  }
  const total = computed(()=>groups.value.reduce((n,g)=>n+g.rows.length,0))
  return { groups, recordGroup, highlights, breakdown, effects, concluded, total }
}
