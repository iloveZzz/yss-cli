<script setup lang="ts">
import { vManualTabs } from '@/hooks/useManualTabs'
import BotWorktreeManager from './BotWorktreeManager.vue'
import { computed, nextTick, onScopeDispose, shallowRef, watch } from 'vue'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  History,
  Loader2,
  RotateCcw,
  Square,
} from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { dateLabel, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { useBoardRound } from '@/features/acceptance-board'
import type { BoardRound } from '@/services/acceptance-board'
import { botPermissionLabels, type Assistant } from '@/services/workbench-bots'
import {
  cancelDelegation,
  DELEGATION_STATUS_LABELS,
  delegationStatusTone,
  formatDelegationDuration,
  getDelegationReplyPage,
  getDelegationTrace,
  reconcileUnverifiableDelegation,
  retryDelegation,
  type DelegationTraceTreeResponse,
  type DelegationTreeNodeView,
} from '@/services/workbench-delegation'
import FlowPlayback, { type FlowEvent } from '@/components/workflow/FlowPlayback.vue'
import BotAvatar from './BotAvatar.vue'
import BotDelegationReconcile from './BotDelegationReconcile.vue'
import BotWorktreeResults from './BotWorktreeResults.vue'
import DelegationMarkdown from './DelegationMarkdown.vue'
import BotDelegationReceipt from './BotDelegationReceipt.vue'

const props = defineProps<{
  open: boolean
  traceId: string | null
  focusDelegationId?: string | null
  assistants: ReadonlyMap<string, Assistant>
  stalled?: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  openConversation: [conversationId: string]
  openMatter: [conversationId: string, matterId: string]
  work: [round: BoardRound]
  changed: []
}>()

const loading = shallowRef(false)
const error = shallowRef('')
const trace = shallowRef<DelegationTraceTreeResponse | null>(null)
const selectedId = shallowRef<string | null>(null)
const detailTab = shallowRef<'output' | 'brief' | 'files' | 'attempts'>('output')
const actionBusy = shallowRef(false)
const actionError = shallowRef('')
const replyLoading = shallowRef(false)
const replyError = shallowRef('')
const replyText = shallowRef('')
const replyHasMore = shallowRef(false)
const replyNextOffset = shallowRef<number | null>(null)
const replyLoadedForId = shallowRef<string | null>(null)
const copiedReceipt = shallowRef(false)
const replyAttempt = shallowRef<number>()
let replyRead: AbortController | undefined
let traceRead: AbortController | undefined
onScopeDispose(() => {
  traceRead?.abort()
  replyRead?.abort()
  clearTimeout(copyTimer)
})
let copyTimer: ReturnType<typeof setTimeout> | undefined

interface FlatTreeItem {
  node: DelegationTreeNodeView
  depth: number
}

const flatNodes = computed<FlatTreeItem[]>(() => {
  const out: FlatTreeItem[] = []
  const visit = (nodes: DelegationTreeNodeView[], depth: number) => {
    for (const n of nodes) {
      out.push({ node: n, depth })
      if (n.children.length > 0) visit(n.children, depth + 1)
    }
  }
  if (trace.value) visit(trace.value.roots, 0)
  return out
})

const selectedNode = computed<DelegationTreeNodeView | null>(() => {
  const hit = flatNodes.value.find(item => item.node.task.id === selectedId.value)
  return hit?.node ?? null
})

// Only the exact initiating channel round can establish a task/acceptance link.
// In a nested call the selected assistant need not be the initiating assistant.
const origin = computed(() => {
  const selected = selectedNode.value
  if (!props.open || props.readOnly || expired.value || dshWorkbenchView.value || error.value ||
      !selected?.canViewTrace || selected.maskedUnauthorized || selected.task.sourceTombstone) return
  const root = trace.value?.roots.find(({ task, maskedUnauthorized }) =>
    !maskedUnauthorized && !task.parentDelegationId && !task.sourceTombstone &&
    task.parentJobId === selected.task.rootJobId && task.parentConversationId === selected.task.rootConversationId)
  const task = root?.task
  if (!task?.parentChannelId || !task.callerAssistantId || !task.rootJobId || !task.rootConversationId) return
  return { channel: task.parentChannelId, conversation: task.rootConversationId, job: task.rootJobId, bot: task.callerAssistantId }
})
const { round, loading: checking, failed: checkFailed, reload } = useBoardRound(origin, () => selectedNode.value?.task.updatedAt)

let traceTrigger: HTMLElement | null = null
function restoreTraceTrigger(event: Event) {
  if (traceTrigger?.isConnected) {
    event.preventDefault()
    traceTrigger.focus({ preventScroll: true })
  }
  traceTrigger = null
}

async function loadTrace() {
  if (!props.open || !props.traceId || props.readOnly) return
  traceRead?.abort()
  const read = traceRead = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const res = await getDelegationTrace(props.traceId, read.signal)
    if (read.signal.aborted) return
    if (res.traceId !== props.traceId) throw new Error('协作记录已变化，请重新打开。')
    trace.value = res
    const focus = selectedId.value || props.focusDelegationId
    if (focus) {
      if (!flatNodes.value.some(({ node }) => node.task.id === focus && !node.maskedUnauthorized)) {
        trace.value = null
        throw new Error('指定的协作已不可见，请返回核对原记录。')
      }
      selectedId.value = focus
    } else {
      selectedId.value = flatNodes.value[0]?.node.task.id ?? null
    }
  } catch (cause) {
    if (!read.signal.aborted) {
      trace.value = null
      error.value = errorMessage(cause)
    }
  } finally {
    if (!read.signal.aborted) loading.value = false
  }
}

