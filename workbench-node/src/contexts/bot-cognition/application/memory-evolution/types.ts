import { z } from 'zod'
import { experienceDraft } from '../../domain/experience.js'
import type { HandoffCoverage } from '../handoff/conversation-history.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import type { BotMemoryFactsService } from '../../infrastructure/bot-memory-facts.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { BotContextSyncService } from '../bot-context-sync.js'
import type { ZeroToolRuntimeLookup } from '../handoff/handoff-runtime.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'

export const BOT_DISTILL_RUN_KIND = 'botDistillRun'
export const BOT_TIDY_PLAN_KIND = 'botMemoryTidyPlan'

export const MAX_DISTILL_CANDIDATES = 6
export const DEFAULT_EVOLUTION_TIMEOUT_MS = 90_000

// ==================== FR-06: /learn Smart Distillation ====================

export type DistillTargetKind = 'conversation' | 'delivery' | 'mandate' | 'cognitive_review'
export type DistillStatus = 'distilling' | 'proposalPending' | 'filteredEmpty' | 'failed'

export interface DistillRawCandidate {
  layer: 'personal' | 'project_fact'
  topic: string
  text: string
  aliases?: string[]
  pathPrefixes?: string[]
  sourceNumbers: number[]
  category?: 'preference' | 'rule' | 'decision' | 'correction' | 'fact'
  sourceExcerpt?: string
}

export interface AnalysisDetails {
  analysis?: { host: string, provider: string, model: string }
  failureCode?: string
  targetDigest?: string
}

export interface StoredDistillRun extends AnalysisDetails {
  id: string
  targetKind: DistillTargetKind
  targetId: string
  assistantId: string | null
  projectId: string | null
  status: DistillStatus
  generatedCount: number
  skippedDuplicateCount: number
  skippedLiveStateCount: number
  blockedSecretCount: number
  invalidSourceCount?: number
  excluded?: { otherModel: number, unknown: number, obsolete: number }
  coverage?: HandoffCoverage
  degradedPersonalOnly: boolean
  notice: string
  createdCandidateIds: string[]
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

export const distillModelOutputSchema = z.object({
  candidates: z.array(z.object({
    layer: z.enum(['personal', 'project_fact']),
    topic: z.string().trim().min(1).max(64).default('默认'),
    text: z.string().trim().min(1).max(2000),
    aliases: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
    pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
    experience: experienceDraft.optional(),
    sourceNumbers: z.array(z.number().int().positive()).min(1).max(8),
    category: z.enum(['preference', 'rule', 'decision', 'correction', 'fact']).optional(),
    sourceExcerpt: z.string().trim().max(400).optional(),
  })).max(16).default([]),
})

export type DistillModelRunner = (params: {
  allowPersonal: boolean
  allowProjectFact: boolean
  sourceLabel: string
  sourceText: string
  signal: AbortSignal
}) => Promise<DistillRawCandidate[]>

// ==================== FR-07: Guided Tidy-up ====================

export type TidyScope = 'personal' | 'project_fact'
export type TidyPlanStatus = 'analyzing' | 'planPending' | 'noOp' | 'applied' | 'dismissed' | 'staleConflict' | 'failed'

export interface TidyOperation {
  opId: string
  kind: 'merge' | 'demote' | 'retire'
  sourceIds: string[]
  mergedText?: string
  mergedTopic?: string
  mergedPinned?: boolean
  reason: string
  beforeTexts: string[]
  projectId?: string | null
}

export interface StoredTidyPlan extends AnalysisDetails {
  id: string
  scope: TidyScope
  ownerId: string // assistantId or projectId
  baseRevision: number
  snapshotDigest?: string
  projectIds?: string[]
  scopeCount?: number
  chunkCount?: number
  blockedSecretCount?: number
  status: TidyPlanStatus
  unlockedActiveCount: number
  exemptLockedCount: number
  maxReductionAllowed: number
  highRatioNotice: string | null
  operations: TidyOperation[]
  appliedOpIds: string[]
  appliedJournalId: string | null
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

export const tidyModelOutputSchema = z.object({
  operations: z.array(z.object({
    kind: z.enum(['merge', 'demote', 'retire']),
    sourceIds: z.array(z.string().min(1)).min(1).max(8),
    mergedText: z.string().trim().max(2000).optional(),
    mergedTopic: z.string().trim().max(64).optional(),
    mergedPinned: z.boolean().optional(),
    reason: z.string().trim().min(1).max(400).default('精简优化记忆条目'),
  })).max(32).default([]),
})

export type TidyModelRunner = (params: {
  scope: TidyScope
  entries: Array<{ id: string, topic: string, text: string, pinned: boolean, locked: boolean }>
  maxReduction: number
  signal: AbortSignal
}) => Promise<Array<{
  kind: 'merge' | 'demote' | 'retire'
  sourceIds: string[]
  mergedText?: string
  mergedTopic?: string
  mergedPinned?: boolean
  reason: string
}>>

export interface MemoryEvolutionActor {
  delegatedBy?: string | null
  hasProjectReportPermission?: boolean
  allowedProjectIds?: ReadonlySet<string> | null
  checkProjectAccess?: (projectId: string, mode: 'read' | 'report') => Promise<void>
}

export interface MemoryEvolutionCallbacks {
  isStalled?: () => boolean
  isConversationBusy?: (conversationId: string) => boolean
  onChanged?: () => void
}

export interface BotMemoryEvolutionDeps extends MemoryEvolutionCallbacks {
  readonly directoryRepo?: Pick<BotDirectoryRepository, 'find' | 'list' | 'save' | 'collection'>
  readonly memoryRepo?: Pick<BotMemoryRepository, 'find' | 'list' | 'save' | 'delete' | 'collection'>
  readonly jobLedger?: Pick<JobLedgerPort, 'listJobsByConversationId'>
  readonly findDelivery?: (deliveryId: string) => ModelRow | null
  readonly findMandate?: (mandateId: string) => ModelRow | null
  readonly findDeliveryCycle?: (mandateId: string) => ModelRow | null
}

interface EvolutionServiceDeps {
  readonly store: WorkbenchStore
  readonly memoryFacts: BotMemoryFactsService
  readonly directoryRepo: NonNullable<BotMemoryEvolutionDeps['directoryRepo']>
  readonly memoryRepo: NonNullable<BotMemoryEvolutionDeps['memoryRepo']>
  readonly runtimeLookup: ZeroToolRuntimeLookup
  readonly getCallbacks: () => MemoryEvolutionCallbacks
}

export interface DistillServiceDeps extends EvolutionServiceDeps {
  readonly contextSync: BotContextSyncService
  readonly jobLedger: Pick<JobLedgerPort, 'listJobsByConversationId'>
  readonly findDelivery?: (deliveryId: string) => ModelRow | null
  readonly findMandate?: (mandateId: string) => ModelRow | null
  readonly findDeliveryCycle?: (mandateId: string) => ModelRow | null
}

export interface TidyServiceDeps extends EvolutionServiceDeps {
  readonly botsAdmin: LocalBotsAdmin
}

export function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1]!.trim() : raw.trim()
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  return JSON.parse(candidate.slice(first, last + 1))
}

export function asDistillRun(row: ModelRow | null): StoredDistillRun | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredDistillRun
}

export function asTidyPlan(row: ModelRow | null): StoredTidyPlan | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredTidyPlan
}
