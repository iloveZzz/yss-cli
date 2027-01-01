import { computed, nextTick, onScopeDispose, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { taskBoardLocation } from '@/features/acceptance-board'
import type { BoardRound } from '@/services/acceptance-board'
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
  withOverviewSource,
  overviewOrigin,
  rememberOverviewPosition,
  returnToBotOverview,
  type OverviewFilters,
  type OverviewPosition,
} from '@/domains/bot'
import { activeOverviewSessions, mergeRuns } from '../schemas/overview-filter'
import { useBotLifecycleActions } from './useBotLifecycleActions'

export interface OverviewPanelHandle {
  readScroll(): Pick<OverviewPosition, 'scroll' | 'columnScroll'>
  focusPosition(section?: BotOverviewSection, trigger?: string, saved?: OverviewPosition): void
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
  const recentTab = shallowRef<'active' | 'archived'>('active')
  const overviewSessions = computed(() => activeOverviewSessions(deps.catalog.value))
  // A previous snapshot may still be in flight when a topic or its owner is archived.
  const overviewSnapshot = computed(() => {
    const snapshot = lastBotOverview.value
    if (!snapshot) return
    const sessions = overviewSessions.value
    const paused = snapshot.restartPausedWatchers?.items.filter(w =>
      w.kind !== 'conversation_heartbeat' || sessions.has(w.conversationId ?? ''))
    function visible(row: BotOverviewItem) {
      if (row.stateCode === 'watchers_restart_paused') return Boolean(paused?.length)
      return row.target.kind !== 'conversation' || sessions.has(row.target.conversationId)
    }
    const items = snapshot.items.filter(visible).map(withOverviewSource).map(row => {
      if (row.stateCode !== 'watchers_restart_paused' || !paused || paused.length === snapshot.restartPausedWatchers?.count) return row
      return { ...row, stateLabel: `重启待恢复盯盘（${paused.length} 项）`,
        title: `工作台冷重启已暂停 ${paused.length} 条未过期盯盘/会话跟进` }
    })
    return {
      ...snapshot, items, attentionCount: items.filter(row => row.section === 'attention').length,
      archivedRecent: snapshot.archivedRecent?.filter(visible).map(withOverviewSource),
      restartPausedWatchers: paused && { items: paused, count: paused.length },
    }
  })
  const overviewLoading = shallowRef(false)
  const overviewError = shallowRef('')
  const overviewStale = computed(() => Boolean(overviewError.value && overviewSnapshot.value))
  const overviewFilters = shallowRef<OverviewFilters>({ bot: 'all', project: 'all', kind: 'all' })
  let overviewRead: Promise<void> | undefined
  let overviewReader: AbortController | undefined
  let disposed = false

