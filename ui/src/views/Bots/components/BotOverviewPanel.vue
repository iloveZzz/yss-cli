<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Archive, ArchiveRestore, ArrowUpRight, CircleAlert, CircleCheck, Clock3, GitBranch, GitMerge, Inbox, ListTodo, RotateCcw, SlidersHorizontal, Trash2 } from '@lucide/vue'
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
  submitOverviewSignL1Draft,
  updateOverviewCardState,
  type BotOverviewItem, type BotOverviewKind, type BotOverviewSection, type BotOverviewSnapshot, type BotOverviewTarget, type BotOverviewTriageOnlyItem, type BotSearchHit, type Assistant, type ConversationSummary,
} from '@/services/workbench-bots'
import { readAutomationAttention } from '@/services/workbench-automation'
import { matchesOverview } from '../schemas/overview-filter'
import BotAvatar from './BotAvatar.vue'
import BotOverviewTopicMenu from './BotOverviewTopicMenu.vue'
import BotMemoryEditor from './BotMemoryEditor.vue'
import { categories, memoryDraft, type MemoryChange, type MemoryDraft } from '../schemas/memory'
import BotDelegationOverviewPanel from './BotDelegationOverviewPanel.vue'
import BotIterationWorkspace from './BotIterationWorkspace.vue'
import { overviewDestination, type OverviewFilters, type OverviewPosition } from '@/domains/bot'

const route = useRoute()
const router = useRouter()

const props = defineProps<{
  items: BotOverviewItem[]
  sessions: ReadonlyMap<string, ConversationSummary>
  sessionBlocked: (id: string) => boolean
  archivedRecent?: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  restartPausedWatchers?: BotOverviewSnapshot['restartPausedWatchers']
  pendingProposals?: BotOverviewSnapshot['pendingProposals']
  readOnly?: boolean
  stalled?: boolean
  totalAttention: number | null
  matterCount?: number
  assistants: ReadonlyMap<string, Assistant>
  bots: BotOverviewSnapshot['bots']
  projects: Array<{ id: string; name: string; rootPath?: string }>
  loading: boolean
  error: string
  stale: boolean
  lastReadAt: string
}>()

const overviewAvatars = computed(() => new Map(props.bots.map(bot => [bot.id, bot.avatar])))

const filters = defineModel<OverviewFilters>('filters', { required: true })
const triageOpen = defineModel<boolean>('triageOpen', { required: true })
const iterationDrawerOpen = defineModel<boolean>('iterationDrawerOpen', { default: false })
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
watch(iterationDrawerOpen, open => {
  if (!open) {
    proposalTarget.value = undefined
    automationHistory.value = false
    void refreshAutomation()
  }
})

const emit = defineEmits<{
  open: [target: BotOverviewTarget, trigger: string, section?: BotOverviewSection]
  pin: [session: ConversationSummary]
  rename: [session: ConversationSummary, trigger?: HTMLElement]
  archive: [session: ConversationSummary]
  openDelegationTrace: [traceId: string, focusDelegationId?: string]
  openDelegationConversation: [conversationId: string]
  openMatter: [conversationId: string, matterId: string]
  refresh: []
  resetFilters: []
}>()

const overviewViewTab = shallowRef<'todo' | 'delegations'>(
  route.query.overviewTab === 'delegations' ? 'delegations' : 'todo',
)
watch(
  () => route.query.overviewTab,
  (val) => {
    overviewViewTab.value = val === 'delegations' ? 'delegations' : 'todo'
  },
)
function selectOverviewTab(tab: 'todo' | 'delegations') {
  if (tab === overviewViewTab.value) return
  overviewViewTab.value = tab
  const nextQuery = { ...route.query }
  if (tab === 'delegations') nextQuery.overviewTab = 'delegations'
  else delete nextQuery.overviewTab
  delete nextQuery.worktrees
  void router.replace({ query: nextQuery })
}

const region = useTemplateRef<HTMLElement>('overviewRegion')

