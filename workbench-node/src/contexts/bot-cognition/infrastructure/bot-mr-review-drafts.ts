import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { type ModelRow, type WorkbenchStore } from '../../../store.js'

export const BOT_MR_REVIEW_DRAFT_KIND = 'botMrReviewDraft'

export type MrReviewDraftStatus = 'pending_approval' | 'approved_posted' | 'stale' | 'discarded'

export interface StoredMrReviewDraft {
  id: string
  revision: number
  watcherId: string | null
  deliveryId: string
  projectId: string | null
  specId: string | null
  mrKey: string
  mrSlug: string
  mrNumber: number
  mrUrl: string
  headSha: string
  assistantId: string | null
  status: MrReviewDraftStatus
  staleReason: string | null
  reportMarkdown: string
  createdAt: string
  updatedAt: string
  postedAt: string | null
  postedNoteRef: string | null
}

export interface ApprovePostActor {
  delegatedBy?: string | null
  readOnly?: boolean
}

function asDraft(row: ModelRow | null): StoredMrReviewDraft | null {
  if (!row || typeof row.id !== 'string' || typeof row.mrKey !== 'string') return null
  return row as unknown as StoredMrReviewDraft
}

/** Historical review drafts remain readable and may be discarded by the original operator. */
export class BotMrReviewDraftService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
  ) {}

  private allDrafts(): StoredMrReviewDraft[] {
    return this.store.extensionRows(BOT_MR_REVIEW_DRAFT_KIND)
      .map(asDraft)
      .filter((d): d is StoredMrReviewDraft => d !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  list(filter?: {
    deliveryId?: string
    mrKey?: string
    projectId?: string
    includeStale?: boolean
    includeTerminal?: boolean
    allowedProjectIds?: ReadonlySet<string> | null
  }): StoredMrReviewDraft[] {
    return this.allDrafts().filter(d => {
      if (filter?.allowedProjectIds && d.projectId && !filter.allowedProjectIds.has(d.projectId)) return false
      if (filter?.deliveryId && d.deliveryId !== filter.deliveryId) return false
      if (filter?.mrKey && d.mrKey !== filter.mrKey) return false
      if (filter?.projectId && d.projectId !== filter.projectId) return false
      if (!filter?.includeStale && d.status === 'stale') return false
      if (!filter?.includeTerminal && (d.status === 'approved_posted' || d.status === 'discarded')) return false
      return true
    })
  }

  get(id: string): StoredMrReviewDraft {
    const draft = asDraft(this.store.extensionById(BOT_MR_REVIEW_DRAFT_KIND, opaqueId.parse(id)))
    if (!draft) {
      throw new WorkbenchError('NOT_FOUND', '未找到指定的 MR 审查草稿。', 404)
    }
    return draft
  }

  discard(id: string, actor?: ApprovePostActor, reason?: string): StoredMrReviewDraft {
    if (actor?.delegatedBy || actor?.readOnly) {
      throw new WorkbenchError('FORBIDDEN', '只读或受托账号禁止丢弃 MR 审查草稿。', 403)
    }
    const draft = this.get(id)
    if (draft.status !== 'pending_approval') {
      throw new WorkbenchError('CONFLICT', `仅 pending_approval 状态的草稿允许丢弃（当前：${draft.status}）。`, 409)
    }
    const now = new Date().toISOString()
    const next: StoredMrReviewDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'discarded',
      staleReason: reason?.trim() || '用户已手动放弃该 MR 审查草稿。',
      updatedAt: now,
    }
    this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, next.id, next as unknown as ModelRow)
    this.onChanged?.()
    return next
  }
}
