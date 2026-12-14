import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import {
  BOT_CANVAS_SNAPSHOT_KIND,
  extractCanvasBlocks,
  MAX_CANVASES_PER_ROUND,
  validateCanvasBlock,
  wantsNoCanvas,
  type StoredCanvasSnapshot,
} from '../domain/canvas-snapshots.js'

export interface RecordRoundCanvasesInput {
  conversationId: string
  roundId: string
  roundIndex: number
  rawPrompt: string
  replyText: string
  assistantId: string
  assistantName: string
  createdAt?: string
}

function asSnapshot(row: ModelRow): StoredCanvasSnapshot {
  return {
    id: String(row.id ?? ''),
    conversationId: String(row.conversationId ?? ''),
    roundId: String(row.roundId ?? ''),
    roundIndex: typeof row.roundIndex === 'number' ? row.roundIndex : 0,
    indexInRound: typeof row.indexInRound === 'number' ? row.indexInRound : 0,
    logicalId: String(row.logicalId ?? ''),
    explicitLogicalId: row.explicitLogicalId === true,
    title: String(row.title ?? '未命名画布'),
    summary: String(row.summary ?? ''),
    version: typeof row.version === 'number' ? row.version : null,
    status: row.status === 'ready' || row.status === 'incomplete' || row.status === 'invalid' ? row.status : 'invalid',
    reason: typeof row.reason === 'string' ? row.reason : null,
    assistantId: String(row.assistantId ?? ''),
    assistantName: String(row.assistantName ?? '助手'),
    createdAt: String(row.createdAt ?? ''),
    report: typeof row.report === 'string' ? row.report : null,
    html: typeof row.html === 'string' ? row.html : null,
    previewSnippet: typeof row.previewSnippet === 'string' ? row.previewSnippet : null,
    byteSize: typeof row.byteSize === 'number' ? row.byteSize : 0,
    blockedExternalCount: typeof row.blockedExternalCount === 'number' ? row.blockedExternalCount : 0,
    blockedExternalReasons: Array.isArray(row.blockedExternalReasons)
      ? row.blockedExternalReasons.filter((item): item is string => typeof item === 'string')
      : [],
    inheritedFromBranch: row.inheritedFromBranch === true,
    sourceConversationId: typeof row.sourceConversationId === 'string' ? row.sourceConversationId : null,
  }
}

function compareSnapshots(a: StoredCanvasSnapshot, b: StoredCanvasSnapshot): number {
  return a.createdAt.localeCompare(b.createdAt)
    || (a.roundIndex - b.roundIndex)
    || (a.indexInRound - b.indexInRound)
    || a.id.localeCompare(b.id)
}

/**
 * Single-writer infrastructure repository for immutable per-round Bot canvas snapshots (`botCanvasSnapshot`).
 * Owned exclusively by bounded context `bot-cognition` (R7 `SINGLE_WRITER_STORE`).
 */
export class BotCanvasSnapshotRepository {
  constructor(private readonly store: WorkbenchStore) {
    assertRecordKindOwner(BOT_CANVAS_SNAPSHOT_KIND, 'bot-cognition')
  }

  listForConversation(conversationId: string): StoredCanvasSnapshot[] {
    return this.store.extensionRows(BOT_CANVAS_SNAPSHOT_KIND)
      .filter(row => String(row.conversationId ?? '') === conversationId)
      .map(asSnapshot)
      .sort(compareSnapshots)
  }

  listForRound(roundId: string): StoredCanvasSnapshot[] {
    return this.store.extensionRows(BOT_CANVAS_SNAPSHOT_KIND)
      .filter(row => String(row.roundId ?? '') === roundId)
      .map(asSnapshot)
      .filter(snap => !snap.inheritedFromBranch)
      .sort(compareSnapshots)
  }

