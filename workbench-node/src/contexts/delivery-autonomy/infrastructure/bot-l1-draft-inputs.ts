import { z } from 'zod'
import { identifier, opaqueId } from '../../../protocol.js'

export const mrTriageIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId,
  mrId: z.string().min(1).max(200),
  headSha: z.string().min(1).max(128),
  failureSetDigest: z.string().min(1).max(128),
  targetSpecDigest: z.string().min(1).max(128),
  verdict: z.enum(['in_spec', 'out-of-spec', 'out_of_spec', 'insufficient_info']),
  title: z.string().min(1).max(300),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
  untrustedExternalExcerpts: z.array(z.string().max(2000)).default([]),
  affectedAcceptanceIds: z.array(z.string().max(128)).default([]),
  suggestedAllowedPaths: z.array(z.string().min(1).max(260)).max(40).optional().default([]),
})

export const teamReturnIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId.nullable().optional().default(null),
  roundId: z.string().min(1).max(128),
  stepId: z.string().min(1).max(128),
  itemVersion: z.string().min(1).max(128),
  targetSpecDigest: z.string().min(1).max(128),
  eventType: z.enum(['returned', 'invalidate']).default('returned'),
  hasReportAndAssignee: z.boolean().default(true),
  resolvesReportId: z.string().max(128).nullable().optional().default(null),
  bindingId: z.string().max(128).nullable().optional().default(null),
  reason: z.string().min(1).max(2000),
  affectedAcceptanceIds: z.array(z.string().max(128)).default([]),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
  suggestedAllowedPaths: z.array(z.string().min(1).max(260)).max(40).optional().default([]),
})

export const teamDriftIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId,
  roundId: z.string().min(1).max(128),
  stepId: z.string().min(1).max(128),
  goalVersion: z.string().min(1).max(128),
  previousSpecDigest: z.string().min(1).max(128),
  newSpecDigest: z.string().min(1).max(128),
  roundActive: z.boolean(),
  stepValid: z.boolean(),
  hasReportAndAssignee: z.boolean(),
  bindingId: z.string().max(128).nullable().optional().default(null),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
})

export const updateDraftSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  goalSummary: z.string().trim().min(1).max(2000).optional(),
  suggestedAllowedPaths: z.array(z.string().trim().min(1).max(260)).max(40).optional(),
  recommendedBudget: z.object({
    maxRounds: z.number().int().min(1).max(24),
    maxActiveDurationMinutes: z.number().int().min(1).max(240),
  }).optional(),
})

const mandateIssuePayloadSchema = z.object({
  requestId: identifier.optional(),
  deliveryId: opaqueId.optional(),
  readPaths: z.array(z.string().min(1)).optional(),
  forbiddenDirs: z.array(z.string().min(1)).optional(),
  writePaths: z.array(z.string().min(1)).optional(),
  requiredVerifierIds: z.array(z.string().min(1)).optional(),
  optionalVerifierIds: z.array(z.string().min(1)).optional(),
  acknowledgeExistingChanges: z.boolean().optional(),
  budget: z.object({
    maxRounds: z.number().int().min(1).max(24).optional(),
    verifierTimeoutMs: z.number().int().min(1000).max(30 * 60 * 1000).optional(),
    maxActiveDurationMs: z.number().int().min(1000).max(4 * 60 * 60 * 1000).optional(),
    sameErrorThreshold: z.number().int().min(1).max(10).optional(),
    maxTokens: z.number().int().positive().nullable().optional(),
  }).optional(),
  autoReview: z.object({ enabled: z.boolean() }).optional(),
  triageSource: z.object({
    triageItemId: z.string().min(1),
    sourceItemIds: z.array(z.string().min(1)).optional(),
    mrId: z.string().min(1),
    headSha: z.string().min(1),
    contentDigest: z.string().min(1),
  }).nullable().optional(),
})

export const convertDraftSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  requestId: identifier.optional(),
  mandateId: z.string().min(1).max(128).optional(),
  deliveryId: opaqueId.optional(),
  bindingId: z.string().max(128).nullable().optional(),
  localOnly: z.boolean().optional().default(false),
  goalSummary: z.string().trim().min(1).max(2000).optional(),
  suggestedAllowedPaths: z.array(z.string().trim().min(1).max(260)).max(40).optional(),
  recommendedBudget: z.object({
    maxRounds: z.number().int().min(1).max(24),
    maxActiveDurationMinutes: z.number().int().min(1).max(240),
  }).optional(),
  mandateIssue: mandateIssuePayloadSchema.optional(),
})

export const staleEventSchema = z.object({
  projectId: identifier.optional(),
  specId: identifier.optional(),
  deliveryId: opaqueId.optional(),
  sourceKind: z.enum(['mr_triage', 'team_return', 'team_goal_drift']).optional(),
  sourceId: z.string().min(1).max(200).optional(),
  reason: z.string().min(1).max(200),
  hideAccess: z.boolean().optional().default(false),
})