watch(
  () => [props.open, props.traceId, props.focusDelegationId, props.readOnly],
  ([isOpen]) => {
    traceRead?.abort()
    replyRead?.abort()
    replyLoading.value = false
    trace.value = null
    selectedId.value = null
    if (isOpen) {
      const trigger = document.activeElement
      if (trigger instanceof HTMLElement && trigger !== document.body) traceTrigger = trigger
      actionError.value = ''
      detailTab.value = 'output'
      replyText.value = ''
      replyHasMore.value = false
      replyNextOffset.value = null
      replyLoadedForId.value = null
      void loadTrace()
    }
  },
  { immediate: true },
)

watch([() => selectedNode.value?.task.id, () => selectedNode.value?.task.attemptCount, () => selectedNode.value?.maskedUnauthorized], () => {
  copiedReceipt.value = false
  replyRead?.abort()
  replyLoading.value = false
  replyAttempt.value = undefined
  detailTab.value = 'output'
  replyText.value = ''
  replyError.value = ''
  replyHasMore.value = false
  replyNextOffset.value = null
  replyLoadedForId.value = null
})

function onTreeKeydown(event: KeyboardEvent) {
  if (!flatNodes.value.length) return
  const idx = flatNodes.value.findIndex(item => item.node.task.id === selectedNode.value?.task.id)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    const next = flatNodes.value[Math.min(flatNodes.value.length - 1, Math.max(0, idx + 1))]
    if (next) selectedId.value = next.node.task.id
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    const prev = flatNodes.value[Math.max(0, idx - 1)]
    if (prev) selectedId.value = prev.node.task.id
  } else return
  const nav = event.currentTarget as HTMLElement
  void nextTick(() => nav.querySelector<HTMLElement>('[data-selected]')?.focus())
}

function statusPillClass(status: DelegationTreeNodeView['task']['status']): string {
  switch (delegationStatusTone(status)) {
    case 'active':
      return 'bg-[#e8f1fc] text-[#1d5bbf] dark:bg-blue-500/15 dark:text-blue-300'
    case 'warning':
      return 'bg-[#fdf2dc] text-[#9a5b08] dark:bg-amber-500/15 dark:text-amber-300'
    case 'danger':
      return 'bg-[#fce8e9] text-[#b3262e] dark:bg-red-500/15 dark:text-red-300'
    case 'success':
      return 'bg-[#e6f5ec] text-[#1c6b42] dark:bg-emerald-500/15 dark:text-emerald-300'
    default:
      return 'bg-muted text-muted-foreground'
  }
}

