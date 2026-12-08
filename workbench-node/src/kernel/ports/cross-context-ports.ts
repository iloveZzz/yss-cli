import type { WorkbenchStore } from '../../store.js'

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
 * Flips saved offline `teamPendingReport` rows referencing a stale downstream delivery
 * to `review` atomically inside the caller's active SQLite BEGIN IMMEDIATE transaction.
 */
export function markTeamPendingReportsReviewInTx(
  store: WorkbenchStore,
  deliveryId: string,
  reason: string,
): number {
  let flipped = 0
  for (const row of store.extensionRows('teamPendingReport')) {
    const payload = row.payload as Record<string, unknown> | undefined
    if (row.status === 'saved' && (row.deliveryId === deliveryId || payload?.deliveryId === deliveryId)) {
      store.writeExtension('teamPendingReport', String(row.id), {
        ...row,
        status: 'review',
        reviewReason: reason,
        updatedAt: new Date().toISOString(),
      })
      flipped += 1
    }
  }
  return flipped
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
