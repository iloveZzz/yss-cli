import { computed, ref, type Ref } from 'vue'
import { clauses, requirements, type Clause } from './sample'
import type { usePilot } from './usePilot'

export function useScope(pilot: ReturnType<typeof usePilot>, query: Ref<string>) {
  const { todo, active, stage, passed, label, alert } = pilot
  const selected = ref<string[]>([])
  const preparing = ref<string[]>([])
  const setupRequest = computed(() => clauses.filter(c => preparing.value.includes(c.id)))
  const reserved = (c: Clause) => preparing.value.includes(c.id)
  const available = (c: Clause) => todo(c) && !reserved(c)
  const chosen = computed(() => clauses.filter(c => selected.value.includes(c.id) && available(c)))
  const term = computed(() => query.value.trim().toLowerCase())
  const match = (...fields: string[]) => fields.some(s => s.toLowerCase().includes(term.value))
  const relevant = (c: Clause) => match(c.id, c.title) ||
    requirements.some(r => c.refs.includes(r.id) && match(r.id, r.title))
  const outside = (c: Clause) => !relevant(c)
  const hiddenCount = computed(() => chosen.value.filter(outside).length)
  const taskCount = (list: Clause[]) => new Set(list.flatMap(c => c.work ? [c.work] : [])).size
  const selectionTasks = computed(() => taskCount(chosen.value))

  // Edits in the drawer are provisional. Only accepted IDs leave the outer selection.
  const packet = ref<Clause[]>([])
  const checked = ref<string[]>([])
  const origin = ref<'task'|'selection'|'requirement'|'edition'>('requirement')
  const candidates = computed(() => packet.value.filter(available))
  const pending = computed(() => candidates.value.filter(c => checked.value.includes(c.id)))
  const filteredOut = computed(() => pending.value.filter(outside))
  const skipped = computed(() => candidates.value.length - pending.value.length)
  const already = computed(() => {
    const counts = [
      ['已通过', packet.value.filter(passed).length],
      ['仅演示进度', packet.value.filter(c => stage(c) === 'demo').length],
      ['推进中', packet.value.filter(active).length],
      ['等待环境', packet.value.filter(pilot.offline).length],
      ['待决定', packet.value.filter(c => stage(c) === 'wait' || reserved(c)).length],
      ['已暂停', packet.value.filter(c => stage(c) === 'pause').length],
      ['已停止', packet.value.filter(c => stage(c) === 'stop').length],
    ] as const
    return counts.filter(([, n]) => n > 0).map(([name, n]) => name + ' ' + n + ' 条').join(' · ')
  })
  const reasons = computed(() => {
    const list: string[] = []
    const waiting = packet.value.filter(c => stage(c) === 'wait')
    if (waiting.length) list.push(waiting.map(c => c.id).join('、') + ' 仍在等你决定。' + alert.value.title)
    if (packet.value.some(pilot.offline)) list.push('等待中的条款由原任务在环境恢复后继续，不会重新派发。')
    if (packet.value.some(reserved)) list.push('已申请准备的条款等待确认，不重复添加。')
    if (packet.value.some(c => stage(c) === 'demo')) list.push('已演示的条款没有逐项凭证，仍为未验证，本轮不再重复演示。')
    if (packet.value.some(pilot.paused)) list.push('已暂停、已停止的条款不会自动恢复，可从执行记录继续。')
    return list
  })
  function assignment(c: Clause) {
    if (reserved(c)) return '已申请准备'
    if (!todo(c)) return label(c)
    return c.work ? '接续 #' + c.work : '新安排核查'
  }
  function selection(list: string[], id: string, include: boolean) {
    return include ? [...new Set([...list, id])] : list.filter(item => item !== id)
  }
  function toggle(c: Clause, include: boolean) {
    if (available(c)) selected.value = selection(selected.value, c.id, include)
  }
  function tick(c: Clause, include: boolean) {
    if (available(c)) checked.value = selection(checked.value, c.id, include)
  }
  function preview(list: Clause[], from: typeof origin.value) {
    origin.value = from
    packet.value = [...new Map(list.map(c => [c.id, c])).values()]
    const selectedTask = from === 'task' && !!chosen.value.length
    checked.value = candidates.value.filter(c =>
      !selectedTask || selected.value.includes(c.id)
    ).map(c => c.id)
  }
  function resetScope() {
    preparing.value = []
    selected.value = []
    packet.value = []
    checked.value = []
  }
  return { selected, preparing, setupRequest, reserved, available, chosen, relevant, outside,
    hiddenCount, selectionTasks, packet, checked, origin, pending, candidates, filteredOut,
    skipped, already, reasons, assignment, toggle, tick, preview, resetScope }
}
