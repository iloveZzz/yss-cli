import { z } from 'zod'
import { identifier, lifecycleStages, opaqueId } from '../protocol.js'
import { wireObject } from './wire.js'

export const menuBarScope = z.enum(['pendingConfirmation', 'pendingVerification', 'pendingHandling', ...lifecycleStages])
export type MenuBarScope = z.infer<typeof menuBarScope>

const teamId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/)
const menuBarBucket = wireObject({
  count: z.int().nonnegative(), specId: opaqueId.optional(), round: teamId.optional(), item: teamId.optional(),
  task: teamId.optional(), questionId: identifier.optional(),
  category: z.enum(['decision', 'signoff', 'ready', 'overdue', 'research', 'writeback']).optional(),
})
export type MenuBarBucket = z.infer<typeof menuBarBucket>

export const menuBarOverviewResponse = wireObject({
  projects: wireObject({ total: z.int().nonnegative(), active: z.int().nonnegative(), inactive: z.int().nonnegative() }),
  mergeRequests: wireObject({ github: z.int().nonnegative(), gitlab: z.int().nonnegative() }),
  specs: wireObject({
    verification: z.literal('recorded'),
    buckets: z.record(menuBarScope, menuBarBucket),
    pending: z.int().nonnegative().optional(),
  }),
  runtimeHealth: wireObject({
    status: z.enum(['healthy', 'stalled', 'unverifiable']),
    message: z.string().nullable().optional(),
  }).optional(),
  ai: wireObject({
    attentionCount: z.int().nonnegative(),
    runningCount: z.int().nonnegative(),
    hardBlockerCount: z.int().nonnegative(),
  }).optional(),
})