const replay = computed(() => {
  const node = selectedNode.value
  if (!node?.canViewTrace || node.maskedUnauthorized || node.task.failureCode === 'secret_detected') return []
  const task = node.task
  const ordered: Array<FlowEvent & { at: number }> = []
  const add = (key:string, label:string, at:string | null, detail:string) => {
    if (!at || !Number.isFinite(Date.parse(at))) return
    ordered.push({ key: task.id + '-' + key, at: Date.parse(at), time: dateLabel(at), label, detail })
  }
  add('created', '发起委派', task.createdAt, '委派给 ' + task.calleeAssistantNameSnapshot)
  for (const a of task.attempts) {
    const label = { initial:'开始执行', follow_up:'继续执行', retry:'重试' }[a.kind]
    const name = a.calleeAssistantNameSnapshot || task.calleeAssistantNameSnapshot
    const n = '第 ' + a.attempt + ' 次'
    add('start-' + a.attempt, label, a.startedAt, n + ' · ' + name + ' · ' + label)
    add('end-' + a.attempt, DELEGATION_STATUS_LABELS[a.status], a.endedAt, n + ' · ' + name + ' · ' + DELEGATION_STATUS_LABELS[a.status])
  }
  return ordered.sort((a,b) => a.at - b.at)
})

const currentSummary = computed(() => {
  const task = selectedNode.value?.task
  return task?.attempts.at(-1)?.summary || (!task?.failureDetail && task?.resultSummary) || ''
})

const receiptSource = computed(() => replyLoadedForId.value === selectedNode.value?.task.id
  ? replyText.value : currentSummary.value)

async function copyCurrentReceipt() {
  const node = selectedNode.value
  if (!node || props.readOnly || node.maskedUnauthorized || !node.canViewTrace) return
  const text = receiptSource.value
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedReceipt.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copiedReceipt.value = false }, 1800)
  } catch {
    copiedReceipt.value = false
  }
}

async function loadReplyPage(append = false, attempt = append ? replyAttempt.value : undefined) {
  const node = selectedNode.value
  if (!node || replyLoading.value || props.readOnly || !node.canViewTrace || node.maskedUnauthorized) return
  const read = replyRead = new AbortController()
  replyLoading.value = true
  replyError.value = ''
  try {
    const offset = append && replyNextOffset.value !== null ? replyNextOffset.value : 0
    const page = await getDelegationReplyPage(node.task.id, offset, 6000, read.signal, attempt)
    if (read.signal.aborted || selectedNode.value?.task.id !== page.delegationId) return
    replyAttempt.value = attempt
    detailTab.value = 'output'
    replyLoadedForId.value = node.task.id
    replyText.value = append ? replyText.value + page.text : page.text
    replyHasMore.value = page.hasMore
    replyNextOffset.value = page.nextOffset
  } catch (cause) {
    if (!read.signal.aborted) replyError.value = errorMessage(cause)
  } finally {
    if (!read.signal.aborted) replyLoading.value = false
  }
}

async function runAction(kind: 'cancel' | 'retry' | 'reconcile') {
  const node = selectedNode.value
  if (!node || actionBusy.value || props.readOnly || node.maskedUnauthorized) return
  if ((kind === 'retry' && (props.stalled || !node.canRetry)) || (kind === 'cancel' && !node.canCancel)) return
  if (kind === 'reconcile' && !node.canReconcileUnverifiable) return
  actionBusy.value = true
  actionError.value = ''
  try {
    if (kind === 'cancel') await cancelDelegation(node.task.id)
    else if (kind === 'retry') await retryDelegation(node.task.id)
    else await reconcileUnverifiableDelegation(node.task.id)
    emit('changed')
    await loadTrace()
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    actionBusy.value = false
  }
}
</script>

