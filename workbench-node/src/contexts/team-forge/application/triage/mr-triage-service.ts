import type { Workbench } from '../../../spec-governance/index.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import {
  asBinding,
  asDraft,
  asItem,
  bindInputSchema,
  createDraftInputSchema,
  DEFAULT_POLL_INTERVAL_MS,
  defaultReadOnlyAnalyzer,
  extractSpecClauseHighlights,
  ignoreInputSchema,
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
  type TriageRepositoryPort,
} from '../../domain/triage-guardrails.js'
import type { Repository } from '../../infrastructure/forge.js'
import { TeamForgeRepository } from '../../infrastructure/team-forge-repository.js'
import { fetchBoundMrSnapshot, postBoundMrReviewComment } from '../../infrastructure/triage-forge-fetcher.js'
import { currentSpecAdoptedInfo, refreshBoundMr, type TriageRefreshResult } from './triage-refresh.js'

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
    const did = opaqueId.parse(deliveryId)
    const input = bindInputSchema.parse(body)
    const { task } = this.delivery.getTaskRecord(did)
    const abortSignal = signal ?? new AbortController().signal

    let repo: Repository | undefined
    if (input.platform && input.origin && input.slug) {
      const normalizedOrigin = input.origin.replace(/\/+$/, '')
      const normalizedSlug = input.platform === 'github' ? input.slug.toLowerCase() : input.slug
      const url = `${normalizedOrigin}/${normalizedSlug}`
      repo = { id: input.repositoryId, platform: input.platform, origin: normalizedOrigin, slug: normalizedSlug, url }
    } else {
      const sources = await this.repo.mergeRequestSources(abortSignal)
      repo = sources.repositories.find(r => r.id === input.repositoryId)
    }
    if (!repo) {
      throw new WorkbenchError('INVALID_INPUT', '找不到指定的已登记 MR 仓库来源，请先在合并请求来源中核对。')
    }

    const existing = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, did))
    const mrUrl = repo.platform === 'github'
      ? `${repo.url}/pull/${input.mrNumber}`
      : `${repo.url}/-/merge_requests/${input.mrNumber}`
    const mrKey = `${repo.platform}:${repo.origin}/${repo.slug}#${input.mrNumber}`
    const now = new Date().toISOString()

    // If re-binding to a different MR, mark previous MR's active triage items as stale.
    const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    if (existing && existing.mrKey !== mrKey) {
      for (const item of this.rawItemsForDelivery(did)) {
        if (item.lifecycle === 'active') {
          recordsToSave.push({
            kind: MR_TRIAGE_ITEM_KIND,
            id: item.id,
            payload: {
              ...item,
              lifecycle: 'stale',
              staleReason: '交付任务已重新绑定至其他 MR。',
              version: item.version + 1,
              updatedAt: now,
            },
          })
        }
      }
    }

    const binding: StoredTriageBinding = {
      id: did,
      deliveryId: did,
      specId: task.source.specId,
      version: (existing?.version ?? 0) + 1,
      status: 'active',
      repositoryId: repo.id,
      platform: repo.platform,
      origin: repo.origin,
      slug: repo.slug,
      mrNumber: input.mrNumber,
      mrUrl,
      mrKey,
      pollIntervalMs: input.pollIntervalMs ?? existing?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      lastIdentity: existing && existing.mrKey === mrKey ? existing.lastIdentity : null,
      lastHeadSha: existing && existing.mrKey === mrKey ? existing.lastHeadSha : null,
      lastMrStatus: existing && existing.mrKey === mrKey ? existing.lastMrStatus : 'open',
      lastSuccessAt: existing && existing.mrKey === mrKey ? existing.lastSuccessAt : null,
      lastPollError: null,
      boundAt: now,
      unboundAt: null,
      updatedAt: now,
    }
    recordsToSave.push({ kind: MR_TRIAGE_BINDING_KIND, id: binding.id, payload: binding })
    this.store.commitEffects({ records: recordsToSave })
    this.scheduleBindingPoll(binding)
    this.onChanged?.()
    return binding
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
    const did = opaqueId.parse(deliveryId)
    const binding = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, did))
    if (!binding) {
      throw new WorkbenchError('NOT_FOUND', '该交付任务未绑定 MR，L0 分诊不扫描未绑定 MR。', 404)
    }
    if (binding.status === 'unbound') {
      throw new WorkbenchError('CONFLICT', '该交付任务已解绑 MR，请重新绑定后再刷新。', 409)
    }
    if (this.inFlightRefreshes.has(did)) {
      const current = this.getForDelivery(did)
      return {
        binding: current.binding!,
        items: current.items,
        newItemIds: [],
        supersededItemIds: [],
        staledItemIds: [],
        headSha: current.binding!.lastHeadSha,
        headChanged: false,
        error: null,
      }
    }

    this.inFlightRefreshes.add(did)
    const abortSignal = signal ?? new AbortController().signal
    try {
      return await refreshBoundMr(
        {
          workbench: this.workbench,
          store: this.store,
          repo: this.repo,
          delivery: this.delivery,
          fetcher: this.fetcher,
          analyzer: this.analyzer,
          l1DraftSink: this.l1DraftSink,
          onChanged: this.onChanged,
          rawItemsForDelivery: id => this.rawItemsForDelivery(id),
          getForDelivery: id => this.getForDelivery(id),
          clearBindingPoll: id => this.clearBindingPoll(id),
          scheduleBindingPoll: next => this.scheduleBindingPoll(next),
        },
        did,
        binding,
        abortSignal,
        options,
      )
    } finally {
      this.inFlightRefreshes.delete(did)
    }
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

    const binding = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, primary.deliveryId))
    if (!binding || binding.status !== 'active') {
      throw new WorkbenchError('CONFLICT', '绑定 MR 已解绑或鉴权失效，禁止生成待审 Mandate 草稿。', 409)
    }
    if (binding.lastMrStatus !== 'open') {
      throw new WorkbenchError('CONFLICT', `绑定 MR 已处于 ${binding.lastMrStatus} 状态，禁止生成待审草稿。`, 409)
    }

    const { task } = this.delivery.getTaskRecord(primary.deliveryId)
    const { specDigest, specText } = currentSpecAdoptedInfo(this.workbench, task.source.specId)

    const selectedItems: StoredTriageItem[] = []
    for (const id of targetIds) {
      const item = asItem(this.repo.find(MR_TRIAGE_ITEM_KIND, id))
      if (!item || item.deliveryId !== primary.deliveryId) {
        throw new WorkbenchError('INVALID_INPUT', '所选分诊项不存在或不属于同一交付任务。')
      }
      if (item.verdict === 'out_of_spec') {
        throw new WorkbenchError(
          'FORBIDDEN',
          '「疑似超出已采用 Spec（out-of-spec）」分诊项严禁直接生成写入型 Mandate 草稿，请先回到原 Spec 发起修订。',
          403,
        )
      }
      if (item.verdict === 'insufficient_info') {
        throw new WorkbenchError(
          'FORBIDDEN',
          '「信息不足待核实」分诊项缺少完整依据，严禁生成写入型 Mandate 草稿。',
          403,
        )
      }
      if (item.lifecycle !== 'active') {
        throw new WorkbenchError('CONFLICT', `分诊项已处于「${item.lifecycle}」历史状态，禁止生成待审草稿。`, 409)
      }
      if (binding.lastHeadSha && item.headSha !== binding.lastHeadSha) {
        throw new WorkbenchError('CONFLICT', 'MR 头提交已推进，旧分诊项已过期，请重新拉取分诊。', 409)
      }
      if (item.specDigest !== specDigest) {
        throw new WorkbenchError('CONFLICT', '原 Spec 已采用新版本，旧分诊项已过期。', 409)
      }
      selectedItems.push(item)
    }

    const latestFrozen = task.freezes.length > 0
      ? task.freezes[task.freezes.length - 1]!
      : null
    const affectedAcs = [...new Set(selectedItems.flatMap(i => i.affectedAcs))]
    const suggestedWritePaths = [
      ...new Set(
        selectedItems
          .map(i => i.untrustedPayload.filePath)
          .filter((p): p is string => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.includes('..')),
      ),
    ]

    const now = new Date().toISOString()
    const draft: StoredTriageDraft = {
      id: newId(),
      deliveryId: primary.deliveryId,
      bindingId: binding.id,
      specId: task.source.specId,
      specDigest,
      frozenId: latestFrozen?.id ?? null,
      frozenDigest: latestFrozen?.digest ?? null,
      mrKey: binding.mrKey,
      mrNumber: binding.mrNumber,
      mrUrl: binding.mrUrl,
      headSha: primary.headSha,
      sourceItemIds: selectedItems.map(i => i.id),
      triageSource: {
        triageItemId: primary.id,
        sourceItemIds: selectedItems.map(i => i.id),
        mrId: binding.mrKey,
        headSha: primary.headSha,
        contentDigest: primary.contentDigest,
      },
      adoptedSpecSection: {
        specId: task.source.specId,
        specDigest,
        specExcerpt: extractSpecClauseHighlights(specText, 8_000),
        affectedAcs,
      },
      untrustedExternalSection: selectedItems.map(i => ({
        triageItemId: i.id,
        sourceKind: i.sourceKind,
        author: i.untrustedPayload.author,
        url: i.untrustedPayload.url,
        filePath: i.untrustedPayload.filePath,
        line: i.untrustedPayload.line,
        contentDigest: i.contentDigest,
        untrustedExcerpt: i.untrustedPayload.rawExcerpt ?? '',
      })),
      suggestedWritePaths,
      createdAt: now,
    }
    this.repo.save(MR_TRIAGE_DRAFT_KIND, draft.id, draft)
    this.onChanged?.()
    return draft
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
  startPolling(triggerImmediateCatchup = false): void {
    if (this.closed || !this.enableBackgroundPolling) return
    const bindings = this.repo
      .list(MR_TRIAGE_BINDING_KIND)
      .map(asBinding)
      .filter((b): b is StoredTriageBinding => b !== null && b.status === 'active' && b.lastMrStatus === 'open')

    for (const binding of bindings) {
      this.scheduleBindingPoll(binding)
      if (triggerImmediateCatchup) {
        void this.refresh(binding.deliveryId).catch(() => {
          // Recorded on binding.lastPollError.
        })
      }
    }
  }

  private scheduleBindingPoll(binding: StoredTriageBinding): void {
    this.clearBindingPoll(binding.deliveryId)
    if (this.closed || !this.enableBackgroundPolling) return
    if (binding.status !== 'active' || binding.lastMrStatus !== 'open') return
    const timer = setInterval(() => {
      if (this.closed) return
      void this.refresh(binding.deliveryId).catch(() => {
        // Error state persisted inside refresh().
      })
    }, binding.pollIntervalMs)
    timer.unref()
    this.pollTimers.set(binding.deliveryId, timer)
  }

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
    const did = opaqueId.parse(deliveryId)
    const binding = asBinding(this.repo.find(MR_TRIAGE_BINDING_KIND, did))
    if (!binding || binding.status !== 'active') {
      throw new WorkbenchError('FORBIDDEN', '目标交付任务 MR 绑定已失效，禁止外发。', 403)
    }
    return await postBoundMrReviewComment(binding, commentBody, signal ?? new AbortController().signal)
  }

  /** Stop all active polling timers on server shutdown (FR-06.2). */
  close(): void {
    this.closed = true
    for (const timer of this.pollTimers.values()) clearInterval(timer)
    this.pollTimers.clear()
  }
}
