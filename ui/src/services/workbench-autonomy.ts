import { apiRequest } from './workbench'

const post = { trackIntent: false as const, retryUncertain: false }

export type VerifierFilterSpec =
  | { mode: 'none' }
  | {
    mode: 'file'
    prefixArgs?: string[]
    separator?: '--' | 'none'
    allowedDirs?: string[]
    allowedExtensions?: string[]
  }
  | {
    mode: 'pattern'
    flag: string
    maxLength?: number
  }

export interface VerifierSpecInput {
  id: string
  name: string
  enabled?: boolean
  command: string[]
  filter?: VerifierFilterSpec
  expectedArtifactPaths?: string[]
  readOnlyCacheDirs?: string[]
  extraEnv?: Record<string, string>
  defaultTimeoutMs?: number
}

export interface StoredVerifierSpec extends Required<VerifierSpecInput> {
  configDigest: string
}

export interface StoredProjectVerifiers {
  projectId: string
  version: number
  updatedAt: string
  items: StoredVerifierSpec[]
}

export interface VerifierCapabilityResult {
  ready: boolean
  platform: string
  arch: string
  missingCapabilities: string[]
  reason: string | null
  probedAt: string
}

export interface StoredVerifierCredential {
  id: string
  deliveryId: string | null
  mandateId: string | null
  mandateRevision: number | null
  projectId: string
  verifierId: string
  verifierName: string
  verifierConfigDigest: string
  argv: string[]
  filterTarget: string | null
  worktreeDigestBefore: string
  worktreeDigestAfter: string
  startedAt: string
  finishedAt: string
  durationMs: number
  exitCode: number | null
  signal: string | null
  status: 'passed' | 'failed' | 'timeout' | 'runner_error' | 'side_effect_blocked'
  sideEffect: {
    detected: boolean
    violations: Array<{ path: string; kind: 'added' | 'modified' | 'removed' | 'mode_changed' }>
    rollbackStatus: 'not_needed' | 'rolled_back' | 'rollback_failed'
    rollbackError: string | null
  }
  artifactPathsObserved: string[]
  logBlobSha256: string
  logBytes: number
  logTruncated: boolean
  logExcerpt: string
}

export type QueueItemStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'suspended'
  | 'revoking'
  | 'revoking_paused'
  | 'manual_handoff'
  | 'completed'
  | 'terminated'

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
  }>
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

export interface StoredTriageBinding {
  id: string
  deliveryId: string
  specId: string
  version: number
  status: 'active' | 'unbound' | 'auth_revoked'
  repositoryId: string
  platform: 'github' | 'gitlab'
  origin: string
  slug: string
  mrNumber: number
  mrUrl: string
  mrKey: string
  pollIntervalMs: number
  lastIdentity: string | null
  lastHeadSha: string | null
  lastMrStatus: 'open' | 'merged' | 'closed' | 'unknown'
  lastSuccessAt: string | null
  lastPollError: { code: string; message: string; at: string } | null
  boundAt: string
  updatedAt: string
}