const kindLabels: Record<BotOverviewKind, string> = {
  conversation: '助手会话',
  channel: '频道',
  engineering: '工程交付',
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

function matchesItem(item: { botId: string | null; projectId: string | null; kind: string }) {
  return matchesOverview(filters.value, item)
}

const matched = computed(() => props.items.filter(matchesItem))
const matchedArchivedRecent = computed(() => (props.archivedRecent ?? []).filter(matchesItem))
const recentTab = defineModel<'active' | 'archived'>('recentTab', { required: true })
const cardBusyId = shallowRef<string | null>(null)
const cardFeedback = shallowRef<{ text: string; undoId?: string; isError?: boolean } | null>(null)
const dismissTarget = shallowRef<BotOverviewItem | null>(null)
const { displayed: dismissTitle, release: releaseTitle } = useDialogSnapshot(() => dismissTarget.value?.title)

const recentActiveCount = computed(() => matched.value.filter(row => row.section === 'recent').length)
const recentArchivedCount = computed(() => matchedArchivedRecent.value.length)

const sections = computed(() => sectionDefs.map(section => ({
  ...section,
  rows: section.id === 'recent' && recentTab.value === 'archived'
    ? matchedArchivedRecent.value
    : matched.value.filter(row => row.section === section.id),
})))

function topicMenu(row: BotOverviewItem) {
  const session = row.target.kind === 'conversation' ? props.sessions.get(row.target.conversationId) : undefined
  return {
    session,
    triggerId: 'bot-overview-row-' + row.id,
    manageable: !!session && !props.readOnly && props.assistants.has(session.ownerId),
    blocked: !session || props.stale || !!cardBusyId.value || props.sessionBlocked(session.id),
  }
}

async function handleCardAction(row: BotOverviewItem, action: 'archive' | 'restore' | 'dismiss') {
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
      cardFeedback.value = { text: '已从总览视图移除该卡片，原话题与审计记录均已保留。' }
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
  await handleCardAction(target, 'dismiss')
}

const visibleTriageOnly = computed(() =>
  props.triageOnly.filter(item => matchesItem({ botId: item.botId, projectId: item.projectId, kind: 'engineering' })),
)

const firstLoadFailed = computed(() => Boolean(props.error) && !props.stale && props.totalAttention === null)

function handleSearchHitNavigate(hit: BotSearchHit) {
  iterationDrawerOpen.value = false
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
  if (hit.deliveryId && hit.specId) {
    emit('open', {
      kind: 'engineering',
      deliveryId: hit.deliveryId,
      specId: hit.specId,
      frozenId: null,
      mandateId: null,
      queueItemId: null,
      requestId: null,
      view: 'task',
    }, 'bot-search-hit-' + hit.id, 'recent')
  }
}

const proposalBusy = ref(false)
const proposalNotice = ref('')
const proposalError = ref('')
const openProposalRowId = ref<string | null>(null)
const inlineAnswerText = ref('')
const inlineDraftGoal = ref('')
const inlineDraftPaths = ref('')
const inlineDraftRounds = ref(3)
const inlineDraftVerifiers = ref<string[]>([])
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
  inlineDraftGoal.value = row.description || ''
  inlineDraftPaths.value = row.inlineProposal?.suggestedAllowedPaths?.join(', ') ?? ''
  inlineDraftRounds.value = row.inlineProposal?.recommendedBudget?.maxRounds ?? 3
  inlineDraftVerifiers.value = (row.inlineProposal?.availableVerifiers ?? []).slice(0, 1).map(v => v.id)
}