<template>
  <Sheet :open="open" @update:open="emit('update:open', $event)">
    <SheetContent
      side="right"
      @close-auto-focus="restoreTraceTrigger"
      class="dlg-sheet-solid flex w-full flex-col gap-0 p-0 sm:max-w-[940px]"
    >
      <SheetHeader class="border-b border-border px-4 py-3 pe-12 text-start">
        <div class="flex flex-wrap items-center gap-2">
          <span class="dlg-drawer-icon" aria-hidden="true"><GitBranch :size="14" /></span>
          <SheetTitle class="text-[14px] font-semibold">协作详情</SheetTitle>
          <BotWorktreeManager v-if="!readOnly" :stalled="stalled" @changed="emit('changed')"/>
          <span v-if="trace" class="dlg-drawer-stat tabular-nums">
            共 {{ trace.totalNodes }} 项 · 最大深度 {{ trace.maxDepth }}
          </span>
        </div>
        <SheetDescription class="text-[11.5px]">
          在调用树中选择助手，核对权限、执行过程和回执。按 ↑ / ↓ 切换节点。
        </SheetDescription>
      </SheetHeader>

      <div v-if="loading && !trace" class="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
        <Loader2 :size="15" class="mr-2 animate-spin" aria-hidden="true" />
        正在加载调用树…
      </div>

      <div v-else-if="error" class="p-4">
        <Alert variant="destructive" role="alert">{{ error }}</Alert>
      </div>

      <div v-else-if="trace" class="grid flex-1 min-h-0 grid-cols-1 max-md:grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[264px_minmax(0,1fr)]">
        <!-- Left Compact Tree Rail -->
        <nav
          class="dlg-tree-rail max-md:max-h-[26dvh]"
          aria-label="委派任务树"
          tabindex="0"
          @keydown="onTreeKeydown"
        >
          <button
            v-for="item in flatNodes"
            :key="item.node.task.id"
            type="button"
            class="dlg-tree-node"
            :data-selected="selectedNode?.task.id === item.node.task.id || undefined"
            :style="{ marginLeft: `${item.depth * 14}px` }"
            @click="selectedId = item.node.task.id"
          >
            <div class="flex items-center gap-1.5 min-w-0">
              <BotAvatar
                :avatar="assistants.get(item.node.task.calleeAssistantId)?.settings.avatar"
                :identity="item.node.task.calleeAssistantId"
                :size="18"
                class="shrink-0"
              />
              <span class="text-[12px] font-medium truncate">{{ item.node.task.calleeAssistantNameSnapshot }}</span>
              <span
                class="ms-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none"
                :class="statusPillClass(item.node.task.status)"
              >
                {{ DELEGATION_STATUS_LABELS[item.node.task.status] }}
              </span>
            </div>
            <p class="mt-1 text-[11.5px] text-foreground/85 truncate">{{ item.node.task.title }}</p>
            <div class="mt-0.5 flex items-center justify-between text-[10.5px] text-muted-foreground tabular-nums">
              <span class="truncate">{{ item.node.task.targetProjectName ?? '无工程' }} · 深度 {{ item.node.task.hopDepth }}</span>
              <span class="shrink-0 ms-1">{{ formatDelegationDuration(item.node.task.durationMs, item.node.task.startedAt) }}</span>
            </div>
          </button>
        </nav>

        <!-- Right Compact Detail Inspector -->
        <div v-if="selectedNode" class="flex min-h-0 flex-col overflow-y-auto wrap-anywhere">
          <!-- Sticky Inspector Summary Header -->
          <div class="border-b border-border bg-card/60 px-4 py-3 space-y-2">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <h3 class="text-[14px] font-semibold text-foreground break-words">{{ selectedNode.task.title }}</h3>
                  <span
                    class="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none"
                    :class="statusPillClass(selectedNode.task.status)"
                  >
                    {{ DELEGATION_STATUS_LABELS[selectedNode.task.status] }}
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  <span class="inline-flex items-center gap-1 font-medium text-foreground/90">
                    {{ selectedNode.task.callerAssistantNameSnapshot }}
                    <ArrowRight :size="11" class="text-muted-foreground" aria-hidden="true" />
                    {{ selectedNode.task.calleeAssistantNameSnapshot }}
                  </span>
                  <span v-if="selectedNode.calleeArchived" class="dlg-meta-pill">目标已归档</span>
                  <span>·</span>
                  <span>{{ selectedNode.task.targetProjectName ?? '无工程上下文' }}</span>
                  <span>·</span>
                  <span>{{ botPermissionLabels[selectedNode.task.effectivePermission] }}</span>
                  <span>·</span>
                  <span class="tabular-nums">{{ formatDelegationDuration(selectedNode.task.durationMs, selectedNode.task.startedAt) }} / {{ selectedNode.task.timeoutSec }}s</span>
                  <span>·</span>
                  <span>{{ selectedNode.task.executionMode === 'sync_wait' ? '同步' : '异步' }}</span>
                  <span>·</span>
                  <span>{{ dateLabel(selectedNode.task.createdAt) }}</span>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                <BotWorktreeResults
                  v-if="selectedNode.task.worktreeId && !selectedNode.maskedUnauthorized && !readOnly"
                  :key="'worktrees:' + selectedNode.task.id" :task="selectedNode.task" :stalled="stalled"
                  @changed="loadTrace(); emit('changed')"
                />
                <Button v-if="!selectedNode.maskedUnauthorized && selectedNode.task.matterId && !selectedNode.task.sourceTombstone"
                  type="button" variant="outline" size="sm"
                  @click="emit('openMatter', selectedNode.task.rootConversationId, selectedNode.task.matterId); emit('update:open', false)">返回原话题</Button>
                <Button
                  v-if="selectedNode.canOpenConversation && selectedNode.task.calleeConversationId"
                  type="button"
                  size="sm"
                  :variant="selectedNode.task.status === 'waiting_human' ? 'default' : 'outline'"
                  class="h-7 px-2.5 text-[11.5px]"
                  @click="emit('openConversation', selectedNode.task.calleeConversationId); emit('update:open', false)"
                >
                  <span>{{ selectedNode.task.status === 'waiting_human' ? '前往处理' : '隔离会话' }}</span>
                  <ArrowUpRight :size="12" aria-hidden="true" />
                </Button>
                <Button
                  v-if="!readOnly && selectedNode.canCancel"
                  type="button"
                  size="sm"
                  variant="outline"
                  class="h-7 px-2 text-[11.5px]"
                  :disabled="actionBusy"
                  @click="runAction('cancel')"
                >
                  <Square :size="11" aria-hidden="true" />
                  <span>中止</span>
                </Button>
                <Button
                  v-if="!readOnly && !stalled && selectedNode.canRetry"
                  type="button"
                  size="sm"
                  variant="outline"
                  class="h-7 px-2 text-[11.5px]"
                  :disabled="actionBusy"
                  @click="runAction('retry')"
                >
                  <RotateCcw :size="11" aria-hidden="true" />
                  <span>重试</span>
                </Button>
                <BotDelegationReconcile v-if="!readOnly" :key="'reconcile:' + selectedNode.task.id" :node="selectedNode"
                  :busy="actionBusy" @confirm="runAction('reconcile')" />
              </div>
            </div>

            <p v-if="selectedNode.task.sourceTombstone" class="text-[11px] text-muted-foreground">
              来源主会话已删除：{{ selectedNode.task.sourceTombstone.title }}
            </p>
            <Alert v-if="actionError" variant="destructive" class="py-1.5 text-xs" role="alert">{{ actionError }}</Alert>
            <Alert v-if="selectedNode.task.waitingReason" class="py-1.5 text-xs">等待处理：{{ selectedNode.task.waitingReason }}</Alert>
            <Alert v-if="selectedNode.task.failureDetail" variant="destructive" class="py-1.5 text-xs">{{ selectedNode.task.failureDetail }}</Alert>

            <!-- Compact Inspector Sub-Tabs -->
            <div class="flex min-h-[28px] flex-wrap items-center justify-between gap-2 pt-0.5">
              <div class="dlg-seg-tabs" v-manual-tabs role="tablist" aria-label="节点详情视图">
                <button type="button" class="dlg-seg-tab" role="tab" :data-active="detailTab === 'output' || undefined" :aria-selected="detailTab === 'output'" @click="detailTab = 'output'">
                  回执与输出
                </button>
                <button type="button" class="dlg-seg-tab" role="tab" :data-active="detailTab === 'brief' || undefined" :aria-selected="detailTab === 'brief'" @click="detailTab = 'brief'">
                  委派简报
                </button>
                <button type="button" class="dlg-seg-tab" role="tab" :data-active="detailTab === 'files' || undefined" :aria-selected="detailTab === 'files'" @click="detailTab = 'files'">
                  变更文件 <span class="tabular-nums opacity-75">{{ selectedNode.task.changeFilePaths.length }}</span>
                </button>
                <button type="button" class="dlg-seg-tab" role="tab" :data-active="detailTab === 'attempts' || undefined" :aria-selected="detailTab === 'attempts'" @click="detailTab = 'attempts'">
                  执行记录 <span class="tabular-nums opacity-75">{{ selectedNode.task.attempts.length }}</span>
                </button>
              </div>

              <div v-if="detailTab === 'output'" class="flex items-center gap-1.5">
                <button
                  v-if="!readOnly && selectedNode.canViewTrace && !selectedNode.maskedUnauthorized && receiptSource"
                  type="button"
                  class="dlg-inline-btn"
                  @click="copyCurrentReceipt"
                >
                  <Check v-if="copiedReceipt" :size="11" aria-hidden="true" />
                  <Copy v-else :size="11" aria-hidden="true" />
                  <span>{{ copiedReceipt ? '已复制' : '复制' }}</span>
                </button>
                <button
                  v-if="!readOnly && selectedNode.canViewTrace && !selectedNode.maskedUnauthorized && selectedNode.task.lastCalleeJobId && selectedNode.task.failureCode !== 'secret_detected'"
                  type="button"
                  class="dlg-inline-btn dlg-inline-btn-outline"
                  :disabled="replyLoading"
                  @click="loadReplyPage(false)"
                >
                  {{ replyLoading ? '读取中…' : replyLoadedForId === selectedNode.task.id ? '刷新全文' : '加载完整正文' }}
                </button>
              </div>
            </div>
          </div>

          <!-- Scrollable Tab Body -->
          <div class="flex-1 p-4 md:min-h-32 md:overflow-y-auto">
            <div v-if="origin" class="mb-3 rounded-lg border bg-muted/40 px-3 py-2 text-xs" aria-live="polite">
              <template v-if="round">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <strong class="wrap-anywhere">原任务 #{{ round.task.number }} · {{ round.task.title }}</strong>
                  <Button size="sm" variant="outline" :disabled="checking" @click="emit('work', round)">打开原任务<ArrowUpRight /></Button>
                </div>
                <p class="text-muted-foreground">{{ round.task.stage }}<template v-if="round.edition"> · 规格 {{ round.edition.version.slice(0, 12) }} · {{ round.edition.clauses.join('、') }}</template></p>
              </template>
              <span v-else-if="checkFailed">关联工作暂不可查。<Button variant="ghost" size="sm" @click="reload">重试</Button></span>
              <span v-else>{{ checking ? '正在核对原任务…' : '未找到本轮可核实的关联任务。' }}</span>
            </div>
            <FlowPlayback v-if="replay.length>1" :key="'replay:' + selectedNode.task.id" class="mb-3" :events="replay" title="协作过程" />
            <BotDelegationReceipt :key="'receipt:' + selectedNode.task.id" class="mb-2" :node="selectedNode" :read-only="readOnly" :stalled="stalled"
              @changed="emit('changed'); loadTrace()" />
            <div v-if="detailTab === 'output'" class="space-y-2">
              <strong v-if="replyAttempt" class="text-xs">第 {{ replyAttempt }} 次尝试的原始回执</strong>
              <p v-else-if="selectedNode.task.failureDetail && selectedNode.task.attempts.some(a => a.status === 'completed')" class="text-xs text-muted-foreground">可在执行记录中查看以前成功的回执。</p>
              <Alert v-if="replyError" variant="destructive" class="text-xs" role="alert">{{ replyError }}</Alert>
              <DelegationMarkdown v-if="receiptSource" :source="receiptSource" />
              <p v-else class="text-xs text-muted-foreground">
                {{ replyLoadedForId === selectedNode.task.id ? '（无正文输出）' : '（本次尚无最终回执）' }}
              </p>
              <Button
                v-if="replyLoadedForId === selectedNode.task.id && replyHasMore"
                type="button"
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                :disabled="replyLoading"
                @click="loadReplyPage(true)"
              >
                加载下一页正文
              </Button>
            </div>

            <div v-else-if="detailTab === 'brief'">
              <DelegationMarkdown :source="selectedNode.task.taskBrief" />
            </div>

            <div v-else-if="detailTab === 'files'">
              <ul v-if="selectedNode.task.changeFilePaths.length > 0" class="divide-y divide-border/60 rounded-lg border border-border bg-card">
                <li
                  v-for="file in selectedNode.task.changeFilePaths"
                  :key="file"
                  class="flex items-center gap-2 px-3 py-2 text-xs font-mono break-all"
                >
                  <FileCode2 :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>{{ file }}</span>
                </li>
              </ul>
              <p v-else class="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                本次委派未产生受控工作区文件写入。
              </p>
            </div>

            <div v-else-if="detailTab === 'attempts'">
              <Alert v-if="replyError" variant="destructive" role="alert">{{ replyError }}</Alert>
              <ol v-if="selectedNode.task.attempts.length > 0" class="divide-y divide-border/60 rounded-lg border border-border bg-card">
                <li
                  v-for="att in [...selectedNode.task.attempts].reverse()"
                  :key="att.attempt"
                  class="px-3 py-2.5 text-xs space-y-1"
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="inline-flex items-center gap-1.5 font-medium">
                      <History :size="12" class="text-muted-foreground" aria-hidden="true" />
                      第 {{ att.attempt }} 次 · {{ att.kind === 'initial' ? '首次委派' : att.kind === 'follow_up' ? '续轮追问' : '手工重试' }}
                    </span>
                    <span class="text-muted-foreground tabular-nums">
                      {{ DELEGATION_STATUS_LABELS[att.status] }} · {{ formatDelegationDuration(att.durationMs, att.startedAt) }}
                    </span>
                  </div>
                  <p class="text-muted-foreground break-all">输入版本 {{ att.inputVersion || '未提供' }} · {{ att.attempt === selectedNode.task.attemptCount ? '本次尝试' : '历史记录' }}</p>
                  <p v-if="att.parentJobId" class="break-all">来源轮次 {{ att.parentJobId }}<template v-if="att.batchId"> · 批次 {{ att.batchId }}</template></p>
                  <p v-if="att.evidenceRef" class="break-all">证据 {{ att.evidenceRef }}</p>
                  <p v-if="att.changeFilePaths?.length" class="break-all">{{ att.changeFilePaths.join('、') }}</p>
                  <p v-if="att.failureDetail" class="text-destructive">{{ att.failureDetail }}</p>
                  <DelegationMarkdown v-else-if="att.summary" :source="att.summary" />
                  <Button v-if="att.jobId && !readOnly && selectedNode.canViewTrace && !selectedNode.maskedUnauthorized && selectedNode.task.failureCode !== 'secret_detected'"
                    type="button" size="sm" variant="outline" :disabled="replyLoading" @click="loadReplyPage(false, att.attempt)">核对本次全文</Button>
                </li>
              </ol>
              <p v-else class="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                暂无执行记录。
              </p>
            </div>
          </div>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>