export interface StoredTriageItem {
  id: string
  deliveryId: string
  bindingId: string
  mrKey: string
  mrNumber: number
  mrUrl: string
  headSha: string
  sourceKind: 'ci_failure' | 'review_thread'
  externalId: string
  contentDigest: string
  untrustedPayload: {
    untrusted: true
    author: string | null
    createdAt?: string | null
    url: string | null
    title: string | null
    filePath: string | null
    line: number | null
    logAccessible: boolean
    rawExcerpt: string | null
    redactedReason: string | null
  }
  verdict: 'in_spec' | 'out_of_spec' | 'insufficient_info'
  affectedAcs: string[]
  summary: string
  rationale: string
  injectionDetected: boolean
  lifecycle: 'active' | 'stale' | 'superseded' | 'ignored'
  staleReason: string | null
  ignoredReason: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface StoredTriageDraft {
  id: string
  deliveryId: string
  mrNumber: number
  mrUrl: string
  headSha: string
  sourceItemIds: string[]
  triageSource: {
    triageItemId: string
    sourceItemIds?: string[]
    mrId: string
    headSha: string
    contentDigest: string
  }
  adoptedSpecSection: {
    specId: string
    specDigest: string
    specExcerpt: string
    affectedAcs: string[]
  }
  untrustedExternalSection: Array<{
    triageItemId: string
    sourceKind: 'ci_failure' | 'review_thread'
    author: string | null
    createdAt?: string | null
    url: string | null
    filePath: string | null
    line: number | null
    contentDigest: string
    untrustedExcerpt: string
  }>
  suggestedWritePaths: string[]
  createdAt: string
}

export interface DeliveryTriageView {
  binding: StoredTriageBinding | null
  items: StoredTriageItem[]
  drafts: StoredTriageDraft[]
}

export const autonomyRequestId = () => crypto.randomUUID().replaceAll('-', '')

// Verifier capability & project config
export const getVerifierCapability = (refresh = false, signal?: AbortSignal) =>
  apiRequest<VerifierCapabilityResult>(`/api/verifier/capability${refresh ? '?refresh=1' : ''}`, { signal })

export const getProjectVerifiers = (projectId: string, signal?: AbortSignal) =>
  apiRequest<StoredProjectVerifiers>(`/api/projects/${encodeURIComponent(projectId)}/verifiers`, { signal })

export const saveProjectVerifiers = (projectId: string, version: number, items: VerifierSpecInput[]) =>
  apiRequest<StoredProjectVerifiers>(`/api/projects/${encodeURIComponent(projectId)}/verifiers`, {
    method: 'PUT',
    body: { version, items },
    ...post,
  })

export const getVerifierCredential = (credentialId: string, signal?: AbortSignal) =>
  apiRequest<{ credential: StoredVerifierCredential; logText: string }>(
    `/api/verifiers/credentials/${encodeURIComponent(credentialId)}`,
    { signal },
  )

// Unified queue
export const getUnifiedQueue = (includeTerminal = false, signal?: AbortSignal) =>
  apiRequest<UnifiedQueueListResult>(`/api/queue${includeTerminal ? '?includeTerminal=1' : ''}`, { signal })

export const updateQueueSettings = (version: number, maxConcurrentProjects: number) =>
  apiRequest<UnifiedQueueListResult['settings']>('/api/queue/settings', {
    method: 'PUT',
    body: { version, maxConcurrentProjects },
    ...post,
  })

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
export const listDeliveryMandates = async (deliveryId: string, signal?: AbortSignal): Promise<StoredMandate[]> => {
  const res = await apiRequest<{ items: StoredMandate[] } | StoredMandate[]>(
    `/api/bots/deliveries/${encodeURIComponent(deliveryId)}/mandates`,
    { signal },
  )
  return Array.isArray(res) ? res : res.items
}

export const issueDeliveryMandate = (deliveryId: string, body: Record<string, unknown>) =>
  apiRequest<MandateDetailView>(`/api/bots/deliveries/${encodeURIComponent(deliveryId)}/mandates`, { body, ...post })

export const getMandateDetail = (mandateId: string, signal?: AbortSignal) =>
  apiRequest<MandateDetailView>(`/api/mandates/${encodeURIComponent(mandateId)}`, { signal })

export const resolveMandateSuspension = (mandateId: string, body: Record<string, unknown>) =>
  apiRequest<MandateDetailView>(`/api/mandates/${encodeURIComponent(mandateId)}/resolve`, { body, ...post })

export const revokeMandate = (mandateId: string, version: number) =>
  apiRequest<StoredMandate>(`/api/mandates/${encodeURIComponent(mandateId)}/revoke`, {
    body: { version },
    ...post,
  })

// L0 MR Triage
export const getDeliveryTriage = (deliveryId: string, signal?: AbortSignal) =>
  apiRequest<DeliveryTriageView>(`/api/bots/deliveries/${encodeURIComponent(deliveryId)}/triage`, { signal })

export const bindDeliveryTriage = (
  deliveryId: string,
  body: {
    repositoryId: string
    mrNumber: number
    pollIntervalMs?: number
    platform?: 'github' | 'gitlab'
    origin?: string
    slug?: string
  },
) =>
  apiRequest<StoredTriageBinding>(`/api/bots/deliveries/${encodeURIComponent(deliveryId)}/triage/bind`, {
    body,
    ...post,
  })

export const unbindDeliveryTriage = (deliveryId: string, version: number) =>
  apiRequest<StoredTriageBinding>(`/api/bots/deliveries/${encodeURIComponent(deliveryId)}/triage/unbind`, {
    body: { version },
    ...post,
  })

export const refreshDeliveryTriage = (deliveryId: string, useLlm = false) =>
  apiRequest<{ binding: StoredTriageBinding; items: StoredTriageItem[]; error: { code: string; message: string } | null }>(
    `/api/bots/deliveries/${encodeURIComponent(deliveryId)}/triage/refresh`,
    { body: useLlm ? { useLlm: true } : {}, ...post },
  )

export const createTriageDraft = (itemId: string) =>
  apiRequest<StoredTriageDraft>(`/api/triage/items/${encodeURIComponent(itemId)}/draft`, { body: {}, ...post })

export const ignoreTriageItem = (itemId: string, version: number, reason: string) =>
  apiRequest<StoredTriageItem>(`/api/triage/items/${encodeURIComponent(itemId)}/ignore`, {
    body: { version, reason },
    ...post,
  })
