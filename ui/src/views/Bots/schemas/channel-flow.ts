import type { AvatarActivity } from './avatar-activity'
import { canConsumeCandidate, currentTask, hasStepProof, locating, stepState, type ChannelStep } from '@yss/protocol/contracts/bot-channel-plan.js'
import { executing, latestAttempts, onHold, pendingScope } from '@yss/protocol/contracts/bot-channel-activity.js'
import type { ChannelMatter, MatterTask } from '@yss/protocol/contracts/bot-matter.js'
import type { Assistant } from '@/services/workbench-bots'
import { DELEGATION_STATUS_LABELS } from '@/services/workbench-delegation'
import { isClosedMatter } from './channel-matter'

function layers(steps: ChannelStep[]) {
  const rows: ChannelStep[][] = []
  const placed = new Set<string>()
  let remaining = steps
  if (new Set(steps.map(s => s.key)).size !== steps.length) return { rows, error: '分工编号重复' }
  if (steps.some(s => s.needs.some(key => !steps.some(parent => parent.key === key)))) return { rows, error: '缺少上游分工' }
  while (remaining.length) {
    const row = remaining.filter(s => s.needs.every(k => placed.has(k)))
    if (!row.length) return { rows, error: '依赖循环，请调整分工' }
    rows.push(row)
    row.forEach(s => placed.add(s.key))
    remaining = remaining.filter(s => !placed.has(s.key))
  }
  return { rows, error: '' }
}

function taskStatus(item: ChannelMatter, step: ChannelStep, detail: string, task?: MatterTask) {
  if (item.status === 'stopping') return '停止待核对'
  if (item.status === 'terminated') return '已终止'
  if (onHold(item,step.assistantId,task?.jobId)) return task && !task.endedAt ? '停写待核对' : '已停写'
  if (detail === '已核实') return detail
  if (task?.candidate === 'written') return '写回待核对'
  if (detail === '办理中' && task) return task.status === 'running' ? '待核对' : DELEGATION_STATUS_LABELS[task.status]
  if (detail === '等待上游有效成果') return '等待上游'
  if (detail.includes('回执')) return '回执待核对'
  if (detail.includes('证据')) return '待补证据'
  if (detail.includes('授权')) return '等待授权'
  if (detail.includes('规则')) return '待确认规则'
  if (detail.includes('候选') && detail.includes('待人工写回')) return '候选待写回'
  if (detail === '可派发' && locating(item,step)) return '待只读定位'
  return detail
}

// Older plans only bind tasks by owner and prior task IDs. Never attach one receipt to two steps.
function distinguishSteps(item: ChannelMatter, steps: ChannelStep[]) {
  const tasks = latestAttempts(item)
  const ambiguous = new Set<string>()
  const mapped = steps.map(step => {
    const eligible = tasks.filter(t => t.calleeAssistantId === step.assistantId && !step.priorTasks.includes(t.id))
    const siblings = steps.filter(s => s !== step && s.assistantId === step.assistantId && s.projectId === step.projectId)
    const excluded = eligible.filter(t => {
      if ((t.projectId ?? '') !== step.projectId) return true
      if (!siblings.some(s => !s.priorTasks.includes(t.id))) return false
      ambiguous.add(step.key)
      return true
    })
    if (!excluded.length) return step
    const onlyOtherProjects = eligible.every(t => !steps.some(s => s.assistantId === t.calleeAssistantId &&
      s.projectId === (t.projectId ?? '') && !s.priorTasks.includes(t.id)))
    return { ...step, projectChanged: step.projectChanged || onlyOtherProjects,
      priorTasks: [...step.priorTasks, ...excluded.map(t => t.id)] }
  })
  return { mapped, ambiguous }
}

