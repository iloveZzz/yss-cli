import { conflict, fingerprint, type Goal, type TeamAction } from '../../domain/team-protocol.js'
import { normalizedBusinessText } from '../../../spec-governance/index.js'
import type { Hold, Round } from './round-model.js'

type Item = Goal['items'][number]
type Version = Round['versions'][number]
type GoalChange = Extract<TeamAction, { kind: 'goal' }>

export const itemsIn = (goal: Goal) => goal.items.filter(item => !goal.exclusions.some(exclusion => exclusion.id === item.id))
// Preserve the original fingerprint for legacy data. A new condition covers
// transitive rules as well as its own text, independently checked on comparison.
export const ruleContent = (item: Item) => item.conditionDigest
  ? [item.conditionDigest, normalizedBusinessText(item.rule)] : item.rule
export function stepTitle(goal: Goal, id: string, title: string) {
  const rows = itemsIn(goal).filter(row => row.step === id)
  return rows.length && rows.every(row => row.conditionDigest) ? undefined : title
}
export const requiredEnvironment = (goal: Goal, item: Item) =>
  item.environment ?? (item.evidenceKind === 'environment' && goal.target.kind === 'environment' ? goal.target.reference : undefined)

export function coverageGaps(version: Version) {
  const goal = version.value
  const scope = goal.coverage
  const gaps: string[] = []
  if (!scope || scope.specDigest !== goal.specDigest) gaps.push('验收清单来源或采用版本待核对。')
  if (scope && new Set(scope.required).size !== scope.required.length) gaps.push('验收清单中的条目编号重复。')
  if (scope?.problems?.length) gaps.push(...scope.problems)
  if (!scope?.required.length || !itemsIn(goal).some(row => row.required)) gaps.push('没有可核对的必验条目或委托交付条件。')
  const missing = new Set(version.omitted)
  if (scope) for (const item of itemsIn(goal)) {
    if (item.required && !scope.required.includes(item.id)) missing.add(item.id)
  }
  for (const id of scope?.required ?? []) {
    if (!goal.items.some(row => row.id === id && row.required) && !goal.exclusions.some(row => row.id === id)) missing.add(id)
  }
  if (missing.size) gaps.push('原清单必验项遗漏，待补回或核对正式排除决定：' + [...missing].join('、'))
  return gaps
}

function touching(a: string, b: string) {
  const [left, x] = a.split('#L')
  const [right, y] = b.split('#L')
  if (left !== right) return left.startsWith(right + '/') || right.startsWith(left + '/')
  if (!x || !y) return true
  const [start, end] = x.split('-L').map(Number)
  const [otherStart, otherEnd] = y.split('-L').map(Number)
  return start <= otherEnd && otherStart <= end
}

// Steps depend on all of an upstream step. Item edges can be narrower, even across
// repositories. A shared rule or overlapping write scope is a positive dependency.
function expand(goal: Goal, steps: Set<string>, items: Set<string>) {
  const active = itemsIn(goal)
  const repos = new Map(goal.steps.map(step => [step.id, step.repository]))
  const visited = new Set<string>()
  for (const step of steps) for (const row of active) if (row.step === step) items.add(row.id)
  function downstream(step: string) {
    if (visited.has(step)) return
    visited.add(step)
    for (const child of goal.steps) if (child.dependsOn?.includes(step)) {
      steps.add(child.id)
      for (const row of active) if (row.step === child.id) items.add(row.id)
      downstream(child.id)
    }
  }
  for (const step of steps) downstream(step)
  for (const id of items) {
    const parent = active.find(row => row.id === id)
    if (parent) downstream(parent.step)
    for (const row of active) {
      if (items.has(row.id)) continue
      if (row.dependsOn?.includes(id) || parent?.frRefs?.some(ref => row.frRefs?.includes(ref)) ||
        parent && repos.get(parent.step) === repos.get(row.step) &&
          parent.paths?.some(a => row.paths?.some(b => touching(a, b)))) items.add(row.id)
    }
  }
  return { steps, items }
}

