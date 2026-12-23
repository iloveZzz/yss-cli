import { z } from 'zod'
import { channelMatterSchema } from '../../../protocol/contracts/bot-matter.js'
import { matterFeedback, type MatterFeedback } from '../../../protocol/contracts/bot-matter-experience.js'
import { createTypedCollection, type IndexedJsonPath, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'

const looseObjectSchema = z.object({}).passthrough() as z.ZodType<ModelRow>
const identifiedObjectSchema = z.object({ id: z.string().min(1) }).passthrough() as z.ZodType<ModelRow>

// Requests and scheduling state stay in the same transaction as the visible matter.
export const matterRecordSchema = channelMatterSchema.extend({
  requests: z.array(z.object({
    requestId: z.string().min(1), digest: z.string().length(64), assistantId: z.string().nullable(),
    recipientIds: z.array(z.string()),
  })),
  acknowledgedFailures: z.array(z.string()).default([]),
  versionProjects: z.record(z.string(), z.string()).default({}),
  blockKey: z.string().nullable(),
  blockEvent: z.string().nullable(),
  repairFiles: z.array(z.object({ projectId: z.string(), path: z.string() })).optional(),
  pins: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  needsRepair: z.boolean(),
  writtenWithoutAutoSignoff: z.boolean(),
})
export type MatterRecord = z.infer<typeof matterRecordSchema>

type BotDirectoryKind =
  | 'botSkillSnapshot'
  | 'botAssistantOptions'
  | 'botAttentionReviewed'
  | 'botChatVisibility'
  | 'botOverviewDisposition'
  | 'botReminderDismissal'
  | 'botCanvasSnapshot'
  | 'botCatalog'
  | 'botChannelMatter'
  | 'botMatterFeedback'
  | 'botChannelReceipt'
  | 'botRoutingDecision'
  | 'botChannelIntake'
  | 'botDirectRequest'
  | 'botCognitiveReview'
  | 'botConfigSnapshot'
  | 'botConversation'
  | 'botConversationSession'
  | 'botCreation'
  | 'botDelegationBatch'
  | 'botDelegationGuardrails'
  | 'botDelegationTask'
  | 'botDelegationWorktree'
  | 'botDelegationWrite'
  | 'botDelegationTrial'
  | 'botCandidateRevision'
  | 'botIntegrationSnapshot'
  | 'botEvidence'
  | 'botTaskContext'
  | 'botExternalRequest'
  | 'botFirstRunShaping'
  | 'botHomeRestore'
  | 'botProjectPreparation'
  | 'botHomeSetup'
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
  | 'botHandoffEdit'
  | 'botHandoffAttempt'
  | 'botMemoryJournal'
  | 'botMemorySuppression'
  | 'botMemoryTidyPlan'
  | 'botProjectFact'
  | 'botProjectFactJournal'

const DIRECTORY_INDEX_PATHS: Partial<Record<BotDirectoryKind, readonly IndexedJsonPath[]>> = {
  botEvidence: ['$.specId'],
  botChannelMatter: ['$.projectId', '$.status'],
  botMatterFeedback: ['$.deliveryId'],
  botChatVisibility: ['$.bot.conversationId'],
  botChannelReceipt: ['$.bot.conversationId'],
  botDirectRequest: ['$.bot.conversationId'],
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
 * Single-writer strongly-typed repository for all Bot directory, conversation, delegation,
 * setup, watcher, and review kinds (`bot-cognition`).
 * Enforces Write-Strict Zod validation + Read-Tolerant list quarantine + Fail-Closed RMW (`findByIdForWrite`).
 */
export class BotDirectoryRepository {
  private readonly collections = new Map<BotDirectoryKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const kinds: BotDirectoryKind[] = [
      'botSkillSnapshot', 'botAssistantOptions', 'botAttentionReviewed', 'botOverviewDisposition', 'botReminderDismissal', 'botChatVisibility', 'botCanvasSnapshot', 'botMatterFeedback',
      'botCatalog', 'botChannelMatter', 'botChannelReceipt', 'botRoutingDecision', 'botChannelIntake', 'botDirectRequest', 'botCognitiveReview', 'botConfigSnapshot', 'botConversation', 'botConversationSession',
      'botCreation', 'botDelegationBatch', 'botDelegationGuardrails', 'botDelegationTask', 'botDelegationWorktree', 'botDelegationWrite', 'botDelegationTrial', 'botCandidateRevision', 'botIntegrationSnapshot', 'botEvidence', 'botTaskContext',
      'botExternalRequest', 'botFirstRunShaping', 'botHomeRestore', 'botProjectPreparation', 'botHomeSetup', 'botHomeSelection', 'botQueuedNote',
      'botSetupGuide', 'botSetupProposal', 'botSetupReceipt', 'botStructuredInput', 'botWatcher',
    ]
    const looseKinds = new Set<BotDirectoryKind>([
      'botCatalog', 'botSkillSnapshot', 'botAssistantOptions', 'botAttentionReviewed', 'botOverviewDisposition',
      'botConversationSession', 'botCreation', 'botEvidence', 'botExternalRequest',
      'botFirstRunShaping', 'botHomeSelection', 'botHomeRestore',
      'botDelegationGuardrails', 'botSetupGuide',
    ])
    for (const kind of kinds) {
      const schema = kind === 'botChannelMatter' ? matterRecordSchema
        : kind === 'botChatVisibility' ? z.object({
            id: z.string().min(1), bot: z.object({ conversationId: z.string().min(1) }),
            at: z.string(), cleared: z.boolean(),
          })
        : kind === 'botMatterFeedback' ? matterFeedback
        : looseKinds.has(kind) ? looseObjectSchema : identifiedObjectSchema
      this.collections.set(kind, createTypedCollection(store, {
        owner: 'bot-cognition',
        kind: kind as RegisteredRecordKind,
        writeSchema: kind === 'botQueuedNote'
          ? z.object({ id: z.string().min(1), status: z.enum(['queued', 'consumed', 'readyToSend', 'unconsumed_retained', 'withdrawn']) }).passthrough()
          : schema,
        readSchema: schema,
        readFailurePolicy: kind === 'botChatVisibility' || kind === 'botChannelMatter' || kind === 'botMatterFeedback' || kind === 'botChannelReceipt' || kind === 'botRoutingDecision' || kind === 'botChannelIntake' || kind === 'botDirectRequest' ? 'fail-closed' : 'quarantine-and-warn',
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

  dismissReminders(ids: string[]): void {
    const kind = 'botReminderDismissal'
    const records = ids.filter(id => !this.has(kind, id)).map(id => ({
      kind, id, payload: { id, status: id.startsWith('local:') ? 'local' : 'dismissed' },
    }))
    if (records.length) this.store.commitEffects({ records })
  }

  saveIntakes(id: string, items: ModelRow[], prior: ModelRow | null, conversation?: ModelRow, queued = prior?.queued) {
    const kind = 'botChannelIntake'
    this.store.commitEffects({
      guards: [{ kind, id, ...(prior ? { expectedVersion: Number(prior.version) } : { mustNotExist: true }) },
        ...(conversation ? [{ kind: 'botConversation', id, expectedVersion: Number(conversation.version) }] : [])],
      records: [{ kind, id, payload: { id, conversationId: id, items, queued, past: prior?.past, version: Number(prior?.version ?? 0) + 1 } },
        ...(conversation ? [{ kind: 'botConversation', id, payload: conversation }] : [])],
    })
  }

  saveMatterGroup(items: MatterRecord[]): void {
    const kind = 'botChannelMatter'
    this.store.commitEffects({
      records: items.map(m => ({ kind, id: m.id, payload: matterRecordSchema.parse(m) })),
      guards: items.map(m => ({ kind, id: m.id, expectedVersion: m.version - 1 })),
    })
  }

  saveMatter(matter: MatterRecord, expectedVersion: number | null): void {
    const kind = 'botChannelMatter'
    const { id } = matter
    this.store.commitEffects({
      records: [{ kind, id, payload: matterRecordSchema.parse(matter) }],
      guards: [{ kind, id, ...(expectedVersion === null ? { mustNotExist: true } : { expectedVersion }) }],
    })
  }

  // A lost HTTP response must never leave a repair without its feedback, or
  // insert a second repair. The completed matter is a guard, never an update.
  saveFeedback(entry: MatterFeedback, version: number, repair?: MatterRecord) {
    const records = [{ kind: 'botMatterFeedback', id: entry.id, payload: matterFeedback.parse(entry) as ModelRow }]
    if (repair) records.push({ kind: 'botChannelMatter', id: repair.id, payload: matterRecordSchema.parse(repair) })
    this.store.commitEffects({
      records, guards: [{ kind: 'botChannelMatter', id: entry.matterId, expectedVersion: version },
        ...records.map(({ kind, id }) => ({ kind, id, mustNotExist: true }))],
    })
  }

  has(kind: BotDirectoryKind, id: string): boolean {
    return this.store.hasExtension(kind, id)
  }

  delete(kind: BotDirectoryKind, id: string): boolean {
    return this.collection(kind).delete(id)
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
      'botDistillRun', 'botEpisodicLog', 'botHandoffDraft', 'botHandoffEdit', 'botHandoffAttempt', 'botMemoryJournal',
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