function toggleInlineVerifier(verifierId: string) {
  if (inlineDraftVerifiers.value.includes(verifierId)) {
    inlineDraftVerifiers.value = inlineDraftVerifiers.value.filter(id => id !== verifierId)
  } else {
    inlineDraftVerifiers.value = [...inlineDraftVerifiers.value, verifierId]
  }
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

async function submitInlineDraftSign(row: BotOverviewItem) {
  if (!row.inlineProposal || row.inlineProposal.kind !== 'l1_draft') return
  const availableVerifiers = row.inlineProposal.availableVerifiers ?? []
  if (availableVerifiers.length === 0) {
    proposalError.value = '该工程尚未配置受控验证项，禁止签发 Mandate；请先前往工程任务页配置验证器。'
    return
  }
  if (inlineDraftVerifiers.value.length === 0) {
    proposalError.value = '请至少勾选 1 项必跑受控验证项后再签发 Mandate。'
    return
  }
  proposalBusy.value = true
  proposalError.value = ''
  try {
    const paths = inlineDraftPaths.value.split(',').map(s => s.trim()).filter(Boolean)
    const effectivePaths = paths.length ? paths : (row.inlineProposal.suggestedAllowedPaths ?? [])
    await submitOverviewSignL1Draft({
      draftId: row.inlineProposal.targetId,
      expectedRevision: row.inlineProposal.revision,
      ...(inlineDraftGoal.value.trim() ? { goalSummary: inlineDraftGoal.value.trim() } : {}),
      ...(effectivePaths.length ? { suggestedAllowedPaths: effectivePaths } : {}),
      recommendedBudget: {
        maxRounds: inlineDraftRounds.value,
        maxActiveDurationMinutes: row.inlineProposal.recommendedBudget?.maxActiveDurationMinutes ?? 20,
      },
      mandateIssue: {
        ...(row.inlineProposal.deliveryId ? { deliveryId: row.inlineProposal.deliveryId } : {}),
        writePaths: effectivePaths,
        requiredVerifierIds: inlineDraftVerifiers.value,
        budget: {
          maxRounds: inlineDraftRounds.value,
          maxActiveDurationMs: (row.inlineProposal.recommendedBudget?.maxActiveDurationMinutes ?? 20) * 60 * 1000,
        },
      },
    })
    openProposalRowId.value = null
    proposalNotice.value = '已通过必跑受控验证与门禁核验，原地签发不可变 Mandate。'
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
  const heading = document.getElementById(section ? 'bot-overview-' + section : 'bot-overview-title')
  const original = trigger ? document.getElementById(trigger) : null
  const row = !section || heading?.parentElement?.contains(original) ? original : null
  const target = row || (trigger?.startsWith('bot-overview-triage-') && document.getElementById('bot-overview-triage-toggle'))
    || heading || document.getElementById('bot-overview-title')
  if (row?.id === 'bot-overview-restart-watchers') restartBannerOpen.value = true
  if (!row || !saved?.columnScroll) target?.scrollIntoView({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}

function href(target: BotOverviewTarget) {
  return router.resolve(overviewDestination(target)).href
}

function triageDestination(deliveryId: string, specId: string): BotOverviewTarget {
  return { kind: 'engineering', deliveryId, specId, frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' }
}

defineExpose({ readScroll, focusPosition })
</script>

<template>
  <nav v-if="overviewViewTab === 'todo'" class="board-shortcuts" aria-label="定位总览分区">
    <Button v-for="section in sectionDefs" :key="section.id" type="button" size="sm" variant="ghost"
      @click="focusPosition(section.id)">{{ section.label }}</Button>
  </nav>
  <div ref="overviewRegion" v-scroll-edges class="bot-overview-scroll scroll-fade-y">
    <div class="bot-overview-page">
      <header class="bot-overview-heading">
        <div>
          <h2 id="bot-overview-title" tabindex="-1">总览</h2>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="bot-overview-recent-tabs" style="margin-inline-start: 0" role="tablist" aria-label="总览视图切换">
            <button
              type="button"
              class="bot-overview-recent-tab"
              role="tab"
              :data-active="overviewViewTab === 'todo' || undefined"
              :aria-selected="overviewViewTab === 'todo'"
              @click="selectOverviewTab('todo')"
            >
              总览待办
            </button>
            <button
              type="button"
              class="bot-overview-recent-tab"
              role="tab"
              :data-active="overviewViewTab === 'delegations' || undefined"
              :aria-selected="overviewViewTab === 'delegations'"
              @click="selectOverviewTab('delegations')"
            >
              <GitBranch :size="12" aria-hidden="true" />
              <span>跨 Bot 委派记录</span>
            </button>
          </div>
          <Button v-if="overviewViewTab === 'todo'" type="button" variant="outline" size="sm" :disabled="loading" @click="emit('refresh')">
            <RotateCcw aria-hidden="true" /><span>刷新</span>
          </Button>
        </div>
      </header>

      <slot v-if="overviewViewTab === 'todo'" name="matters" />
      <BotDelegationOverviewPanel
        v-if="overviewViewTab === 'delegations'"
        :assistants="assistants"
        :bots="bots"
        :read-only="readOnly"
        :stalled="stalled"
        @open-matter="(id, matterId) => emit('openMatter', id, matterId)"
        @open-trace="(traceId, focusId) => emit('openDelegationTrace', traceId, focusId)"
        @open-conversation="cid => emit('openDelegationConversation', cid)"
      />

      <LoadingSkeleton v-else-if="loading && totalAttention === null && !error" variant="text" :rows="4" label="正在读取 Bot 总览" />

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
                <SelectItem v-for="bot in bots" :key="bot.id" :value="bot.id">
                  {{ bot.title ? `${bot.name} · ${bot.title}` : bot.name }}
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
                <SelectItem v-for="(label, kind) in kindLabels" :key="kind" :value="kind">{{ label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="isFiltered" class="bot-overview-filter-result">
            <span aria-live="polite">匹配 {{ sections.reduce((sum, item) => sum + item.rows.length, 0) }} 项（待办 {{ sections[0]?.rows.length ?? 0 }}）</span>
            <Button type="button" variant="ghost" size="sm" @click="emit('resetFilters')">清除筛选</Button>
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
          @click="automationHistory = true; iterationDrawerOpen = true">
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
          <DialogContent v-if="shownReview" @close-auto-focus="releaseReview" class="max-h-[85vh] overflow-y-auto">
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
                    @click="proposalTarget={projectId:f.projectId,factId:f.factId}; iterationDrawerOpen=true">{{ f.experience ? '核对经验' : '核对替代' }}</Button>
                  <Button v-else type="button" size="sm" variant="outline" :disabled="proposalBusy" @click="handleProposalFact(f, 'confirm')">确认入库</Button>
                  <Button type="button" size="sm" variant="ghost" :disabled="proposalBusy" @click="handleProposalFact(f, 'reject')">拒绝</Button>
                </div>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <Collapsible v-if="visibleTriageOnly.length" v-model:open="triageOpen" class="bot-overview-triage-shelf">
          <CollapsibleTrigger as-child>
            <Button type="button" variant="ghost" id="bot-overview-triage-toggle" class="bot-overview-triage-toggle">
              <GitMerge aria-hidden="true" />
              <span>工程分诊</span>
              <span class="muted text-xs">{{ visibleTriageOnly.length }}</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul class="bot-overview-triage-items">
              <li v-for="entry in visibleTriageOnly" :key="entry.deliveryId">
                <div class="min-w-0">
                  <strong>{{ entry.title }}</strong>
                  <p class="muted text-xs">
                    {{ entry.projectName || '未关联工程' }} · MR {{ entry.triage.mergeRequest }}<template v-if="entry.triage.latestTitle"> · {{ entry.triage.latestTitle }}</template><template v-if="entry.triage.checkedAt"> · 最近核对 {{ formatTime(entry.triage.checkedAt) }}</template><template v-if="entry.triage.stale"> · 待更新</template>
                  </p>
                </div>
                <Button as-child size="sm" variant="outline">
                  <a :id="'bot-overview-triage-' + entry.deliveryId" :href="href(triageDestination(entry.deliveryId, entry.specId))"
                    @click.exact.prevent="emit('open', triageDestination(entry.deliveryId, entry.specId), 'bot-overview-triage-' + entry.deliveryId)">
                    查看原分诊<ArrowUpRight aria-hidden="true" />
                  </a>
                </Button>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <div class="bot-overview-board">
          <section v-for="section in sections" :key="section.id" class="bot-overview-section" :aria-labelledby="'bot-overview-' + section.id">
            <h3 :id="'bot-overview-' + section.id" class="bot-overview-section-heading" tabindex="-1">
              <span class="bot-overview-section-icon" :data-section="section.id">
                <component :is="sectionIcons[section.id]" :size="14" aria-hidden="true" />
              </span>
              <span>{{ section.label }}</span>
              <div v-if="section.id === 'recent'" class="bot-overview-recent-tabs" role="tablist" aria-label="近期结果视图切换">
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
              <span v-else class="bot-overview-section-count tabular-nums">{{ section.rows.length }}</span>
            </h3>

            <p v-if="!section.rows.length" class="bot-overview-empty">
              {{
                section.id === 'recent' && recentTab === 'archived'
                  ? (isFiltered ? '没有符合筛选条件的已归档记录' : '当前没有已归档的近期结果')
                  : (isFiltered ? '没有符合筛选条件的记录' : section.empty)
              }}
            </p>

            <ul v-else class="bot-overview-list" role="list">
              <BotOverviewTopicMenu v-for="row in section.rows" :key="row.id" v-bind="topicMenu(row)"
                @open="emit('open', row.target, 'bot-overview-row-' + row.id, section.id)"
                @pin="emit('pin', $event)" @archive="emit('archive', $event)"
                @rename="(session, trigger) => emit('rename', session, trigger)">
              <li class="bot-overview-row" :data-tone="row.tone" :data-archived="section.id === 'recent' && recentTab === 'archived' || undefined">
                <a :id="'bot-overview-row-' + row.id" :href="href(row.target)"
                  :aria-label="row.actionLabel + ' · ' + row.title" class="bot-overview-row-content"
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
                    <h4><MarkdownReading mode="summary" :source="row.title" /></h4>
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
                <!-- FR-03: Inline editable proposal card strictly limited to solo read-only question & L1-Draft -->
                <div v-if="!readOnly && row.inlineProposal" class="border-t border-border/60 px-3 py-2 text-xs">
                  <Button type="button" size="sm" variant="outline" @click="toggleInlineProposal(row)">
                    {{ openProposalRowId === row.id ? '收起原地提案卡' : '原地编辑并办理' }}
                  </Button>
                  <div v-if="openProposalRowId === row.id && row.inlineProposal.kind === 'solo_readonly_question'" class="mt-2 flex flex-wrap gap-2">
                    <Input v-model="inlineAnswerText" @contextmenu.stop class="flex-1" placeholder="输入答复内容（仅普通单聊只读轮支持原地答复）" />
                    <Button type="button" size="sm" :disabled="proposalBusy || !inlineAnswerText.trim()" @click="submitInlineAnswer(row)">原地提交答复</Button>
                  </div>
                  <div v-else-if="openProposalRowId === row.id && row.inlineProposal.kind === 'l1_draft'" class="mt-2 space-y-2.5">
                    <div class="grid gap-2 sm:grid-cols-2">
                      <div class="rounded border border-border/60 bg-muted/40 p-2">
                        <div class="font-medium">已采用 Spec 条款</div>
                        <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ row.inlineProposal.adoptedSpecClauses?.join('\n') || '（沿用当前 Spec 权威条款）' }}</p>
                      </div>
                      <div class="rounded border border-border/60 bg-muted/40 p-2">
                        <div class="font-medium">不可信外部摘录（仅作信息）</div>
                        <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ row.inlineProposal.untrustedExternalExcerpts?.join('\n') || '（无外部摘录）' }}</p>
                      </div>
                    </div>
                    <div v-if="row.inlineProposal.teamContext" class="rounded border border-border/60 bg-muted/30 px-2.5 py-1.5">
                      <span class="font-medium">Wave 2 团队绑定状态：</span>
                      <span v-if="row.inlineProposal.teamContext.online">在线已绑定（binding: {{ row.inlineProposal.teamContext.bindingId }}）</span>
                      <span v-else class="text-amber-700 dark:text-amber-300">未持有在线 bindingId，请返回原工程任务核对团队绑定</span>
                    </div>
                    <Input v-model="inlineDraftGoal" placeholder="微调目标摘要" />
                    <div class="flex flex-wrap gap-2">
                      <Input v-model="inlineDraftPaths" class="flex-1" placeholder="写入白名单路径（逗号分隔，必填非空）" />
                      <Input v-model.number="inlineDraftRounds" type="number" min="1" max="24" class="w-24" aria-label="最大轮次" />
                    </div>
                    <div class="rounded border border-border/60 p-2">
                      <div class="font-medium">必跑受控验证项（须显式勾选至少 1 项）</div>
                      <template v-if="(row.inlineProposal.availableVerifiers ?? []).length > 0">
                        <div class="mt-1.5 flex flex-wrap gap-3">
                          <label v-for="v in row.inlineProposal.availableVerifiers" :key="v.id" class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" :checked="inlineDraftVerifiers.includes(v.id)" @change="toggleInlineVerifier(v.id)" />
                            <span>{{ v.name }}</span>
                            <span class="muted">({{ v.id }})</span>
                          </label>
                        </div>
                      </template>
                      <div v-else class="mt-1 flex flex-wrap items-center justify-between gap-2 text-amber-700 dark:text-amber-300">
                        <span>该工程尚未配置可用受控验证项，已禁止原地签发。</span>
                        <Button type="button" size="sm" variant="outline" @click="emit('open', row.target, 'bot-overview-verifier-guide-' + row.id, section.id)">前往配置验证器</Button>
                      </div>
                    </div>
                    <div class="flex flex-wrap justify-end gap-2">
                      <Button type="button" size="sm" :disabled="proposalBusy || (row.inlineProposal.availableVerifiers ?? []).length === 0 || inlineDraftVerifiers.length === 0" @click="submitInlineDraftSign(row)">
                        显式签发 Mandate
                      </Button>
                    </div>
                  </div>
                </div>
                <div v-if="row.triage && row.target.kind === 'engineering'" class="bot-overview-row-triage">
                  <GitMerge :size="14" aria-hidden="true" />
                  <span class="min-w-0 flex-1">
                    MR {{ row.triage.mergeRequest }} · {{ row.triage.itemCount }} 条建议<template v-if="row.triage.latestTitle"> · {{ row.triage.latestTitle }}</template><template v-if="row.triage.checkedAt"> · 最近核对 {{ formatTime(row.triage.checkedAt) }}</template><template v-if="row.triage.stale"> · 待更新</template>
                  </span>
                  <Button as-child variant="ghost" size="sm">
                    <a :id="'bot-overview-row-' + row.id + '-triage'" :href="href(triageDestination(row.target.deliveryId, row.target.specId))"
                      @click.exact.prevent="emit('open', triageDestination(row.target.deliveryId, row.target.specId), 'bot-overview-row-' + row.id + '-triage', section.id)">
                      查看原分诊
                    </a>
                  </Button>
                </div>
              </li>
              </BotOverviewTopicMenu>
            </ul>
          </section>
        </div>

        <p v-if="!items.length && !triageOnly.length && !matterCount" class="bot-overview-footnote muted">
          <ListTodo :size="14" aria-hidden="true" />
          <span>当前没有待办或运行记录。可从左栏打开助手或频道，也可从顶栏打开工程任务。</span>
        </p>
      </template>
    </div>

    <Dialog :open="Boolean(dismissTarget)" @update:open="!$event && (dismissTarget = null)">
      <DialogContent class="sm:max-w-[420px]" @close-auto-focus="releaseTitle">
        <DialogHeader>
          <DialogTitle>从总览删除这条记录？</DialogTitle>
          <DialogDescription>
            此操作仅从总览视图永久隐藏该卡片，原话题聊天记录、执行追踪与工程审计数据都会完整保留。
          </DialogDescription>
        </DialogHeader>
        <p v-if="dismissTitle" class="rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground break-words">
          {{ dismissTitle }}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" @click="dismissTarget = null">取消</Button>
          <Button type="button" variant="destructive" size="sm" @click="confirmDismissCard">确认删除</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Sheet v-model:open="iterationDrawerOpen">
      <SheetContent side="right" class="iteration-drawer flex w-full flex-col gap-0 p-0 sm:max-w-[780px]">
        <SheetHeader class="border-b border-border py-4 pr-12 pl-4 text-start">
          <SheetTitle class="text-base font-semibold">治理与协同工具</SheetTitle>
          <SheetDescription class="text-xs">
            闭环与基线、定时计划与授权、轻量盯盘、协同复核、项目事实与全文检索、记忆治理
          </SheetDescription>
        </SheetHeader>
        <div class="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-2.5 md:p-4">
          <BotIterationWorkspace
            :automation-history="automationHistory"
            :proposal-target="proposalTarget"
            @leave="iterationDrawerOpen = false"
            :assistants="assistants"
            :projects="projects"
            :bots="bots"
            :read-only="Boolean(readOnly)"
            @refresh-overview="emit('refresh')"
            @navigate-search-hit="handleSearchHitNavigate"
          />
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>

<style>
@media (width < 720px), (pointer: coarse) {
  .iteration-drawer .bot-ui-tab,
  .iteration-drawer > button {
    min-height: 44px;
    min-width: 44px;
  }
  .iteration-drawer > button {
    display: grid;
    place-items: center;
    top: 4px;
    right: 4px;
  }
}
</style>
