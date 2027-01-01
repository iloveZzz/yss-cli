<script setup lang="ts">
import { vFlowChange } from '@/components/workflow/flowChange'
import { vManualTabs } from '@/hooks/useManualTabs'
import { globalAttentionCount } from '@/hooks/useWorkbenchHomeSummary'
import { stoppedRound } from '@yss/protocol/contracts/bot-process.js'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Archive, ArchiveRestore, Columns3, ArrowLeft, ArrowUpRight, CircleAlert, CircleCheck, Clock3, Ellipsis, FilePenLine, FolderGit2, GitBranch, History, Inbox, ListTodo, RotateCcw, SlidersHorizontal, Trash2 } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { dateLabel, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  resumeBotWatcher,
  stopBotWatcher,
  submitOverviewAnswerProposal,
  submitOverviewReviewFact,
  submitOverviewReviewMemory, getBotConfiguration, updateBotOptions, type BotConfiguration,
  updateOverviewCardState,
  type BotOverviewItem, type BotOverviewKind, type BotOverviewSection, type BotOverviewSnapshot, type BotOverviewTarget, type BotSearchHit, type Assistant, type ConversationSummary,
} from '@/services/workbench-bots'
import { readAutomationAttention } from '@/services/workbench-automation'
import { matchesOverview, overviewRoster } from '../schemas/overview-filter'
import BotAvatar from './BotAvatar.vue'
import BotRunSummary from './BotRunSummary.vue'
import { runTitle } from '../schemas/round-activity'
import BotRunDetail from './BotRunDetail.vue'
import type { BoardRound } from '@/services/acceptance-board'
import BotOverviewTopicMenu from './BotOverviewTopicMenu.vue'
import BotMemoryEditor from './BotMemoryEditor.vue'
import { categories, memoryDraft, type MemoryChange, type MemoryDraft } from '../schemas/memory'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import BotWorktreeManager from './BotWorktreeManager.vue'
import BotCollaborationCard from './BotCollaborationCard.vue'
import BotCollaborationHistory from './BotCollaborationHistory.vue'
import type { RunBoardRow } from '../schemas/overview-filter'
import BotSubscriptions from './BotSubscriptions.vue'
import { lazyPanel } from '../lazyPanel'
import { BotCloseout, BotNoteHistory } from '@/features/bot-delivery'
import { overviewActionId, overviewDestination, type OverviewFilters, type OverviewPosition } from '@/domains/bot'

const BotKnowledge = lazyPanel('知识库', () => import('./BotKnowledge.vue'))
const BotAutomationPanel = lazyPanel('自动化设置', () => import('./BotAutomationPanel.vue'))
const route = useRoute()
const router = useRouter()

const props = defineProps<{
  items: RunBoardRow[]
  collaborationsUnavailable?: boolean
  sessions: ReadonlyMap<string, ConversationSummary>
  sessionBlocked: (id: string) => boolean
  archivedRecent?: BotOverviewItem[]
  restartPausedWatchers?: BotOverviewSnapshot['restartPausedWatchers']
  pendingProposals?: BotOverviewSnapshot['pendingProposals']
  readOnly?: boolean
  stalled?: boolean
  totalAttention: number | null
  assistants: ReadonlyMap<string, Assistant>
  bots: BotOverviewSnapshot['bots']
  projects: Array<{ id: string; name: string; rootPath?: string }>
  loading: boolean
  error: string
  stale: boolean
  lastReadAt: string
}>()

const pendingAction = computed(() => {
  const id = route.query.attention
  if (typeof id !== 'string' || !id) return undefined
  const matches = props.items.filter((row): row is BotOverviewItem => row.kind !== 'collaboration' && row.target.kind === 'engineering' &&
    (row.section !== 'recent' || row.target.source?.kind === 'review') && overviewActionId(row.target) === id)
  return matches.length === 1 ? matches[0] : undefined
})
const recovery = computed(() => typeof route.query.recovery === 'string' &&
  /^[a-f0-9]{32}$/.test(route.query.recovery) && !dshWorkbenchView.value ? route.query.recovery : '')
function closeAction() {
  void router.replace({ query: { ...route.query, attention: undefined, recovery: undefined } })
}
const overviewAvatars = computed(() => new Map(props.bots.map(bot => [bot.id, bot.avatar])))

const filters = defineModel<OverviewFilters>('filters', { required: true })
const panel = defineModel<'automation' | 'knowledge' | 'notes'>('section')
const titles = {
  automation: ['自动化', '管理定时计划与只读订阅。'],
  knowledge: ['知识与记忆', '检索工程事实、经验和助手记忆。'],
  notes: ['会话补充', '在原话题追加说明。这里可以查阅和处理已保留的补充。'],
}
const subscriptionId = computed(() => typeof route.query.watcher === 'string' ? route.query.watcher : '')
let notesFromMenu = false
function openNotes() {
  notesFromMenu = true
  panel.value = 'notes'
}
function restoreNotesFocus(event: Event) {
  if (!notesFromMenu) return
  notesFromMenu = false
  event.preventDefault()
  document.getElementById('bot-board-more')?.focus({ preventScroll: true })
}
function closePanel() {
  panel.value = undefined
  if (subscriptionId.value) void router.replace({ query: { ...route.query, watcher: undefined } })
}
const proposalTarget = ref<{projectId:string;factId:string}>()
const automationHistory = ref(false)
const automationNotice = ref({ count: 0, title: '' })
async function refreshAutomation() {
  if (props.readOnly || dshWorkbenchView.value || document.hidden) return
  try { automationNotice.value = await readAutomationAttention() }
  catch { automationNotice.value = { count: 0, title: '' } }
}
void refreshAutomation()
const automationTimer = setInterval(refreshAutomation, 30_000)
onScopeDispose(() => clearInterval(automationTimer))
watch(panel, open => {
  if (!open) {
    proposalTarget.value = undefined
    automationHistory.value = false
    void refreshAutomation()
  }
})

