import type { ModelRow } from '../../../store.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import type { BotMrReviewDraftService } from '../infrastructure/bot-mr-review-drafts.js'

export interface WatcherTargetSnapshot {
  readonly id: string
  readonly kind: 'mr_watcher' | 'team_watcher' | 'conversation_heartbeat'
  readonly projectId: string | null
  readonly specId: string | null
  readonly deliveryId: string | null
  readonly linkedL1DraftId: string | null
  readonly lastCheckedAt: string | null
  readonly recentLogs: ReadonlyArray<{ readonly summary: string }>
}

export interface WatcherBotRoundsPort {
  isConversationBusy(convId: string): boolean
  runReadOnlyHeartbeat(watcher: WatcherTargetSnapshot): Promise<string>
}

export interface WatcherBotsCatalogPort {
  catalog(): {
    catalog: {
      assistants: ReadonlyArray<ModelRow>
      channels: ReadonlyArray<ModelRow>
    }
    conversations: ReadonlyArray<ModelRow>
  }
}

export interface WatcherContextSyncPort {
  isConversationInvalidated(convId: string): boolean
}

export interface WatcherQueuedNotesPort {
  hasPendingAutoContinue(convId: string): boolean
}

export interface WatcherMrTriagePort {
  getForDelivery(deliveryId: string): {
    binding: { status: string, mrKey: string } | null
  }
  refresh(deliveryId: string, signal?: AbortSignal, options?: { useLlm?: boolean }): Promise<{
    binding: {
      status: string
      lastMrStatus?: string
      lastMrState?: string
      lastHeadSha?: string | null
      mrKey?: string
      mrUrl?: string
      slug: string
      mrNumber: number
    }
    headSha?: string | null
    headChanged?: boolean
    error?: { message?: string } | null
    newItemIds: readonly string[]
    supersededItemIds: readonly string[]
    staledItemIds: readonly string[]
    items: ReadonlyArray<{ lifecycle: string }>
  }>
}

export interface WatcherDeliveryLookupPort {
  getTaskRecord(deliveryId: string): {
    task: { source: { specId: string } }
    scope: { implement: { projectId: string } }
  }
}

export interface WatcherL1DraftLookupPort {
  list(filter?: { includeStale?: boolean }): ReadonlyArray<{
    id: string
    revision: number
    deliveryId: string | null
    projectId: string
    specId: string
    status: string
    sourceKind: string
    title: string
  }>
}

export interface WatcherTeamBridgePort {
  overviewContext(): Promise<{
    configured: boolean
    freshness: unknown
    permissionsByProject: ReadonlyMap<string, readonly unknown[]>
  }>
}

export interface WatcherTargetCallbacks {
  isConversationBusy?: (conversationId: string) => boolean
  isConversationInvalidated?: (conversationId: string) => boolean
  hasPendingAutoContinue?: (conversationId: string) => boolean
  validateConversationIsSingleChat?: (conversationId: string) => { ok: boolean, assistantId?: string, projectId?: string | null, reason?: string }
  validateMrBound?: (deliveryId: string) => { ok: boolean, projectId?: string, specId?: string, mrKey?: string, reason?: string }
  runReadOnlyHeartbeatTurn?: (watcher: WatcherTargetSnapshot) => Promise<string>
  checkExternalTarget?: (watcher: WatcherTargetSnapshot) => Promise<{
    kind: 'no_change' | 'changed' | 'transient_error'
    summary: string
    mrClosedOrMerged?: boolean
    authRevoked?: boolean
    targetTerminated?: boolean
    l1DraftId?: string | null
  }>
  onChanged?: () => void
}

export interface WatcherTargetAdapterDeps {
  readonly botDirectory: Pick<BotDirectoryRepository, 'find'>
  readonly bots: WatcherBotsCatalogPort
  readonly botRounds: WatcherBotRoundsPort
  readonly contextSync: WatcherContextSyncPort
  readonly queuedNotes: WatcherQueuedNotesPort
  readonly triage: WatcherMrTriagePort
  readonly delivery: WatcherDeliveryLookupPort
  readonly l1Drafts: WatcherL1DraftLookupPort
  readonly teamBridge: WatcherTeamBridgePort
  readonly mrReviewDrafts?: Pick<
    BotMrReviewDraftService,
    'hasReviewedHeadSha' | 'markSupersededDraftsStale' | 'markMrClosedStale' | 'createPendingDraft'
  >
  readonly generateMrReviewDraft?: (input: {
    watcher: WatcherTargetSnapshot
    mrKey: string
    mrSlug: string
    mrNumber: number
    mrUrl: string
    headSha: string
    assistantId: string | null
  }) => Promise<string>
}

