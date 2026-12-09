import { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'
import { findLocalIssueRound } from './local-issue-lifecycle.js'
import type { Workbench } from './workbench.js'

const syncQuery = z.object({ round: z.string().min(1).max(160).optional() }).strict()
const sharedEntry = z.object({
  id: z.string(),
  kind: z.enum(['goal', 'report', 'manualDecision', 'automaticDecision', 'cancellation', 'reopen', 'lateReport', 'round', 'resolution']),
  device: z.string(),
  record: z.record(z.string(), z.unknown()),
  needsLocalEvidence: z.boolean().default(false),
})
const savedBinding = z.object({
  remote: z.string(),
  branch: z.string(),
  repository: z.object({ identity: z.string() }),
  localPath: z.string(),
  stableId: z.string().nullish(),
  head: z.string().nullish(),
  lastReadAt: z.string().nullish(),
  goalDiverged: z.boolean().default(false),
  attempt: z.object({ commit: z.string() }).nullish(),
  base: z.object({
    path: z.string(),
    currentGoal: z.string().nullish(),
    records: z.record(z.string(), sharedEntry),
  }).nullish(),
})

function sharedRecord({ id, kind, device, record, needsLocalEvidence }: z.infer<typeof sharedEntry>) {
  const target = record.target as { label?: unknown } | null | undefined
  const title = {
    goal: target?.label, report: record.summary, manualDecision: record.decision,
    automaticDecision: record.decision, cancellation: record.reason,
    resolution: null, reopen: null, lateReport: null, round: null,
  }[kind]
  return {
    id, kind, device, title: title ?? null,
    goalVersion: record.goalVersion,
    stage: record.stage ?? null,
    scope: record.scope ?? null,
    evidenceDigest: record.evidenceDigest ?? null,
    source: record.source ?? null,
    recordedAt: record.recordedAt ?? record.createdAt ?? null,
    blocker: record.blocker ?? null,
    nextAction: record.nextAction ?? null,
    evidence: record.evidence ?? null,
    needsLocalEvidence,
    resolvedFrom: kind === 'resolution' ? [record.local, record.remote] : null,
    selected: record.selected ?? null,
    resultId: kind === 'resolution' ? record.decision : null,
  }
}

export function readLocalLifecycleSync(workbench: Workbench, specId: string, query: unknown) {
  const spec = workbench.spec(specId)
  const { round } = syncQuery.parse(query)
  const { selected } = findLocalIssueRound(workbench.store, specId, round)
  if (round && !selected) {
    throw new WorkbenchError('NOT_FOUND', '本机尚未留存该轮的 Git 同步记录。', 404)
  }
  // Issue-linked rounds capture the former Git state at handover.
  if (selected?.legacy && typeof selected.legacy === 'object') {
    return { ...selected.legacy, readOnly: true }
  }

  const stored = selected ? null : workbench.store.extensionById('lifecycleSyncBinding', specId)
  if (!stored) {
    const project = workbench.project(String(spec.projectId))
    return {
      configured: false, readOnly: true, path: spec.sourcePath, project: project.name,
      rootPath: project.rootPath, remote: '', branch: '',
    }
  }
  const parsed = savedBinding.safeParse(stored)
  if (!parsed.success) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '本机留存的 Git 同步记录格式异常，请核对工作台备份。', 409)
  }
  const binding = parsed.data
  const shared = Object.values(binding.base?.records ?? {})
    .filter(entry => entry.kind !== 'round' && entry.kind !== 'lateReport')
    .map(sharedRecord)
  return {
    configured: true, readOnly: true, remote: binding.remote, branch: binding.branch,
    repository: binding.repository.identity, path: binding.localPath, sharedPath: binding.base?.path ?? null,
    stableId: binding.stableId ?? null, head: binding.head ?? null,
    hasRead: !!binding.lastReadAt, lastReadAt: binding.lastReadAt ?? null,
    publication: null, unknown: binding.attempt?.commit ?? null,
    pending: [], shared, held: [], conflicts: [], mapping: [],
    goalDiverged: binding.goalDiverged,
    localGoal: workbench.store.extensionById('currentLifecycleGoal', specId)?.goalVersion ?? null,
    sharedGoal: binding.base?.currentGoal ?? null,
  }
}
