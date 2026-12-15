import { conflict, fingerprint, type Goal, type TeamAction } from '../../domain/team-protocol.js'
import type { Round } from './round-model.js'

type Item = Goal['items'][number]
type Version = Round['versions'][number]
type GoalChange = Extract<TeamAction, { kind: 'goal' }>

export const itemsIn = (goal: Goal) => goal.items.filter(item => !goal.exclusions.some(exclusion => exclusion.id === item.id))
export const requiredEnvironment = (goal: Goal, item: Item) =>
  item.environment ?? (item.evidenceKind === 'environment' && goal.target.kind === 'environment' ? goal.target.reference : undefined)

// A missing dependency is not proof of independence. Only a manager's accepted comparison
// can bridge the gap, and it cannot contradict a changed candidate, assignment or rule.
function verifyImpact(previous: Goal, next: Goal, impact: NonNullable<GoalChange['impact']>) {
  const claims = new Map(impact.independent.map(row => [row.step, row]))
  if (claims.size !== impact.independent.length) conflict('同一步骤只能提交一份独立性依据。')
  const before = itemsIn(previous)
  const after = itemsIn(next)
  for (const claim of impact.independent) {
    const step = next.steps.find(row => row.id === claim.step)
    const prior = previous.steps.find(row => row.id === claim.step)
    if (!step || !prior || previous.candidate !== next.candidate || fingerprint(prior) !== fingerprint(step)) {
      conflict('候选、步骤、执行人或依赖已变更，不能沿用该步骤的旧依据。', { step: claim.step })
    }
    if (step.dependsOn?.some(id => !claims.has(id) || claims.get(id)?.items)) {
      conflict('上游步骤未证明独立，不能沿用该步骤的旧依据。', { step: step.id })
    }
    const oldItems = before.filter(item => item.step === step.id)
    const newItems = after.filter(item => item.step === step.id)
    const ids = claim.items ?? newItems.map(item => item.id)
    if ((!claim.items && oldItems.length !== newItems.length) || new Set(ids).size !== ids.length || ids.some(id => {
      const old = oldItems.find(row => row.id === id)
      const item = newItems.find(row => row.id === id)
      return !old || !item || fingerprint(item) !== fingerprint(old) ||
        requiredEnvironment(next, item) !== requiredEnvironment(previous, old)
    })) conflict('验收范围、规则或环境已变化，不能沿用该项的旧依据。', { step: step.id })
  }
}

export function adoptGoal(previous: Version, change: GoalChange, unresolved: Set<string>) {
  const goal = { ...change.goal, items: [...change.goal.items], autoClose: previous.value.autoClose }
  const detached: Item[] = []
  const omitted = new Set<string>()
  for (const old of [...itemsIn(previous.value), ...previous.detached ?? []]) {
    const item = goal.items.find(row => row.id === old.id)
    const excluded = goal.exclusions.some(row => row.id === old.id)
    if (unresolved.has(old.id) && (!item || excluded)) conflict('不能移除或排除尚有失败、退回或阻塞的验收项。', { item: old.id })
    if (excluded) continue
    if (item) {
      if (old.required && !item.required) conflict('必验项只能凭明确的排除决定移出分母。', { item: old.id })
      if (old.manual && !item.manual) conflict('原轮约定的人工签收仍然有效。', { item: old.id })
    } else if (old.required) {
      // An accidental deletion cannot reduce the denominator or re-authorize a removed step.
      omitted.add(old.id)
      if (goal.steps.some(step => step.id === old.step)) goal.items.push(old)
      else detached.push(old)
    }
  }
  if (goal.items.length + detached.length > 200) conflict('含旧版仍须验收的条款已超过本轮上限。')
  const impact = change.impact ?? { independent: [] }
  if (impact.independent.some(row => previous.value.items.some(item => item.step === row.step &&
    omitted.has(item.id) && (!row.items || row.items.includes(item.id))))) {
    conflict('原必验项遗漏，核对采用材料后才能沿用该项依据。')
  }
  verifyImpact(previous.value, goal, impact)
  return { value: goal, detached, impact }
}

// Merge only adjacent edits of independent conditions, never two distinct source digests.
// Rebuilding a combined source or reconciling a policy change belongs at the original editor.
export function mergeIndependentConditions(round: Round, action: GoalChange): GoalChange {
  const previous = round.versions.at(-2)
  const current = round.versions.at(-1)!
  const reject = () => conflict('目标版本或适用条件已经改变，请保留输入并核对冲突范围。')
  if (!previous || previous.version !== action.goalVersion || current.revision !== round.revision ||
    action.revision + 1 !== round.revision || !current.impact || !action.impact || action.resolveHolds?.length ||
    round.holds?.some(hold => hold.resolution?.id === current.id)) return reject()

  const base = previous.value
  const incoming = { ...action.goal, autoClose: base.autoClose }
  const structure = (goal: Goal) => fingerprint({ ...goal, items: goal.items.map(({ rule: _rule, ...rest }) => rest) })
  if (structure(base) !== structure(incoming) || structure(base) !== structure(current.value)) return reject()
  verifyImpact(base, incoming, action.impact)
  const changedSteps = (goal: Goal) => new Set(goal.items.filter((row, i) => row.rule !== base.items[i].rule).map(row => row.step))
  const local = changedSteps(incoming)
  const accepted = changedSteps(current.value)
  if (!local.size || !accepted.size ||
    [...local].some(step => !current.impact!.independent.some(row => row.step === step && !row.items)) ||
    [...accepted].some(step => !action.impact!.independent.some(row => row.step === step && !row.items))) return reject()
  return { ...action, goalVersion: current.version, revision: round.revision, goal: {
    ...current.value, items: current.value.items.map((item, i) => local.has(item.step) ? incoming.items[i] : item),
  } }
}

// Walk every intervening version. Returning to identical text does not restore an interrupted mandate.
export function independentFrom(round: Round, step: string, item?: string, historical = false) {
  const versions: string[] = []
  for (let i = round.versions.length - 1; i > 0; i--) {
    const impact = round.versions[i].impact
    if (!impact) {
      // Legacy versions retain previously accepted evidence, but grant no new Bot continuation.
      if (!historical) break
    } else {
      const proof = impact.independent.find(row => row.step === step)
      if (!proof || (proof.items && (!item || !proof.items.includes(item)))) break
    }
    versions.push(round.versions[i - 1].version)
  }
  return versions
}

export function affectedSteps(round: Round) {
  const steps = round.versions.at(-1)!.value.steps
  const affected = new Set(round.holds?.flatMap(hold => hold.resolution ? [] : hold.steps))
  for (const id of affected) {
    for (const step of steps) if (step.dependsOn?.includes(id)) affected.add(step.id)
  }
  return affected
}
