import { WorkbenchError } from '../../../../protocol.js'
import type { ReportInput } from '../../domain/team-protocol.js'
import type { DeliveryWindow } from '../../../delivery-autonomy/index.js'
import type { TeamRoundView } from './team-round-view.js'

type Round = Pick<TeamRoundView, 'active' | 'goal' | 'progress' | 'bindings' | 'versions'>

export function stepBlocker(round: Round, stepId: string, principal: string, selected?: readonly string[]): string | undefined {
  if (!round.active) return '原轮已取消或已结案，不能继续原任务。'
  const step = round.goal.value.steps.find(s => s.id === stepId)
  if (!step) return `原步骤 ${stepId} 已移除，不能继续原任务。`
  if (step.assignee && step.assignee !== principal) return `步骤 ${stepId} 已改派给 ${step.assignee}。`
  const current = round.progress.steps.find(s => s.id === stepId)
  if (!current) return `无法核对步骤 ${stepId} 的当前归属。`
  const items = round.progress.items.filter(item => item.step === stepId && (!selected || selected.includes(item.id)))
  if (selected?.some(id => !items.some(row => row.id === id))) return '原验收范围已变动，暂停核对相关条目。'
  for (const [state, reason] of [['ownershipPending', '归属待核对'], ['impactPending', '变更影响尚未核清']] as const) {
    if (current.state === state || items.some(item => item.state === state)) {
      return `步骤 ${stepId} 或关联验收项${reason}，暂停后续动作。`
    }
  }
}

export interface BoundStep {
  bindingId: string
  step: string
  goalVersion: string
  candidate: string
  specDigest?: string
  items?: readonly string[]
}

type Continuity = { reason: string } | { window: DeliveryWindow }

/** The server's accepted change history is the only proof of independence. A queued report
 * is immutable, so it must still fit in full. A new action may narrow the original job. */
export function bindingWindow(
  round: Round,
  binding: BoundStep,
  accountId: string,
  delegatedBy?: string | null,
  narrow = false,
): Continuity {
  const principal = delegatedBy ?? accountId
  const blocked = stepBlocker(round, binding.step, principal, [])
  if (blocked) return { reason: blocked }
  const original = round.bindings?.find(row => row.id === binding.bindingId)
  if (!original || original.actor !== accountId || (original.delegatedBy ?? null) !== (delegatedBy ?? null) ||
      original.step !== binding.step || original.goalVersion !== binding.goalVersion || original.candidate !== binding.candidate) {
    return { reason: '团队未能核实原作业绑定、执行账号或委托关系。' }
  }
  const changed = round.goal.version !== binding.goalVersion
  const previous = changed ? round.versions?.find(row => row.version === binding.goalVersion) : round.goal
  if (!previous || previous.value.candidate !== binding.candidate || round.goal.value.candidate !== binding.candidate) {
    return { reason: '原候选无法核实或团队候选已更换，请按当前候选复核。' }
  }
  const sourceStep = previous.value.steps.find(row => row.id === binding.step)
  const step = round.progress.steps.find(row => row.id === binding.step)!
  if (!sourceStep || sourceStep.repository !== step.repository ||
      (binding.specDigest && previous.value.specDigest !== binding.specDigest) ||
      (original.specDigest && original.specDigest !== previous.value.specDigest)) {
    return { reason: '原任务采用的工程、材料与团队原绑定不一致。' }
  }
  const before = previous.value.items.filter(item => item.step === binding.step &&
    !previous.value.exclusions.some(excluded => excluded.id === item.id))
  const locked = original.items ?? before.map(row => row.id)
  const requested = binding.items ?? locked
  if (requested.some(id => !locked.includes(id) || !before.some(row => row.id === id)) ||
      (narrow && original.items?.some(id => !requested.includes(id)))) {
    return { reason: '任务验收范围与原团队绑定不一致。' }
  }
  const whole = !changed || step.independentFrom?.includes(binding.goalVersion)
  const active = requested.filter(id => {
    const item = round.progress.items.find(row => row.step === binding.step && row.id === id)
    return item && !stepBlocker(round, binding.step, principal, [id]) &&
      (whole || item.independentFrom?.includes(binding.goalVersion))
  })
  if ((!whole && !active.length) || (requested.length && !active.length) || (!narrow && active.length !== requested.length)) {
    return { reason: `步骤 ${binding.step} 的原范围含待核对项，尚无受理依据证明规则、依赖和候选独立。` }
  }
  const paused = requested.filter(id => !active.includes(id))
  const split = !whole || paused.length > 0 || active.length !== before.length || step.state === 'partial' ||
    round.progress.items.some(row => row.step === binding.step && !active.includes(row.id))
  const paths = new Set<string>()
  for (const id of active) {
    const was = before.find(row => row.id === id)?.paths
    const now = round.goal.value.items.find(row => row.step === binding.step && row.id === id)?.paths
    if (!was?.length || !now?.length || was.length !== now.length || !was.every(path => now.includes(path))) {
      if (split && narrow) return { reason: `验收项 ${id} 缺少可核实的独立写入路径，禁止按整步续写。` }
      return { window: { items: active, paused } }
    }
    for (const path of was) paths.add(path)
  }
  return { window: { items: active, paused, ...(paths.size && { paths: [...paths] }) } }
}

export function bindingBlocker(round: Round, binding: BoundStep, accountId: string, delegatedBy?: string | null) {
  const result = bindingWindow(round, binding, accountId, delegatedBy)
  return 'reason' in result ? result.reason : undefined
}

/** Check the entire pending report before sending each original and again before the report. */
export function checkReportTarget(
  target: {
    value: { spec: { id: string, projectId: string }, round: Round & { id: string, projectId: string, specId: string } | null,
      permissions: readonly string[] }
    freshness: string, accountId: string, delegatedBy?: string | null
  },
  action: ReportInput, specId: string, originals: boolean, initial?: { accountId: string, version: string, active: boolean },
) {
  if (target.freshness !== 'online') throw new WorkbenchError('UNAVAILABLE', '重连后需先读回本轮。', 503)
  const { spec, round, permissions } = target.value
  if (!permissions.includes('report') || spec.id !== specId || spec.projectId !== action.projectId ||
      !round || round.id !== action.roundId || round.projectId !== action.projectId || round.specId !== specId ||
      (!round.active && !action.bindingId && !action.historicalObservation) ||
      (round.active && !action.bindingId && round.goal.version !== action.goalVersion) ||
      (initial && (target.accountId !== initial.accountId || round.active !== initial.active ||
        round.goal.version !== initial.version))) {
    throw new WorkbenchError('CONFLICT', '原轮次、目标版本或当前上报权限已变化，报告待核对。', 409)
  }
  if (round.active && action.bindingId) {
    const reason = bindingBlocker(round, { ...action, bindingId: action.bindingId }, target.accountId, target.delegatedBy)
    if (reason) throw new WorkbenchError('CONFLICT', reason, 409)
  }
  if (originals && (target.delegatedBy || !permissions.includes('origin'))) {
    throw new WorkbenchError('CONFLICT', '当前账号无受控原件权限，已阻止发送。', 409)
  }
  return { accountId: target.accountId, version: round.goal.version, active: round.active }
}
