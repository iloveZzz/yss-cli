import { apiRequest } from './workbench'
import type { BotCheckout } from './workbench-bots'
import type { PiModel } from './workbench-platform'

export interface DeliveryItem { id: string; text: string; mandatory: boolean; independentReview: boolean }
export interface DeliverySource { specId: string; title: string; checkout?: BotCheckout; version: string; artifactDigest?: string }
export interface DeliveryTarget { projectId: string; assistantId: string; base: string | null; paths: string[] }
export const deliveryPurposes = { verify: '验收检查', implement: '实现需求', fix: '修复问题', analyze: '分析核对' } as const
export type DeliveryPurpose = keyof typeof deliveryPurposes
export interface DeliveryDraft {
  purpose?: DeliveryPurpose
  note?: string
  repairAfterCheck?: boolean
  checks?: { id: string; configDigest: string }[]
  goal: string; deliverable: string; items: string[]
  implement: DeliveryTarget; review: DeliveryTarget | null; reviewQuestion: string | null
}
export interface DeliveryDelta {
  specId: string; from: string; to: string; kind: 'same' | 'materials' | 'rules' | 'unknown' | 'unadopted'
  files: { path: string; before?: string; after?: string; status: 'added' | 'removed' | 'modified' }[]
  clauses: string[]; reason?: string; baseConfirmationId?: string
}
export interface DeliveryManagement {
  id: string; status: string; version: number; projectId: string; projectName: string
  revision: number; executionCount: number; itemsCount: number; taskVersion: string
  delta?: DeliveryDelta; diskDelta?: DeliveryDelta; copyReason?: string | null; team: boolean; needsEnd: boolean
  trash?: { at: string; previousStatus: string; by: string }
  reason?: string | null; editReason?: string | null; trashReason?: string | null
}
export interface DeliverySummary extends DeliveryManagement { purpose?: DeliveryPurpose; id: string; specId: string; title: string; goal: string | null; status: string; createdAt: string }
export interface DeliveryAttempt {
  inspect?: string[]
  findings?: { item: string; observation: string; result: 'issue' | 'needsTest' | 'experience' | 'blocked' }[]
  checks?: { name: string; credentialId: string; status: string; covered: number }[]
  id: string; requestId: string; revision: number; role: 'implement' | 'review'; edit: boolean
  readable: boolean; withdrawn: boolean; stopRequested: boolean; settledLocallyAt: string | null; frozenId: string | null
  job: { id: string; status: string; assistant: string | null; startedAt: string | null; dispatchUncertain: boolean; error?: { message: string } } | null
  sessionId: string | null; sessionAvailable: boolean
}
export interface FrozenReference { id: string; digest: string; revision: number; createdAt: string; anchor: string | null }
export interface DeliveryFrozen {
  baselineOnly?: boolean
  version: FrozenReference; baseline: string; prefix?: string; checkout: BotCheckout; manualBasis: string | null
  lossless?: boolean; losslessTreeOid?: string | null; patchBlobSha256?: string | null; patchByteLength?: number | null
  changes: { path: string; before: string | null; after: string | null; jobId: string | null
    beforeDescriptor: { mode: number } | null; afterDescriptor: { mode: number } | null }[]
}
export interface DeliveryFrozenPatch {
  deliveryId: string; version: FrozenReference; baseline: string; prefix: string
  lossless: boolean; losslessTreeOid: string | null; patch: string; byteLength: number
  acceptance: { passed: boolean; receiptCount: number; latestReceipt: DeliveryReceipt | null }
}
export interface DeliveryReceipt {
  requestId: string; source: DeliverySource; frozen: FrozenReference; items: string[]; evidenceIds: string[]
  jobIds: string[]; passed: boolean; reason: string; operator: string; createdAt: string
}
export interface AcceptanceDecision {
  requestId: string; specId: string; frozenId: string; passed: boolean; reason: string
}
export interface DeliveryAcceptanceRequest extends AcceptanceDecision {
  deliveryId: string; revision: number; specVersion: string; createdAt: string
  state: 'prepared' | 'pending' | 'failed'; failure?: string
}
export interface EvidenceInput {
  itemId: string; jobId: string; outcome: 'passed' | 'failed' | 'notRun' | 'unverified'
  method: string; environment: string; observation: string
}
export const evidenceBasisLabels = {
  commandOutput: '实际命令输出',
  ciResult: 'CI 运行结果',
  manualObservation: '人工检查记录',
}
export interface EvidenceBasisInput {
  kind: keyof typeof evidenceBasisLabels
  reference: string
  text: string
}
export interface DeliveryEvidence {
  id: string; frozenId: string; input: EvidenceInput; checkout: BotCheckout; operator: string; createdAt: string
  basisKind: EvidenceBasisInput['kind'] | null; basisAvailable: boolean; canAttachBasis: boolean
  effectiveOutcome: EvidenceInput['outcome']; current: boolean
}
export interface DeliveryEvidenceDetail {
  id: string; itemId: string; jobId: string; frozenId: string; text: string
  basis: { kind: EvidenceBasisInput['kind']; reference: string | null; digest: string; frozenDigest: string; operator: string; createdAt: string }
}
export interface DeliveryTeamBinding {
  mode: 'teamBound' | 'localOnly'
  projectId?: string; teamSpecId?: string; roundId?: string; goalVersion?: string; stepId?: string
  repository?: string; specDigest?: string; roundCandidate?: string; lockedItemIds?: string[]
  bindingId?: string | null; bindingState?: 'bound' | 'draftOffline' | 'drifted' | 'exitedReadOnly' | 'ended'
  driftReason?: string | null; driftSpecChanged?: boolean; accountId?: string; boundAt?: string
}
export interface DeliveryHandoffOrigin {
  roundId: string; stepId: string; reportId: string; originalActor: string
  patchDigest: string; baselineHead: string; losslessTreeOid: string
}
export interface DeliveryReturnedOrigin {
  roundId: string; stepId: string; itemIds: string[]
  reasons: { itemId: string; actor: string; at: string; reason: string }[]; resolvesReportIds: string[]
}
export interface DeliveryView extends DeliveryManagement {
  related?: { id: string; goal: string; original: boolean; trashed: boolean }[]
  revisions?: { revision: number; changes?: string[]; sourceVersion?: string; goal: string; projectName: string; candidateMissing: boolean }[]
  id: string; version: number; status: string; source: DeliverySource; blocked: string | null
  canRevise: boolean; currentReport: boolean
  teamBinding?: DeliveryTeamBinding; handoffOrigin?: DeliveryHandoffOrigin; returnedOrigin?: DeliveryReturnedOrigin
  scope: {
    revision: number; draft: DeliveryDraft; items: DeliveryItem[]
    implement: { checkout: BotCheckout; base: string; paths: string[] }
    review: { checkout: BotCheckout; base: string; paths: string[] } | null
  } | null
  candidate: { path: string; branch: string; created: boolean; missing: boolean } | null
  rounds: DeliveryAttempt[]; frozen: DeliveryFrozen | null; freezes: FrozenReference[]
  acceptanceBasis: {
    missing: { id: string; reason: string }[]; reviewRequired: boolean; reviewClear: boolean
  } | null
  acceptanceRequests?: DeliveryAcceptanceRequest[]
  evidence: DeliveryEvidence[] | null
  reviews: { frozenId: string; jobId: string; clear: boolean; basis: string; reportExcerpt?: string; operator?: string; createdAt?: string }[] | null
  receipts: DeliveryReceipt[] | null
}
export interface DeliveryPreview {
  id: string; requestId: string; previewDigest: string
  plan: { inspect?: string[]; checks?: string[]; project: BotCheckout; baseline: string; candidatePath: string | null; paths: string[]; actualModel: PiModel | null
    runtimeIdentity: string; prompt: string; round: { edit: boolean; assistantName: string } }
}
export interface DeliveryRoundView {
  job: { id: string; status: string; error?: { message: string } }; sessionId: string | null; sessionAvailable: boolean
  messages: { items: { id: number; text: string }[]; hasOlder: boolean }
  trace: { steps?: { id: string; title: string; status: string }[] }
}

