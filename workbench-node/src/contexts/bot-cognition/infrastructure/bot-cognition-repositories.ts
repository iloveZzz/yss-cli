import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

const DIRECTORY_KINDS = new Set([
  'botAssistantOptions',
  'botAttentionReviewed',
  'botCatalog',
  'botCognitiveReview',
  'botConversation',
  'botConversationSession',
  'botCreation',
  'botEvidence',
  'botFirstRunShaping',
  'botQueuedNote',
  'botStructuredInput',
  'botWatcher',
])

const MEMORY_KINDS = new Set([
  'botDistillRun',
  'botEpisodicLog',
  'botHandoffDraft',
  'botMemoryJournal',
  'botMemorySuppression',
  'botMemoryTidyPlan',
  'botProjectFact',
  'botProjectFactJournal',
])

/** Single-writer repository for Bot catalog, conversations, watchers, and reviews (`bot-cognition`). */
export class BotDirectoryRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!DIRECTORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotDirectoryRepository`)
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!DIRECTORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotDirectoryRepository`)
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!DIRECTORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotDirectoryRepository`)
    return this.store.saveExtension(kind, id, payload)
  }
}

/**
 * Single-writer private repository for Bot personal memories, episodic logs, handoff drafts,
 * and local project facts (`bot-cognition`, protected by R12 `MEMORY_SOVEREIGNTY`).
 */
export class BotMemoryRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!MEMORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotMemoryRepository`)
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!MEMORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotMemoryRepository`)
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'bot-cognition')
    if (!MEMORY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to BotMemoryRepository`)
    return this.store.saveExtension(kind, id, payload)
  }
}