const emit = defineEmits<{
  open: [target: BotOverviewTarget, trigger: string, section?: BotOverviewSection]
  board: []
  work: [round: BoardRound, trigger: string, section: BotOverviewSection, request?: string]
  pin: [session: ConversationSummary]
  rename: [session: ConversationSummary, trigger?: HTMLElement]
  archive: [session: ConversationSummary]
  openDelegationTrace: [traceId: string, focusDelegationId?: string]
  openDelegationConversation: [conversationId: string, trigger?: string]
  openMatter: [conversationId: string, matterId: string]
  refresh: []
  resetFilters: []
}>()

// Preserve incoming links without replacing the board or interpreting a
// missing record as the most recent one.
const historyScope = computed(() => {
  const q = route.query
  if (q.worktrees === '1') return undefined
  if (q.collaboration === 'round' && typeof q.collaborationJob === 'string' && q.collaborationJob &&
      typeof q.collaborationSource === 'string' && q.collaborationSource) {
    return { rootJobId: q.collaborationJob, rootConversationId: q.collaborationSource }
  }
  if (typeof q.collaboration === 'string' && q.collaboration) {
    return q.collaboration === 'history' ? {} : { taskId: q.collaboration }
  }
  return q.overviewTab === 'delegations' ? {} : undefined
})
const historyRef = useTemplateRef<InstanceType<typeof BotCollaborationHistory>>('history')
let historyTrigger: HTMLElement | null = null
function restoreHistoryTrigger(event: Event) {
  const target = historyTrigger?.isConnected ? historyTrigger : document.getElementById('bot-board-more')
  if (target) {
    event.preventDefault()
    target.focus({ preventScroll: true })
  }
  historyTrigger = null
}
function showHistory(id?: string) {
  if (id && !historyScope.value) {
    const active = document.activeElement
    historyTrigger = active instanceof HTMLElement && active.closest('.bot-overview-page')
      ? active : document.getElementById('bot-board-more')
  }
  if (!id && window.history.state?.fromCollaborationTask && window.history.state.back) {
    router.back()
    return
  }
  void router.replace({ query: { ...route.query, overviewTab: undefined, worktrees: undefined,
    collaborationJob: undefined, collaborationSource: undefined, collaboration: id } })
}
function showWorktrees() {
  void router.replace({ query: { ...route.query, overviewTab: undefined, worktrees: '1' } })
}
function refreshHistory() {
  void historyRef.value?.refresh()
}
const region = useTemplateRef<HTMLElement>('overviewRegion')

const kindLabels: Record<BotOverviewKind | 'collaboration', string> = {
  conversation: '助手会话',
  channel: '频道',
  engineering: '工程交付',
  collaboration: '多 Bot 协作',
}

const sectionDefs: Array<{ id: BotOverviewSection; label: string; empty: string }> = [
  { id: 'attention', label: '待你处理', empty: '当前没有需要你处理的事项' },
  { id: 'running', label: '进行中', empty: '当前没有进行中的事项' },
  { id: 'recent', label: '近期结果', empty: '当前没有近期结果' },
]

const sectionIcons = {
  attention: Inbox,
  running: Clock3,
  recent: CircleCheck,
}

const isFiltered = computed(() =>
  filters.value.bot !== 'all' || filters.value.project !== 'all' || filters.value.kind !== 'all',
)

function matchesItem(item: RunBoardRow) {
  return matchesOverview(filters.value, item)
}

const matched = computed(() => props.items.filter(matchesItem))
const matchedArchivedRecent = computed(() => (props.archivedRecent ?? []).filter(matchesItem))
const recentTab = defineModel<'active' | 'archived'>('recentTab', { required: true })
const cardBusyId = shallowRef<string | null>(null)
const cardFeedback = shallowRef<{ text: string; undoId?: string; isError?: boolean } | null>(null)
const dismissTarget = shallowRef<BotOverviewItem | null>(null)
const { displayed: shownDismissal, release: releaseDismissal } = useDialogSnapshot(() => dismissTarget.value)

const recentActiveCount = computed(() => matched.value.filter(row => row.section === 'recent').length)
const recentArchivedCount = computed(() => matchedArchivedRecent.value.length)

const sections = computed(() => sectionDefs.map(section => ({
  ...section,
  rows: section.id === 'recent' && recentTab.value === 'archived'
    ? matchedArchivedRecent.value
    : matched.value.filter(row => row.section === section.id),
})))

const flowKey = computed(() => JSON.stringify(sections.value.map(section => section.rows.map(row => row.id))))
const roster = computed(() => overviewRoster(props.bots, props.items, filters.value))
const missingAssistant = computed(() => filters.value.bot !== 'all' &&
  !roster.value.some(bot => bot.id === filters.value.bot))
function fromAssistant() {
  const {back, overviewAssistant} = window.history.state ?? {}
  return !!overviewAssistant && typeof back === 'string' && back.startsWith('/bots?') &&
    props.assistants.get(overviewAssistant)?.archived === false
}
const noRecords = computed(() => !sections.value.some(s => s.rows.length))
const runId = ref('')
const run = computed(() => {
  if (!runId.value) return
  return sections.value.flatMap(s => s.rows).find((r): r is BotOverviewItem => r.kind !== 'collaboration' && r.id === runId.value && r.target.kind === 'conversation')
})
watch(run, current => { if (!current) runId.value = '' })
const nearby = computed(() => {
  const active = run.value
  if (!active?.botId) return []
  return sections.value.flatMap(s => s.rows)
    .filter((r): r is BotOverviewItem => r.kind !== 'collaboration' && r.botId === active.botId && r.id !== active.id && r.target.kind === 'conversation' && !!r.target.jobId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4)
})
function visitRun(round?: BoardRound, request?: string) {
  const active = run.value
  if (!active) return
  const trigger = 'bot-run-' + active.id
  if (round) {
    const target = active.target
    if (props.stale || props.readOnly || dshWorkbenchView.value || target.kind !== 'conversation' ||
        target.conversationId !== round.attempt.conversation || target.jobId !== round.attempt.job ||
        active.botId !== round.attempt.bot) return
    emit('work', round, trigger, active.section, request)
  } else {
    emit('open', active.target, trigger, active.section)
  }
  runId.value = ''
}

function topicMenu(row: BotOverviewItem) {
  const session = row.target.kind === 'conversation' ? props.sessions.get(row.target.conversationId) : undefined
  return {
    session,
    triggerId: 'bot-overview-row-' + row.id,
    manageable: !!session && !props.readOnly && props.assistants.has(session.ownerId),
    blocked: !session || props.stale || !!cardBusyId.value || props.sessionBlocked(session.id),
  }
}