  /**
   * Deterministically parse, validate, version, and persist canvas snapshots for a settled Bot round.
   * - Idempotent for `(conversationId, roundId)`.
   * - Respects `wantsNoCanvas(rawPrompt)` (suppressed blocks never enter storage or version chains — AC-03).
   * - Assigns sequential versions ONLY to valid `ready` snapshots up to `MAX_CANVASES_PER_ROUND` (FR-03.4 / FR-06.1).
   */
  recordRoundCanvases(input: RecordRoundCanvasesInput): StoredCanvasSnapshot[] {
    const existing = this.listForConversation(input.conversationId)
    const alreadyForRound = existing.filter(snap => snap.roundId === input.roundId && !snap.inheritedFromBranch)
    if (alreadyForRound.length > 0) return alreadyForRound

    if (wantsNoCanvas(input.rawPrompt)) return []

    const parsedBlocks = extractCanvasBlocks(input.replyText)
    if (parsedBlocks.length === 0) return []

    const maxVersionByLogical = new Map<string, number>()
    for (const snap of existing) {
      if (snap.status === 'ready' && typeof snap.version === 'number') {
        const cur = maxVersionByLogical.get(snap.logicalId) ?? 0
        if (snap.version > cur) maxVersionByLogical.set(snap.logicalId, snap.version)
      }
    }

    const createdAt = input.createdAt ?? new Date().toISOString()
    const persisted: StoredCanvasSnapshot[] = []
    let readyCountInRound = 0

    for (const block of parsedBlocks) {
      const validated = validateCanvasBlock(block, { roundId: input.roundId })
      let status = validated.status
      let reason = validated.reason
      let html = validated.html
      let previewSnippet = validated.previewSnippet
      let version: number | null = null

      if (status === 'ready') {
        if (readyCountInRound >= MAX_CANVASES_PER_ROUND) {
          status = 'invalid'
          reason = `超出单轮有效画布数量上限（每轮最多 ${MAX_CANVASES_PER_ROUND} 个），本项已拒绝进入沙箱执行。`
          html = null
          previewSnippet = block.rawHtml.trim().slice(0, 1200) || null
        } else {
          readyCountInRound += 1
          const nextVersion = (maxVersionByLogical.get(validated.logicalId) ?? 0) + 1
          maxVersionByLogical.set(validated.logicalId, nextVersion)
          version = nextVersion
        }
      }

      persisted.push({
        id: newId(),
        conversationId: input.conversationId,
        roundId: input.roundId,
        roundIndex: input.roundIndex,
        indexInRound: validated.indexInRound,
        logicalId: validated.logicalId,
        explicitLogicalId: validated.explicitLogicalId,
        title: validated.title,
        summary: validated.summary,
        version,
        status,
        reason,
        assistantId: input.assistantId,
        assistantName: input.assistantName,
        createdAt,
        html,
        report: status === 'ready' ? validated.report ?? null : null,
        previewSnippet,
        byteSize: validated.byteSize,
        blockedExternalCount: status === 'ready' ? validated.blockedExternalCount : 0,
        blockedExternalReasons: status === 'ready' ? validated.blockedExternalReasons : [],
        inheritedFromBranch: false,
        sourceConversationId: null,
      })
    }

    if (persisted.length > 0) {
      this.store.commitEffects({
        records: persisted.map(snap => ({
          kind: BOT_CANVAS_SNAPSHOT_KIND,
          id: snap.id,
          payload: snap as unknown as ModelRow,
        })),
      })
    }

    return persisted
  }

  /**
   * Clone independent read-only copies of `ready` snapshots up to the branch point into a solo branched conversation (FR-06.4 / AC-12).
   * Deleting or archiving the source conversation later NEVER affects these cloned records.
   */
  cloneForBranch(
    sourceConversationId: string,
    targetConversationId: string,
    includedRoundIds: ReadonlySet<string>,
  ): StoredCanvasSnapshot[] {
    const sourceSnapshots = this.listForConversation(sourceConversationId)
    const eligible = sourceSnapshots.filter(
      snap => snap.status === 'ready' && (snap.inheritedFromBranch || includedRoundIds.has(snap.roundId)),
    )
    if (eligible.length === 0) return []

    const clones: StoredCanvasSnapshot[] = eligible.map(snap => ({
      ...snap,
      id: newId(),
      conversationId: targetConversationId,
      inheritedFromBranch: true,
      sourceConversationId: snap.sourceConversationId ?? sourceConversationId,
    }))

    this.store.commitEffects({
      records: clones.map(snap => ({
        kind: BOT_CANVAS_SNAPSHOT_KIND,
        id: snap.id,
        payload: snap as unknown as ModelRow,
      })),
    })

    return clones
  }

  /** Build tombstone deletion records ONLY for snapshots owned by `conversationIds` (never touching branched clones). */
  deletionRecordsForConversations(conversationIds: ReadonlySet<string>): Array<{ kind: string, id: string, payload: null }> {
    const records: Array<{ kind: string, id: string, payload: null }> = []
    if (conversationIds.size === 0) return records
    for (const row of this.store.extensionRows(BOT_CANVAS_SNAPSHOT_KIND)) {
      if (conversationIds.has(String(row.conversationId ?? '')) && typeof row.id === 'string' && row.id) {
        records.push({ kind: BOT_CANVAS_SNAPSHOT_KIND, id: row.id, payload: null })
      }
    }
    return records
  }
}
