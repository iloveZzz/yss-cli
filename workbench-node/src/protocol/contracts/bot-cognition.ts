import { z } from 'zod'
import { wireObject } from '../wire.js'

export const watcherStatusSchema = z.enum([
  'active',
  'alerted',
  'paused',
  'expired',
  'closed',
])
export type WatcherStatusDto = z.infer<typeof watcherStatusSchema>

export const cognitiveReviewStatusSchema = z.enum([
  'blindReview',
  'debateR1',
  'debateR2',
  'converged',
  'splitVerdict',
  'partialFailed',
])
export type CognitiveReviewStatusDto = z.infer<typeof cognitiveReviewStatusSchema>

export const overviewSectionSchema = z.enum(['attention', 'running', 'recent'])
export type OverviewSectionDto = z.infer<typeof overviewSectionSchema>

export const overviewKindSchema = z.enum(['conversation', 'channel', 'engineering'])
export type OverviewKindDto = z.infer<typeof overviewKindSchema>

export const overviewToneSchema = z.enum(['attention', 'running', 'success', 'neutral'])
export type OverviewToneDto = z.infer<typeof overviewToneSchema>

export const executableAgentHostSchema = z.enum(['pi', 'dsh'])
export type ExecutableAgentHost = z.infer<typeof executableAgentHostSchema>
export type AgentHost = ExecutableAgentHost | 'grok' | 'mcode' | 'opencode'

export const memoryContextBudgetReportSchema = wireObject({
  totalBytes: z.number().int().nonnegative(),
  coreBytes: z.number().int().nonnegative(),
  recallBytes: z.number().int().nonnegative(),
  archivalBytes: z.number().int().nonnegative(),
  truncatedTiers: z.array(z.enum(['core', 'recall', 'archival'])),
  resumedTurn: z.boolean(),
})
export type MemoryContextBudgetReportDto = z.infer<typeof memoryContextBudgetReportSchema>