async function handleCardAction(row: BotOverviewItem, action: 'archive' | 'restore' | 'dismiss' | 'removeAttention') {
  if (props.readOnly || cardBusyId.value) return
  cardBusyId.value = row.id
  cardFeedback.value = null
  try {
    await updateOverviewCardState(row.id, action)
    if (action === 'archive') {
      cardFeedback.value = { text: '已归档到「近期结果 · 已归档」，原话题记录不受影响。', undoId: row.id }
    } else if (action === 'restore') {
      cardFeedback.value = { text: '已恢复到「近期结果」。' }
    } else {
      cardFeedback.value = { text: action === 'removeAttention'
        ? '已移除待办提醒，仍可在原话题核对结果。' : '已从总览视图移除该卡片，原话题与审计记录均已保留。' }
    }
    emit('refresh')
  } catch (err) {
    cardFeedback.value = { text: errorMessage(err), isError: true }
  } finally {
    cardBusyId.value = null
  }
}

async function undoArchiveCard(itemId: string) {
  if (props.readOnly || cardBusyId.value) return
  cardBusyId.value = itemId
  try {
    await updateOverviewCardState(itemId, 'restore')
    cardFeedback.value = { text: '已撤销归档并恢复到「近期结果」。' }
    emit('refresh')
  } catch (err) {
    cardFeedback.value = { text: errorMessage(err), isError: true }
  } finally {
    cardBusyId.value = null
  }
}

async function confirmDismissCard() {
  const target = dismissTarget.value
  if (!target) return
  dismissTarget.value = null
  await handleCardAction(target, target.section === 'attention' ? 'removeAttention' : 'dismiss')
}

const firstLoadFailed = computed(() => Boolean(props.error) && !props.stale && props.totalAttention === null)

function handleSearchHitNavigate(hit: BotSearchHit) {
  closePanel()
  if (hit.conversationId) {
    emit('open', {
      kind: 'conversation',
      conversationId: hit.conversationId,
      roundId: hit.roundId,
      jobId: hit.roundId,
      requestId: null,
      state: 'completed',
    }, 'bot-search-hit-' + hit.id, 'recent')
    return
  }
  if (hit.specId) void router.push('/specs/' + encodeURIComponent(hit.specId))
}

const proposalBusy = ref(false)
const proposalNotice = ref('')
const proposalError = ref('')
const openProposalRowId = ref<string | null>(null)
const inlineAnswerText = ref('')
const restartBannerOpen = ref(false)
const proposalsGroupOpen = ref(false)

const pendingProposalCount = computed(() =>
  (props.pendingProposals?.memories.length ?? 0) + (props.pendingProposals?.projectFacts.length ?? 0),
)

function toggleInlineProposal(row: BotOverviewItem) {
  proposalNotice.value = ''
  proposalError.value = ''
  if (openProposalRowId.value === row.id) {
    openProposalRowId.value = null
    return
  }
  openProposalRowId.value = row.id
  inlineAnswerText.value = ''
}

async function submitInlineAnswer(row: BotOverviewItem) {
  if (!row.inlineProposal || row.inlineProposal.kind !== 'solo_readonly_question' || !row.inlineProposal.questionId) return
  if (!inlineAnswerText.value.trim()) return
  proposalBusy.value = true
  proposalError.value = ''
  try {
    await submitOverviewAnswerProposal({
      jobId: row.inlineProposal.targetId,
      requestId: row.inlineProposal.questionId,
      value: inlineAnswerText.value.trim(),
    })
    openProposalRowId.value = null
    proposalNotice.value = '已原地提交答复并同步刷新总览。'
    emit('refresh')
  } catch (err) {
    proposalError.value = errorMessage(err)
  } finally {
    proposalBusy.value = false
  }
}

type MemoryProposal = NonNullable<BotOverviewSnapshot['pendingProposals']>['memories'][number]
const review = ref<{ proposal: MemoryProposal; config: BotConfiguration; draft: MemoryDraft }>()
const { displayed: shownReview, release: releaseReview } = useDialogSnapshot(() => review.value)
const reviewError = shallowRef('')

function toggleMemoryReview(open: boolean) {
  if (!open && !proposalBusy.value) review.value = undefined
}

async function handleProposalMemory(item: MemoryProposal, decision: 'confirm' | 'reject') {
  if (proposalBusy.value || props.readOnly || dshWorkbenchView.value) return
  proposalBusy.value = true
  proposalError.value = ''
  proposalNotice.value = ''
  reviewError.value = ''
  try {
    if (decision === 'confirm') {
      const config = await getBotConfiguration(item.assistantId)
      const row = config.options.memories.find(m => m.id === item.memoryId && m.state === 'candidate' && !m.archived)
      if (!row || config.options.revision !== item.revision) {
        emit('refresh')
        proposalError.value = '记忆已变化，请核对更新后的提案。'
        return
      }
      review.value = { proposal: item, config, draft: memoryDraft(config.options, row) }
      return
    }
    await submitOverviewReviewMemory({
      assistantId: item.assistantId, memoryId: item.memoryId, revision: item.revision, decision,
    })
    proposalNotice.value = '已拒绝该候选记忆。'
    emit('refresh')
  } catch (err) {
    proposalError.value = errorMessage(err)
  } finally {
    proposalBusy.value = false
  }
}

async function confirmMemory(change: MemoryChange) {
  const item = review.value?.proposal
  if (!item || props.readOnly || dshWorkbenchView.value || proposalBusy.value || change.id !== item.memoryId) return
  proposalBusy.value = true
  reviewError.value = ''
  try {
    await updateBotOptions(item.assistantId, item.revision, change)
    proposalNotice.value = item.intent === 'forget' ? '已遗忘目标记忆。' : '已确认个人记忆。'
    review.value = undefined
    emit('refresh')
  } catch (err) {
    reviewError.value = errorMessage(err)
    emit('refresh')
  } finally {
    proposalBusy.value = false
  }
}

