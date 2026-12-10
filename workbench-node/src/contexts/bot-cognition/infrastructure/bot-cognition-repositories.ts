import { z } from 'zod'
import { createTypedCollection, type IndexedJsonPath, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'

const looseObjectSchema = z.object({}).passthrough() as z.ZodType<ModelRow>
const identifiedObjectSchema = z.object({ id: z.string().min(1) }).passthrough() as z.ZodType<ModelRow>

type BotDirectoryKind =
  | 'botAssistantOptions'
  | 'botAttentionReviewed'
  | 'botOverviewDisposition'
  | 'botCanvasSnapshot'
  | 'botCatalog'
  | 'botCognitiveReview'
  | 'botConfigSnapshot'
  | 'botConversation'
  | 'botConversationSession'
  | 'botCreation'
  | 'botDelegationBatch'
  | 'botDelegationGuardrails'
  | 'botDelegationTask'
  | 'botEvidence'
  | 'botExternalRequest'
  | 'botFirstRunShaping'
  | 'botHomeRestore'
  | 'botHomeSelection'
  | 'botQueuedNote'
  | 'botSetupGuide'
  | 'botSetupProposal'
  | 'botSetupReceipt'
  | 'botStructuredInput'
  | 'botWatcher'

type BotMemoryKind =
  | 'botDistillRun'
  | 'botEpisodicLog'
  | 'botHandoffDraft'
  | 'botMemoryJournal'
  | 'botMemorySuppression'
  | 'botMemoryTidyPlan'
  | 'botProjectFact'
  | 'botProjectFactJournal'

const DIRECTORY_INDEX_PATHS: Partial<Record<BotDirectoryKind, readonly IndexedJsonPath[]>> = {
  botConversation: ['$.projectId', '$.status'],
  botCognitiveReview: ['$.projectId', '$.status'],
  botDelegationBatch: ['$.status'],
  botDelegationTask: ['$.status'],
  botQueuedNote: ['$.status'],
  botWatcher: ['$.projectId', '$.status'],
  botSetupProposal: ['$.status'],
  botSetupReceipt: ['$.requestId'],
  botStructuredInput: ['$.status'],
}

const MEMORY_INDEX_PATHS: Partial<Record<BotMemoryKind, readonly IndexedJsonPath[]>> = {
  botEpisodicLog: ['$.projectId', '$.deliveryId'],
  botProjectFact: ['$.projectId'],
  botProjectFactJournal: ['$.projectId'],
  botHandoffDraft: ['$.status'],
}

/**
 * Single-writer strongly-typed repository for all 24 Bot directory, conversation, delegation,
 * setup, watcher, and review kinds (`bot-cognition`).
 * Enforces Write-Strict Zod validation + Read-Tolerant list quarantine + Fail-Closed RMW (`findByIdForWrite`).
 */
export class BotDirectoryRepository {
  private readonly collections = new Map<BotDirectoryKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const kinds: BotDirectoryKind[] = [
      'botAssistantOptions', 'botAttentionReviewed', 'botOverviewDisposition', 'botCanvasSnapshot',
      'botCatalog', 'botCognitiveReview', 'botConfigSnapshot', 'botConversation', 'botConversationSession',
      'botCreation', 'botDelegationBatch', 'botDelegationGuardrails', 'botDelegationTask', 'botEvidence',
      'botExternalRequest', 'botFirstRunShaping', 'botHomeRestore', 'botHomeSelection', 'botQueuedNote',
      'botSetupGuide', 'botSetupProposal', 'botSetupReceipt', 'botStructuredInput', 'botWatcher',
    ]
    const looseKinds = new Set<BotDirectoryKind>([
      'botCatalog', 'botAssistantOptions', 'botAttentionReviewed', 'botOverviewDisposition',
      'botConversationSession', 'botCreation', 'botEvidence', 'botExternalRequest',
      'botFirstRunShaping', 'botHomeSelection', 'botHomeRestore',
      'botDelegationGuardrails', 'botSetupGuide',
    ])
    for (const kind of kinds) {
      const schema = looseKinds.has(kind) ? looseObjectSchema : identifiedObjectSchema
      this.collections.set(kind, createTypedCollection(store, {
        owner: 'bot-cognition',
        kind: kind as RegisteredRecordKind,
        writeSchema: schema,
        readSchema: schema,
        readFailurePolicy: 'quarantine-and-warn',
        indexedPaths: DIRECTORY_INDEX_PATHS[kind] ?? [],
      }))
    }
  }

  collection(kind: BotDirectoryKind): TypedCollection<ModelRow, IndexedJsonPath> {
    const col = this.collections.get(kind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to BotDirectoryRepository`)
    return col
  }

  find(kind: BotDirectoryKind, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  findForWrite(kind: BotDirectoryKind, id: string): ModelRow | null {
    return this.collection(kind).findByIdForWrite(id)
  }

  list(kind: BotDirectoryKind): ModelRow[] {
    return this.collection(kind).listAll()
  }

  listByIndex(kind: BotDirectoryKind, path: IndexedJsonPath, value: string): ModelRow[] {
    return this.collection(kind).listByIndex(path, value)
  }

  save(kind: BotDirectoryKind, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  has(kind: BotDirectoryKind, id: string): boolean {
    return this.store.hasExtension(kind, id)
  }

  delete(kind: BotDirectoryKind, id: string): boolean {
    return this.collection(kind).delete(id)
  }

  countActiveQueuedNotes(): number {
    return (
      this.listByIndex('botQueuedNote', '$.status', 'queued').length +
      this.listByIndex('botQueuedNote', '$.status', 'dispatching').length
    )
  }
}

/**
 * Single-writer strongly-typed private repository for all 8 Bot personal memory, episodic log,
 * handoff draft, and local project fact kinds (`bot-cognition`, protected by R12 `MEMORY_SOVEREIGNTY`).
 */
export class BotMemoryRepository {
  private readonly collections = new Map<BotMemoryKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const kinds: BotMemoryKind[] = [
      'botDistillRun', 'botEpisodicLog', 'botHandoffDraft', 'botMemoryJournal',
      'botMemorySuppression', 'botMemoryTidyPlan', 'botProjectFact', 'botProjectFactJournal',
    ]
    for (const kind of kinds) {
      const schema = kind === 'botProjectFact' ? looseObjectSchema : identifiedObjectSchema
      this.collections.set(kind, createTypedCollection(store, {
        owner: 'bot-cognition',
        kind: kind as RegisteredRecordKind,
        writeSchema: schema,
        readSchema: schema,
        readFailurePolicy: 'quarantine-and-warn',
        indexedPaths: MEMORY_INDEX_PATHS[kind] ?? [],
      }))
    }
  }

  collection(kind: BotMemoryKind): TypedCollection<ModelRow, IndexedJsonPath> {
    const col = this.collections.get(kind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to BotMemoryRepository`)
    return col
  }

  find(kind: BotMemoryKind, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  findForWrite(kind: BotMemoryKind, id: string): ModelRow | null {
    return this.collection(kind).findByIdForWrite(id)
  }

  list(kind: BotMemoryKind): ModelRow[] {
    return this.collection(kind).listAll()
  }

  listByIndex(kind: BotMemoryKind, path: IndexedJsonPath, value: string): ModelRow[] {
    return this.collection(kind).listByIndex(path, value)
  }

  save(kind: BotMemoryKind, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  delete(kind: BotMemoryKind, id: string): boolean {
    return this.collection(kind).delete(id)
  }
}
