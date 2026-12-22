import { retiredDelivery } from '../../../../protocol/retired-delivery.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { type ModelRow, type WorkbenchStore } from '../../../../store.js'
import {
  asBinding,
  asDraft,
  asItem, createDraftInputSchema, defaultReadOnlyAnalyzer, ignoreInputSchema,
  MR_TRIAGE_BINDING_KIND,
  MR_TRIAGE_DRAFT_KIND,
  MR_TRIAGE_ITEM_KIND,
  redactItemForAccessState,
  unbindInputSchema,
  type MrTriageServiceOptions,
  type StoredTriageBinding,
  type StoredTriageDraft,
  type StoredTriageItem,
  type TriageAnalyzer,
  type TriageDeliveryPort,
  type TriageFetcher,
  type TriageL1DraftSink,
  type TriageRepositoryPort
} from '../../domain/triage-guardrails.js'
import { TeamForgeRepository } from '../../infrastructure/team-forge-repository.js'
import { fetchBoundMrSnapshot } from '../../infrastructure/triage-forge-fetcher.js'
import type { TriageRefreshResult } from './triage-refresh.js'

/**
 * L0 read-only MR/CI triage service (FR-06 / AC-10 / AC-11).
 * Strictly limited to explicitly bound MRs; never mutates worktrees, never issues Mandates automatically,
 * and never replies to GitHub/GitLab.
 */
export class MrTriageService {
  private readonly fetcher: TriageFetcher
  private readonly analyzer: TriageAnalyzer
  private readonly repo: TriageRepositoryPort
  private readonly pollTimers = new Map<string, NodeJS.Timeout>()
  private readonly inFlightRefreshes = new Set<string>()
  private readonly enableBackgroundPolling: boolean
  private l1DraftSink?: TriageL1DraftSink
  private closed = false

