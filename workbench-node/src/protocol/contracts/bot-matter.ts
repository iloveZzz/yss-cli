import { z } from 'zod'
import { DELEGATION_STATUSES } from './bot-delegation.js'

export const BOT_CHANNEL_MATTER_KIND = 'botChannelMatter'

const id = z.string().trim().min(1).max(128)
const requestId = id.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
const ids = z.array(id)
const required = z.string().trim().min(1).max(32_768)
const timestamp = z.iso.datetime({ offset: true })
const count = z.int().nonnegative()
const signoff = z.enum(['default', 'manual', 'automatic'])
const versionName = id.refine(key => key !== 'prototype' && !Object.hasOwn(Object.prototype, key))
const versions = z.record(versionName, required)
const status = z.enum([
  'pending', 'running', 'authorization', 'blocked', 'takenOver', 'summary', 'recheck',
  'signoff', 'stopping', 'terminated', 'completed',
])
export type MatterStatus = z.infer<typeof status>

const scopeFields = {
  assistantId: id, projectId: id, checkout: required, scope: required, impact: required,
}
const sharedFiles = z.array(required).max(256).optional()
const scope = z.object({
  sharedFiles,
  ...scopeFields, id, status: z.enum(['pending', 'approved', 'rejected', 'revoked']),
  completedPaths: z.array(required).optional(),
  withdrawnAt: timestamp.optional(), withdrawal: required.optional(), purpose: z.enum(['repair', 'other']).optional(),
  requestedAt: timestamp, decidedAt: timestamp.nullable(),
})
export type MatterScope = z.infer<typeof scope>

const invitationFields = {
  assistantId: id, purpose: required, brief: required, evidenceIds: ids, expiresAt: timestamp,
}
const invitation = z.object({
  ...invitationFields, id, createdAt: timestamp, revokedAt: timestamp.nullable(),
  status: z.enum(['active', 'revoked', 'expired', 'stale']),
})
export type MatterInvitation = z.infer<typeof invitation>

const delivery = z.object({
  trusted: z.boolean().optional(),
  id, title: z.string(), status: required, accepted: z.boolean(), owner: z.string(),
  projectIds: ids, version: z.string(), scope: z.string(), gaps: z.array(z.string()),
})
export type MatterDelivery = z.infer<typeof delivery>

const evidenceFiles = z.array(z.object({ projectId: versionName, path: z.string().trim().min(1).max(1024) })).max(100)
const requiredSources = z.object({ names: z.array(versionName).min(1), files: evidenceFiles })
const check = z.object({
  stepKey: id.optional(),
  requiredSources: requiredSources.optional(),
  needsSources: z.boolean().optional(),
  purpose: z.enum(['diagnosis','repair','retest']).optional(),
  id, expected: required, status: z.enum(['pending', 'passed', 'failed', 'stale', 'returned']),
  evidenceId: id.nullable(), reason: z.string().nullable(),
})
export type MatterCheck = z.infer<typeof check>

const evidenceFields = {
  files: evidenceFiles.optional(),
  checkId: id, actual: required, passed: z.boolean(), source: required, environment: required,
  steps: required, versions, dependsOn: ids, independent: z.boolean().optional(), uncovered: z.string().max(32_768).optional(),
}
const evidence = z.object({
  unavailable: z.array(required).optional(),
  toolEventIds: z.array(count).optional(),
  measured: z.boolean().optional(),
  ...evidenceFields, id, expected: required, assistantId: id.nullable(), projectId: id.nullable(),
  jobId: id.nullable(), at: timestamp, stale: z.boolean(),
})
export type MatterEvidence = z.infer<typeof evidence>

export const matterIntents = ['answer', 'direct', 'status', 'coordinate', 'receipt', 'manualStep', 'continue', 'scheduledContinue', 'collectEvidence'] as const
export type MatterTurnIntent = (typeof matterIntents)[number]
const round = z.object({
  intent: z.enum(matterIntents).optional(),
  automation: z.object({ runId: id, grantId: id, requestId, scopeDigest: id, expiresAt: timestamp }).optional(),
  writable: z.boolean().optional(), pendingPaths: z.array(z.string()).optional(),
  jobId: id, assistantId: id, projectId: id.nullable(), automatic: z.boolean(), requestId: id.nullable(),
  delegationId: id.nullable(), batchId: id.nullable(),
  status: z.enum(['running', 'waiting', 'completed', 'failed', 'interrupted', 'canceled', 'unverifiable']),
  startedAt: timestamp, endedAt: timestamp.nullable(), activeSince: timestamp.nullable(), activeMs: count,
  summary: z.string().nullable(), reason: z.string().nullable(), changedFiles: z.array(z.string()),
})
export type MatterRound = z.infer<typeof round>

