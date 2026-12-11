import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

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

export interface CreateMrReviewDraftInput {
  watcherId?: string | null
  deliveryId: string
  projectId?: string | null
  specId?: string | null
  mrKey: string
  mrSlug: string
  mrNumber: number
  mrUrl: string
  headSha: string
  assistantId?: string | null
  reportMarkdown: string
}

export interface MrReviewRemoteState {
  mrStatus: 'open' | 'merged' | 'closed'
  headSha: string | null
  authValid: boolean
  authError?: string
}

export interface ApprovePostActor {
  delegatedBy?: string | null
  readOnly?: boolean
}

function asDraft(row: ModelRow | null): StoredMrReviewDraft | null {
  if (!row || typeof row.id !== 'string' || typeof row.mrKey !== 'string') return null
  return row as unknown as StoredMrReviewDraft
}

/**
 * Persistent MR Review Draft ledger for `mr_watcher` (FR-16 / AC-20).
 *
 * Guarantees:
 * - Never auto-posts review findings to remote GitHub/GitLab MRs; only persists `pending_approval` drafts.
 * - Deduplicates full review triggers by `(mrKey, headSha)` so repeated polling or non-code discussion replies
 *   on the same head commit do not re-trigger redundant full reviews.
 * - Marks superseded `pending_approval` drafts `stale` (retained read-only) when `headSha` advances or MR closes/merges.
 * - Re-verifies remote MR open status, `headSha` equality, and write auth immediately before human-approved posting,
 *   refusing blind posting on any drift or closure while keeping historical drafts read-only intact.
 */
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

  /** Returns true if this `(mrKey, headSha)` has already produced a review draft (prevents duplicate reviews on same SHA). */
  hasReviewedHeadSha(mrKey: string, headSha: string): boolean {
    if (!headSha || headSha === 'unknown') return false
    return this.allDrafts().some(
      d => d.mrKey === mrKey && d.headSha === headSha && d.status !== 'stale',
    )
  }

  /** Marks older `pending_approval` drafts for `mrKey` on different commits as `stale` while preserving them read-only. */
  markSupersededDraftsStale(mrKey: string, currentHeadSha: string, reason?: string): StoredMrReviewDraft[] {
    const now = new Date().toISOString()
    const staled: StoredMrReviewDraft[] = []
    for (const draft of this.allDrafts()) {
      if (draft.mrKey !== mrKey || draft.status !== 'pending_approval' || draft.headSha === currentHeadSha) continue
      const next: StoredMrReviewDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'stale',
        staleReason: reason ?? `绑定 MR 已推送新头提交（${currentHeadSha.slice(0, 10)}），旧提交审查草稿自动标为历史过期（只读保留）。`,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, next.id, next as unknown as ModelRow)
      staled.push(next)
    }
    if (staled.length > 0) this.onChanged?.()
    return staled
  }

  /** Marks pending drafts for a closed/merged MR as `stale` while preserving historical records intact. */
  markMrClosedStale(mrKey: string, mrStatus: 'merged' | 'closed'): StoredMrReviewDraft[] {
    const now = new Date().toISOString()
    const label = mrStatus === 'merged' ? '合并' : '关闭'
    const staled: StoredMrReviewDraft[] = []
    for (const draft of this.allDrafts()) {
      if (draft.mrKey !== mrKey || draft.status !== 'pending_approval') continue
      const next: StoredMrReviewDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'stale',
        staleReason: `绑定 MR 已${label}，待审审查草稿已归入历史只读。`,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, next.id, next as unknown as ModelRow)
      staled.push(next)
    }
    if (staled.length > 0) this.onChanged?.()
    return staled
  }

  /** Persists a new `pending_approval` draft keyed by `(mrKey, headSha)` (idempotent; never auto-posts). */
  createPendingDraft(input: CreateMrReviewDraftInput): { draft: StoredMrReviewDraft; deduplicated: boolean } {
    const headSha = input.headSha.trim()
    if (!headSha || headSha === 'unknown') {
      throw new WorkbenchError('INVALID_INPUT', '生成 MR 审查草稿必须提供有效的 headSha。', 400)
    }
    const existing = this.allDrafts().find(
      d => d.mrKey === input.mrKey && d.headSha === headSha && d.status !== 'stale',
    )
    if (existing) {
      return { draft: existing, deduplicated: true }
    }
    const now = new Date().toISOString()
    const draft: StoredMrReviewDraft = {
      id: newId(),
      revision: 1,
      watcherId: input.watcherId ?? null,
      deliveryId: input.deliveryId,
      projectId: input.projectId ?? null,
      specId: input.specId ?? null,
      mrKey: input.mrKey,
      mrSlug: input.mrSlug,
      mrNumber: input.mrNumber,
      mrUrl: input.mrUrl,
      headSha,
      assistantId: input.assistantId ?? null,
      status: 'pending_approval',
      staleReason: null,
      reportMarkdown: input.reportMarkdown.trim(),
      createdAt: now,
      updatedAt: now,
      postedAt: null,
      postedNoteRef: null,
    }
    this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, draft.id, draft as unknown as ModelRow)
    this.onChanged?.()
    return { draft, deduplicated: false }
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

  /**
   * Human-approved external posting (FR-16 / AC-20).
   * Re-verifies remote MR open status, `headSha` match, and write auth immediately before posting.
   * Refuses blind posting on drift/closure and transitions stale drafts to read-only `stale`.
   */
  async approveAndPost(
    id: string,
    options: {
      editedMarkdown?: string
      actor?: ApprovePostActor
      verifyRemoteState: (draft: StoredMrReviewDraft) => Promise<MrReviewRemoteState>
      postComment: (draft: StoredMrReviewDraft, body: string) => Promise<{ noteRef: string }>
    },
  ): Promise<StoredMrReviewDraft> {
    if (options.actor?.delegatedBy || options.actor?.readOnly) {
      throw new WorkbenchError('FORBIDDEN', '只读模式或受托账号禁止审批外发 MR 审查评论。', 403)
    }
    const draft = this.get(id)
    if (draft.status === 'approved_posted') {
      throw new WorkbenchError('CONFLICT', '该 MR 审查草稿已审批外发，禁止重复发布。', 409)
    }
    if (draft.status !== 'pending_approval') {
      throw new WorkbenchError(
        'CONFLICT',
        `审查草稿当前处于 ${draft.status} 状态（${draft.staleReason ?? '不可发布'}），拒绝盲发至远端 MR。`,
        409,
        { reason: 'MR_REVIEW_DRAFT_NOT_PENDING', status: draft.status },
      )
    }

    const remote = await options.verifyRemoteState(draft)
    const now = new Date().toISOString()
    if (!remote.authValid) {
      throw new WorkbenchError(
        'FORBIDDEN',
        remote.authError || '远端 MR 写入权限或登录身份已失效，已中止外发。',
        403,
        { reason: 'MR_REMOTE_AUTH_REVOKED' },
      )
    }
    if (remote.mrStatus !== 'open') {
      const label = remote.mrStatus === 'merged' ? '合并' : '关闭'
      const staled: StoredMrReviewDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'stale',
        staleReason: `外发前复核发现 MR 已${label}，已拒绝盲发评论并保留历史草稿。`,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, staled.id, staled as unknown as ModelRow)
      this.onChanged?.()
      throw new WorkbenchError(
        'CONFLICT',
        staled.staleReason!,
        409,
        { reason: 'MR_CLOSED_OR_MERGED', mrStatus: remote.mrStatus },
      )
    }
    if (!remote.headSha || remote.headSha !== draft.headSha) {
      const staled: StoredMrReviewDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'stale',
        staleReason: `外发前复核发现 MR 头提交已从 ${draft.headSha.slice(0, 10)} 变为 ${(remote.headSha ?? 'unknown').slice(0, 10)}，旧草稿已标为过期（stale），拒绝向新提交盲发旧审查意见。`,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, staled.id, staled as unknown as ModelRow)
      this.onChanged?.()
      throw new WorkbenchError(
        'CONFLICT',
        staled.staleReason!,
        409,
        { reason: 'MR_HEAD_SHA_DRIFTED', expectedHeadSha: draft.headSha, actualHeadSha: remote.headSha ?? 'unknown' },
      )
    }

    const bodyToPost = (options.editedMarkdown?.trim() || draft.reportMarkdown).trim()
    if (!bodyToPost) {
      throw new WorkbenchError('INVALID_INPUT', '外发审查评论正文不能为空。', 400)
    }
    const { noteRef } = await options.postComment(draft, bodyToPost)
    const postedAt = new Date().toISOString()
    const posted: StoredMrReviewDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'approved_posted',
      reportMarkdown: bodyToPost,
      postedAt,
      postedNoteRef: noteRef,
      updatedAt: postedAt,
    }
    this.store.saveExtension(BOT_MR_REVIEW_DRAFT_KIND, posted.id, posted as unknown as ModelRow)
    this.onChanged?.()
    return posted
  }
}