export function channelFlow(item: ChannelMatter, assistants: Assistant[], uncertain: boolean) {
  const { mapped, ambiguous } = distinguishSteps(item,item.plan?.steps ?? [])
  const m = item.plan ? { ...item, plan: { ...item.plan, steps: mapped } } : item
  const { rows, error } = layers(mapped)
  const complex = rows.some((row,i) => row.length > 2 || row.some(s => s.needs.some(k => !rows[i-1]?.some(p => p.key === k))) ||
    (row.length === 2 && rows[i-1]?.length === 2 && row.some((s,j) => s.needs.some(k => rows[i-1]?.[j]?.key !== k))))
  const fallback = error || (complex ? '依赖较多，按分工列出' : '')
  const seats = mapped.map((step, index) => {
    const assistant = assistants.find(a => a.id === step.assistantId)
    const name = assistant?.settings.name || '原成员不可用'
    const short = name.replace(/需求与规格助手$|研发助手$|助手$/u,'').trim() || name
    const duplicate = mapped.filter(s => s.assistantId === step.assistantId).length > 1
    const caption = duplicate ? short + ' · ' + (index + 1) : assistants.some(a => a.id !== step.assistantId &&
      a.settings.name === name) ? short + ' · ' + step.assistantId.slice(0,4) : short
    const task = currentTask(m,step)
    const detail = error || (ambiguous.has(step.key) ? '同一成员有多步，需核对任务归属' : stepState(m,step))
    // A scope identifies an actor and project, not a step. Ambiguous scopes stay in the matter-level review.
    const uniqueWriter = step.write && !step.projectChanged && !mapped.some(s => s !== step && s.write &&
      !s.projectChanged && s.assistantId === step.assistantId && s.projectId === step.projectId)
    const requests = error || !uniqueWriter || isClosedMatter(m) || m.status === 'stopping' ? [] :
      m.scopes.filter(s => pendingScope(m,s) && step.assistantId === s.assistantId && step.projectId === s.projectId)
    const active = !uncertain && detail === '办理中' && task && executing(m,task) && !requests.length
    const token = active ? JSON.stringify([task.id,task.attempt,task.jobId]) : ''
    const label = uncertain ? '待核对' : requests.length ? '待授权' : active ?
      step.independent ? '复验中' : task.readOnly && step.write ? '只读定位' : '执行中' : taskStatus(m,step,detail,task)
    const state = uncertain ? 'idle' : requests.length || task?.status === 'waiting_human' ? 'ask' :
      active ? 'active' : detail === '已核实' ? 'done' : /未通过|不可用|过期|失败|缺少|循环/.test(detail) ? 'blocked' : 'idle'
    const receipt = task && m.receipts.find(r => r.batchId === task.batchId &&
      (r.memberAttempts[task.id] ?? r.decisions[task.id]?.attempt) === task.attempt)
    const decision = task && receipt?.decisions[task.id]
    const locator = error ? 'step-' + index : step.key
    const avatarPhase: AvatarActivity['phase'] | undefined = state === 'active' ? 'running'
      : state === 'ask' ? 'waiting' : state === 'blocked' ? 'blocked' : undefined
    return { step, index, locator, name, caption, avatar: assistant?.settings.avatar, avatarPhase, label, detail, requests, task, token, state,
      receipt, decision: decision?.attempt === task?.attempt ? decision : undefined,
      usable: !error && !ambiguous.has(step.key) && canConsumeCandidate(m,step), locating: locating(m,step) }
  })
  const byKey = new Map(seats.map(s => [s.step.key,s]))
  const nodes = seats.map(seat => {
    const dependencies = [...new Set(seat.step.needs)].map(key => {
      const from = byKey.get(key)
      const snapshot = from?.task?.validation?.snapshot
      const used = !!snapshot && !!seat.task?.upstreamSnapshotIds?.includes(snapshot.id)
      const satisfied = !!from && !uncertain && !error && !ambiguous.has(key) && (used ? from.usable :
        from.state === 'done' && (!seat.step.independent || hasStepProof(m,from.step)))
      return { key, name: from?.caption ?? '缺少上游', satisfied }
    })
    const waiting = dependencies.filter(d => !d.satisfied).map(d => {
      const role = byKey.get(d.key)?.step.role
      if (role === 'frontend' || d.name.endsWith('前端')) return '前端'
      if (role === 'backend' || d.name.endsWith('后端')) return '后端'
      return d.name
    })
    const both = waiting.length === 2 && waiting.includes('前端') && waiting.includes('后端')
    const label = seat.label === '等待上游' && waiting.length ? both ? '等前后端' : '等' + waiting.join('、') : seat.label
    return { ...seat, label, dependencies, dependencyText: dependencies.map(d => d.name + (d.satisfied ? '（已满足）' : '（待核对）')).join('、') }
  })
  const levels = fallback ? [] : rows.map(row => row.map(step => nodes.find(node => node.step.key === step.key)!))
  return { nodes, levels, fallback, version: item.version, revision: item.plan?.revision, id: item.id,
    uncertain, stopped: !!item.takenOver || isClosedMatter(item) || item.status === 'stopping' }
}
export type ChannelFlow = ReturnType<typeof channelFlow>
export type FlowNode = ChannelFlow['nodes'][number]

export function connectors(above: FlowNode[], below: FlowNode[]) {
  const x = (row: FlowNode[], index: number) => row.length === 1 ? 150 : index === 0 ? 72 : 228
  const join = below.length === 1 && below[0]?.dependencies.length === 2
  const paths = below.flatMap((node, i) => node.dependencies.flatMap(dep => {
    const pos = above.findIndex(n => n.step.key === dep.key)
    if (pos < 0) return []
    const a = x(above,pos)
    const b = x(below,i)
    const d = join ? `M${a} 0 V8 Q${a} 22 ${a < b ? a+14 : a-14} 22 H150` :
      a === b ? `M${a} 0 V43` : `M${a} 0 V8 Q${a} 21 ${a < b ? a+13 : a-13} 21 H${b > a ? b-13 : b+13} Q${b} 21 ${b} 34 V43`
    return [{ d, target: node.step.key, ready: dep.satisfied, stem: false }]
  }))
  if (join) paths.push({ d: 'M150 22 V43', target: below[0]!.step.key, ready: paths.every(p => p.ready), stem: true })
  return { paths, join }
}
