import { z } from 'zod'
import { lifecycleStages, opaqueId } from '../protocol.js'
import { wireObject } from './wire.js'

export const menuBarScope = z.enum(['pendingConfirmation', 'pendingVerification', 'pendingHandling', ...lifecycleStages])
export type MenuBarScope = z.infer<typeof menuBarScope>

export const menuBarOverviewResponse = wireObject({
  projects: wireObject({ total: z.int().nonnegative(), active: z.int().nonnegative(), inactive: z.int().nonnegative() }),
  mergeRequests: wireObject({ github: z.int().nonnegative(), gitlab: z.int().nonnegative() }),
  specs: wireObject({
    verification: z.literal('recorded'),
    buckets: z.record(menuBarScope, wireObject({ count: z.int().nonnegative(), specId: opaqueId.optional() })),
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
