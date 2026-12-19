import { fingerprint, type Goal } from '../../domain/team-protocol.js'
import { normalizedBusinessText } from '../../../spec-governance/index.js'
import type { Hold, Round } from './round-model.js'

type Item = Goal['items'][number]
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