  const ordinaryItems = computed<BotOverviewItem[]>(() => {
    const snapshot = overviewSnapshot.value
    if (!snapshot) return []
    const rows = [...snapshot.items]
    const names = new Map(snapshot.projects.map(project => [project.id, project.name]))

    for (const [conversationId, receipt] of Object.entries(deps.pendingReceipts())) {
      if (rows.some(row => row.target.kind === 'conversation' && row.target.conversationId === conversationId
        && row.target.requestId === receipt.requestId)) continue
      const conversation = overviewSessions.value.get(conversationId)
      if (!conversation || (receipt.projectId && !names.has(receipt.projectId))) continue
      const assistant = snapshot.bots.find(row => row.id === (receipt.assistantId || conversation.ownerId))
      const channel = deps.catalog.value?.catalog.channels.find(row => row.id === conversation.ownerId)
      const recordedAt = receipt.createdAt ?? conversation.createdAt ?? snapshot.generatedAt
      rows.push({
        reminderIds: [`local:receipt:${conversationId}:${receipt.requestId}`],
        id: `local:receipt:${conversationId}:${receipt.requestId}`, section: 'attention',
        kind: channel ? 'channel' : 'conversation', stateCode: 'receipt', stateLabel: '受理待核对', tone: 'attention',
        title: conversation.title || '本轮任务受理回执', description: '回到原会话核对该次受理请求。',
        context: `原请求 ${receipt.requestId}`,
        botId: assistant?.id ?? null, botName: assistant?.name ?? '接手助手', botProfile: assistant?.profile ?? null,
        ownerId: conversation.ownerId, ownerName: channel?.settings.name ?? conversation.title,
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
        ...row, reminderIds: [],
        section: 'running', stateCode: 'stop', stateLabel: '停止中', tone: 'running',
        description: '等待确认原轮停止结果。', actionLabel: '查看停止记录',
        target: { ...row.target, state: 'stop', questionId: undefined }, localOnly: true,
      }
    }
    const attention = rows.filter(row => row.section === 'attention').sort((a, b) =>
      String(a.sortTime ?? a.updatedAt ?? '').localeCompare(String(b.sortTime ?? b.updatedAt ?? '')),
    )
    return [...attention, ...rows.filter(row => row.section !== 'attention')]
  })

  const overviewItems = computed(() => mergeRuns(ordinaryItems.value, overviewSnapshot.value?.collaborations))
  const attentionItems = computed(() => overviewItems.value.filter(item => item.section === 'attention'))
  const reminderItems = computed(() => {
    const dismissedLocal = new Set(overviewSnapshot.value?.dismissedLocalReminderIds)
    // Card deduplication must not consume an ordinary round's reminder or unlock its session.
    return ordinaryItems.value.flatMap(row => {
      if (row.section !== 'attention') return []
      const ids = row.reminderIds
      if (!ids) return [row] // Older services support viewing only.
      if (!ids.length || (row.localOnly && dismissedLocal.has(ids[0]!))) return []
      if (row.stateCode !== 'watchers_restart_paused') return [row]
      return [{
        ...row, stateLabel: `重启待恢复盯盘（${ids.length} 项）`,
        title: `工作台冷重启已暂停 ${ids.length} 条未过期盯盘/会话跟进`,
      }]
    })
  })
  const overviewTotalAttention = computed(() => overviewSnapshot.value ? attentionItems.value.length : null)
  const busyOverviewSessions = computed(() => new Set(ordinaryItems.value.flatMap(row =>
    row.target.kind === 'conversation' && ['queued', 'preparing', 'running', 'answer', 'stop', 'receipt'].includes(row.stateCode)
      ? [row.target.conversationId] : [])))

  function clearOverviewRead() {
    overviewReader?.abort()
    overviewReader = undefined
    overviewRead = undefined
    overviewLoading.value = false
  }

  function resetOverviewFilters() {
    overviewFilters.value = { bot: 'all', project: 'all', kind: 'all' }
    recentTab.value = 'active'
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
      lastBotOverview.value = data
      overviewError.value = ''
      await deps.reconcileOverviewReceipts(data, signal)
    }).catch(cause => {
      if (reader.signal.aborted) return
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        lastBotOverview.value = undefined
        resetOverviewFilters()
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

  // A return from another view loads the directory independently. Wait for
  // its visibility filter before falling back to a section with no cards.
  const returning = shallowRef<{ path: string; position: number; saved: OverviewPosition }>()
  watch([returning, deps.catalog, deps.overviewRef, () => route.fullPath, expired], ([entry, catalog, panel]) => {
    if (!entry) return
    if (expired.value || entry.path !== route.fullPath || entry.position !== window.history.state?.position) {
      returning.value = undefined
      return
    }
    if (!panel || !catalog) return
    returning.value = undefined
    window.history.replaceState({ ...window.history.state, botOverview: undefined }, '')
    panel.focusPosition(entry.saved.section, entry.saved.trigger, entry.saved)
  }, { flush: 'post' })

  async function focusOverview() {
    if (!isOverview.value) return
    const path = route.fullPath
    const position = window.history.state?.position
    const saved = (window.history.state?.botOverview as OverviewPosition | undefined) ?? consumePendingOverviewPosition()
    if (saved) {
      overviewFilters.value = saved.filters
      recentTab.value = saved.recentTab ?? 'active'
    } else {
      const assistant = window.history.state?.overviewAssistant
      // A reload resolves the catalog after routing. Keep the exact filter until
      // the user clears it, even when this assistant is no longer available.
      if (typeof assistant === 'string' && assistant && assistant !== 'all') {
        overviewFilters.value = { bot: assistant, project: 'all', kind: 'all' }
        recentTab.value = 'active'
      }
    }
    const query = route.query.section
    const section = query === 'attention' || query === 'running' || query === 'recent' ? query : undefined
    await refreshOverview(true)
    await nextTick()
    if (expired.value || route.fullPath !== path || window.history.state?.position !== position) return
    if (saved) {
      returning.value = { path, position, saved }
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

  function rememberLocation(trigger: string, section?: BotOverviewSection) {
    const saved: OverviewPosition = {
      filters: { ...overviewFilters.value }, ...(deps.overviewRef.value?.readScroll() ?? { scroll: 0 }),
      section, trigger, recentTab: recentTab.value,
    }
    window.history.replaceState({ ...window.history.state, botOverview: saved }, '')
    rememberOverviewPosition(saved)
  }

  async function openAssistantBoard(bot: string) {
    if (expired.value || !deps.selected.value ||
      !deps.catalog.value?.catalog.assistants.some(a => a.id === bot && !a.archived)) return
    deps.onNavigate?.()
    void deps.saveDraft(deps.selected.value)
    await router.push({ name: 'workbench-bots', state: { overviewAssistant: bot } })
  }

  async function openOverviewBoard() {
    const { bot } = overviewFilters.value
    rememberLocation('bot-task-board')
    await router.push({
      path: '/tasks',
      query: { view:'board', boardRange:'all', assignedBot:bot === 'all' ? undefined : bot },
      state: { fromBot:true },
    })
  }

  async function openOverviewWork(round: BoardRound, trigger: string, section: BotOverviewSection, request?: string) {
    rememberLocation(trigger, section)
    await router.push(taskBoardLocation(round, request))
  }

  async function openOverviewTarget(target: BotOverviewTarget, trigger: string, section?: BotOverviewSection) {
    rememberLocation(trigger, section)
    await router.push(overviewDestination(target))
  }

  const lifecycle = useBotLifecycleActions(refreshChangedOverview)

  async function dismissAttention(id: string) {
    const conversationId = deps.selected.value
    const ok = await lifecycle.dismissAttentionItem(id)
    if (!ok && lifecycle.lifecycleError.value && conversationId) {
      deps.errors[conversationId] = lifecycle.lifecycleError.value
    }
    return ok
  }

  onScopeDispose(() => {
    disposed = true
    clearOverviewRead()
  })
  async function refreshDirectoryAndOverview() {
    if (disposed || expired.value || document.hidden) return
    await Promise.all([deps.refreshCatalog(), refreshChangedOverview()])
  }

  const syncDirectory = useDebounceFn(refreshDirectoryAndOverview, 60, { maxWait: 350 })
  useEventListener(window, 'online', refreshDirectoryAndOverview)
  useEventListener(document, 'visibilitychange', refreshDirectoryAndOverview)
  useRealtimeTopic(['bots:overview', 'queue', 'directory'], event => {
    if (event.topic === 'directory' || event.type === 'resync') void syncDirectory()
    else void refreshOverview()
  }, { includeResync: true })

  return {
    isOverview,
    overviewSnapshot,
    overviewLoading,
    overviewError,
    overviewStale,
    overviewFilters,
    overviewItems,
    attentionItems,
    reminderItems,
    overviewTotalAttention,
    overviewSessions,
    busyOverviewSessions,
    recentTab,
    refreshDirectoryAndOverview,
    clearOverviewRead,
    resetOverviewFilters,
    refreshOverview,
    refreshChangedOverview,
    focusOverview,
    goOverview,
    openOverviewTarget,
    rememberLocation,
    openOverviewWork,
    openAssistantBoard,
    openOverviewBoard,
    dismissAttention,
  }
}
