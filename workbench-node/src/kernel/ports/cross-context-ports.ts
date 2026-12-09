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
  BOT_CONFIG_MANUAL_SNAPSHOT: 'bot.config.manual_snapshot',
} as const
