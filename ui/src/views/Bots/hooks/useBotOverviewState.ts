import { computed, nextTick, onScopeDispose, shallowRef, type ComputedRef, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { ApiError, errorMessage, expired } from '@/services/workbench'
import {
  getBotOverview,
  type BotCatalog,
  type BotOverviewItem,
  type BotOverviewSection,
  type BotOverviewSnapshot,
  type BotOverviewTarget,
  type BotRound,
} from '@/services/workbench-bots'
import {
  consumePendingOverviewPosition,
  lastBotOverview,
  overviewDestination,
  overviewOrigin,
  rememberOverviewPosition,
  returnToBotOverview,
  type OverviewFilters,
  type OverviewPosition,
} from '../overview-navigation'
import { useBotLifecycleActions } from './useBotLifecycleActions'

export interface OverviewPanelHandle {
  readScroll(): number
  focusPosition(section?: BotOverviewSection, trigger?: string, scroll?: number): void
}

export interface UseBotOverviewStateDeps {
  readonly catalog: Ref<BotCatalog | undefined>
  readonly selected: ComputedRef<string>
  readonly active: ComputedRef<BotRound | undefined>
  readonly errors: Record<string, string>
  readonly stopRequests: Record<string, string>
  readonly overviewRef: Readonly<Ref<OverviewPanelHandle | null>>
  readonly pendingReceipts: () => Record<string, { requestId: string; assistantId?: string; createdAt?: string; projectId?: string }>
  readonly saveDraft: (id: string) => Promise<boolean>
  readonly openOverview: (section?: string) => unknown
  readonly refreshCatalog: () => Promise<unknown>
  readonly reconcileOverviewReceipts: (snapshot: BotOverviewSnapshot, signal: AbortSignal) => Promise<unknown>
  readonly onNavigate?: () => void
}

export function useBotOverviewState(deps: UseBotOverviewStateDeps) {
  const route = useRoute()
  const router = useRouter()
  const isOverview = computed(() => !deps.selected.value)
  const overviewSnapshot = lastBotOverview
  const overviewLoading = shallowRef(false)
  const overviewError = shallowRef('')
  const overviewStale = computed(() => Boolean(overviewError.value && overviewSnapshot.value))
  const overviewFilters = shallowRef<OverviewFilters>({ bot: 'all', project: 'all', kind: 'all' })
  const triageOpen = shallowRef(false)
  let overviewRead: Promise<void> | undefined
  let overviewReader: AbortController | undefined
  let disposed = false

  const overviewItems = computed<BotOverviewItem[]>(() => {
    const snapshot = overviewSnapshot.value
    if (!snapshot) return []
    const rows = [...snapshot.items]
    const names = new Map(snapshot.projects.map(project => [project.id, project.name]))

    for (const [conversationId, receipt] of Object.entries(deps.pendingReceipts())) {
      if (rows.some(row => row.target.kind === 'conversation' && row.target.conversationId === conversationId
        && row.target.requestId === receipt.requestId)) continue
      const conversation = deps.catalog.value?.conversations.find(row => row.id === conversationId)
      if (!conversation || (receipt.projectId && !names.has(receipt.projectId))) continue
      const assistant = snapshot.bots.find(row => row.id === (receipt.assistantId || conversation.ownerId))
      const channel = deps.catalog.value?.catalog.channels.find(row => row.id === conversation.ownerId)
      const recordedAt = receipt.createdAt ?? conversation.createdAt ?? snapshot.generatedAt
      rows.push({
        id: `local:receipt:${conversationId}:${receipt.requestId}`, section: 'attention',
        kind: channel ? 'channel' : 'conversation', stateCode: 'receipt', stateLabel: '受理待核对', tone: 'attention',
        title: conversation.title || '本轮任务受理回执', description: '回到原会话核对该次受理请求。',
        context: `原请求 ${receipt.requestId}`,
        botId: assistant?.id ?? null, botName: assistant?.name ?? '接手助手', botProfile: assistant?.profile ?? null,
        ownerId: conversation.ownerId, ownerName: channel?.settings.name ?? null,
        projectId: receipt.projectId ?? null, projectName: names.get(receipt.projectId ?? '') ?? null,
        host: '宿主待核对', updatedAt: recordedAt, sortTime: recordedAt, actionLabel: '核对原请求',
        target: { kind: 'conversation', conversationId, roundId: null, jobId: null, requestId: receipt.requestId, state: 'receipt' },
        triage: null, localOnly: true,
      })
    }
    for (const [id, jobId] of Object.entries(deps.stopRequests)) {
      const index = rows.findIndex(row => row.target.kind === 'conversation'
        && row.target.conversationId === id && row.target.jobId === jobId && row.section !== 'recent')
      const row = rows[index]
      if (row?.target.kind !== 'conversation' || (row.section === 'attention' && row.stateCode !== 'answer')) continue
      rows[index] = {
        ...row, section: 'attention', stateCode: 'stop', stateLabel: '停止待核对', tone: 'attention',
        description: '请从原轮核对停止结果。', actionLabel: '查看停止记录',
        target: { ...row.target, state: 'stop', questionId: undefined }, localOnly: true,
      }
    }
    const attention = rows.filter(row => row.section === 'attention').sort((a, b) =>
      String(a.sortTime ?? a.updatedAt ?? '').localeCompare(String(b.sortTime ?? b.updatedAt ?? '')),
    )
    return [...attention, ...rows.filter(row => row.section !== 'attention')]
  })

  const attentionItems = computed(() => overviewItems.value.filter(item => item.section === 'attention'))
  const overviewTotalAttention = computed(() => overviewSnapshot.value ? attentionItems.value.length : null)
  const interruptedAttention = computed(() => new Set(overviewItems.value.flatMap(row =>
    row.stateCode === 'interrupted' && row.target.kind === 'conversation' ? [row.target.jobId] : [])))

  function clearOverviewRead() {
    overviewReader?.abort()
    overviewReader = undefined
    overviewRead = undefined
    overviewLoading.value = false
  }

  function resetOverviewFilters() {
    overviewFilters.value = { bot: 'all', project: 'all', kind: 'all' }
  }

  function refreshOverview(force = false): Promise<void> {
    if (overviewRead) return overviewRead
    if (disposed || expired.value || (!force && document.visibilityState === 'hidden')) return Promise.resolve()
    const reader = new AbortController()
    const signal = AbortSignal.any([reader.signal, AbortSignal.timeout(5000)])
    overviewReader = reader
    overviewLoading.value = true
    overviewRead = getBotOverview(signal).then(async data => {
      if (reader.signal.aborted) return
      overviewSnapshot.value = data
      overviewError.value = ''
      await deps.reconcileOverviewReceipts(data, signal)
    }).catch(cause => {
      if (reader.signal.aborted) return
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        overviewSnapshot.value = undefined
        resetOverviewFilters()
        triageOpen.value = false
      }
      overviewError.value = cause instanceof DOMException && cause.name === 'TimeoutError'
        ? 'Bot 记录读取超时' : 'Bot 会话与工程记录：' + errorMessage(cause)
    }).finally(() => {
      if (overviewReader === reader) clearOverviewRead()
    })
    return overviewRead
  }

  async function refreshChangedOverview() {
    // A read started before a successful write may still return the old count.
    await overviewRead
    await refreshOverview(true)
  }

  async function focusOverview() {
    if (!isOverview.value) return
    const path = route.fullPath
    const position = window.history.state?.position
    const saved = (window.history.state?.botOverview as OverviewPosition | undefined) ?? consumePendingOverviewPosition()
    if (saved) {
      overviewFilters.value = saved.filters
      triageOpen.value = saved.triageOpen
    }
    const query = route.query.section
    const section = query === 'attention' || query === 'running' || query === 'recent' ? query : undefined
    await refreshOverview(true)
    await nextTick()
    if (expired.value || route.fullPath !== path || window.history.state?.position !== position || !deps.overviewRef.value) return
    if (saved) {
      window.history.replaceState({ ...window.history.state, botOverview: undefined }, '')
      deps.overviewRef.value?.focusPosition(saved.section, saved.trigger, saved.scroll)
    } else if (query === 'restart-watchers') {
      deps.overviewRef.value?.focusPosition(undefined, 'bot-overview-restart-watchers')
    } else if (section) deps.overviewRef.value?.focusPosition(section)
  }

  function goOverview(section?: BotOverviewSection) {
    deps.onNavigate?.()
    if (!section && route.query.from === overviewOrigin) {
      if (deps.selected.value) void deps.saveDraft(deps.selected.value)
      returnToBotOverview(router)
      return
    }
    if (!isOverview.value) void deps.openOverview(section)
    else if (section) deps.overviewRef.value?.focusPosition(section)
  }

  async function openOverviewTarget(target: BotOverviewTarget, trigger: string, section?: BotOverviewSection) {
    const saved: OverviewPosition = {
      filters: { ...overviewFilters.value }, scroll: deps.overviewRef.value?.readScroll() ?? 0,
      section, trigger, triageOpen: triageOpen.value,
    }
    window.history.replaceState({ ...window.history.state, botOverview: saved }, '')
    rememberOverviewPosition(saved)
    await router.push(overviewDestination(target))
  }

  const lifecycle = useBotLifecycleActions(() => refreshOverview())

  async function dismissAttention(id: string) {
    const ok = await lifecycle.dismissAttentionItem(id)
    if (!ok && lifecycle.lifecycleError.value && deps.selected.value) {
      deps.errors[deps.selected.value] = lifecycle.lifecycleError.value
    }
  }

  onScopeDispose(() => {
    disposed = true
    clearOverviewRead()
  })
  useEventListener(window, 'online', () => { void refreshOverview(); void deps.refreshCatalog() })
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void refreshOverview() })
  useRealtimeTopic(['bots:overview', 'queue', 'directory'], () => { void refreshOverview() })

  return {
    isOverview,
    overviewSnapshot,
    overviewLoading,
    overviewError,
    overviewStale,
    overviewFilters,
    triageOpen,
    overviewItems,
    attentionItems,
    overviewTotalAttention,
    interruptedAttention,
    clearOverviewRead,
    resetOverviewFilters,
    refreshOverview,
    refreshChangedOverview,
    focusOverview,
    goOverview,
    openOverviewTarget,
    dismissAttention,
  }
}