const candidateSnapshot = z.object({
  id, sourceKind: z.enum(['matter','delivery']), sourceTaskId: id, sourceAttempt: z.int().positive(),
  projectId: id, baseline: id, candidateRevision: id, contentDigest: id, verificationDigest: id,
  allowedFiles: z.array(required).min(1), candidateFiles: z.array(required).min(1).optional(), upstreamSnapshotIds: ids, stale: z.boolean().optional(),
})
export type CandidateSnapshotRef = z.infer<typeof candidateSnapshot>
const task = z.object({
  upstreamSnapshotIds: ids.optional(),
  service: z.string().optional(), audienceRevision: count.optional(),
  managed: z.boolean().optional(), candidate: z.string().optional(),
  validation: z.object({ snapshot: candidateSnapshot.optional(), digest: required, checkedHead: z.string().nullable().optional(), verified: z.boolean(), failed: z.boolean().optional(), checks: z.array(z.object({
    id: required, evidence: required.optional(), at: timestamp, source: z.string(), config: z.string().optional(), status: z.string().optional(),
  })) }).optional(),
  id, title: z.string(), readOnly: z.boolean().optional(), attempt: z.int().positive(), jobId: id.nullable(), parentJobId: id,
  callerAssistantId: id, calleeAssistantId: id, projectId: id.nullable(), batchId: id.nullable(),
  status: z.enum(DELEGATION_STATUSES), reason: z.string().nullable(), summary: z.string().nullable(),
  inputVersion: z.string().nullable(), evidenceRef: z.string().nullable(), changedFiles: z.array(z.string()),
  startedAt: timestamp.nullable(), endedAt: timestamp.nullable(), updatedAt: timestamp,
})
export type MatterTask = z.infer<typeof task>

const transferDigest = z.string().regex(/^[a-f0-9]{64}$/)
export const transferParts = z.array(z.enum(['summary', 'files', 'verification', 'diff'])).min(1).max(4)
const transfer = z.object({
  requestId, batchId: id, conversationId: id, originalId: id, recipientId: id, digest: transferDigest,
  parts: transferParts, taskIds: ids, authorizedBy: required, at: timestamp, priorJobId: id.nullable(),
  result: z.enum(['pending', 'unknown', 'accepted', 'processed', 'aborted']),
})
export type ReceiptTransfer = z.infer<typeof transfer>
export interface TransferPreview {
  recipients: { id: string; name: string; service: string }[]
  brief?: string
  digest?: string
}
const receipt = z.object({
  transfers: z.array(transfer).optional(), recipientBlocked: z.boolean().optional(),
  batchId: id, recipientId: id, jobId: id.nullable(), taskIds: ids, memberAttempts: z.record(id, count),
  status: z.enum(['generated', 'pending', 'unknown', 'accepted', 'processed', 'aborted']),
  reason: z.string().nullable(), updatedAt: timestamp,
  decisions: z.record(id, z.object({
    jobId: id, decision: z.enum(['accepted', 'returned', 'follow_up', 'stale']),
    reason: z.string(), at: timestamp, attempt: z.int().positive(),
  })),
})
export type MatterReceipt = z.infer<typeof receipt>

