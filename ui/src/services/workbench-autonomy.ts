import type {
  QueueItemStatus,
  StoredProjectVerifiers,
  StoredVerifierCredential,
  StoredVerifierSpec,
  VerifierCapabilityResult,
  VerifierFilterSpec,
  VerifierSpecInput,
} from '@yss/protocol'
import { apiRequest } from './workbench'

export type {
  QueueItemStatus,
  StoredProjectVerifiers,
  StoredVerifierCredential,
  StoredVerifierSpec,
  VerifierCapabilityResult,
  VerifierFilterSpec,
  VerifierSpecInput,
}

const post = { trackIntent: false as const, retryUncertain: false }

export interface StoredQueueItem {
  id: string
  seq: number
  version: number
  requestId: string
  kind: 'specWrite' | 'botRound' | 'botMandate' | 'readOnlyReview'
  writesProject: boolean
  projectId: string
  projectCanonicalKey: string
  title: string
  ref: {
    deliveryId?: string | null
    mandateId?: string | null
    mandateRevision?: number | null
    specId?: string | null
    jobId?: string | null
  }
  status: QueueItemStatus
  pauseCategory: string | null
  pauseReason: string | null
  closureVerified: boolean
  closureEvidence: { verifiedAt: string; leasesChecked: number; killedPids: number[]; note: string } | null
  createdAt: string
  updatedAt: string
}

export interface UnifiedQueueListResult {
  settings: {
    version: number
    maxConcurrentProjects: number
    limit: number
  }
  items: StoredQueueItem[]
  legacyPiQueues: Array<{ runId: string; specId: string; pausedReason: string | null; itemCount: number }>
}

export type MandateStatus =
  | 'queued'
  | 'running'
  | 'suspended'
  | 'paused'
  | 'revoking'
  | 'revoking_paused'
  | 'frozen'
  | 'auto_review'
  | 'ready_accept'
  | 'superseded'
  | 'manual_handoff'
  | 'terminated'

export interface StoredMandate {
  id: string
  deliveryId: string
  revisionNo: number
  parentMandateId: string | null
  version: number
  status: MandateStatus
  queueItemId: string | null
  specId: string
  specVersion: string
  specDigest: string
  implement: {
    projectId: string
    assistantId: string
    assistantName: string
    runtimeHost?: 'dsh' | 'pi'
    writePaths: string[]
    readPaths: string[]
    forbiddenDirs: string[]
  }
  verifiers: {
    required: StoredVerifierSpec[]
    optional: StoredVerifierSpec[]
    expectedArtifactPaths: string[]
  }
  budget: {
    maxRounds: number
    verifierTimeoutMs: number
    maxActiveDurationMs: number
    sameErrorThreshold: number
    maxTokens?: number | null
  }
  autoReview: { enabled: boolean; projectId?: string; assistantName?: string; question?: string | null }
  triageSource: {
    triageItemId: string
    sourceItemIds?: string[]
    mrId: string
    headSha: string
    contentDigest: string
  } | null
  contextMode: 'continue' | 'clean'
  issuedBy: string
  issuedAt: string
  frozenId: string | null
  autoReviewStatus: 'not_requested' | 'skipped_drift' | 'running' | 'completed' | 'failed' | 'timeout' | 'stopped'
  autoReviewDetail: string | null
  autoReviewReport: string | null
  supersededById: string | null
  terminatedReason: string | null
  updatedAt: string
}

export interface StoredMandateCycle {
  mandateId: string
  deliveryId: string
  roundsUsed: number
  activeElapsedMs: number
  tokensReported?: number | null
  consecutiveSameErrorCount: number
  suspendedCategory: string | null
  suspendedMessage: string | null
  suspendedTreeDigest: string | null
  externalModificationDetected: boolean
  rollbackLocked: boolean
  pendingQuestion: {
    id: string
    prompt: string
    reason: string
    options: string[]
    askedAt: string
    answer: string | null
    answeredAt: string | null
  } | null
  credentials: Array<{
    id: string
    verifierId: string
    status: StoredVerifierCredential['status']
    worktreeDigestAfter: string
    durationMs: number
    createdAt: string
  }>
  subTurns: Array<{
    roundNo: number
    startedAt: string
    finishedAt: string
    stopReason: string
    textExcerpt: string
    filesWritten: string[]
    verifiersCalled: string[]
    topicHitReasons?: string[]
    readOnlyToolCalls?: Array<{ at: string; tool: string; query?: string; target?: string; scope: string; hitCount: number; denied: boolean; reason?: string }>
  }>
  autoReviewToolCalls?: Array<{ at: string; tool: string; query?: string; target?: string; scope: string; hitCount: number; denied: boolean; reason?: string }>
  escalations: Array<{
    id: string
    category: string
    message: string
    minimalRequest: string | null
    createdAt: string
    resolvedAt: string | null
    resolution: string | null
  }>
  updatedAt: string
}

export interface MandateDetailView {
  mandate: StoredMandate
  cycle: StoredMandateCycle
  queueItem: StoredQueueItem | null
}

export const getVerifierCapability = (refresh = false, signal?: AbortSignal) =>
  apiRequest<VerifierCapabilityResult>(`/api/verifier/capability${refresh ? '?refresh=1' : ''}`, { signal })

export const getVerifierCredential = (id: string, signal?: AbortSignal) =>
  apiRequest<{ credential: StoredVerifierCredential; logText: string }>(`/api/verifiers/credentials/${encodeURIComponent(id)}`, { signal })

export const getProjectVerifiers = (projectId: string, signal?: AbortSignal) =>
  apiRequest<StoredProjectVerifiers>(`/api/projects/${encodeURIComponent(projectId)}/verifiers`, { signal })

export const saveProjectVerifiers = (projectId: string, version: number, items: VerifierSpecInput[]) =>
  apiRequest<StoredProjectVerifiers>(`/api/projects/${encodeURIComponent(projectId)}/verifiers`, {
    method: 'PUT',
    body: { version, items },
    ...post,
  })

export const getUnifiedQueue = (includeTerminal = false, signal?: AbortSignal) =>
  apiRequest<UnifiedQueueListResult>(`/api/queue${includeTerminal ? '?includeTerminal=1' : ''}`, { signal })

export const verifyQueueClosure = (itemId: string, version: number, forceKill = false) =>
  apiRequest<StoredQueueItem>(`/api/queue/${encodeURIComponent(itemId)}/verify-closure`, {
    body: forceKill ? { version, forceKill: true } : { version },
    ...post,
  })

export const runQueueCommand = (
  itemId: string,
  body: {
    action: 'resume' | 'manual_handoff' | 'cancel' | 'terminate'
    version: number
    acknowledgeExternalModification?: boolean
  },
) =>
  apiRequest<StoredQueueItem>(`/api/queue/${encodeURIComponent(itemId)}/command`, { body, ...post })

// Bot mandates
export const getMandateDetail = (mandateId: string, signal?: AbortSignal) =>
  apiRequest<MandateDetailView>(`/api/mandates/${encodeURIComponent(mandateId)}`, { signal })

export const resolveMandateSuspension = (mandateId: string, body: Record<string, unknown>) =>
  apiRequest<MandateDetailView>(`/api/mandates/${encodeURIComponent(mandateId)}/resolve`, { body, ...post })

export const revokeMandate = (mandateId: string, version: number) =>
  apiRequest<StoredMandate>(`/api/mandates/${encodeURIComponent(mandateId)}/revoke`, {
    body: { version },
    ...post,
  })