function changedIds<T extends { id: string }>(old: T[], next: T[]) {
  const before = new Map(old.map(row => [row.id, fingerprint(row)]))
  const after = new Map(next.map(row => [row.id, fingerprint(row)]))
  return new Set([...before.keys(), ...after.keys()].filter(id => before.get(id) !== after.get(id)))
}

function changedScope(previous: Goal, next: Goal) {
  const conditions = (goal: Goal) => itemsIn(goal).map(item => ({ ...item, rule: ruleContent(item) }))
  const assignments = (goal: Goal) => goal.steps.map(step => ({ ...step, title: stepTitle(goal, step.id, step.title) }))
  const steps = changedIds(assignments(previous), assignments(next))
  if (previous.candidate !== next.candidate) for (const step of previous.steps) steps.add(step.id)
  const items = changedIds(conditions(previous), conditions(next))
  for (const item of itemsIn(next)) {
    const old = previous.items.find(row => row.id === item.id)
    if (old && requiredEnvironment(previous, old) !== requiredEnvironment(next, item)) items.add(item.id)
  }
  expand(previous, steps, items)
  expand(next, steps, items)
  return expand(previous, steps, items)
}

export function affectedScope(round: Round, holds: Hold[] = round.holds ?? []) {
  const goal = round.versions.at(-1)!.value
  const steps = new Set<string>()
  const items = new Set<string>()
  for (const hold of holds) {
    if (hold.resolution) continue
    for (const id of hold.steps) steps.add(id)
    for (const id of hold.items ?? []) items.add(id)
    if (hold.declaration && !hold.steps.length && !hold.items?.length) for (const row of goal.steps) steps.add(row.id)
    if (hold.goal) {
      const base = round.versions.find(row => row.version === hold.goalVersion)
      const declared = changedScope(base?.value ?? goal, hold.goal)
      for (const id of declared.steps) steps.add(id)
      for (const id of declared.items) items.add(id)
    }
  }
  for (const id of round.versions.at(-1)!.omitted ?? []) items.add(id)
  return expand(goal, steps, items)
}

// A manager can schedule a decision, but cannot edit it or resolve an undecided
// declaration by posting a normal goal change.
export function protectDeclarations(round: Round, change: GoalChange) {
  const current = round.versions.at(-1)!.value
  // A proposal contains the complete goal as seen by the decision maker. If a
  // separate declaration was adopted first, applying that whole snapshot would
  // undo it. Preserve those accepted rules and only transplant this decision.
  for (const hold of round.holds ?? []) {
    if (!hold.declaration || hold.resolution || !change.resolveHolds?.includes(hold.id)) continue
    const base = round.versions.find(row => row.version === hold.goalVersion)?.value
    if (!base || !hold.goal || fingerprint({ ...hold.goal, autoClose: current.autoClose }) !==
      fingerprint({ ...change.goal, autoClose: current.autoClose })) {
      conflict('请按有权人已声明的完整决定纳入本轮，不能更改原要求或代替业务决定。')
    }
    if (base === current) continue
    const shape = (goal: Goal) => fingerprint({ ...goal, items: goal.items.map(item => item.id) })
    if (shape(base) !== shape(current)) conflict('原声明涉及的目标结构已变，请由有权人核对冲突。')
    const changed = changedIds(base.items, current.items)
    const locked = affectedScope(round, [hold])
    if ([...changed].some(id => locked.items.has(id))) conflict('原声明涉及的条目已变化，请核对原决定。')
    change = { ...change, goal: { ...change.goal, items: change.goal.items.map(item =>
      changed.has(item.id) ? current.items.find(row => row.id === item.id)! : item) } }
  }
  const affected = changedScope(current, change.goal)
  for (const hold of round.holds ?? []) {
    if (!hold.declaration || hold.resolution || change.resolveHolds?.includes(hold.id)) continue
    const locked = affectedScope(round, [hold])
    if ([...affected.items].some(id => locked.items.has(id)) ||
      [...affected.steps].some(id => locked.steps.has(id) || current.items.some(row => row.step === id && locked.items.has(row.id))) ||
      fingerprint(current.target) !== fingerprint(change.goal.target) || current.scope !== change.goal.scope ||
      fingerprint(current.coverage ?? null) !== fingerprint(change.goal.coverage ?? null) || current.specDigest !== change.goal.specDigest) {
      conflict('本轮已有业务声明，相关范围须等待有权人决定或按原决定纳入。')
    }
  }
  return change
}

