import { z } from 'zod'
import type {
  DeliveryHandoffOrigin,
  DeliveryTeamBinding,
  draftSchema,
  StoredDeliveryTask,
  StoredFrozenChange,
  StoredFrozenSnapshot,
} from '../../../delivery-autonomy/index.js'
import type { DeliveryCandidate } from '../../../execution-sandbox/index.js'
import type { SecretFinding } from '../../../../kernel/security/sanitize.js'
import { identifier, opaqueId } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { id as teamIdSchema, type Role } from '../../domain/team-protocol.js'
import type { Pending } from '../team-device.js'
import type { ActiveDeliveryCandidate } from '../team-local-source.js'

export interface TeamRoundGoalItem {
  id: string
  step: string
  rule: string
  required: boolean
  manual: boolean
  originalRequired: boolean
  evidenceKind: 'actual' | 'integration' | 'environment'
}

export interface TeamRoundStep {
  id: string
  stage: string
  repository: string
  title: string
  assignee?: string
  required: boolean
}

export interface TeamRoundReportView {
  id: string
  actor: string
  at: string
  delegatedBy?: string
  attribution: string
  invalidated?: boolean
  input: {
    step: string
    goalVersion: string
    state: string
    summary: string
    deliveryArtifact?: {
      repository: string
      baselineHead: string
      losslessTreeOid: string
      frozenDigest: string
      files: Array<{ path: string, kind: string, previousPath?: string, beforeMode?: number, afterMode?: number }>
      patchArtifact?: { digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }
      logArtifacts?: Array<{ digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }>
    }
    evidence?: Array<{ item: string, result: string }>
  }
}

export interface TeamRoundView {
  id: string
  specId: string
  projectId: string
  revision: number
  active: boolean
  goal: {
    version: string
    value: {
      scope: string
      specDigest: string
      candidate: string
      target: { kind: string, reference?: string }
      steps: TeamRoundStep[]
      items: TeamRoundGoalItem[]
      exclusions: Array<{ id: string }>
      autoClose: boolean
    }
  }
  outcomes: Array<{ kind: string, reason: string, at: string }>
  reports: TeamRoundReportView[]
  decisions: Array<{
    id: string
    actor: string
    at: string
    input: { item: string, decision: 'accept' | 'return', reason: string, goalVersion: string }
  }>
  invalidations: Array<{ id: string, actor: string, at: string, reportId: string, item?: string, reason: string }>
  progress: {
    status: string
    steps: Array<TeamRoundStep & { state: string, lastReport?: string }>
    items: Array<TeamRoundGoalItem & {
      state: string
      passed: boolean
      returnedHasNewEvidence?: boolean
      itemVersion: string
      decision?: { actor: string, at: string, input: { decision: string, reason: string } }
      evidence: Array<{ reportId: string, result: string, originalUrl?: string, managedArtifacts?: string[] }>
    }>
  }
}

export interface TeamSpecDetailView {
  spec: { id: string, projectId: string, title: string, source: { kind: string, repository: string } }
  permissions: Role[]
  round: TeamRoundView | null
}

export interface TeamConsistencyResult {
  ok: boolean
  offline?: boolean
  canRebind: boolean
  specDigestChanged: boolean
  reason?: string
  latestGoalVersion?: string
  latestCandidate?: string
}

export interface ManagedArtifactPreview {
  kind: 'patch' | 'verifierLog' | 'ciLog'
  id: string
  name: string
  digest: string | null
  byteLength: number
  limitBytes: number
  oversize: boolean
  losslessAvailable?: boolean
  findings: SecretFinding[]
  relativizedReplacements?: number
  previewText?: string
  included: boolean
  evidenceId?: string
  itemId?: string
}

export interface TeamReportDraftPreview {
  deliveryId: string
  frozenId: string
  projectId: string
  teamSpecId: string
  roundId: string
  goalVersion: string
  stepId: string
  bindingId: string | null
  repository: string
  baselineHead: string
  losslessTreeOid: string | null
  frozenDigest: string
  worktreeDrifted: boolean
  autoReviewWarning: string | null
  patch: ManagedArtifactPreview
  logs: ManagedArtifactPreview[]
  items: Array<{
    itemId: string
    outcome: 'pass' | 'fail' | 'missing'
    evidenceKind: 'actual' | 'integration' | 'environment'
    originalRequired: boolean
    missingOriginalWarning: boolean
    managedArtifacts: string[]
    originalUrl?: string
    resolves: string[]
    check: string
    observation: string
    reference: string
  }>
  canSubmitWithSelectedArtifacts: boolean
  blockingReasons: string[]
}

export interface TeamOverviewContext {
  configured: boolean
  accountId: string | null
  freshness: 'online' | 'cached' | 'unavailable'
  readAt: string | null
  permissionsByProject: Map<string, Role[]>
  pendingByDelivery: Map<string, Array<Pending & { canSubmit: boolean }>>
  roundsBySpecKey: Map<string, { detail: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string }>
}

