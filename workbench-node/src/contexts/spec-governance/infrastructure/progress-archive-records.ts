import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { digest, lifecycleStages, sha256 } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type { Workbench } from './workbench.js'

const stage = z.enum(lifecycleStages)
const role = z.enum(['spec', 'backend', 'frontend', 'integration'])
const version = z.object({ projectId: z.string(), commit: z.string().nullish(), workingTreeDigest: digest.nullish() })
const projectId = z.string().nullable().default(null)
const refs = z.array(z.string()).default([])
const progress = z.enum(['unmarked', 'todo', 'doing', 'blocked', 'done', 'skipped'])
const validity = z.enum(['current', 'needsReview', 'needsSync', 'unverified'])
const adoptedRule = z.object({ fingerprint: z.string(), signoff: z.boolean() }).passthrough()
const proof = z.object({
  kind: z.string(), label: z.string(), reference: z.string(),
  outcome: z.enum(['passed', 'failed', 'observed']).nullable().default(null),
  acceptanceRefs: refs, replay: z.string().nullable().default(null),
  resolvesFailures: z.array(z.object({ reportId: z.string(), disposition: z.enum(['repaired', 'inapplicable']), reason: z.string() })).default([]),
})
const goal = z.object({
  schemaVersion: z.literal(1), goalVersion: z.string(), createdAt: z.string(), specId: z.string(), scope: z.string(),
  target: z.object({ kind: z.enum(['local', 'merged', 'environment', 'pending', 'handoff']), label: z.string(), reference: z.string().nullable().default(null) }),
  stages: z.array(z.object({ stage, applicable: z.boolean(), reason: z.string().default('') })).default([]),
  participants: z.array(z.object({ projectId: z.string(), role, label: z.string() })).default([]),
  acceptanceRefs: refs,
  acceptanceExclusions: z.array(z.object({ reference: z.string(), reason: z.string(), source: z.string() })).default([]),
  acceptanceSignoffs: refs,
  steps: z.array(z.object({ id: z.string(), stage, title: z.string(), projectId: z.string().nullish(), dependsOn: refs, acceptanceRefs: refs })).default([]),
  specDigest: digest.nullish().transform(value => value ?? ''), adoptedAcceptance: z.record(z.string(), adoptedRule).nullish(),
})
const report = z.object({
  schemaVersion: z.literal(1), recordedAt: z.string(), id: z.string(), specId: z.string(), goalVersion: z.string(),
  specDigest: digest.nullish().transform(value => value ?? ''), stage, projectId, role, progress, validity: validity.default('current'),
  summary: z.string(), actor: z.string().nullish(), blocker: z.string().default(''), nextAction: z.string().default(''),
  scopeRefs: refs, versions: z.array(version).default([]), evidence: z.array(proof).default([]),
  inputPaths: z.array(z.object({ projectId: z.string(), paths: z.array(z.string()), observedDigest: digest.nullish() })).default([]),
  checkedInputs: z.array(z.object({ projectId: z.string(), digest })).default([]),
  checkedEvidence: refs, observedCandidate: z.boolean().default(false), targetedReview: z.unknown().default(null),
})
const decision = z.object({
  schemaVersion: z.literal(1), id: z.string(), specId: z.string(), goalVersion: z.string(), recordedAt: z.string(),
  stage, scope: z.string(), specDigest: digest.nullish(), actor: z.string().nullish(), decision: z.enum(['confirm', 'reject']), source: z.string(),
  origin: z.enum(['manual', 'automatic']).default('manual'), acceptanceRefs: refs,
  signedReports: z.record(z.string(), z.string()).default({}), stageEvidenceDigest: z.string().nullish(),
})
const stageOverride = z.object({
  schemaVersion: z.literal(1), id: z.string(), recordedAt: z.string(), specId: z.string(), goalVersion: z.string(),
  stage, projectId, progress, reason: z.string(), clearedAt: z.string().nullish(),
})

export type ArchiveGoal = z.infer<typeof goal>
export type ArchiveReport = z.infer<typeof report>
export type ArchiveDecision = z.infer<typeof decision>
export type ArchiveOverride = z.infer<typeof stageOverride>
export type ArchiveProof = z.infer<typeof proof>
export type ArchiveRule = z.infer<typeof adoptedRule>
export type ArchiveStage = z.infer<typeof stage>
export type ArchiveValidity = z.infer<typeof validity>
export type ArchiveProgress = z.infer<typeof progress>

export function archiveProjectVisible(workbench: Workbench, project: string) {
  return !!project && workbench.store.find('projects', project)?.active === true && workbench.projectDirectoryStatus(project).available
}

export function archiveReportProjects(value: ModelRow, owner: string) {
  const ids = new Set([typeof value.projectId === 'string' ? value.projectId : owner])
  for (const field of [value.versions, value.inputPaths]) {
    if (Array.isArray(field)) for (const entry of field) {
      if (entry && typeof entry.projectId === 'string') ids.add(entry.projectId)
    }
  }
  return [...ids]
}

function flat(record: ModelRow, key: string) {
  const nested = record[key]
  return nested && typeof nested === 'object' && !Array.isArray(nested) ? { ...record, ...nested } : record
}

export function compareArchiveRecords(a: { recordedAt: string; id: string }, b: { recordedAt: string; id: string }) {
  const byTime = (Date.parse(a.recordedAt) || 0) - (Date.parse(b.recordedAt) || 0)
  return byTime || a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id)
}

