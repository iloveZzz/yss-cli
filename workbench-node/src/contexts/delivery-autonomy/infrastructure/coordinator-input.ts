import { z } from 'zod'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'

const childBudgetShape = {
  maxRounds: z.number().int().min(1).max(20),
  maxActiveDurationMs: z.number().int().min(1000).max(24 * 60 * 60 * 1000),
}

const childTeamBindingShape = {
  mode: z.enum(['teamBound', 'localOnly']),
  roundId: z.string().nullable().optional().default(null),
  stepId: z.string().nullable().optional().default(null),
  bindingId: z.string().nullable().optional().default(null),
  hasReportPermission: z.boolean().default(true),
  hasOriginPermission: z.boolean().default(true),
  delegatedBy: z.string().nullable().optional().default(null),
}

const childSpecShape = {
  projectId: identifier,
  dependsOn: z.array(identifier).default([]),
  deliveryId: opaqueId.nullable().optional().default(null),
  sharedPaths: z.array(z.string().min(1).max(512)).max(64).default([]),
  allowedPaths: z.array(z.string().min(1)).min(1),
  requiredVerifiers: z.array(z.string().min(1)).min(1),
  budget: z.object(childBudgetShape),
  teamBinding: z.object(childTeamBindingShape).nullable().optional().default(null),
}

export const globalBudgetShape = {
  maxTotalRounds: z.number().int().min(1).max(100),
  maxTotalActiveDurationMs: z.number().int().min(1000).max(72 * 60 * 60 * 1000),
}

const issueCoordinatorShape = {
  specId: identifier,
  specDigest: z.string().min(1).max(128),
  globalBudget: z.object(globalBudgetShape),
  verifierIsolationAvailable: z.boolean().optional().default(true),
  children: z.array(z.object(childSpecShape)),
}

export const revisionShape = {
  globalBudget: z.object(globalBudgetShape),
  childBudgetOverrides: z.record(z.string(), z.object(childBudgetShape)).optional().default({}),
}

export const freezeSchema = z.object({
  projectId: identifier,
  losslessTreeOid: z.string().min(1).max(128),
  frozenVersionId: z.string().min(1).max(128),
  deliveryId: opaqueId.nullable().optional(),
  activeDurationMs: z.number().int().nonnegative().default(0),
})

export const failSchema = z.object({
  projectId: identifier,
  reason: z.string().min(1).max(500),
  activeDurationMs: z.number().int().nonnegative().default(0),
})

export const resolveUpstreamShape = {
  projectId: identifier,
  action: z.enum(['rerun', 'waive']),
  reason: z.string().trim().min(1).max(500).optional(),
  operator: z.string().trim().min(1).max(120).optional().default('local-owner'),
}

export const teamDriftSchema = z.object({
  kind: z.enum(['spec_digest_changed', 'single_project_drift']),
  projectId: identifier.optional(),
  reason: z.string().min(1).max(300).default('team_goal_drifted'),
})

export const revokeShape = {
  projectId: identifier.optional(),
  reason: z.string().max(300).optional(),
}

export function parseIssueCoordinatorInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '跨仓 Coordinator Mandate 签发格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['specId', 'specDigest', 'globalBudget', 'children'], '跨仓 Coordinator Mandate 签发')
  if (raw.globalBudget && typeof raw.globalBudget === 'object' && !Array.isArray(raw.globalBudget)) {
    assertMandatorySecurityConstraints(raw.globalBudget as Record<string, unknown>, ['maxTotalRounds', 'maxTotalActiveDurationMs'], '跨仓全局预算约束')
    parseSecurityConstraintObject(globalBudgetShape, raw.globalBudget, '跨仓全局预算约束')
  }
  if (Array.isArray(raw.children)) {
    for (const child of raw.children) {
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        throw new WorkbenchError('INVALID_INPUT', '跨仓子仓节点格式无效。', 400)
      }
      const c = child as Record<string, unknown>
      assertMandatorySecurityConstraints(c, ['projectId', 'allowedPaths', 'requiredVerifiers', 'budget'], '跨仓子仓授权约束')
      if (c.budget && typeof c.budget === 'object' && !Array.isArray(c.budget)) {
        assertMandatorySecurityConstraints(c.budget as Record<string, unknown>, ['maxRounds', 'maxActiveDurationMs'], '跨仓子仓预算约束')
        parseSecurityConstraintObject(childBudgetShape, c.budget, '跨仓子仓预算约束')
      }
      if (c.teamBinding !== undefined && c.teamBinding !== null) {
        parseSecurityConstraintObject(childTeamBindingShape, c.teamBinding, '跨仓子仓团队绑定约束')
      }
      parseSecurityConstraintObject(childSpecShape, child, '跨仓子仓授权约束')
    }
  }
  return parseSecurityConstraintObject(issueCoordinatorShape, body, '跨仓 Coordinator Mandate 签发')
}