export interface TeamBridgeL1DraftSink {
  ingestTeamReturn(body: unknown): { created: boolean, reused: boolean, draft?: { id: string } | null }
  openOrRecreateForTeamReturn(body: unknown): { created: boolean, reused: boolean, draft?: { id: string } | null }
  ingestTeamDrift(body: unknown): { created: boolean, reused: boolean }
  invalidate(body: unknown): { affected: number }
}

/**
 * Anti-corruption persistence port backed by `delivery-autonomy`'s `DeliveryRepository` & `MandateRepository`
 * so `contexts/team-forge/application/bridge/**` never directly touches foreign SQLite record kinds (R7).
 */
export interface TeamBridgeDeliveryPort {
  saveDeliveryTask(task: StoredDeliveryTask): void
  findFrozenSnapshot(frozenId: string): StoredFrozenSnapshot | null
  findDeliveryCandidate(candidateKey: string): DeliveryCandidate | null
  listDeliveryTaskRows(): ModelRow[]
  listMandateRows(): ModelRow[]
  readEvidenceBasisText(
    evidenceId: string,
    frozen: { id: string, revision: number, digest: string },
  ): { basis: { reference: string | null }, text: string } | null
}

export interface TeamBridgeDeliveryServicePort {
  listActiveTeamCandidatesForSpec(specId: string): ActiveDeliveryCandidate[]
  getTaskRecord(deliveryId: string): { task: StoredDeliveryTask }
  source(specId: string): Promise<{ source: { version: string }, items: Array<{ id: string }> }>
  createHandoffTask(params: {
    deliveryId: string
    specId: string
    specVersion: string
    draft: z.infer<typeof draftSchema>
    candidate: DeliveryCandidate
    teamBinding: DeliveryTeamBinding
    handoffOrigin: DeliveryHandoffOrigin
  }): Promise<unknown>
}

export const submitTeamReportDraftSchema = z.object({
  summary: z.string().trim().min(1).max(4000).optional(),
  state: z.enum(['doing', 'done', 'blocked']).default('done'),
  next: z.string().trim().min(1).max(4000).optional(),
  includePatch: z.boolean().default(true),
  excludedLogIds: z.array(z.string().min(1).max(128)).max(64).default([]),
  saveOnly: z.boolean().default(false),
  externalLinks: z.array(z.object({
    kind: z.enum(['mr', 'pr', 'ci', 'other']).default('other'),
    label: z.string().trim().min(1).max(4000).optional(),
    originalUrl: z.string().trim().min(1).max(1600),
    originProjectId: teamIdSchema.optional(),
  }).strict()).max(16).default([]),
  endpoint: z.object({
    kind: z.enum(['specHandoff', 'localAcceptance', 'merge', 'environment']),
    reference: z.string().trim().min(1).max(4000),
    observation: z.string().trim().min(1).max(4000),
    source: z.string().trim().min(1).max(4000),
    originalUrl: z.string().trim().min(1).max(1600).optional(),
    originProjectId: teamIdSchema.optional(),
  }).strict().optional(),
}).strict()

export const handoffInitSchema = z.object({
  projectId: teamIdSchema,
  teamSpecId: teamIdSchema,
  roundId: teamIdSchema,
  stepId: teamIdSchema,
  reportId: teamIdSchema,
  localSpecId: opaqueId,
  implementProjectId: identifier,
  assistantId: identifier,
  paths: z.array(z.string().max(512)).min(1).max(64),
  goal: z.string().trim().min(1).max(8 * 1024).optional(),
  deliverable: z.string().trim().min(1).max(8 * 1024).optional(),
}).strict()

export const returnDraftSchema = z.object({
  teamSpecId: teamIdSchema,
  roundId: teamIdSchema,
  stepId: teamIdSchema,
  reportId: teamIdSchema.optional(),
}).strict()

export function isHttpUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  const parsed = URL.parse(trimmed)
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined
  }
  return trimmed
}

export function mapFrozenChangesToArtifactFiles(changes: readonly StoredFrozenChange[]) {
  return changes.slice(0, 500).map(ch => ({
    path: ch.path,
    kind: (ch.previousPath && ch.previousPath !== ch.path
      ? 'renamed'
      : ch.before === null
        ? 'added'
        : ch.after === null
          ? 'removed'
          : 'modified') as 'added' | 'modified' | 'removed' | 'renamed',
    ...(ch.previousPath && ch.previousPath !== ch.path ? { previousPath: ch.previousPath } : {}),
    ...(ch.beforeDescriptor?.mode !== undefined ? { beforeMode: ch.beforeDescriptor.mode } : {}),
    ...(ch.afterDescriptor?.mode !== undefined ? { afterMode: ch.afterDescriptor.mode } : {}),
  }))
}

export function formatReturnReasonLines(
  reasons: ReadonlyArray<{ itemId: string, actor: string, at: string, reason: string }>,
): string {
  return reasons.map(r => `- [${r.itemId}] ${r.actor} (${r.at}): ${r.reason}`).join('\n')
}