<style scoped>
.dlg-drawer-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--yss-colors-primary-bg, #edf2ff);
  color: var(--yss-color-primary-control, #3e6ae1);
}
.dlg-drawer-stat {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 11px;
}
.dlg-tree-rail {
  border-bottom: 1px solid var(--border);
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: color-mix(in srgb, var(--muted) 28%, transparent);
}
@media (min-width: 768px) {
  .dlg-tree-rail {
    border-bottom: 0;
    border-right: 1px solid var(--border);
  }
}
.dlg-tree-node {
  text-align: left;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
}
.dlg-tree-node:hover {
  background: color-mix(in srgb, var(--card) 75%, transparent);
}
.dlg-tree-node[data-selected="true"] {
  background: var(--card);
  border-color: color-mix(in srgb, var(--yss-color-primary-control, #3e6ae1) 42%, var(--border));
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}
.dlg-tree-node:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
.dlg-meta-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--muted);
  font-size: 10.5px;
}
.dlg-seg-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: color-mix(in srgb, var(--muted) 55%, var(--card));
}
.dlg-seg-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.dlg-seg-tab:hover {
  color: var(--foreground);
}
.dlg-seg-tab[data-active="true"] {
  background: var(--card);
  color: var(--foreground);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.dlg-inline-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
}
.dlg-inline-btn:hover:not(:disabled) {
  background: var(--muted);
  color: var(--foreground);
}
.dlg-inline-btn-outline {
  border-color: var(--border);
  background: var(--card);
  color: var(--foreground);
}
.dlg-inline-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>

<style>
.dlg-sheet-solid {
  background: var(--brand-color-bg-container, #fff) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
</style>