function legacyReportView(value: ArchiveReport): ArchiveReport {
  const changed = value.observedCandidate || value.checkedEvidence.length || value.targetedReview != null ||
    value.evidence.some(item => item.acceptanceRefs.length || item.replay != null || item.resolvesFailures.length)
  return { ...value, validity: changed && value.validity === 'current' ? 'unverified' : value.validity,
    observedCandidate: false, checkedEvidence: [], targetedReview: null,
    evidence: value.evidence.map(item => ({ ...item, acceptanceRefs: [], replay: null, resolvesFailures: [] })) }
}

function archiveGoalRound(value: ArchiveGoal) {
  // The oldest goal IDs were the digest of the serialized input in the initial round.
  const input = { specId: value.specId, scope: value.scope, target: value.target, stages: value.stages,
    participants: value.participants, acceptanceRefs: value.acceptanceRefs,
    ...(value.acceptanceExclusions.length && { acceptanceExclusions: value.acceptanceExclusions }),
    ...(value.acceptanceSignoffs.length && { acceptanceSignoffs: value.acceptanceSignoffs }),
    ...(value.steps.length && { steps: value.steps.map(step => ({ id: step.id, stage: step.stage, title: step.title,
      ...(step.projectId != null && { projectId: step.projectId }), ...(step.dependsOn.length && { dependsOn: step.dependsOn }),
      ...(step.acceptanceRefs.length && { acceptanceRefs: step.acceptanceRefs }) })) }), specDigest: value.specDigest }
  return value.goalVersion === sha256(JSON.stringify(input)) ? sha256(JSON.stringify(['initial-round', value.specId])) : value.goalVersion
}

// Keep the original evidence field order and omissions so already-saved personal references still match.
function renderArchiveProof(item: ArchiveProof): ModelRow {
  return { kind: item.kind, label: item.label, reference: item.reference, outcome: item.outcome,
    ...(item.acceptanceRefs.length && { acceptanceRefs: item.acceptanceRefs }),
    ...(item.replay != null && { replay: item.replay }),
    ...(item.resolvesFailures.length && { resolvesFailures: item.resolvesFailures }) }
}

function recordedProgress(store: WorkbenchStore, specId: string) {
  const rows = (kind: string, key?: string) => store.extensionRows(kind).filter(record =>
    (record.specId ?? (key ? (record[key] as ModelRow | undefined)?.specId : undefined)) === specId)
  return {
    goals: rows('lifecycleGoal', 'goal'), roundIds: Object.fromEntries(rows('lifecycleGoalRound').map(row => [row.goalVersion, row.roundId])),
    reports: rows('progressEvidence', 'report'), overrides: rows('progressOverride', 'value'),
    decisions: [...rows('progressDecision', 'confirmation'), ...rows('automaticProgressDecision', 'confirmation')
      .map(value => ({ ...flat(value, 'confirmation'), confirmation: undefined, origin: 'automatic' }))],
    cancellations: rows('lifecycleGoalCancellation'), reopens: rows('lifecycleGoalReopen'), lateReports: rows('historicalProgressReport'),
  }
}

export function readArchiveRecords(store: WorkbenchStore, specId: string, retiring = false) {
  const history = recordedProgress(store, specId)
  const byDate = (a: ArchiveGoal, b: ArchiveGoal) => compareArchiveRecords(
    { recordedAt: a.createdAt, id: a.goalVersion }, { recordedAt: b.createdAt, id: b.goalVersion })
  if (retiring && history.goals.some(row => flat(row, 'goal').specId !== specId))
    throw new Error('旧目标归属有误')
  const goals = history.goals.map(value => goal.parse(flat(value, 'goal'))).sort(byDate)
  const pointer = store.extensionById('currentLifecycleGoal', specId)
  const current = pointer ? goals.find(item => item.goalVersion === pointer.goalVersion) : goals.at(-1)
  if (pointer && (pointer.specId !== specId || pointer.schemaVersion !== 1 || !current)) throw new Error('已登记的本机目标无法核对。')
  const roundIds = Object.fromEntries(goals.map(value => [value.goalVersion,
    history.roundIds[value.goalVersion] ?? archiveGoalRound(value)])) as Record<string, string>
  const details = new Map(store.extensionRows('lifecycleReportDetails', '$.specId', specId)
    .map(value => [value.id, report.safeParse(flat(value, 'report'))]))
  const reports = history.reports.map(value => {
    const base = report.parse(flat(value, 'report'))
    const detail = details.get(base.id)
    if (detail?.success && isDeepStrictEqual(legacyReportView(detail.data), base)) {
      details.delete(base.id)
      return detail.data
    }
    return base
  }).sort(compareArchiveRecords)
  if (retiring && details.size) throw new Error('原报告与明细不能一一核对')
  const byId = new Map<string, ArchiveDecision>()
  for (const value of history.decisions) {
    const parsed = decision.parse(flat(value, 'confirmation'))
    if (parsed.origin === 'automatic') continue
    const prior = byId.get(parsed.id)
    if (prior && !isDeepStrictEqual(parsed, prior)) throw new Error('原决定存在歧义')
    byId.set(parsed.id, parsed)
  }
  const decisions = [...byId.values()].sort(compareArchiveRecords)
  const overrides = history.overrides.map(value => stageOverride.parse(flat(value, 'value'))).sort(compareArchiveRecords)
  const canceled = new Set(history.cancellations.map(value => value.goalVersion))
  const late = new Set(history.lateReports.map(value => value.reportId))
  return { current, goals, roundIds, reports, decisions, overrides, canceled, late, history: { ...history, goals, roundIds,
    decisions, reports: reports.map(item => ({ ...item, evidence: item.evidence.map(renderArchiveProof) })) } }
}

export type ArchiveRecords = ReturnType<typeof readArchiveRecords>
