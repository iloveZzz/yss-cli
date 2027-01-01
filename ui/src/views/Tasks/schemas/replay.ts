import { localTime } from '@/features/acceptance-board'
import { jobStatusLabels } from '@/services/workbench-platform'
import type { FlowEvent } from '@/components/workflow/FlowPlayback.vue'
import { isPrivatePlan, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import { person } from './board'

const runLabels: Record<string, string> = {
  ...jobStatusLabels, running: '开始执行', completed: '执行完成', failed: '执行失败',
  stopped: '已停止', verifiedExit: '已核实退出',
}

export function eventActor(entry: Work['log'][number], board: BoardSnapshot) {
  const delivery = entry.delivery
  if (!delivery || entry.by !== delivery.bot) return person(entry.by)
  const member = board.channels.find(c => c.id === delivery.channel)?.members.find(m => m.id === delivery.bot)
  return member ? '验收作业 · ' + member.name : '验收作业'
}

// Render only known ledger formats. A note following a manual change remains verbatim.
export function eventText(entry: Work['log'][number], task: Work, board: BoardSnapshot) {
  const { label, delivery, finding } = entry
  const split = label.indexOf(' · ')
  if (split < 0) return { action: label === '转问 local' ? '转问我' : label, note: '' }
  const action = label.slice(0, split)
  const note = label.slice(split + 3)
  if (action === (delivery?.clause ?? finding?.clause)) {
    // The first field is the scope of a delivery, not what happened.
    // Retain the rest of a free-form reason, including any separators.
    const boundary = note.indexOf(' · ')
    const state: FlowEvent['state'] = delivery?.status === 'failed' ? 'failed' :
      delivery?.status === 'paused' || delivery?.status === 'blocked' ? 'waiting' :
        delivery?.status === 'passed' ? 'done' : undefined
    return { action: boundary < 0 ? note : note.slice(0, boundary),
      note: boundary < 0 ? action : action + note.slice(boundary), state }
  }
  if (action === '上轮工程交付' && isPrivatePlan(task))
    return { action: '上次计划完成', note: Number.isFinite(Date.parse(note)) ? localTime(note) : note }
  if (action === '登记交付目标' && note.startsWith('已关联 ')) {
    const id = note.slice('已关联 '.length)
    const name = board.channels.find(c => c.id === task.channel)?.members.find(m => m.id === id)?.name ??
      task.attempts.find(a => a.bot === id)?.actor
    return { action, note: name ? '已关联 ' + name : '已关联助手' }
  }
  if (Object.hasOwn(runLabels, note) && task.attempts.some(a => a.actor === action)) {
    const state: FlowEvent['state'] = ['failed', 'interrupted', 'recoveryRequired'].includes(note) ? 'failed' :
      note.startsWith('waiting') ? 'waiting' : note === 'completed' ? 'done' : undefined
    return { action: runLabels[note]!, note: action, state }
  }
  return { action, note }
}

// The ledger is append-only within the current task. Do not turn the next
// action, a deadline or a proposed assignment into a historical event.
export function workSteps(task: Work, board: BoardSnapshot): FlowEvent[] {
  if (task.hidden || task.unsynced) return []
  return task.log.map((entry, index) => {
    const { action, note, state } = eventText(entry, task, board)
    return {
      key: [task.id, entry.at, index].join('/'),
      label: action || '工作记录',
      time: localTime(entry.at),
      detail: [eventActor(entry, board), action, note].filter(Boolean).join(' · '),
      state,
    }
  })
}

export function lastRecorded(tasks: Work[]) {
  let latest: Work | undefined
  let at = -Infinity
  for (const task of tasks) {
    if (task.hidden || task.unsynced || task.log.length < 2) continue
    const time = Date.parse(task.log.at(-1)!.at)
    if (time > at) {
      latest = task
      at = time
    }
  }
  return latest
}
