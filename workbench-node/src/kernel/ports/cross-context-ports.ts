/**
 * Type A (Pre-write synchronous guards & read queries) — dependency-inverted ports
 * that reject invalid writes synchronously (409) before any transaction commits (FR-03.1).
 */
export interface BeforeResumePolicyPort {
  verifyBeforeQueueResume(item: unknown, options?: unknown): void
}

export interface TriageFreshnessQueryPort {
  verifyTriageSourceFresh(deliveryId: string, source: unknown, specDigest: string): void
}

export interface ProjectWriteClaimPort {
  acquireImmediateWrite(rootPath: string, title: string): Promise<{ release: () => void }>
}

/**
 * Type B (Same-transaction strong-consistency cross-aggregate flip — Wave 2 FR-04.2).
 * Implemented by `TeamForgeRepository` (the single owner of `teamPendingReport`) and injected
 * into `delivery-autonomy` so `kernel` never directly writes `team-forge` records.
 */
export interface TeamPendingReportTxPort {
  markTeamPendingReportsReviewInTx(deliveryId: string, reason: string): number
}

/**
 * Type C (Post-commit strongly-typed domain event type catalog — FR-03.1/03.2).
 */
export const DOMAIN_EVENT_TYPES = {
  QUEUE_ITEM_TRANSITIONED: 'queue.item.transitioned',
  MANDATE_SETTLED: 'mandate.settled',
  BOT_CONVERSATION_INVALIDATED: 'bot.conversation.invalidated',
  BOT_PROJECT_INVALIDATED: 'bot.project.invalidated',
  BOT_PROJECT_FACT_CHANGED: 'bot.project_fact.changed',
  BOT_CONTEXT_MUTATED: 'bot.context.mutated',
  BOT_ENTITY_LIFECYCLE: 'bot.entity.lifecycle',
} as const

export interface TeamTargetSnapshot {
  readonly spec: {
    readonly id: string
    readonly projectId: string
    readonly title: string
    readonly source: { readonly kind: 'file', readonly repository: string, readonly path: string } | { readonly kind: 'issue', readonly repository: string, readonly number: number }
    readonly sourceDigest?: string
  }
  readonly permissions: string[]
  readonly round: {
    readonly id: string
    readonly active: boolean
    readonly revision: number
    readonly goal?: {
      readonly version?: string
      readonly value?: {
        readonly specDigest?: string
        readonly candidate?: string
        readonly scope?: string
        readonly exclusions?: readonly { readonly id: string, readonly reason?: string, readonly source?: string }[]
      }
    }
    readonly outcomes?: readonly { readonly kind: string }[]
    readonly progress?: {
      readonly status?: string
      readonly items?: readonly {
        readonly id: string
        readonly state: string
        readonly required?: boolean
        readonly rule?: string
        readonly decision?: { readonly actor: string, readonly input: { readonly decision: string, readonly reason?: string } } | null
        readonly evidence?: readonly { readonly result: string, readonly check: string, readonly observation?: string }[]
      }[]
    }
  } | null
  readonly history: readonly { readonly id: string, readonly active: boolean, readonly revision: number, readonly goal: string, readonly openedAt: string }[]
}

export type TeamReadFreshness = 'online' | 'cached' | 'offlineUnverified'

export interface TeamProgressClientPort {
  configured(): boolean
  projects(): Promise<{ freshness: TeamReadFreshness, readAt?: string, value: { items: { id: string, title: string, repositories: string[], permissions: string[] }[] } }>
  list(q?: string, project?: string): Promise<{ freshness: TeamReadFreshness, readAt?: string, value: unknown }>
  detail(id: string, round?: string): Promise<{ freshness: TeamReadFreshness, readAt?: string, value: TeamTargetSnapshot }>
}
