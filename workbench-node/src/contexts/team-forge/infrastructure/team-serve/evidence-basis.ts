import { fingerprint, type EvidenceBasis, type Goal, type ReportInput } from '../../domain/team-protocol.js'
import { itemsIn, requiredEnvironment } from './adoption.js'
import type { Report, Round } from './round-model.js'

type Item = Goal['items'][number]
type Delivery = {
  repository: string, version: string, reportId: string, components: Map<string, EvidenceBasis>, verified: boolean,
}

export const strictBasis = (round: Round) => round.active || round.basisPolicy === 'delivery'
export const contributes = (report: Report) => report.attribution === 'current' ||
  (report.attribution === 'late' && report.reusable === true)
export const valid = (round: Round, reportId: string, item?: string) => !round.invalidations.some(entry =>
  entry.reportId === reportId && (entry.item === undefined || entry.item === item))

function delivery(input: ReportInput) {
  return input.deliveryArtifact ? {
    repository: input.deliveryArtifact.repository, version: input.deliveryArtifact.frozenDigest,
  } : input.basis
}

// A revoked proof must never roll the delivery back to the preceding package.
// A verified independent late observation may establish the first delivery for
// that repository. It can never replace an existing delivery, even if revoked.
export function delivered(round: Round) {
  const latest = new Map<string, Delivery>()
  const current = round.versions.at(-1)!.value
  for (const report of round.reports) {
    if ((!contributes(report) && report.attribution !== 'reverified') || report.input.candidate !== current.candidate) continue
    const entry = delivery(report.input)
    if (!entry) continue
    const { repository, version } = entry
    const previous = latest.get(repository)
    if (report.attribution === 'late' && previous) continue
    const same = previous?.version === version
    const verified = valid(round, report.id)
    if (same && previous.verified && !verified) continue
    const components = same ? previous.components : new Map<string, EvidenceBasis>()
    const basis = report.input.basis
    if (verified && basis?.component) components.set(basis.component, basis)
    latest.set(repository, { repository, version, reportId: report.id, components, verified })
  }
  return latest
}

export function obsoleteDelivery(round: Round, input: ReportInput) {
  const entry = delivery(input)
  if (!entry) return false
  const current = delivered(round).get(entry.repository)
  if (!current || current.version === entry.version) return false
  return round.reports.some(row => {
    const old = delivery(row.input)
    return contributes(row) && row.input.candidate === input.candidate &&
      old?.repository === entry.repository && old.version === entry.version
  })
}

function requiredInputs(goal: Goal, item?: Item) {
  const active = itemsIn(goal)
  const queue = new Set(item ? [item] : [])
  const steps = new Set<string>()
  const repositories = new Set<string>()
  const upstream = (id: string) => {
    if (steps.has(id)) return
    steps.add(id)
    const step = goal.steps.find(row => row.id === id)
    if (!step) return
    repositories.add(step.repository)
    for (const row of active) if (row.step === id) queue.add(row)
    for (const parent of step.dependsOn ?? []) upstream(parent)
  }
  if (!item || item.evidenceKind !== 'actual') {
    for (const step of goal.steps) if (step.required) upstream(step.id)
    for (const row of active) if (row.required) queue.add(row)
  }
  for (const row of queue) {
    const step = goal.steps.find(step => step.id === row.step)
    if (step) repositories.add(step.repository)
    for (const parent of step?.dependsOn ?? []) upstream(parent)
    for (const id of row.dependsOn ?? []) {
      const parent = active.find(entry => entry.id === id)
      if (parent) queue.add(parent)
    }
  }
  return repositories
}

function inputStamp(basis: EvidenceBasis) {
  return fingerprint([...basis.inputs].sort((a, b) => a.repository.localeCompare(b.repository)))
}

// Called both on receipt and whenever progress is projected. An endpoint and a
// system-level test cover the whole delivery. A component check can be reused
// across repackaging only with a matching measured component and complete inputs.
export function basisGap(goal: Goal, input: ReportInput, latest: Map<string, Delivery>, item?: Item) {
  const basis = input.basis
  if (!basis) return '缺少实际受测交付版本和输入清单。'
  const current = latest.get(basis.repository)
  if (!current?.verified) return '当前交付版本待核实。'
  const currentBasis = basis.component ? current.components.get(basis.component) : undefined
  if (current.version !== basis.version && (!item || item.evidenceKind !== 'actual' ||
    !basis.component || currentBasis?.component !== basis.component ||
    inputStamp(basis) !== inputStamp(currentBasis) || currentBasis.environment !== basis.environment)) {
    return '实际交付版本已变化，须按当前版本复验。'
  }
  const required = requiredInputs(goal, item)
  required.delete(basis.repository)
  for (const row of basis.inputs) {
    const delivered = latest.get(row.repository)
    if (!delivered?.verified || delivered.version !== row.version) return '输入版本待核实或已变化：' + row.repository
    required.delete(row.repository)
  }
  if (required.size) return '缺少上游交付版本：' + [...required].join('、')
  const observed = item ? input.evidence.find(row => row.item === item.id)?.environment :
    input.endpoint?.kind === 'environment' ? input.endpoint.reference : undefined
  const expected = item ? requiredEnvironment(goal, item) : goal.target.kind === 'environment' ? goal.target.reference : undefined
  if ((expected && (observed ?? basis.environment) !== expected) ||
    (observed && basis.environment && observed !== basis.environment) ||
    (item?.evidenceKind === 'environment' && !expected)) return '验收环境或实际受测环境待核对。'
  if (current.version !== basis.version && observed && currentBasis?.environment !== observed) {
    return '换包后无法核实受测组件环境相同。'
  }
}

export function reportGaps(round: Round, report: Report) {
  if (!strictBasis(round)) return []
  const input = report.input
  if (!contributes(report)) return ['保留原版本报告，不计入当前验收。']
  const goal = round.versions.at(-1)!.value
  const latest = delivered(round)
  const gaps = new Set<string>()
  if (!input.basis && (input.state === 'done' || input.evidence.length || input.endpoint)) {
    gaps.add('缺少实际受测交付版本和输入清单。')
  }
  for (const row of input.evidence) {
    const item = goal.items.find(entry => entry.id === row.item)
    if (!item) continue
    if (item.mode === 'unknown' || item.uncertain) gaps.add(item.id + ' 验收方式待核对。')
    if (item.evidenceKind !== row.kind) gaps.add(item.id + ' 缺少约定类型的实测。')
    if (item.originalRequired && !row.originalUrl &&
      !row.managedArtifacts.some(digest => input.deliveryArtifact?.logArtifacts.some(log => log.digest === digest))) {
      gaps.add(item.id + ' 缺少约定的实测原件。')
    }
    const gap = basisGap(goal, input, latest, item)
    if (gap) gaps.add(gap)
  }
  if (input.endpoint) {
    const gap = basisGap(goal, input, latest)
    if (gap) gaps.add(gap)
  }
  return [...gaps]
}
