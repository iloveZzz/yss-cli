import { z } from 'zod'
import { createTypedCollection } from '../../../kernel/storage/typed-collection.js'
import { digest, identifier, opaqueId } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { timingSchema } from '../domain/schedule-clock.js'

const stamp = z.iso.datetime({ offset: true })
const count = z.int().nonnegative()
const source = z.strictObject({ kind: z.enum(['matter', 'delivery']), id: identifier })
export const planInput = z.strictObject({
  title: z.string().trim().min(1).max(120),
  source,
  mode: z.enum(['reminder', 'read', 'verify', 'candidateWrite']),
  timing: timingSchema,
  requiredVerifierIds: z.array(z.string().min(1).max(64)).max(16),
  instruction: z.string().trim().max(2000),
})
const schedule = planInput.extend({
  id: opaqueId, version: count, ruleVersion: z.int().positive().optional(), createdAt: stamp, nextAt: stamp.nullable(),
  status: z.enum(['active', 'paused', 'completed', 'stopped']),
  reason: z.string(), grantId: opaqueId.nullable(), grantRevision: count,
})
export const limitsSchema = z.strictObject({
  maxRounds: z.int().min(1).max(24),
  maxActiveDurationMs: z.int().min(1000).max(14_400_000),
  sameErrorThreshold: z.int().min(1).max(10),
  verifierTimeoutMs: z.int().min(1000).max(1_800_000),
})
const grant = z.strictObject({
  id: opaqueId, scheduleId: opaqueId, revision: count, createdAt: stamp, expiresAt: stamp,
  source, scopeDigest: digest, bindingDigest: digest, executorId: identifier, summary: z.string(),
  status: z.enum(['active', 'expired', 'revoked', 'exhausted', 'invalidated']),
  actions: z.array(z.enum(['read', 'verify', 'candidateWrite'])).min(1),
  requiredVerifierIds: planInput.shape.requiredVerifierIds,
  budget: limitsSchema, usedMs: count, roundKeys: z.array(digest).max(24),
  lastBlock: z.string(), sameBlocks: count, reason: z.string(), endedAt: stamp.nullable(),
})
const run = z.strictObject({
  id: opaqueId, requestId: identifier, scheduleId: opaqueId, grantId: opaqueId.nullable(),
  grantRevision: count, scheduleVersion: z.int().positive().optional(), source, dueAt: stamp, startedAt: stamp, endedAt: stamp.nullable(),
  status: z.enum(['claimed', 'running', 'completed', 'blocked', 'unknown', 'skipped', 'stopped']),
  reason: z.string(), refId: z.string().nullable(), linkedRunId: opaqueId.optional(), firstMissedAt: stamp.nullable(), read: z.boolean(),
})
const claim = z.strictObject({
  id: digest, scheduleId: opaqueId, runId: opaqueId, grantId: opaqueId.nullable(),
  requestId: identifier, source, claimedAt: stamp, releasedAt: stamp.nullable(),
})
export type Schedule = z.infer<typeof schedule>
export type PlanInput = z.infer<typeof planInput>
export type ScheduleRun = z.infer<typeof run>
export type AutomationGrant = z.infer<typeof grant>
export type ExecutionClaim = z.infer<typeof claim>

export class AutomationRepository {
  readonly schedules
  readonly grants
  readonly runs
  readonly claims
  constructor(readonly store: WorkbenchStore) {
    const collection = <T extends ModelRow>(
      kind: 'botSchedule' | 'botScheduleRun' | 'botAutomationGrant' | 'botExecutionClaim',
      schema: z.ZodType<T>,
    ) => createTypedCollection(store, {
      owner: 'delivery-autonomy', kind, writeSchema: schema, readSchema: schema, readFailurePolicy: 'fail-closed',
    })
    this.schedules = collection('botSchedule', schedule)
    this.grants = collection('botAutomationGrant', grant)
    this.runs = collection('botScheduleRun', run)
    this.claims = collection('botExecutionClaim', claim)
  }
  transaction<T>(fn: () => T): T {
    return this.store.mutateExtension(() => ({ changed: true, result: { value: fn() } })).value
  }
}
