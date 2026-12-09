import { z } from 'zod'
import { historicalJob, terminalJobStatus } from './history.js'
import { digest, identifier, opaqueId, sha256 } from '../../protocol.js'
import { lifecycleStages } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import type { Workbench } from '../../contexts/spec-governance/index.js'

const filter = z.strictObject({ goalVersion: identifier.optional(), specDigest: digest.optional() })
const roundScope = z.looseObject({
  id: opaqueId, jobId: opaqueId, specId: opaqueId,
  lifecycleStage: z.enum(['unmarked', ...lifecycleStages]), goalVersion: identifier, specDigest: digest,
  projectIds: z.array(opaqueId).default([]), readOnly: z.boolean().nullish(),
  bindingRevision: z.int().nonnegative().default(0),
})
type Round = z.infer<typeof roundScope>
type AcceptanceStatus = 'accepted' | 'failed' | 'noWrite' | 'needsVerification'
type Activity = {
  runId: string, jobId: string, stage: Round['lifecycleStage'], goalVersion: string, specDigest: string,
  status: string, projectIds: string[], readOnly: boolean | null, resultAvailable: boolean,
  acceptance: { projectId: string, status: AcceptanceStatus }[],
}

function records(value: unknown): ModelRow[] {
  return Array.isArray(value)
    ? value.filter((row): row is ModelRow => !!row && typeof row === 'object' && !Array.isArray(row)) : []
}

function acceptedFiles(store: WorkbenchStore, run: Round) {
  const attempt = store.extensionById('agentReviewAttempt', run.id)
  if (attempt && (attempt.jobId !== run.jobId || attempt.bindingRevision !== run.bindingRevision)) return []

  const applied = new Set<string>()
  for (const file of records(run.appliedFiles)) {
    if (file.jobId === run.jobId && typeof file.projectId === 'string') applied.add(file.projectId)
  }
  const statuses = new Map<string, AcceptanceStatus>()
  if (run.bindingRevision === 0) for (const id of applied) statuses.set(id, 'accepted')
  if (attempt) {
    for (const report of records(attempt.projects ?? attempt.previousReports)) {
      const { projectId, jobId, disposition, status } = report
      if (typeof projectId !== 'string' || typeof jobId === 'string' && jobId !== run.jobId) continue
      if (disposition === 'applied' && applied.has(projectId)) statuses.set(projectId, 'accepted')
      else if (disposition === 'noWrite' || disposition === 'rolledBack') {
        statuses.set(projectId, status === 'failed' ? 'failed' : 'noWrite')
      } else statuses.set(projectId, 'needsVerification')
    }
    // This service cannot own an acceptance lease created by the previous service.
    if (!Array.isArray(attempt.projects)) {
      for (const file of records(attempt.files)) {
        if (typeof file.projectId === 'string') statuses.set(file.projectId, 'needsVerification')
      }
    }
  }
  return [...statuses].sort(([left], [right]) => left.localeCompare(right))
    .map(([projectId, status]) => ({ projectId, status }))
}

function projectActivities(store: WorkbenchStore) {
  const rounds = new Map<string, Round>()
  for (const row of [...store.extensionRows('agentRound'), ...store.extensionRows('agentRun')]) {
    const round = roundScope.safeParse(row)
    if (round.success) rounds.set(round.data.jobId, round.data)
  }
  const groups = new Map<string, { activity: Activity, created: number }[]>()
  for (const run of rounds.values()) {
    const job = store.extensionById('job', run.jobId)
    if (!job || !historicalJob(job) || typeof job.status !== 'string' ||
        (typeof job.agentSpecId === 'string' && job.agentSpecId !== run.specId) ||
        (typeof job.agentRunId === 'string' && job.agentRunId !== run.id)) continue
    const workspaces = records(run.workspaces)
    const recordedReadOnly = run.readOnly ?? store.firstJobEventPayload(run.jobId, 'run')?.readOnly
    const activity: Activity = {
      runId: run.id, jobId: run.jobId, stage: run.lifecycleStage, goalVersion: run.goalVersion,
      specDigest: run.specDigest, status: job.status, projectIds: run.projectIds,
      readOnly: typeof recordedReadOnly === 'boolean' ? recordedReadOnly : null,
      resultAvailable: terminalJobStatus(job.status) && workspaces.length > 0 &&
        workspaces.every(workspace => workspace.resultSnapshot != null),
      acceptance: acceptedFiles(store, run),
    }
    const group = groups.get(run.specId) ?? []
    group.push({ activity, created: Date.parse(String(job.createdAt)) || 0 })
    groups.set(run.specId, group)
  }
  return new Map([...groups].map(([specId, list]) => [specId, list
    .sort((left, right) => right.created - left.created || right.activity.jobId.localeCompare(left.activity.jobId))
    .map(entry => entry.activity)]))
}

export class LocalRunActivities {
  private cached?: { revision: number, records: ReturnType<typeof projectActivities>, versions: Record<string, string> }

  constructor(private readonly workbench: Workbench) {}

  private projection() {
    const revision = this.workbench.store.revision()
    if (this.cached?.revision !== revision) {
      const records = projectActivities(this.workbench.store)
      const versions = Object.fromEntries([...records].map(([id, items]) => [id, sha256(JSON.stringify(items))]))
      this.cached = { revision, records, versions }
    }
    return this.cached
  }

  versions() {
    return this.projection().versions
  }

  list(specId: string, query: unknown) {
    this.workbench.spec(specId)
    const { goalVersion, specDigest } = filter.parse(query)
    return { items: (this.projection().records.get(specId) ?? []).filter(item =>
      (!goalVersion || item.goalVersion === goalVersion) && (!specDigest || item.specDigest === specDigest)) }
  }
}
