/**
 * Pure domain semantics for bot composer drafts (zero Vue/Pinia/DOM dependencies).
 * Maps persisted draft record fields into an explicit discriminated semantic phase
 * so callers can reason about hydration safety and conflict handling without ad-hoc boolean flags.
 */
export interface BotDraftConflict {
  readonly serverVersion: number
  readonly serverText: string
  readonly detectedAt: string
}

export interface BotDraftSnapshot {
  readonly key: string
  readonly text: string
  readonly baseVersion: number
  readonly dirty: boolean
  readonly saving: boolean
  readonly stalled: boolean
  readonly conflict: BotDraftConflict | null
  readonly optimisticReceiptId: string | null
  readonly lastSavedAt: string | null
  readonly errorMessage: string | null
}

export type BotDraftPhase =
  | { readonly kind: 'clean'; readonly text: string; readonly baseVersion: number }
  | { readonly kind: 'editing'; readonly text: string; readonly baseVersion: number }
  | { readonly kind: 'saving'; readonly text: string; readonly baseVersion: number; readonly receiptId: string | null }
  | { readonly kind: 'stalled'; readonly text: string; readonly baseVersion: number; readonly errorMessage: string | null }
  | { readonly kind: 'failed'; readonly text: string; readonly baseVersion: number; readonly errorMessage: string }
  | {
      readonly kind: 'conflicted'
      readonly text: string
      readonly baseVersion: number
      readonly conflict: BotDraftConflict
    }

export function deriveBotDraftPhase(entry: BotDraftSnapshot): BotDraftPhase {
  if (entry.conflict) {
    return { kind: 'conflicted', text: entry.text, baseVersion: entry.baseVersion, conflict: entry.conflict }
  }
  if (entry.saving) {
    return {
      kind: 'saving',
      text: entry.text,
      baseVersion: entry.baseVersion,
      receiptId: entry.optimisticReceiptId,
    }
  }
  if (entry.stalled) {
    return {
      kind: 'stalled',
      text: entry.text,
      baseVersion: entry.baseVersion,
      errorMessage: entry.errorMessage,
    }
  }
  if (entry.errorMessage) {
    return {
      kind: 'failed',
      text: entry.text,
      baseVersion: entry.baseVersion,
      errorMessage: entry.errorMessage,
    }
  }
  if (entry.dirty) {
    return { kind: 'editing', text: entry.text, baseVersion: entry.baseVersion }
  }
  return { kind: 'clean', text: entry.text, baseVersion: entry.baseVersion }
}

/**
 * Hydration guard: server snapshots or WS resync events may hydrate local draft text
 * ONLY when the draft is in the `clean` phase (never overwriting editing/saving/stalled/failed/conflicted drafts).
 */
export function canHydrateBotDraft(entry: BotDraftSnapshot): boolean {
  return deriveBotDraftPhase(entry).kind === 'clean'
}
