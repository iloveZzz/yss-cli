export interface MemoryJournalEntry {
  id: string
  scope: 'personal' | 'project_fact'
  ownerId: string // assistantId or projectId
  revision: number
  action: 'create' | 'confirm' | 'edit' | 'archive' | 'delete' | 'undo' | 'lock' | 'tidy'
  summary: string
  undoneEntryId?: string | null
  suppressionIds?: string[]
  revokedSuppressions?: number
  liftedSuppressions?: StoredSuppressionFingerprint[]
  beforeSnapshot: unknown
  afterSnapshot: unknown
  createdAt: string
}

export interface StoredSuppressionFingerprint {
  id: string
  scope: 'personal' | 'project_fact'
  ownerId: string // assistantId or projectId
  fingerprint: string // irreversible SHA-256 of normalized text (never stores raw text)
  journalId: string | null
  expiresAt: string
  createdAt: string
}

export interface StoredProjectFact {
  scope?: 'project_shared'
  revision?: number
  sourceRefs?: import('./memory-policy.js').MemorySource[]
  reviewStatus?: 'pending' | 'confirmed' | 'recheck'
  lifecycleStatus?: 'active' | 'archived' | 'superseded' | 'forgotten'
  category?: 'decision' | 'fact'
  experience?: import('./experience.js').Experience
  validFrom?: string
  validUntil?: string
  lastVerifiedAt?: string
  supersedes?: string
  replacementReason?: string
  conflictCandidate?: string
  supersededBy?: string
  id: string
  projectId: string
  topic: string
  text: string
  aliases?: string[]
  pathPrefixes?: string[]
  state: 'candidate' | 'saved' | 'ignored'
  pinned: boolean // true = resident injection; false = topic-recall on demand
  locked?: boolean // FR-07.1: exempt from Guided Tidy-up
  archived: boolean
  sourceConversationId: string | null
  sourceReviewId: string | null
  createdAt: string
  updatedAt: string
}

export interface StoredProjectFactDoc {
  projectId: string
  revision: number
  suppressionsClearedThrough?: number
  facts: StoredProjectFact[]
  updatedAt: string
}

export interface ProjectFactChangeEvent {
  projectId: string
  category: 'A' | 'B'
  reason: string
  summary: string
}
