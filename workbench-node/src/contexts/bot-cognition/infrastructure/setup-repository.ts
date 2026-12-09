import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  BOT_CONFIG_SNAPSHOT_KIND,
  BOT_SETUP_GUIDE_KIND,
  BOT_SETUP_PROPOSAL_KIND,
  BOT_SETUP_RECEIPT_KIND,
  type StoredBotConfigSnapshot,
  type StoredBotSetupProposal,
  type StoredBotSetupReceipt,
} from '../domain/setup-schema.js'

export function asProposal(row: ModelRow | null): StoredBotSetupProposal | null {
  if (!row || typeof row.id !== 'string' || typeof row.conversationId !== 'string') return null
  return row as unknown as StoredBotSetupProposal
}

export function asSnapshot(row: ModelRow | null): StoredBotConfigSnapshot | null {
  if (!row || typeof row.id !== 'string' || typeof row.targetId !== 'string') return null
  return row as unknown as StoredBotConfigSnapshot
}

export function asReceipt(row: ModelRow | null): StoredBotSetupReceipt | null {
  if (!row || typeof row.id !== 'string' || typeof row.proposalId !== 'string') return null
  return row as unknown as StoredBotSetupReceipt
}

/**
 * Dedicated repository for conversational setup proposals, receipts, and config rollback snapshots
 * inside `contexts/bot-cognition` (FR-06.1).
 */
export class BotSetupRepository {
  constructor(private readonly store: WorkbenchStore) {}

  findProposal(proposalId: string): StoredBotSetupProposal | null {
    assertRecordKindOwner(BOT_SETUP_PROPOSAL_KIND, 'bot-cognition')
    return asProposal(this.store.extensionById(BOT_SETUP_PROPOSAL_KIND, proposalId))
  }

  saveProposal(proposal: StoredBotSetupProposal): StoredBotSetupProposal {
    assertRecordKindOwner(BOT_SETUP_PROPOSAL_KIND, 'bot-cognition')
    this.store.saveExtension(BOT_SETUP_PROPOSAL_KIND, proposal.id, proposal as unknown as ModelRow)
    return proposal
  }

  findReceipt(receiptId: string): StoredBotSetupReceipt | null {
    assertRecordKindOwner(BOT_SETUP_RECEIPT_KIND, 'bot-cognition')
    return asReceipt(this.store.extensionById(BOT_SETUP_RECEIPT_KIND, receiptId))
  }

  findGuide(guideId: string): ModelRow | null {
    assertRecordKindOwner(BOT_SETUP_GUIDE_KIND, 'bot-cognition')
    return this.store.extensionById(BOT_SETUP_GUIDE_KIND, guideId)
  }

  listAllProposals(): StoredBotSetupProposal[] {
    return this.store.extensionRows(BOT_SETUP_PROPOSAL_KIND)
      .map(asProposal)
      .filter((p): p is StoredBotSetupProposal => Boolean(p))
  }

  listProposalsForConversation(conversationId: string): StoredBotSetupProposal[] {
    return this.listAllProposals()
      .filter(p => p.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  listReceiptsForConversation(conversationId: string): StoredBotSetupReceipt[] {
    return this.store.extensionRows(BOT_SETUP_RECEIPT_KIND)
      .map(asReceipt)
      .filter((r): r is StoredBotSetupReceipt => r !== null && r.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  findSnapshot(snapshotId: string): StoredBotConfigSnapshot | null {
    return asSnapshot(this.store.extensionById(BOT_CONFIG_SNAPSHOT_KIND, snapshotId))
  }

  deleteSnapshot(snapshotId: string, closeMergeWindowFor?: StoredBotConfigSnapshot): void {
    assertRecordKindOwner(BOT_CONFIG_SNAPSHOT_KIND, 'bot-cognition')
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
      { kind: BOT_CONFIG_SNAPSHOT_KIND, id: snapshotId, payload: null },
    ]
    if (closeMergeWindowFor) {
      records.push({
        kind: BOT_CONFIG_SNAPSHOT_KIND,
        id: closeMergeWindowFor.id,
        payload: { ...closeMergeWindowFor, mergeClosed: true },
      })
    }
    this.store.commitEffects({ records })
  }

  listSnapshotsForTarget(targetKind: 'assistant' | 'channel', targetId: string): StoredBotConfigSnapshot[] {
    return this.store.extensionRows(BOT_CONFIG_SNAPSHOT_KIND)
      .map(asSnapshot)
      .filter((s): s is StoredBotConfigSnapshot => s !== null && s.targetKind === targetKind && s.targetId === targetId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
}