const member = z.object({
  recipientIdentityDigest: id.optional(), materialScopeDigest: id.optional(),
  id, digest: z.string().regex(/^[a-f0-9]{64}$/), name: id, service: required,
  projectId: z.string(), project: z.string(), permission: z.string(),
})
export const audienceChoice = z.object({
  home: z.object({ id, mapDigest: id, projectIds: ids }).optional(),
  revision: count, members: z.array(member.pick({ id: true, digest: true })).min(1).max(100),
})
export type AudienceChoice = z.infer<typeof audienceChoice>
export type AudienceMember = z.infer<typeof member>
export interface AudiencePreview {
  home?: AudienceChoice['home']
  homeLabel?: string
  alternatives?: AudiencePreview[]
  revision: number
  hostId: string
  required: string[]
  members: (AudienceMember & { approved: boolean; changed: boolean; changes?: string[]; issue?: string; assignment?: string })[]
  removed: string[]
  needsConfirmation: boolean
}
const matterHome = z.object({
  id, name: required, mapDigest: id,
  members: z.array(z.object({ key: id, projectId: id, name: required, checkout: id, baseline: z.string(), readOnly: z.boolean() })).min(1),
})
export type MatterHome = z.infer<typeof matterHome>

const displayTitle = z.string().trim().min(1).max(32).regex(/^[^\r\n]+$/)
export const channelMatterSchema = z.object({
  id, channelId: id, conversationId: id, projectId: z.string().max(128), version: z.int().positive(),
  deferred: z.boolean().optional(), roleRevision: count.optional(), revokedRecipientIds: ids.optional(),
  homeRequired: z.boolean().optional(), home: matterHome.optional(), related: z.object({ matterId: id, deliveryId: id }).optional(),
  audience: z.object({ revision: count, members: z.array(member) }).optional(),
  goal: required, displayTitle: displayTitle.optional(), source: z.enum(['manual', 'message']), sourceRequestId: id, hostId: id, recipientIds: ids,
  plan: z.object({
    revision: z.int().positive(), confirmation: z.enum(['none','required','confirmed']),
    steps: z.array(z.object({
      key: id, assistantId: id, role: id, projectId: z.string(), pinned: z.boolean(),
      needs: ids, gated: z.boolean(), readOnly: z.boolean().optional(), write: z.boolean(), independent: z.boolean(),
      projectChanged: z.boolean().optional(), excludedEvidence: ids.optional(), priorTasks: ids, replaced: ids, remaining: z.string().optional(), handoff: z.string().max(1200).optional(),
    })),
  }).optional(),
  writeHolds: z.array(z.object({
    id, role: z.enum(['frontend', 'backend', 'all']), actors: ids, scopeIds: ids, jobIds: ids,
    group: ids, prompt: required, at: timestamp,
  })).optional(),
  sourceChange: z.object({
    from: versionName, to: versionName, reason: required, proof: required, checkIds: ids,
    files: evidenceFiles, proposedAt: timestamp,
  }).optional(),
  checkingSources: z.boolean().optional(),
  objective: z.enum(['repair', 'phased', 'conflict', 'narrowing', 'diagnosis', 'clarifying']).optional(),
  proposedGoal: required.optional(),
  originalGoal: required.optional(),
  candidates: z.array(delivery).optional(),
  verifiedLabels: z.array(z.object({ name: versionName, value: required, source: required, confirmedBy: required, checkIds: ids, at: timestamp })).optional(),
  readOnly: z.boolean(), takenOver: z.boolean(), hostUnavailable: z.boolean(), unavailableMemberIds: ids,
  status, nextStep: z.string(), blockers: z.array(z.string()), signoff, final: z.string().nullable(),
  budget: z.object({
    maxRounds: z.int().positive(), usedRounds: count, maxActiveMs: z.int().positive(), usedActiveMs: count,
    blockedCount: count, blockLimit: z.int().positive(), blockReason: z.string().nullable(),
  }),
  scopes: z.array(scope), invitations: z.array(invitation),
  versions, versionDependencies: z.record(id, ids),
  checks: z.array(check), evidence: z.array(evidence), deliveries: z.array(delivery), deliveryAmbiguous: z.boolean(),
  rounds: z.array(round), tasks: z.array(task), receipts: z.array(receipt),
  changedFiles: z.array(z.string()),
  history: z.array(z.object({ at: timestamp, action: z.string(), message: z.string() })),
  createdAt: timestamp, updatedAt: timestamp,
})
export type ChannelMatter = z.infer<typeof channelMatterSchema>