async function handleProposalFact(item: NonNullable<BotOverviewSnapshot['pendingProposals']>['projectFacts'][number], decision: 'confirm' | 'reject') {
  proposalBusy.value = true
  proposalError.value = ''
  try {
    await submitOverviewReviewFact({
      projectId: item.projectId,
      factId: item.factId,
      expectedRevision: item.revision,
      decision,
      text: item.text,
      topic: item.topic,
    })
    proposalNotice.value = decision === 'confirm' ? '已原地确认入库项目共享事实。' : '已拒绝该候选项目事实。'
    emit('refresh')
  } catch (err) {
    proposalError.value = errorMessage(err)
  } finally {
    proposalBusy.value = false
  }
}

async function handleRestartWatcherAction(id: string, action: 'resume' | 'stop') {
  proposalBusy.value = true
  proposalError.value = ''
  try {
    if (action === 'resume') await resumeBotWatcher(id)
    else await stopBotWatcher(id)
    proposalNotice.value = action === 'resume' ? '已恢复该盯盘。' : '已关闭该盯盘。'
    emit('refresh')
  } catch (err) {
    proposalError.value = errorMessage(err)
  } finally {
    proposalBusy.value = false
  }
}

function setFilter(key: keyof OverviewFilters, value: unknown) {
  if (typeof value === 'string') {
    filters.value = { ...filters.value, [key]: value }
    if (key === 'kind' && value === 'collaboration') recentTab.value = 'active'
  }
}

function formatTime(iso: string) {
  if (!iso) return ''
  const stamp = new Date(iso)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const clock = stamp.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (stamp.toDateString() === today.toDateString()) return clock
  if (stamp.toDateString() === yesterday.toDateString()) return '昨天 ' + clock
  return dateLabel(iso)
}

function columnList(id: BotOverviewSection) {
  return region.value?.querySelector<HTMLElement>(`[aria-labelledby="bot-overview-${id}"] .bot-overview-list`)
}

function readScroll() {
  historyRef.value?.remember()
  const columnScroll = Object.fromEntries(sectionDefs.map(({ id }) => [id, columnList(id)?.scrollTop ?? 0]))
  return { scroll: region.value?.scrollTop ?? 0, columnScroll }
}

