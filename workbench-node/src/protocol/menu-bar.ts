import { z } from 'zod'
import { wireObject } from './wire.js'

export const menuBarOverviewResponse = z.object({
  projects: wireObject({ total: z.int().nonnegative(), active: z.int().nonnegative(), inactive: z.int().nonnegative() }),
  mergeRequests: wireObject({ github: z.int().nonnegative(), gitlab: z.int().nonnegative() }),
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