const common = { requestId, matterId: id, version: z.int().positive() }
const checks = z.array(required).min(1).max(100)
const selection = ids.min(1)
// Shared with the browser. The server rejects extra control fields in parseMatterCommand.
export const matterCommandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'), requestId, goal: required, displayTitle: displayTitle.optional(), checks: checks.optional(),
    signoff: signoff.optional(), readOnly: z.boolean().optional(),
  }),
  z.object({ ...common, action: z.literal('renameMatter'), displayTitle }),
  z.object({ ...common, action: z.literal('transferReceipt'), batchId: id, recipientId: id, digest: transferDigest, parts: transferParts }),
  z.object({ ...common, action: z.literal('selectHome'), homeId: id, mapDigest: id, projectIds: selection, checkouts: selection }),
  z.object({ ...common, action: z.literal('createRelatedMatter'), deliveryId: id, goal: required }),
  z.object({ ...common, action: z.literal('reassignStep'), key: id, from: id, to: id, reviewed: z.literal(true),
    digest: z.string().regex(/^[a-f0-9]{64}$/), remaining: z.string().trim().min(1).max(1200) }),
  z.object({ ...common, action: z.literal('confirmRecipients'), audience: audienceChoice }),
  z.object({ ...common, action: z.literal('confirmRules'), defer: z.boolean().optional(), revision: z.int().positive() }),
  z.object({ ...common, action: z.literal('adoptProject'), projectId: id }),
  z.object({ ...common, action: z.enum(['takeover', 'resume', 'terminate', 'sign']) }),
  z.object({ ...common, action: z.enum(['unlockRepair', 'narrowGoal', 'verifySources', 'finish', 'keepGoal', 'addRepair']) }),
  z.object({ action: z.literal('pauseWrites'), requestId, prompt: required, targetId: id.optional() }),
  z.object({ ...common, action: z.literal('reviewWrites'), holdId: id, choices: z.array(z.object({
    matterId: id, version: z.int().positive(), resume: z.boolean(),
    verifiedExit: z.boolean().optional(), partial: z.array(z.object({ scopeId: id, path: required })).optional(),
  })).min(1) }),
  z.object({ ...common, action: z.literal('withdrawScope'), scopeIds: selection, reason: required }),
  z.object({ ...common, action: z.literal('confirmSource'), name: versionName, value: required, source: required, checkIds: selection }),
  z.object({ ...common, action: z.literal('independentGoal'), goal: required }),
  z.object({ ...common, action: z.literal('handover'), hostId: id }),
  z.object({ ...common, action: z.literal('reconcileStop'), jobId: id }),
  z.object({ ...common, action: z.literal('summarize'), manual: z.boolean().optional() }),
  z.object({ ...common, action: z.literal('budget'), addRounds: z.int().positive().optional(), addMinutes: z.int().positive().optional() }),
  z.object({ ...common, action: z.literal('decision'), reason: required, continueLocated: z.array(id).min(1).max(32).optional() }),
  z.object({ ...common, action: z.literal('block'), reason: required }),
  z.object({ ...common, action: z.literal('signoff'), signoff }),
  z.object({ ...common, action: z.literal('return'), checkIds: selection, reason: required }),
  z.object({ ...common, action: z.literal('invite'), ...invitationFields }),
  z.object({ ...common, action: z.literal('revokeInvite'), invitationId: id }),
  z.object({ ...common, action: z.literal('requestScope'), ...scopeFields }),
  z.object({ ...common, action: z.enum(['approveScope', 'rejectScope', 'revokeScope']), sharedFiles, defer: z.boolean().optional(), scopeIds: selection, signoff: signoff.optional() }),
  z.object({ ...common, action: z.literal('requireSources'), checkId: id, ...requiredSources.shape }),
  z.object({ ...common, action: z.literal('proposeSource'), from: versionName, to: versionName, reason: required, proof: required, files: evidenceFiles.min(1) }),
  z.object({ ...common, action: z.enum(['keepSource', 'replaceSource']) }),
  z.object({ ...common, action: z.literal('checks'), checks }),
  z.object({ ...common, action: z.literal('linkDelivery'), deliveryId: id }),
  z.object({ ...common, action: z.literal('version'), name: versionName, value: required, dependsOn: ids.optional() }),
  z.object({ ...common, action: z.literal('evidence'), ...evidenceFields }),
])
export type MatterCommand = z.infer<typeof matterCommandSchema>
export type MatterAction = MatterCommand['action']