  constructor(
    private readonly workbench: Workbench,
    private readonly delivery: TriageDeliveryPort,
    private readonly onChanged?: () => void,
    options: MrTriageServiceOptions = {},
  ) {
    this.fetcher = options.fetcher ?? fetchBoundMrSnapshot
    this.analyzer = options.analyzer ?? defaultReadOnlyAnalyzer
    this.repo = options.repo ?? new TeamForgeRepository(workbench.store)
    this.enableBackgroundPolling = options.enableBackgroundPolling ?? true
    this.l1DraftSink = options.l1DraftSink
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  /** Read binding, triage items, and generated drafts for a delivery task. Redacts remote excerpts when unbound/revoked. */
  getForDelivery(deliveryId: string): {
    binding: StoredTriageBinding | null
    items: StoredTriageItem[]
    drafts: StoredTriageDraft[]
  } {
    const did = opaqueId.parse(deliveryId)
    // Verify delivery exists.
    this.delivery.getTaskRecord(did)
    const binding = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, did))
    const rawItems = this.repo
      .list(MR_TRIAGE_ITEM_KIND)
      .map(asItem)
      .filter((item): item is StoredTriageItem => item !== null && item.deliveryId === did)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))

    const redactReason =
      !binding || binding.status === 'unbound'
        ? 'MR 已解绑，受限远端评论与日志正文已收起，仅保留本地审计索引。'
        : binding.status === 'auth_revoked'
          ? '代码托管鉴权已撤销或账号已切换，已停止轮询并收起受限远端正文。'
          : null

    const items = redactReason ? rawItems.map(item => redactItemForAccessState(item, redactReason)) : rawItems
    const rawDrafts = this.repo
      .list(MR_TRIAGE_DRAFT_KIND)
      .map(asDraft)
      .filter((d): d is StoredTriageDraft => d !== null && d.deliveryId === did)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    const drafts = redactReason
      ? rawDrafts.map(draft => ({
          ...draft,
          untrustedExternalSection: draft.untrustedExternalSection.map(entry => ({
            ...entry,
            untrustedExcerpt: `[受限远端正文已收起：${redactReason}]`,
          })),
        }))
      : rawDrafts
    return { binding, items, drafts }
  }

  /** Explicitly bind a delivery task to a single GitHub/GitLab MR (FR-06.1). */
  async bind(deliveryId: string, body: unknown, signal?: AbortSignal): Promise<StoredTriageBinding> {
    this.delivery.getTaskRecord(opaqueId.parse(deliveryId))
    return retiredDelivery()
  }

  /** Unbind a delivery task's MR, immediately stopping polling and redacting remote excerpts (FR-06.2 / AC-11). */
  unbind(deliveryId: string, body: unknown): StoredTriageBinding {
    const did = opaqueId.parse(deliveryId)
    const input = unbindInputSchema.parse(body)
    const existing = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, did))
    if (!existing) throw new WorkbenchError('NOT_FOUND', '当前交付任务尚未绑定 MR。', 404)
    if (existing.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', 'MR 绑定状态已被更新，请刷新后重试。', 409)
    }

    this.clearBindingPoll(did)
    const now = new Date().toISOString()
    const updated: StoredTriageBinding = {
      ...existing,
      status: 'unbound',
      unboundAt: now,
      version: existing.version + 1,
      updatedAt: now,
    }
    const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
      { kind: MR_TRIAGE_BINDING_KIND, id: updated.id, payload: updated },
    ]
    for (const item of this.rawItemsForDelivery(did)) {
      if (item.lifecycle === 'active') {
        recordsToSave.push({
          kind: MR_TRIAGE_ITEM_KIND,
          id: item.id,
          payload: {
            ...item,
            lifecycle: 'stale',
            staleReason: 'MR 已解绑。',
            version: item.version + 1,
            updatedAt: now,
          },
        })
      }
    }
    this.store.commitEffects({ records: recordsToSave })
    this.l1DraftSink?.invalidate({
      deliveryId: did,
      sourceKind: 'mr_triage',
      sourceId: existing.mrKey,
      reason: 'mr_unbound',
      hideAccess: true,
    })
    this.onChanged?.()
    return updated
  }

  /**
   * Manually refresh (or poll) a single explicitly bound MR:
   * - Never touches unbound MRs
   * - Preserves last results on transient network/rate-limit failure
   * - Immediately revokes & stops polling on auth loss / account switch
   * - Deduplicates identical events, supersedes edited comments, and marks stale on headSha/MR status/Spec change
   */
  async refresh(
    deliveryId: string,
    signal?: AbortSignal,
    options?: { useLlm?: boolean },
  ): Promise<TriageRefreshResult> {
    this.delivery.getTaskRecord(opaqueId.parse(deliveryId))
    return retiredDelivery()
  }

  /**
   * Generate an isolated, review-before-sign Mandate draft from a SINGLE (or explicitly selected) `in_spec`
   * active triage item (FR-06.4 / AC-10 / AC-11).
   * Strictly rejects `out_of_spec`, `insufficient_info`, `stale`, `superseded`, or `ignored` items,
   * and NEVER leaks other `out_of_spec` / `insufficient_info` items from the same MR into the draft.
   */
  createDraftFromItem(itemId: string, body?: unknown): StoredTriageDraft {
    const primaryId = opaqueId.parse(itemId)
    const parsed = createDraftInputSchema.parse(body)
    const targetIds = parsed?.itemIds ? [...new Set([primaryId, ...parsed.itemIds])] : [primaryId]

    const primary = asItem(this.repo.find(MR_TRIAGE_ITEM_KIND, primaryId))
    if (!primary) throw new WorkbenchError('NOT_FOUND', '找不到指定的分诊项。', 404)

    this.delivery.getTaskRecord(primary.deliveryId)
    return retiredDelivery()
  }

  /** Mark a triage item as ignored with an explicit operator reason (FR-06.4). */
  ignoreItem(itemId: string, body: unknown): StoredTriageItem {
    const id = opaqueId.parse(itemId)
    const input = ignoreInputSchema.parse(body)
    const item = asItem(this.repo.find(MR_TRIAGE_ITEM_KIND, id))
    if (!item) throw new WorkbenchError('NOT_FOUND', '找不到指定的分诊项。', 404)
    if (item.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '分诊项已被更新，请刷新后重试。', 409)
    }
    if (item.lifecycle !== 'active') {
      throw new WorkbenchError('CONFLICT', '仅活跃分诊项可标记为已忽略。', 409)
    }
    const updated: StoredTriageItem = {
      ...item,
      lifecycle: 'ignored',
      ignoredReason: input.reason,
      version: item.version + 1,
      updatedAt: new Date().toISOString(),
    }
    this.repo.save(MR_TRIAGE_ITEM_KIND, updated.id, updated)
    this.onChanged?.()
    return updated
  }

  /**
   * Cross-time freshness verification invoked by `BotMandateService.issue` before signing a Mandate
   * derived from an L0 triage draft (FR-06.5 / AC-11).
   */
  verifyTriageSourceFresh(
    deliveryId: string,
    source: { triageItemId: string, sourceItemIds?: string[], mrId: string, headSha: string, contentDigest: string },
    currentSpecDigest: string,
  ): void {
    const binding = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, deliveryId))
    if (!binding || binding.status !== 'active') {
      throw new WorkbenchError('CONFLICT', '绑定 MR 已解绑或鉴权失效，旧分诊草稿已失效，禁止签发。', 409)
    }
    if (binding.lastMrStatus !== 'open') {
      throw new WorkbenchError('CONFLICT', `绑定 MR 已变为 ${binding.lastMrStatus}，旧分诊草稿已过期，禁止签发。`, 409)
    }
    const primaryId = opaqueId.parse(source.triageItemId)
    const itemIds = source.sourceItemIds?.length
      ? [...new Set([primaryId, ...source.sourceItemIds.map(id => opaqueId.parse(id))])]
      : [primaryId]
    for (const id of itemIds) {
      const item = asItem(this.repo.find(MR_TRIAGE_ITEM_KIND, id))
      if (!item || item.deliveryId !== deliveryId) {
        throw new WorkbenchError('CONFLICT', '引用的分诊项不存在或不属于当前交付任务，已阻断盲签。', 409)
      }
      if (item.verdict !== 'in_spec') {
        throw new WorkbenchError('FORBIDDEN', '仅「原 Spec 范围内」分诊项允许作为 Mandate 签发来源。', 403)
      }
      if (item.lifecycle !== 'active') {
        throw new WorkbenchError('CONFLICT', `来源分诊项已失效（${item.lifecycle}${item.staleReason ? `：${item.staleReason}` : ''}），禁止沿用旧草稿签发。`, 409)
      }
      if (item.mrKey !== source.mrId || binding.mrKey !== source.mrId) {
        throw new WorkbenchError('CONFLICT', '来源 MR 绑定已变化，禁止沿用旧草稿签发。', 409)
      }
      if (item.headSha !== source.headSha || (binding.lastHeadSha && binding.lastHeadSha !== source.headSha)) {
        throw new WorkbenchError('CONFLICT', '绑定 MR 头提交已推进，旧分诊草稿已过期，请先刷新分诊重新核对。', 409)
      }
      if (id === primaryId && item.contentDigest !== source.contentDigest) {
        throw new WorkbenchError('CONFLICT', '外部评论或日志内容已更新，旧分诊草稿已过期。', 409)
      }
      if (item.specDigest !== currentSpecDigest) {
        throw new WorkbenchError('CONFLICT', '原 Spec 采用版本已变化，旧分诊草稿已过期。', 409)
      }
    }
  }

  /** Start background low-frequency polling for all active open bindings on server boot (FR-06.2). */
  private clearBindingPoll(deliveryId: string): void {
    const existing = this.pollTimers.get(deliveryId)
    if (existing) {
      clearInterval(existing)
      this.pollTimers.delete(deliveryId)
    }
  }

  private rawItemsForDelivery(deliveryId: string): StoredTriageItem[] {
    return this.repo
      .list(MR_TRIAGE_ITEM_KIND)
      .map(asItem)
      .filter((i): i is StoredTriageItem => i !== null && i.deliveryId === deliveryId)
  }

  /** Post a human-approved review comment to the explicitly bound MR (FR-16 / AC-20). */
  async postApprovedReviewComment(deliveryId: string, commentBody: string, signal?: AbortSignal): Promise<{ noteRef: string }> {
    this.delivery.getTaskRecord(opaqueId.parse(deliveryId))
    return retiredDelivery()
  }

  /** Stop all active polling timers on server shutdown (FR-06.2). */
  close(): void {
    this.closed = true
    for (const timer of this.pollTimers.values()) clearInterval(timer)
    this.pollTimers.clear()
  }
}
