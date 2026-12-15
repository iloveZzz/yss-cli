import type { AcceptanceMode, LocalTeam, TeamClause, TeamGoal } from '@/services/workbench-team'

export type GoalItem = TeamGoal['items'][number]
type Adoption = NonNullable<LocalTeam['local']>

export const modeLabels: Record<AcceptanceMode, string> = {
  objective: '客观实测', experience: '体验签收', mixed: '实测与体验', unknown: '方式待核对',
}

export function acceptanceMode(item: Pick<GoalItem, 'mode' | 'manual' | 'uncertain'>): AcceptanceMode {
  return item.uncertain ? 'unknown' : item.mode ?? (item.manual ? 'experience' : 'objective')
}

export function applyMode(item: GoalItem, mode: AcceptanceMode) {
  item.mode = mode
  item.manual = mode !== 'objective'
  item.uncertain = mode === 'unknown'
}

function suggestion(clause: TeamClause, old?: GoalItem): GoalItem {
  const { id, rule, frRefs } = clause
  const item: GoalItem = {
    id, rule, step: clause.group ?? 'implementation', required: true, originalRequired: false, manual: false,
    ...old, evidenceKind: clause.evidenceKind ?? old?.evidenceKind ?? 'actual',
  }
  item.rule = rule
  item.conditionDigest = clause.conditionDigest
  if (frRefs) item.frRefs = frRefs.length ? frRefs : undefined
  const suggested = clause.uncertain ? 'unknown' : clause.mode ?? (clause.manual ? 'experience' : 'unknown')
  // Never infer that a previously agreed review or an explicit original can be dropped.
  const mode = old?.manual && !old.uncertain && old.mode!=='unknown' && suggested === 'objective' ? acceptanceMode(old) : suggested
  applyMode(item, mode)
  return item
}

/** A new round starts from the adopted source. During a round, absence is never an exclusion. */
export function goalFromAdoption(input: Adoption | undefined, previous: TeamGoal | undefined, changing: boolean): TeamGoal {
  if (!input?.specDigest || input.sourceProblem || !input.coverage) {
    if (previous && changing) return JSON.parse(JSON.stringify(previous)) as TeamGoal
    throw new Error('缺少可核对的最新采用材料，请从已登记的规格核实范围。')
  }
  const current = changing ? previous : undefined
  const itemsById = new Map(current?.items.map(item => [item.id, item]))
  const steps = new Map(current?.steps.map(step => [step.id, { ...step }]))
  const groupSteps = new Map<string, Set<string>>()
  const clauses = input.clauses.filter(clause => !input.ambiguousItems?.includes(clause.id))
  for (const clause of clauses) {
    const old = itemsById.get(clause.id)
    const item = suggestion(clause, old)
    itemsById.set(item.id, item)
    if (!steps.has(item.step)) steps.set(item.step, {
      id: item.step, title: clause.groupTitle || '实现与验收', stage: 'implementation',
      repository: input.source.repository, required: true,
    })
    if (clause.group) {
      const ids = groupSteps.get(clause.group) ?? new Set<string>()
      ids.add(item.step)
      groupSteps.set(clause.group, ids)
    }
  }
  for (const clause of clauses) {
    const step = steps.get(itemsById.get(clause.id)!.step)!
    const dependencies = new Set(step.dependsOn)
    for (const group of clause.dependsOn ?? []) {
      for (const parent of groupSteps.get(group) ?? []) if (step.id !== parent) dependencies.add(parent)
    }
    if (dependencies.size) step.dependsOn = [...dependencies]
  }
  if (!steps.size) steps.set('implementation', {
    id: 'implementation', title: '实现与验收', stage: 'implementation', repository: input.source.repository, required: true,
  })
  return {
    scope: input.scope ?? current?.scope ?? '', candidate: input.candidate, specDigest: input.specDigest,
    coverage: input.coverage, target: current?.target ?? { kind: 'pending' }, autoClose: current?.autoClose ?? true,
    steps: [...steps.values()], items: [...itemsById.values()], exclusions: current?.exclusions ?? [],
  }
}

export function compareGoal(previous: TeamGoal | undefined, goal: TeamGoal) {
  const before = new Map(previous?.items.map(item => [item.id, item]))
  const excluded = new Set(goal.exclusions.map(row => row.id))
  const required = new Set(goal.coverage?.required ?? goal.items.map(item => item.id))
  const rows: Record<'新增' | '变化' | '保留' | '旧版独有' | '已排除', string[]> = {
    新增: [], 变化: [], 保留: [], 旧版独有: [], 已排除: [...excluded],
  }
  for (const item of goal.items) {
    const original = before.get(item.id)
    if (!item.id || excluded.has(item.id)) continue
    if (!original) rows.新增.push(item.id)
    else if (!required.has(item.id)) rows.旧版独有.push(item.id)
    else if ((original.conditionDigest && item.conditionDigest
      ? original.conditionDigest !== item.conditionDigest
      : original.rule !== item.rule) || original.step !== item.step ||
      original.evidenceKind !== item.evidenceKind || acceptanceMode(original) !== acceptanceMode(item) ||
      original.required !== item.required || original.originalRequired !== item.originalRequired ||
      original.environment !== item.environment || String(original.dependsOn) !== String(item.dependsOn) ||
      String(original.paths) !== String(item.paths) || String(original.frRefs) !== String(item.frRefs) ||
      previous?.exclusions.some(entry => entry.id === item.id)) rows.变化.push(item.id)
    else rows.保留.push(item.id)
  }
  const ids = new Set(goal.items.map(item => item.id))
  for (const id of before.keys()) if (!ids.has(id)) rows.旧版独有.push(id)
  return rows
}