const base = '/api/bots/deliveries'
const task = (id: string) => `${base}/${encodeURIComponent(id)}`
const sourceQuery = (specId?: string) => specId ? `?${new URLSearchParams({ specId })}` : ''
const post = { trackIntent: false as const, retryUncertain: false }
export const deliveryRequestId = () => crypto.randomUUID().replaceAll('-', '')
export const listDeliveries = (specId?: string, signal?: AbortSignal, bin: 'active' | 'trash' | 'all' = 'active') =>
  apiRequest<DeliverySummary[]>(base + '?' + new URLSearchParams({ ...(specId && { specId }), bin }), { signal })
export const getDeliverySource = (id: string, signal?: AbortSignal) => apiRequest<{ source: DeliverySource; items: DeliveryItem[] }>(`${base}/source/${encodeURIComponent(id)}`, { signal })
export const getDelivery = (id: string, specId?: string, signal?: AbortSignal) => apiRequest<DeliveryView>(task(id) + sourceQuery(specId), { signal })
export const createDelivery = (
  id: string,
  specId: string,
  specVersion: string,
  draft: DeliveryDraft,
  extra?: { teamBinding?: Record<string, unknown>; returnedOrigin?: Record<string, unknown>; copiedFrom?: { id: string; version: number } },
) => apiRequest<DeliveryView>(`${base}/create/${id}`, { body: { specId, specVersion, draft, ...extra }, ...post })
export const deliveryCommand = <T = unknown>(id: string, body: object) => apiRequest<T>(task(id), { body, ...post })
export const prepareAcceptance = (id: string, body: AcceptanceDecision) =>
  apiRequest<DeliveryAcceptanceRequest>(task(id) + '/acceptance-requests', { body, ...post })
