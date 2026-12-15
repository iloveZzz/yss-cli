import type { TeamRoundView } from './team-round-view.js'

type Round = Pick<TeamRoundView, 'active' | 'goal' | 'progress' | 'bindings' | 'versions'>

export function stepBlocker(round: Round, stepId: string, principal: string): string | undefined {
  if (!round.active) return '原轮已取消或已结案，不能继续原任务。'
  const step = round.goal.value.steps.find(s => s.id === stepId)
  if (!step) return `原步骤 ${stepId} 已移除，不能继续原任务。`
  if (step.assignee && step.assignee !== principal) return `步骤 ${stepId} 已改派给 ${step.assignee}。`
  const current = round.progress.steps.find(s => s.id === stepId)
  if (!current) return `无法核对步骤 ${stepId} 的当前归属。`
  const items = round.progress.items.filter(item => item.step === stepId)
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
}

// Independence comes from the team's accepted change history, never from comparing titles or IDs.
export function bindingBlocker(
  round: Round,
  binding: BoundStep,
  accountId: string,
  delegatedBy?: string | null,
): string | undefined {
  const blocked = stepBlocker(round, binding.step, delegatedBy ?? accountId)
  if (blocked) return blocked
  const original = round.bindings?.find(row => row.id === binding.bindingId)
  if (!original || original.actor !== accountId || (original.delegatedBy ?? null) !== (delegatedBy ?? null) ||
      original.step !== binding.step || original.goalVersion !== binding.goalVersion || original.candidate !== binding.candidate) {
    return '团队未能核实原作业绑定、执行账号或委托关系。'
  }
  const changed = round.goal.version !== binding.goalVersion
  const originalGoal = changed ? round.versions?.find(row => row.version === binding.goalVersion) : round.goal
  if (!originalGoal || originalGoal.value.candidate !== binding.candidate || round.goal.value.candidate !== binding.candidate) {
    return '原候选无法核实或团队候选已更换，请按当前候选复核。'
  }
  if ((binding.specDigest && originalGoal.value.specDigest !== binding.specDigest) ||
      (original.specDigest && original.specDigest !== originalGoal.value.specDigest)) {
    return '原任务采用的材料与团队原绑定不一致。'
  }
  if (changed) {
    const proof = round.progress.steps.find(step => step.id === binding.step)?.independentFrom
    if (!Array.isArray(proof) || !proof.includes(binding.goalVersion)) {
      return `团队目标已换版，尚无受理依据证明步骤 ${binding.step} 的规则、依赖和候选独立，暂停旧条件下的新动作。`
    }
  }
}