function focusPosition(section?: BotOverviewSection, trigger?: string, saved?: OverviewPosition) {
  const scroll = region.value
  if (!scroll) return
  if (saved) {
    scroll.scrollTop = saved.scroll
    for (const { id } of sectionDefs) {
      const list = columnList(id)
      if (list && saved.columnScroll) list.scrollTop = saved.columnScroll[id] ?? 0
    }
  }
  if (historyScope.value) return
  const heading = document.getElementById(section ? 'bot-overview-' + section : 'bot-overview-title')
  const original = trigger ? document.getElementById(trigger) : null
  const row = !section || heading?.parentElement?.contains(original) ? original : null
  const target = row || heading || document.getElementById('bot-overview-title')
  if (row?.id === 'bot-overview-restart-watchers') restartBannerOpen.value = true
  if (!row || !saved?.columnScroll) target?.scrollIntoView({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}

function href(target: BotOverviewTarget) {
  return router.resolve(overviewDestination(target)).href
}

defineExpose({ readScroll, focusPosition, refreshHistory })
</script>

<template>
  <nav class="board-shortcuts" aria-label="定位总览分区">
    <Button v-for="section in sectionDefs" :key="section.id" type="button" size="sm" variant="ghost"
      @click="focusPosition(section.id)">{{ section.label }}</Button>
  </nav>
  <div ref="overviewRegion" v-scroll-edges class="bot-overview-scroll scroll-fade-y">
    <div class="bot-overview-page">
      <header class="bot-overview-heading">
        <div>
          <h2 id="bot-overview-title" tabindex="-1">运行看板</h2>
          <p v-if="totalAttention != null && globalAttentionCount != null && globalAttentionCount !== totalAttention"
            class="text-xs text-muted-foreground">
            本页 {{ totalAttention }} 项待办 · <RouterLink class="underline" to="/workbench">全局 {{ globalAttentionCount }} 项</RouterLink>
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button v-if="fromAssistant()" variant="ghost" size="sm" type="button" @click="router.back()"><ArrowLeft/>返回原会话</Button>
          <Button v-if="!readOnly && !dshWorkbenchView" id="bot-task-board" :disabled="missingAssistant" variant="ghost" size="sm" type="button"
            :title="filters.bot === 'all' ? '查看本机任务看板' : '按此助手查看本机任务，不沿用工程和记录类型筛选'"
            @click="emit('board')"><Columns3 aria-hidden="true" />{{ filters.bot === 'all' ? '任务看板' : '看此助手的任务' }}</Button>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="emit('refresh')">
            <RotateCcw aria-hidden="true" /><span>刷新</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button id="bot-board-more" type="button" variant="ghost" size="icon" class="size-8" aria-label="运行看板更多操作" title="更多">
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="min-w-40">
              <DropdownMenuItem @select="showHistory('history')"><History />协作记录</DropdownMenuItem>
              <DropdownMenuItem v-if="!dshWorkbenchView" @select="openNotes"><FilePenLine />会话补充</DropdownMenuItem>
              <DropdownMenuItem v-if="!readOnly && !dshWorkbenchView" :disabled="stalled" @select="showWorktrees">
                <FolderGit2 />工作树管理
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <slot name="marks" />
      <BotWorktreeManager v-if="!readOnly && !dshWorkbenchView" route-entry :stalled="stalled" @changed="emit('refresh')" />
      <Sheet :open="!!historyScope" @update:open="!$event && showHistory()">
        <SheetContent side="right" @close-auto-focus="restoreHistoryTrigger" class="flex w-full flex-col gap-0 bg-background p-0 sm:max-w-[820px]">
          <SheetHeader class="border-b px-5 py-4 pe-12 text-start">
            <SheetTitle class="flex items-center gap-2 text-base"><History :size="17" />协作记录</SheetTitle>
            <SheetDescription class="text-xs">{{ readOnly ? '按发起和接手助手查找有权查看的协作摘要。' : '按发起和接手助手查找历史，打开协作详情可核对流程与回执。' }}</SheetDescription>
          </SheetHeader>
          <div class="min-h-0 flex-1 overflow-y-auto p-4">
            <BotCollaborationHistory v-if="historyScope" :key="JSON.stringify(historyScope)" ref="history"
              v-bind="historyScope" :bots="roster" :read-only="readOnly" :stalled="stalled"
              @clear-scope="showHistory('history')" @changed="emit('refresh')"
              @open-matter="(id, matterId) => emit('openMatter', id, matterId)"
              @open-trace="(traceId, focusId) => emit('openDelegationTrace', traceId, focusId)"
              @open-conversation="cid => emit('openDelegationConversation', cid)" />
          </div>
        </SheetContent>
      </Sheet>

      <LoadingSkeleton v-if="loading && totalAttention === null && !error" variant="text" :rows="4" label="正在读取 Bot 总览" />

      <Alert v-else-if="firstLoadFailed" class="bot-overview-alert" role="alert">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>暂时无法读取 Bot 总览</AlertTitle>
        <AlertDescription>{{ error }}。尚未取得可用记录，全部待办数未知。</AlertDescription>
        <Button type="button" variant="outline" size="sm" @click="emit('refresh')">
          <RotateCcw aria-hidden="true" />重试
        </Button>
      </Alert>

      <template v-else>
        <Alert v-if="stale" class="bot-overview-alert" role="status">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>待更新</AlertTitle>
          <AlertDescription>
            {{ error || '部分来源暂不可读' }}。当前展示最后可见结果<template v-if="lastReadAt">（最近成功读取 {{ formatTime(lastReadAt) }}）</template>。
          </AlertDescription>
          <Button type="button" variant="outline" size="sm" @click="emit('refresh')">
            <RotateCcw aria-hidden="true" />重新读取
          </Button>
        </Alert>

        <Alert v-if="collaborationsUnavailable" class="bot-overview-alert" role="status">
          <CircleAlert /><AlertDescription>多 Bot 协作暂不可查，当前统计仅含其他可见工作。</AlertDescription>
          <Button type="button" size="sm" variant="ghost" @click="showHistory('history')">查看协作记录</Button>
        </Alert>
        <BotRunSummary :bots="roster" :assistants="assistants" :stale="stale || !!collaborationsUnavailable" :selected="filters.bot"
          @select="setFilter('bot', $event)" />
        <div class="bot-overview-filters">
          <div class="bot-overview-filter-title">
            <SlidersHorizontal :size="14" aria-hidden="true" />
            <span>筛选</span>
          </div>
          <div class="bot-overview-filter-grid">
            <Select :model-value="filters.bot" @update:model-value="setFilter('bot', $event)">
              <SelectTrigger class="w-full" aria-label="按 Bot 筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部 Bot</SelectItem>
                <SelectItem v-if="missingAssistant" :value="filters.bot" disabled>
                  {{ loading ? '读取助手中' : '原助手当前不可用' }}
                </SelectItem>
                <SelectItem v-for="bot in roster" :key="bot.id" :value="bot.id">
                  {{ bot.title ? `${bot.label} · ${bot.title}` : bot.label }}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.project" @update:model-value="setFilter('project', $event)">
              <SelectTrigger class="w-full" aria-label="按工程筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部工程</SelectItem>
                <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
                <SelectItem value="none">未关联工程</SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.kind" @update:model-value="setFilter('kind', $event)">
              <SelectTrigger class="w-full" aria-label="按记录类型筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部类型</SelectItem>
                <SelectItem v-for="(label, kind) in kindLabels" :key="kind" :value="kind"><GitBranch v-if="kind === 'collaboration'" />{{ label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="isFiltered" class="bot-overview-filter-result">
            <span aria-live="polite">匹配 {{ sections.reduce((sum, item) => sum + item.rows.length, 0) }} 项（待办 {{ sections[0]?.rows.length ?? 0 }}）</span>
            <div class="flex flex-wrap items-center gap-2">
              <Button v-if="filters.kind === 'collaboration'" type="button" variant="ghost" size="sm" @click="showHistory('history')"><History />全部协作记录</Button>
              <Button type="button" variant="ghost" size="sm" @click="emit('resetFilters')">清除筛选</Button>
            </div>
          </div>
        </div>

        <Alert v-if="proposalError" class="bot-overview-alert" role="alert">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>原地办理未通过校验</AlertTitle>
          <AlertDescription>{{ proposalError }}</AlertDescription>
        </Alert>
        <p v-if="proposalNotice" class="rounded bg-muted/70 px-3 py-1.5 text-xs text-foreground" role="status">{{ proposalNotice }}</p>
        <div
          v-if="cardFeedback"
          class="bot-overview-feedback"
          :data-error="cardFeedback.isError || undefined"
          :role="cardFeedback.isError ? 'alert' : 'status'"
        >
          <span>{{ cardFeedback.text }}</span>
          <div class="bot-overview-feedback-actions">
            <Button
              v-if="cardFeedback.undoId"
              type="button"
              size="sm"
              variant="ghost"
              class="h-6 px-2 text-xs"
              :disabled="Boolean(cardBusyId)"
              @click="undoArchiveCard(cardFeedback.undoId)"
            >
              撤销归档
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              class="h-6 px-1.5 text-xs"
              aria-label="关闭提示"
              @click="cardFeedback = null"
            >
              ×
            </Button>
          </div>
        </div>

        <!-- FR-02.4 & FR-07.1: Unified cold-restart paused watchers summary banner (counts as 1 in attentionCount) -->
        <Button v-if="!readOnly && !dshWorkbenchView && automationNotice.count" class="w-full justify-start" variant="outline" size="sm"
          @click="automationHistory = true; panel = 'automation'">
          <Clock3 /><span class="truncate">定时计划 · {{ automationNotice.count }} 条未读 · {{ automationNotice.title }}</span>
        </Button>
        <Collapsible v-if="restartPausedWatchers && restartPausedWatchers.count > 0" v-model:open="restartBannerOpen" class="bot-overview-triage-shelf">
          <CollapsibleTrigger as-child>
            <Button id="bot-overview-restart-watchers" type="button" variant="ghost" class="bot-overview-triage-toggle">
              <Clock3 aria-hidden="true" />
              <span>重启待恢复盯盘</span>
              <span class="muted text-xs">{{ restartPausedWatchers.count }} 项待确认</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul class="bot-overview-triage-items">
              <li v-for="w in restartPausedWatchers.items" :key="w.id">
                <div class="min-w-0">
                  <strong>{{ w.title }}</strong>
                  <p class="muted text-xs">{{ w.kind }} · 截止 {{ formatTime(w.expiresAt) }}</p>
                </div>
                <div v-if="!readOnly" class="flex gap-1.5">
                  <Button type="button" size="sm" variant="outline" :disabled="proposalBusy" @click="handleRestartWatcherAction(w.id, 'resume')">恢复盯盘</Button>
                  <Button type="button" size="sm" variant="ghost" :disabled="proposalBusy" @click="handleRestartWatcherAction(w.id, 'stop')">关闭</Button>
                </div>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <Dialog :open="!!review && !readOnly && !dshWorkbenchView" @update:open="toggleMemoryReview">
          <DialogContent v-if="shownReview" @close-auto-focus="releaseReview" class="h-[640px] max-h-[85dvh] content-start overflow-y-auto">
            <DialogHeader>
              <DialogTitle>审核个人记忆 · {{ shownReview.proposal.assistantName }}</DialogTitle>
              <DialogDescription>请核对来源和适用范围。个人记忆仅供本助手单聊使用。</DialogDescription>
            </DialogHeader>
            <BotMemoryEditor v-model="shownReview.draft" :options="shownReview.config.options" :projects="projects" :busy="proposalBusy"
              @cancel="review = undefined" @save="confirmMemory" />
            <p v-if="reviewError" role="alert" class="text-xs text-destructive">{{ reviewError }}</p>
          </DialogContent>
        </Dialog>
        <!-- FR-03 & FR-07.1: Separate pending memory / project fact proposals group (NOT counted in attentionCount) -->
        <Collapsible v-if="pendingProposalCount > 0" v-model:open="proposalsGroupOpen" class="bot-overview-triage-shelf">
          <CollapsibleTrigger as-child>
            <Button type="button" variant="ghost" class="bot-overview-triage-toggle">
              <ListTodo aria-hidden="true" />
              <span>待审记忆 / 项目事实提案（不计入主待办角标）</span>
              <span class="muted text-xs">{{ pendingProposalCount }}</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul class="bot-overview-triage-items">
              <li v-for="m in pendingProposals?.memories ?? []" :key="`mem-${m.assistantId}-${m.memoryId}`">
                <div class="min-w-0">
                  <strong>个人记忆 · {{ m.assistantName }}（{{ m.topic }}）</strong>
                  <p class="muted text-xs">
                    {{ m.scope === 'assistant' ? '本助手通用' : m.projectId ? (projects.find(p => p.id === m.projectId)?.name ?? '工程不可用') + ' · 私用' : '范围待确认' }}
                    <span v-if="m.category"> · {{ categories[m.category] }}</span>
                    <span v-if="m.memoryRevision"> · v{{ m.memoryRevision }}</span>
                    <span v-if="m.legacy"> · 旧记忆</span>
                    <span v-if="m.reviewStatus === 'recheck'"> · 冲突待核对</span>
                    <span v-if="m.intent"> · {{ m.intent === 'forget' ? '建议遗忘' : '建议替代' }}</span>
                    <span v-if="m.sourceRefs?.length"> · {{ m.sourceRefs.length }} 条来源</span>
                  </p>
                  <p class="break-words text-xs">{{ m.text }}</p>
                </div>
                <div v-if="!readOnly && !dshWorkbenchView" class="flex gap-1.5">
                  <Button type="button" size="sm" variant="outline" :disabled="proposalBusy" @click="handleProposalMemory(m, 'confirm')">审核</Button>
                  <Button type="button" size="sm" variant="ghost" :disabled="proposalBusy" @click="handleProposalMemory(m, 'reject')">拒绝</Button>
                </div>
              </li>
              <li v-for="f in pendingProposals?.projectFacts ?? []" :key="`fact-${f.projectId}-${f.factId}`">
                <div class="min-w-0">
                  <strong>项目共享事实 · {{ f.projectName }}（{{ f.topic }}）</strong>
                  <p class="muted text-xs">{{ f.text }}</p>
                  <p v-if="f.replacementReason" class="muted text-xs">替代理由 · {{ f.replacementReason }}</p>
                </div>
                <div v-if="!readOnly" class="flex gap-1.5">
                  <Button v-if="f.experience || f.replacementReason" size="sm" variant="outline" :disabled="proposalBusy"
                    @click="proposalTarget={projectId:f.projectId,factId:f.factId}; panel='knowledge'">{{ f.experience ? '核对经验' : '核对替代' }}</Button>
                  <Button v-else type="button" size="sm" variant="outline" :disabled="proposalBusy" @click="handleProposalFact(f, 'confirm')">确认入库</Button>
                  <Button type="button" size="sm" variant="ghost" :disabled="proposalBusy" @click="handleProposalFact(f, 'reject')">拒绝</Button>
                </div>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <div class="bot-overview-board" :class="{ 'empty-board': noRecords }" v-flow-change="flowKey" data-flow-contained>
          <section v-for="section in sections" :key="section.id" class="bot-overview-section" :aria-labelledby="'bot-overview-' + section.id">
            <h3 :id="'bot-overview-' + section.id" class="bot-overview-section-heading" tabindex="-1">
              <span class="bot-overview-section-icon" :data-section="section.id">
                <component :is="sectionIcons[section.id]" :size="14" aria-hidden="true" />
              </span>
              <span>{{ section.label }}</span>
              <div v-if="section.id === 'recent' && filters.kind !== 'collaboration' && (recentArchivedCount || recentTab === 'archived')" class="bot-overview-recent-tabs" v-manual-tabs role="tablist" aria-label="近期结果视图切换">
                <button
                  type="button"
                  role="tab"
                  :aria-selected="recentTab === 'active'"
                  class="bot-overview-recent-tab"
                  :data-active="recentTab === 'active' || undefined"
                  @click="recentTab = 'active'"
                >
                  <span>近期</span>
                  <span class="tabular-nums">{{ recentActiveCount }}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="recentTab === 'archived'"
                  class="bot-overview-recent-tab"
                  :data-active="recentTab === 'archived' || undefined"
                  @click="recentTab = 'archived'"
                >
                  <span>已归档</span>
                  <span class="tabular-nums">{{ recentArchivedCount }}</span>
                </button>
              </div>
              <span v-else class="bot-overview-section-count tabular-nums">
                {{ section.rows.length }}<template v-if="section.id === 'attention' && isFiltered && totalAttention != null"> / {{ totalAttention }}</template>
              </span>
            </h3>

            <p v-if="!section.rows.length" class="bot-overview-empty">
              {{
                section.id === 'recent' && recentTab === 'archived'
                  ? (isFiltered ? '没有符合筛选条件的已归档记录' : '当前没有已归档的近期结果')
                  : (isFiltered ? '没有符合筛选条件的记录' : section.empty)
              }}
              <span v-if="section.id === 'recent' && recentTab === 'active' && isFiltered && filters.kind !== 'engineering' && filters.kind !== 'collaboration'"
                class="mt-1 block">更早的执行记录可在原会话或频道查看。</span>
            </p>

            <ul v-else class="bot-overview-list" role="list">
              <template v-for="row in section.rows" :key="row.id">
              <BotCollaborationCard v-if="row.kind === 'collaboration'" :row="row" :assistants="assistants"
                :timestamp="formatTime(row.collaboration.updatedAt)" :restricted="readOnly || stale"
                @history="showHistory" @trace="(id, focus) => emit('openDelegationTrace', id, focus)"
                @conversation="cid => emit('openDelegationConversation', cid, 'bot-overview-row-' + row.id)" />
              <BotOverviewTopicMenu v-else v-bind="topicMenu(row)"
                @open="emit('open', row.target, 'bot-overview-row-' + row.id, section.id)"
                @pin="emit('pin', $event)" @archive="emit('archive', $event)"
                @rename="(session, trigger) => emit('rename', session, trigger)">
              <li class="bot-overview-row" :data-flow-id="row.id" :style="{ '--flow-highlight': 'var(--workbench-action)' }" :data-flow-stage="section.id" :data-tone="row.tone" :data-archived="section.id === 'recent' && recentTab === 'archived' || undefined">
                <a :id="'bot-overview-row-' + row.id" :href="href(row.target)"
                  :aria-label="row.actionLabel + ' · ' + runTitle(row)" class="bot-overview-row-content"
                  @click.exact.prevent="emit('open', row.target, 'bot-overview-row-' + row.id, section.id)">
                  <header class="bot-overview-card-header">
                    <BotAvatar :avatar="row.botId ? assistants.get(row.botId)?.settings.avatar ?? overviewAvatars.get(row.botId) : undefined" :identity="row.botId ?? undefined" :size="28" />
                    <div class="min-w-0">
                      <strong>{{ row.botName }}</strong>
                      <span class="muted">{{ kindLabels[row.kind] }}</span>
                    </div>
                    <span class="bot-overview-status" :data-tone="row.tone">{{ row.stateLabel }}</span>
                  </header>
                  <div class="bot-overview-row-copy">
                    <span v-if="row.localOnly" class="bot-overview-local-tag">本入口待核对</span>
                    <span v-if="row.teamSync?.status === 'cached'" class="bot-overview-local-tag">团队同步待更新 · {{ formatTime(row.teamSync.readAt) }}</span>
                    <span v-if="row.unconsumedQueuedCount" class="bot-overview-local-tag">未消费队列 {{ row.unconsumedQueuedCount }} 条</span>
                    <span v-if="row.disagreementBadge" class="bot-overview-local-tag">{{ row.disagreementBadge }}</span>
                    <h4><MarkdownReading mode="summary" :source="runTitle(row)" /></h4>
                    <p v-if="row.description"><MarkdownReading mode="summary" :source="row.description" /></p>
                    <p v-if="row.context" class="bot-overview-row-context"><MarkdownReading mode="summary" :source="row.context" /></p>
                  </div>
                  <div class="bot-overview-row-meta">
                    <span v-if="row.ownerName">{{ row.ownerName }}</span>
                    <span>{{ row.projectName || '未关联工程' }}</span>
                    <span>{{ row.host }}</span>
                    <time v-if="row.updatedAt" :datetime="row.updatedAt">{{ formatTime(row.updatedAt) }}</time>
                  </div>
                </a>
                <div class="bot-overview-card-footer">
                  <a
                    :href="href(row.target)"
                    class="bot-overview-row-action"
                    @click.exact.prevent="emit('open', row.target, 'bot-overview-row-' + row.id, section.id)"
                  >
                    {{ row.actionLabel }}<ArrowUpRight :size="14" aria-hidden="true" />
                  </a>
                  <Button v-if="row.target.kind === 'conversation' && row.target.jobId" :id="'bot-run-' + row.id"
                    variant="ghost" size="sm" class="ms-auto h-7 shrink-0 px-2 text-xs" aria-haspopup="dialog"
                    @click="runId = row.id">本轮详情</Button>
                  <div v-if="section.id === 'attention' && row.stateCode === 'interrupted' && row.target.kind === 'conversation' && stoppedRound(row.target.state) && !readOnly && !dshWorkbenchView" class="bot-overview-card-actions">
                    <button type="button" class="bot-overview-card-icon-btn" data-danger="true"
                      title="从待办移除" aria-label="从待办移除" :disabled="!!cardBusyId || stale"
                      @click="dismissTarget = row"><Trash2 :size="14" aria-hidden="true" /></button>
                  </div>
                  <div v-if="section.id === 'recent' && !readOnly" class="bot-overview-card-actions">
                    <button
                      v-if="recentTab === 'active'"
                      type="button"
                      class="bot-overview-card-icon-btn"
                      title="归档卡片（可随时恢复）"
                      aria-label="归档卡片"
                      :disabled="cardBusyId === row.id"
                      @click="handleCardAction(row, 'archive')"
                    >
                      <Archive :size="14" aria-hidden="true" />
                    </button>
                    <button
                      v-else
                      type="button"
                      class="bot-overview-card-icon-btn"
                      title="恢复到近期结果"
                      aria-label="恢复到近期结果"
                      :disabled="cardBusyId === row.id"
                      @click="handleCardAction(row, 'restore')"
                    >
                      <ArchiveRestore :size="14" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      class="bot-overview-card-icon-btn"
                      data-danger="true"
                      title="从总览删除（不影响原话题）"
                      aria-label="从总览删除"
                      :disabled="cardBusyId === row.id"
                      @click="dismissTarget = row"
                    >
                      <Trash2 :size="14" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div v-if="!readOnly && row.inlineProposal?.kind === 'solo_readonly_question'" class="border-t border-border/60 px-3 py-2 text-xs">
                  <Button type="button" size="sm" variant="outline" @click="toggleInlineProposal(row)">
                    {{ openProposalRowId === row.id ? '收起原地提案卡' : '原地编辑并办理' }}
                  </Button>
                  <div v-if="openProposalRowId === row.id && row.inlineProposal.kind === 'solo_readonly_question'" class="mt-2 flex flex-wrap gap-2">
                    <Input v-model="inlineAnswerText" @contextmenu.stop class="flex-1" placeholder="输入答复内容（仅普通单聊只读轮支持原地答复）" />
                    <Button type="button" size="sm" :disabled="proposalBusy || !inlineAnswerText.trim()" @click="submitInlineAnswer(row)">原地提交答复</Button>
                  </div>
                </div>
              </li>
              </BotOverviewTopicMenu>
              </template>
            </ul>
          </section>
        </div>

        <p v-if="!items.length && !stale && !isFiltered && noRecords" class="bot-overview-footnote muted">
          <ListTodo :size="14" aria-hidden="true" />
          <span>暂无待办或运行记录。打开助手或频道开始会话，执行记录会出现在这里。</span>
        </p>
      </template>
    </div>

    <BotRunDetail v-if="run" :item="run" :stale="stale" :read-only="readOnly" :nearby="nearby"
      :avatar="run.botId ? assistants.get(run.botId)?.settings.avatar ?? overviewAvatars.get(run.botId) : undefined"
      @choose="runId = $event.id" @original="visitRun()" @work="visitRun" @close="runId = ''" />

    <Dialog :open="!!route.query.attention || !!recovery" @update:open="!$event && closeAction()">
      <DialogContent class="h-[520px] max-h-[82dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ recovery ? '核对中断状态' : pendingAction?.stateLabel || '核对待办' }}</DialogTitle>
          <DialogDescription>{{ pendingAction ? runTitle(pendingAction) : 'Bot 总览' }}</DialogDescription>
        </DialogHeader>
        <BotCloseout v-if="pendingAction || recovery" class="content-start overflow-auto overscroll-contain" :key="recovery || pendingAction?.id"
          :read-only="!!readOnly || !!stalled || !!stale" :item="pendingAction" :recovery-id="recovery"
          :projects="projects" @refresh="emit('refresh')" @done="closeAction(); emit('refresh')" />
        <p v-else role="status">{{ loading ? '正在核对…' : '该待办已处理或当前不可访问。' }}</p>
      </DialogContent>
    </Dialog>
    <Dialog :open="Boolean(dismissTarget)" @update:open="!$event && (dismissTarget = null)">
      <DialogContent class="sm:max-w-[420px]" @close-auto-focus="releaseDismissal">
        <DialogHeader>
          <DialogTitle>{{ shownDismissal?.section === 'attention' ? '从待办移除这条提醒？' : '从总览删除这条记录？' }}</DialogTitle>
          <DialogDescription v-if="shownDismissal?.section === 'attention'">
            移除后不再提醒，原轮仍显示已中断。如有待核实的写入，请在原话题核对。此操作不会标记为已核对。
          </DialogDescription>
          <DialogDescription v-else>
            此操作仅从总览视图永久隐藏该卡片，原话题聊天记录、执行追踪与工程审计数据都会完整保留。
          </DialogDescription>
        </DialogHeader>
        <p v-if="shownDismissal?.title" class="rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground break-words">
          {{ runTitle(shownDismissal) }}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" @click="dismissTarget = null">取消</Button>
          <Button type="button" variant="destructive" size="sm" @click="confirmDismissCard">{{ shownDismissal?.section === 'attention' ? '确认移除' : '确认删除' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Sheet :open="!!panel" @update:open="!$event && closePanel()">
      <SheetContent v-if="panel" side="right" @close-auto-focus="restoreNotesFocus" class="bot-domain-sheet flex w-full flex-col gap-0 p-0 sm:max-w-[780px]">
        <SheetHeader class="border-b border-border py-4 pr-12 pl-4 text-start">
          <SheetTitle class="text-base font-semibold">{{ titles[panel][0] }}</SheetTitle>
          <SheetDescription class="text-xs">{{ titles[panel][1] }}</SheetDescription>
        </SheetHeader>
        <div class="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-2.5 md:p-4">
          <template v-if="panel === 'automation'">
            <BotAutomationPanel v-if="!readOnly && !dshWorkbenchView" :subscription-id="subscriptionId"
              :show-history="automationHistory" @leave="closePanel" @updated="emit('refresh')">
              <BotSubscriptions :projects="projects" :focus-id="subscriptionId" :read-only="false" @refresh-overview="emit('refresh')" />
            </BotAutomationPanel>
            <BotSubscriptions v-else :projects="projects" :focus-id="subscriptionId" read-only />
          </template>
          <BotKnowledge v-else-if="panel === 'knowledge'" :proposal-target="proposalTarget"
            :assistants="assistants" :projects="projects" :bots="bots" :read-only="Boolean(readOnly || dshWorkbenchView)"
            @refresh-overview="emit('refresh')" @navigate-search-hit="handleSearchHitNavigate" />
          <BotNoteHistory v-else target-kind="conversation" :read-only="Boolean(readOnly || dshWorkbenchView)" @changed="emit('refresh')" />
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>

<style>
.bot-overview-board.empty-board { flex:0 0 auto; }
.bot-overview-board.empty-board .bot-overview-section { min-block-size: 116px; }
.bot-overview-row[data-flow-id] { outline:2px solid transparent; outline-offset:-2px; }
@media (width < 720px), (pointer: coarse) {
  .bot-domain-sheet > button {
    min-height: 44px;
    min-width: 44px;
  }
  .bot-domain-sheet > button {
    display: grid;
    place-items: center;
    top: 4px;
    right: 4px;
  }
}
</style>
