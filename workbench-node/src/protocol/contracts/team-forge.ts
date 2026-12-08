import { z } from 'zod'
import { wireObject } from '../wire.js'

export const triageBindingStatusSchema = z.enum(['active', 'unbound', 'auth_revoked'])
export type TriageBindingStatusDto = z.infer<typeof triageBindingStatusSchema>

export const triageMrStatusSchema = z.enum(['open', 'merged', 'closed', 'unknown'])
export type TriageMrStatusDto = z.infer<typeof triageMrStatusSchema>

export const triageSourceKindSchema = z.enum(['ci_failure', 'review_thread'])
export type TriageSourceKindDto = z.infer<typeof triageSourceKindSchema>

export const triageVerdictSchema = z.enum(['in_spec', 'out_of_spec', 'insufficient_info'])
export type TriageVerdictDto = z.infer<typeof triageVerdictSchema>

export const triageLifecycleSchema = z.enum(['active', 'stale', 'superseded', 'ignored'])
export type TriageLifecycleDto = z.infer<typeof triageLifecycleSchema>

export const triageSummarySchema = wireObject({
  mergeRequest: z.string(),
  itemCount: z.number().int().nonnegative(),
  latestTitle: z.string(),
  checkedAt: z.string(),
  stale: z.boolean(),
})
export type TriageSummaryDto = z.infer<typeof triageSummarySchema>