const request = (id: string, requestId: string) => `${task(id)}/requests/${encodeURIComponent(requestId)}`
export const getDeliveryPreview = (id: string, requestId: string, signal?: AbortSignal) => apiRequest<DeliveryPreview>(request(id, requestId), { signal })
export const sendDelivery = (id: string, preview: DeliveryPreview) => apiRequest<{ jobId: string }>(`${request(id, preview.requestId)}/send`, {
  body: { previewDigest: preview.previewDigest, edit: preview.plan.round.edit }, ...post
})
export const reconcileDelivery = (id: string, requestId: string, stop: boolean) =>
  apiRequest<{ state: string }>(`${request(id, requestId)}/${stop ? 'stop' : 'reconcile'}`, { body: {}, ...post })
export const getDeliveryRound = (id: string, round: string, signal?: AbortSignal) => apiRequest<DeliveryRoundView>(`${task(id)}/rounds/${encodeURIComponent(round)}`, { signal })
export const getDeliveryFrozen = (id: string, version: string, signal?: AbortSignal, requirePassed = false) =>
  apiRequest<DeliveryFrozen>(`${task(id)}/frozen/${encodeURIComponent(version)}${requirePassed ? '?requirePassed=1' : ''}`, { signal })
export const getDeliveryFrozenPatch = (id: string, version: string, requirePassed = false, signal?: AbortSignal) =>
  apiRequest<DeliveryFrozenPatch>(`${task(id)}/frozen/${encodeURIComponent(version)}/patch${requirePassed ? '?requirePassed=1' : ''}`, { signal })
export const getDeliveryEvidence = (id: string, evidenceId: string, signal?: AbortSignal) => apiRequest<DeliveryEvidenceDetail>(`${task(id)}/evidence/${encodeURIComponent(evidenceId)}`, { signal })