/**
 * Extracted from `server.ts` inline composition glue (FR-03.2):
 * bridges `BotWatcherService` target validation and external MR/Team diff checks
 * cleanly inside `contexts/bot-cognition`.
 */
export function createWatcherTargetCallbacks(deps: WatcherTargetAdapterDeps): WatcherTargetCallbacks {
  const {
    botDirectory, bots, botRounds, contextSync, queuedNotes,
    triage, delivery, l1Drafts, mrReviewDrafts, generateMrReviewDraft,
  } = deps
  return {
    isConversationBusy: convId => botRounds.isConversationBusy(convId),
    isConversationInvalidated: convId => contextSync.isConversationInvalidated(convId),
    hasPendingAutoContinue: convId => queuedNotes.hasPendingAutoContinue(convId),
    validateConversationIsSingleChat: (convId) => {
      const { catalog, conversations } = bots.catalog()
      const conv = conversations.find(c => String(c.id) === convId)
      if (!conv || conv.archived === true) {
        return { ok: false, reason: '目标会话不存在或已归档，禁止绑定会话跟进（Heartbeat）。' }
      }
      const ownerId = String(conv.ownerId)
      const isChannel = catalog.channels.some(ch => String(ch.id) === ownerId)
      if (isChannel) {
        return { ok: false, reason: 'Heartbeat 严禁绑定频道多人群聊，仅允许绑定存量普通单聊会话。' }
      }
      const assistant = catalog.assistants.find(a => String(a.id) === ownerId)
      if (!assistant || assistant.archived === true) {
        return { ok: false, reason: '所属助手不存在或已归档。' }
      }
      const fullConv = botDirectory.find('botConversation', convId)
      const checkout = fullConv?.checkout && typeof fullConv.checkout === 'object' ? fullConv.checkout as Record<string, unknown> : null
      return {
        ok: true,
        assistantId: ownerId,
        projectId: typeof checkout?.projectId === 'string' ? checkout.projectId : null,
      }
    },
    validateMrBound: (deliveryId) => {
      try {
        const { binding } = triage.getForDelivery(deliveryId)
        if (!binding || binding.status !== 'active') {
          return { ok: false, reason: '目标交付任务未绑定活跃 MR 或鉴权已失效。' }
        }
        const { task, scope } = delivery.getTaskRecord(deliveryId)
        return { ok: true, projectId: scope.implement.projectId, specId: task.source.specId, mrKey: binding.mrKey }
      } catch {
        return { ok: false, reason: '目标交付任务不存在或 MR 未绑定。' }
      }
    },
    checkExternalTarget: async (watcher: WatcherTargetSnapshot) => {
      if (watcher.kind === 'mr_watcher') {
        if (!watcher.deliveryId) {
          return { kind: 'no_change', summary: '未绑定交付任务。', targetTerminated: true }
        }
        try {
          const refreshed = await triage.refresh(watcher.deliveryId, undefined, { useLlm: false })
          if (refreshed.binding.status === 'auth_revoked') {
            return { kind: 'no_change', summary: 'MR 鉴权已失效或账号已切换，已自动关闭盯盘。', authRevoked: true }
          }
          if (refreshed.binding.status === 'unbound') {
            return { kind: 'no_change', summary: '目标交付任务已解绑 MR，盯盘已关闭。', targetTerminated: true }
          }
          const mrStatus = refreshed.binding.lastMrStatus ?? refreshed.binding.lastMrState
          const mrKey = refreshed.binding.mrKey ?? `${refreshed.binding.slug}#${refreshed.binding.mrNumber}`
          if (mrStatus === 'merged' || mrStatus === 'closed') {
            mrReviewDrafts?.markMrClosedStale(mrKey, mrStatus)
            return { kind: 'no_change', summary: `目标 MR 已${mrStatus === 'merged' ? '合并' : '关闭'}，盯盘自动结束。`, mrClosedOrMerged: true }
          }
          if (refreshed.error) {
            return { kind: 'transient_error', summary: refreshed.error.message || '拉取远端 MR 状态遇到临时网络异常。' }
          }
          // FR-16 / AC-20: Deduplicate pending MR review draft by `(mrKey, headSha)` — never auto-post!
          const headSha = refreshed.headSha ?? refreshed.binding.lastHeadSha ?? null
          let createdReviewDraftId: string | null = null
          if (mrReviewDrafts && headSha && headSha !== 'unknown' && !mrReviewDrafts.hasReviewedHeadSha(mrKey, headSha)) {
            mrReviewDrafts.markSupersededDraftsStale(mrKey, headSha)
            const reviewBot = bots.catalog().catalog.assistants.find(a =>
              a.archived !== true && a.settings && typeof a.settings === 'object'
              && (a.settings as Record<string, unknown>).profile === 'review')
            const reviewAssistantId = reviewBot && typeof reviewBot.id === 'string' ? reviewBot.id : null
            const mrUrl = refreshed.binding.mrUrl ?? ''
            const reportMarkdown = generateMrReviewDraft
              ? await generateMrReviewDraft({
                  watcher,
                  mrKey,
                  mrSlug: refreshed.binding.slug,
                  mrNumber: refreshed.binding.mrNumber,
                  mrUrl,
                  headSha,
                  assistantId: reviewAssistantId,
                })
              : [
                  `# 待审批 MR 代码审查草稿（${refreshed.binding.slug} #${refreshed.binding.mrNumber}）`,
                  '',
                  `- 目标头提交（headSha）：\`${headSha}\``,
                  `- 审查角色：${reviewAssistantId ? `review 助手（${reviewAssistantId}，强制只读）` : '工作台只读审查模板'}`,
                  '- 状态：**待人工审批（pending_approval）**，绝不自动外发至远端 MR；外发前将再次核对 MR 仍处于 open 且 headSha 一致。',
                  '',
                  '## 1. 需求与验收（Spec）',
                  '- 待结合已确认 Spec 与当前提交差异复核 FR/AC 覆盖情况。',
                  '',
                  '## 2. 工程规范与坏味道（Standards）',
                  '- 待在只读模式下执行 `ocr_delegate_preview` / `ocr_delegate_rule` / `ocr_git_diff` 补全代码级发现。',
                ].join('\n')
            const created = mrReviewDrafts.createPendingDraft({
              watcherId: watcher.id,
              deliveryId: watcher.deliveryId,
              projectId: watcher.projectId,
              specId: watcher.specId,
              mrKey,
              mrSlug: refreshed.binding.slug,
              mrNumber: refreshed.binding.mrNumber,
              mrUrl,
              headSha,
              assistantId: reviewAssistantId,
              reportMarkdown,
            })
            if (!created.deduplicated) {
              createdReviewDraftId = created.draft.id
            }
          }
          const changedCount = refreshed.newItemIds.length + refreshed.supersededItemIds.length + refreshed.staledItemIds.length
          const activeItems = refreshed.items.filter(it => it.lifecycle === 'active')
          const linkedDraft = l1Drafts.list({ includeStale: false }).find(
            d => d.deliveryId === watcher.deliveryId && d.status === 'pendingReview',
          )
          if (createdReviewDraftId || changedCount > 0 || (linkedDraft && linkedDraft.id !== watcher.linkedL1DraftId)) {
            const summaryParts = [
              `MR ${refreshed.binding.slug} #${refreshed.binding.mrNumber} 检测到更新`,
              createdReviewDraftId ? `已生成待审批审查草稿（headSha=${headSha?.slice(0, 10) ?? 'unknown'}，未自动外发）` : '',
              refreshed.newItemIds.length ? `新增 ${refreshed.newItemIds.length} 条分诊项` : '',
              refreshed.supersededItemIds.length ? `更新 ${refreshed.supersededItemIds.length} 条线程` : '',
              activeItems.length ? `当前活跃 ${activeItems.length} 项` : '',
            ].filter(Boolean)
            return {
              kind: 'changed',
              summary: summaryParts.join('，') + '。',
              l1DraftId: linkedDraft?.id ?? null,
            }
          }
          return { kind: 'no_change', summary: `MR ${refreshed.binding.slug} #${refreshed.binding.mrNumber} 暂无新增 CI 或评审变化。` }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { kind: 'transient_error', summary: `核对 MR 状态失败：${msg}` }
        }
      }
      return { kind: 'no_change', targetTerminated: true, summary: '团队规格进度盯盘已停用。' }
    },
    runReadOnlyHeartbeatTurn: watcher => botRounds.runReadOnlyHeartbeat(watcher),
  }
}