// A missing dependency is not proof of independence. Only a manager's accepted comparison
// can bridge the gap, and it cannot contradict a changed candidate, assignment or rule.
function verifyImpact(previous: Goal, next: Goal, impact: NonNullable<GoalChange['impact']>) {
  const claims = new Map(impact.independent.map(row => [row.step, row]))
  if (claims.size !== impact.independent.length) conflict('同一步骤只能提交一份独立性依据。')
  const before = itemsIn(previous)
  const after = itemsIn(next)
  const changed = changedScope(previous, next)
  for (const claim of impact.independent) {
    const step = next.steps.find(row => row.id === claim.step)
    const prior = previous.steps.find(row => row.id === claim.step)
    if (!step || !prior || changed.steps.has(claim.step)) {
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
      return !old || !item || changed.items.has(id) || item.dependsOn?.some(dependency => {
        const parent = after.find(row => row.id === dependency)
        const proof = parent && claims.get(parent.step)
        return !proof || !!proof.items && !proof.items.includes(dependency)
      })
    })) conflict('验收范围、规则或环境已变化，不能沿用该项的旧依据。', { step: step.id })
  }
}

export function adoptGoal(previous: Version, change: GoalChange, unresolved: Set<string>) {
  const goal = { ...change.goal, items: [...change.goal.items], autoClose: previous.value.autoClose }
  const detached: Item[] = []
  const omitted = new Set<string>()
  // A missing source row is not repaired merely by echoing a retained item in
  // the next form. The current adopted source or an explicit exclusion must
  // account for it. Carry forward even a gap that never had a parseable row.
  for (const id of [...previous.omitted ?? [], ...previous.value.coverage?.required ?? []]) {
    if (previous.value.exclusions.some(row => row.id === id) || goal.exclusions.some(row => row.id === id)) continue
    if (!goal.items.some(row => row.id === id && row.required) || !goal.coverage?.required.includes(id)) omitted.add(id)
  }
  for (const old of [...itemsIn(previous.value), ...previous.detached ?? []]) {
    const item = goal.items.find(row => row.id === old.id)
    const excluded = goal.exclusions.some(row => row.id === old.id)
    if (unresolved.has(old.id) && (!item || excluded)) conflict('不能移除或排除尚有失败、退回或阻塞的验收项。', { item: old.id })
    if (excluded) continue
    if (item) {
      if (old.required && !item.required) conflict('必验项只能凭明确的排除决定移出分母。', { item: old.id })
      if (old.manual && !old.uncertain && old.mode !== 'unknown' && !item.manual) conflict('原轮约定的人工签收仍然有效。', { item: old.id })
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
  return { value: goal, detached, omitted: [...omitted], impact }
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
  const structure = (goal: Goal) => fingerprint({ ...goal,
    items: goal.items.map(({ rule: _rule, conditionDigest: _digest, ...rest }) => rest) })
  if (structure(base) !== structure(incoming) || structure(base) !== structure(current.value)) return reject()
  verifyImpact(base, incoming, action.impact)
  const proven = (impact: GoalChange['impact'], item: Item) => impact!.independent.some(row =>
    row.step === item.step && (!row.items || row.items.includes(item.id)))
  const local = changedIds(base.items, incoming.items)
  const accepted = changedIds(base.items, current.value.items)
  if (!local.size || !accepted.size ||
    base.items.some(item => local.has(item.id) && !proven(current.impact, item) ||
      accepted.has(item.id) && !proven(action.impact, item))) return reject()
  return { ...action, goalVersion: current.version, revision: round.revision, goal: {
    ...current.value, items: current.value.items.map((item, i) => local.has(item.id) ? incoming.items[i] : item),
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
