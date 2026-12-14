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
const scope = z.object({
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
  ...evidenceFields, id, expected: required, assistantId: id.nullable(), projectId: id.nullable(),
  jobId: id.nullable(), at: timestamp, stale: z.boolean(),
})
export type MatterEvidence = z.infer<typeof evidence>

const round = z.object({
  writable: z.boolean().optional(), pendingPaths: z.array(z.string()).optional(),
  jobId: id, assistantId: id, projectId: id.nullable(), automatic: z.boolean(), requestId: id.nullable(),
  delegationId: id.nullable(), batchId: id.nullable(),
  status: z.enum(['running', 'waiting', 'completed', 'failed', 'interrupted', 'canceled', 'unverifiable']),
  startedAt: timestamp, endedAt: timestamp.nullable(), activeSince: timestamp.nullable(), activeMs: count,
  summary: z.string().nullable(), reason: z.string().nullable(), changedFiles: z.array(z.string()),
})
export type MatterRound = z.infer<typeof round>

const task = z.object({
  id, title: z.string(), readOnly: z.boolean().optional(), attempt: z.int().positive(), jobId: id.nullable(), parentJobId: id,
  callerAssistantId: id, calleeAssistantId: id, projectId: id.nullable(), batchId: id.nullable(),
  status: z.enum(DELEGATION_STATUSES), reason: z.string().nullable(), summary: z.string().nullable(),
  inputVersion: z.string().nullable(), evidenceRef: z.string().nullable(), changedFiles: z.array(z.string()),
  startedAt: timestamp.nullable(), endedAt: timestamp.nullable(), updatedAt: timestamp,
})
export type MatterTask = z.infer<typeof task>

const receipt = z.object({
  batchId: id, recipientId: id, jobId: id.nullable(), taskIds: ids, memberAttempts: z.record(id, count),
  status: z.enum(['generated', 'pending', 'unknown', 'accepted', 'processed', 'aborted']),
  reason: z.string().nullable(), updatedAt: timestamp,
  decisions: z.record(id, z.object({
    jobId: id, decision: z.enum(['accepted', 'returned', 'follow_up', 'stale']),
    reason: z.string(), at: timestamp, attempt: z.int().positive(),
  })),
})
export type MatterReceipt = z.infer<typeof receipt>

export const channelMatterSchema = z.object({
  id, channelId: id, conversationId: id, projectId: z.string().max(128), version: z.int().positive(),
  goal: required, source: z.enum(['manual', 'message']), sourceRequestId: id, hostId: id, recipientIds: ids,
  plan: z.object({
    revision: z.int().positive(), confirmation: z.enum(['none','required','confirmed']),
    steps: z.array(z.object({
      key: id, assistantId: id, role: id, projectId: z.string(), pinned: z.boolean(),
      needs: ids, gated: z.boolean(), write: z.boolean(), independent: z.boolean(),
      projectChanged: z.boolean().optional(), excludedEvidence: ids.optional(), priorTasks: ids, replaced: ids, remaining: z.string().optional(),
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
    action: z.literal('create'), requestId, goal: required, checks: checks.optional(),
    signoff: signoff.optional(), readOnly: z.boolean().optional(),
  }),
  z.object({ ...common, action: z.literal('confirmRules'), revision: z.int().positive() }),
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
  z.object({ ...common, action: z.enum(['decision', 'block']), reason: required }),
  z.object({ ...common, action: z.literal('signoff'), signoff }),
  z.object({ ...common, action: z.literal('return'), checkIds: selection, reason: required }),
  z.object({ ...common, action: z.literal('invite'), ...invitationFields }),
  z.object({ ...common, action: z.literal('revokeInvite'), invitationId: id }),
  z.object({ ...common, action: z.literal('requestScope'), ...scopeFields }),
  z.object({ ...common, action: z.enum(['approveScope', 'rejectScope', 'revokeScope']), scopeIds: selection, signoff: signoff.optional() }),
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
