<script setup lang="ts">
import BotDelegatedApproval from './BotDelegatedApproval.vue'
import { computed, shallowRef } from 'vue'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileCode2,
  GitBranch,
  Loader2,
  OctagonAlert,
  RotateCcw,
  Square,
  TriangleAlert,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { rowAction } from '@/lib/press'
import { errorMessage } from '@/services/workbench'
import { botPermissionLabels, type Assistant } from '@/services/workbench-bots'
import {
  cancelDelegation,
  DELEGATION_STATUS_LABELS,
  delegationStatusTone,
  formatDelegationDuration,
  isDelegationNonTerminalStatus,
  plainSummaryExcerpt,
  reconcileUnverifiableDelegation,
  retryDelegation,
  type DelegationTreeNodeView,
} from '@/services/workbench-delegation'
import BotAvatar from './BotAvatar.vue'
import BotDelegationReconcile from './BotDelegationReconcile.vue'
import BotMemberChanges from './BotMemberChanges.vue'
import BotDelegationReceipt from './BotDelegationReceipt.vue'

const props = defineProps<{
  items: DelegationTreeNodeView[]
  assistants: ReadonlyMap<string, Assistant>
  stalled?: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{
  openTrace: [traceId: string, focusDelegationId?: string]
  openConversation: [conversationId: string]
  openMatter: [conversationId: string, matterId: string]
  changed: []
}>()

const busyId = shallowRef<string | null>(null)
const actionError = shallowRef('')
const manualCollapse = shallowRef<boolean>()

const completedCount = computed(() => props.items.filter(i => i.task.status === 'completed').length)
const activeCount = computed(() => props.items.filter(i => isDelegationNonTerminalStatus(i.task.status)).length)
const waitingHumanCount = computed(() => props.items.filter(i => i.task.status === 'waiting_human').length)
const failedCount = computed(() =>
  props.items.filter(i => ['failed', 'timed_out', 'interrupted', 'unverifiable'].includes(i.task.status)).length,
)
const maxDepth = computed(() => Math.max(1, ...props.items.map(i => i.task.hopDepth)))
const primaryTraceId = computed(() => props.items.find(node => node.canViewTrace && !node.maskedUnauthorized)?.task.traceId ?? '')
const progressPercent = computed(() =>
  props.items.length > 0 ? Math.round((completedCount.value / props.items.length) * 100) : 0,
)
const candidateCount = computed(() => props.items.filter(item =>
  !item.maskedUnauthorized && item.task.worktreeResult === 'candidate').length)
const waitingForIntegration = computed(() => props.items.some(({ task, maskedUnauthorized }) =>
  !maskedUnauthorized && task.status === 'waiting_human' &&
  (/联调/.test(task.waitingReason ?? '') || (/测试|验收/.test(task.calleeAssistantNameSnapshot) && /环境/.test(task.waitingReason ?? '')))))
const allDone = computed(() => props.items.length > 0 && completedCount.value === props.items.length)

const collapsed = computed(() => manualCollapse.value ?? (allDone.value && !candidateCount.value))

function statusToneClasses(status: DelegationTreeNodeView['task']['status']): string {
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

function handleRowClick(node: DelegationTreeNodeView) {
  if (props.readOnly || !node.canViewTrace || node.maskedUnauthorized) return
  emit('openTrace', node.task.traceId, node.task.id)
}

async function handleCancel(node: DelegationTreeNodeView) {
  if (busyId.value || props.readOnly || node.maskedUnauthorized || !node.canCancel) return
  busyId.value = node.task.id
  actionError.value = ''
  try {
    await cancelDelegation(node.task.id)
    emit('changed')
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    busyId.value = null
  }
}

async function handleRetry(node: DelegationTreeNodeView) {
  if (busyId.value || props.readOnly || node.maskedUnauthorized || props.stalled || !node.canRetry) return
  busyId.value = node.task.id
  actionError.value = ''
  try {
    await retryDelegation(node.task.id)
    emit('changed')
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    busyId.value = null
  }
}

async function handleReconcile(node: DelegationTreeNodeView) {
  if (busyId.value || props.readOnly || node.maskedUnauthorized || !node.canReconcileUnverifiable) return
  busyId.value = node.task.id
  actionError.value = ''
  try {
    await reconcileUnverifiableDelegation(node.task.id)
    emit('changed')
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    busyId.value = null
  }
}
</script>

<template>
  <section
    v-if="items.length > 0"
    class="bot-dlg-card" data-bot-card :data-preserve="!!busyId || undefined"
    :data-active="activeCount > 0 || undefined"
    aria-label="跨 Bot 委派任务"
  >
    <header class="bot-dlg-card-head">
      <button
        type="button"
        class="bot-dlg-card-toggle"
        :aria-expanded="!collapsed"
        :title="collapsed ? '展开委派' : '收起委派'"
        @click="manualCollapse = !collapsed"
      >
        <ChevronRight v-if="collapsed" :size="13" class="text-muted-foreground shrink-0" aria-hidden="true" />
        <ChevronDown v-else :size="13" class="text-muted-foreground shrink-0" aria-hidden="true" />
        <span class="bot-dlg-icon-badge" :data-done="allDone || undefined" aria-hidden="true">
          <GitBranch :size="12" />
        </span>
        <span class="font-semibold text-[12px] text-foreground">跨 Bot 委派</span>
        <span class="bot-dlg-progress-wrap tabular-nums">
          <span class="bot-dlg-progress-track" aria-hidden="true">
            <span
              class="bot-dlg-progress-fill"
              :data-done="allDone || undefined"
              :data-danger="failedCount > 0 && activeCount === 0 || undefined"
              :style="{ width: `${progressPercent}%` }"
            />
          </span>
          <span class="text-[11px] text-muted-foreground">{{ completedCount }}/{{ items.length }}</span>
        </span>
        <span v-if="candidateCount" class="bot-dlg-chip bot-dlg-chip-warn">{{ candidateCount }} 份候选 · {{ waitingForIntegration ? '等待联调' : '待核对' }}</span>
        <span v-if="maxDepth > 1" class="bot-dlg-chip">深度 {{ maxDepth }}</span>
        <span v-if="waitingHumanCount > 0" class="bot-dlg-chip bot-dlg-chip-warn">待确认 {{ waitingHumanCount }}</span>
      </button>

      <Button
        v-if="!readOnly && primaryTraceId"
        type="button"
        variant="ghost"
        size="sm"
        class="h-6 px-2 text-[11.5px] text-muted-foreground hover:text-foreground shrink-0"
        @click="emit('openTrace', primaryTraceId)"
      >
        <span>调用树</span>
        <ArrowUpRight :size="12" aria-hidden="true" />
      </Button>
    </header>

    <p v-if="actionError" class="mx-2.5 mt-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11.5px] text-destructive" role="alert">
      {{ actionError }}
    </p>

    <ul v-if="!collapsed" class="bot-dlg-rows">
      <li
        v-for="node in items"
        :key="node.task.id"
        class="bot-dlg-row"
        v-bind="rowAction(() => handleRowClick(node), !readOnly && node.canViewTrace && !node.maskedUnauthorized)"
      >
        <div class="bot-dlg-row-top">
          <BotAvatar
            :avatar="assistants.get(node.task.calleeAssistantId)?.settings.avatar"
            :identity="node.task.calleeAssistantId"
            :size="20"
            class="shrink-0"
          />
          <span class="text-[12px] font-medium text-foreground shrink-0">
            {{ node.task.calleeAssistantNameSnapshot }}
          </span>
          <span v-if="node.calleeArchived" class="bot-dlg-chip">已归档</span>
          <span class="text-[12px] text-foreground/85 truncate min-w-0 flex-1" :title="node.task.title">
            {{ node.task.title }}
          </span>

          <div class="bot-dlg-row-right shrink-0" data-row-control @click.stop>
            <span
              class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none"
              :class="statusToneClasses(node.task.status)"
            >
              <Loader2
                v-if="node.task.status === 'running' || node.task.status === 'canceling'"
                :size="10.5"
                class="animate-spin"
                aria-hidden="true"
              />
              <Clock3
                v-else-if="node.task.status === 'queued' || node.task.status === 'waiting_children'"
                :size="10.5"
                aria-hidden="true"
              />
              <TriangleAlert
                v-else-if="node.task.status === 'waiting_human' || node.task.status === 'interrupted'"
                :size="10.5"
                aria-hidden="true"
              />
              <CheckCircle2
                v-else-if="node.task.status === 'completed'"
                :size="10.5"
                aria-hidden="true"
              />
              <OctagonAlert
                v-else-if="node.task.status === 'failed' || node.task.status === 'timed_out' || node.task.status === 'unverifiable'"
                :size="10.5"
                aria-hidden="true"
              />
              <span>{{ node.task.paused ? '已暂停，尚未启动' : DELEGATION_STATUS_LABELS[node.task.status] }}</span>
            </span>

            <span class="text-[11px] text-muted-foreground tabular-nums min-w-[2.2rem] text-right">
              {{ formatDelegationDuration(node.task.durationMs, node.task.startedAt) }}
            </span>

            <Button
              v-if="node.task.status === 'waiting_human' && node.canOpenConversation && node.task.calleeConversationId"
              type="button"
              size="sm"
              class="h-6 px-2 text-[11px]"
              @click="emit('openConversation', node.task.calleeConversationId)"
            >
              前往处理
            </Button>
            <Button
              v-if="!readOnly && node.canCancel"
              type="button"
              size="sm"
              variant="outline"
              class="h-6 px-1.5 text-[11px]"
              :disabled="busyId === node.task.id"
              @click="handleCancel(node)"
            >
              <Square :size="10" aria-hidden="true" />
              <span>中止</span>
            </Button>
            <Button
              v-if="!readOnly && !stalled && node.canRetry"
              type="button"
              size="sm"
              variant="outline"
              class="h-6 px-1.5 text-[11px]"
              :disabled="busyId === node.task.id"
              @click="handleRetry(node)"
            >
              <RotateCcw :size="10" aria-hidden="true" />
              <span>重试</span>
            </Button>
            <BotDelegationReconcile v-if="!readOnly" :node="node" :busy="!!busyId" @confirm="handleReconcile(node)" />
          </div>
        </div>

        <div class="bot-dlg-row-sub">
          <span class="bot-dlg-meta">
            <span v-if="node.task.worktreeId && !node.maskedUnauthorized" class="font-medium">
              {{ node.task.worktreeReviewVersion !== undefined ? '只读核对 v' + node.task.worktreeReviewVersion : node.task.worktreeResult === 'written' ? '已写回 · 未提交' : node.task.worktreeResult === 'candidate' ? '隔离候选 · 未写回' : node.task.worktreeResult === 'reclaimed' ? '工作树已回收' : node.task.worktreeResult === 'review' ? '待核对工作树' : '隔离委派' }}
            </span>
            <span>{{ node.task.targetProjectName ?? '无工程' }}</span>
            <span v-if="!node.maskedUnauthorized && !node.task.worktreeId && node.task.worktreeResult" class="text-xs">
              {{ ({ candidate: '隔离候选 · 未写回', written: '已写回工程', reclaimed: '工作树已回收', review: '待核对候选' })[node.task.worktreeResult] }}
            </span>
            <span aria-hidden="true">·</span>
            <span>{{ botPermissionLabels[node.task.effectivePermission] }}</span>
            <template v-if="node.task.changeFilePaths.length > 0">
              <span aria-hidden="true">·</span>
              <span class="inline-flex items-center gap-0.5 text-foreground/80">
                <FileCode2 :size="10.5" aria-hidden="true" />
                <span>{{ node.task.changeFilePaths.length }} 处改动</span>
              </span>
            </template>
            <template v-if="node.task.attemptCount > 1">
              <span aria-hidden="true">·</span>
              <span>第 {{ node.task.attemptCount }} 次</span>
            </template>
          </span>

          <span
            v-if="!node.maskedUnauthorized && node.task.waitingReason" :title="node.task.waitingReason"
            class="text-[11.5px] text-[#9a5b08] dark:text-amber-300 truncate min-w-0 flex-1"
          >
            {{ node.task.waitingReason }}
          </span>
          <span
            v-else-if="node.task.queuedReason && node.task.status === 'queued'"
            class="text-[11.5px] text-muted-foreground truncate min-w-0 flex-1"
          >
            {{ node.task.queuedReason }}
          </span>
          <span
            v-else-if="node.task.failureDetail"
            class="text-[11.5px] text-destructive truncate min-w-0 flex-1"
          >
            {{ node.task.failureDetail }}
          </span>
          <span
            v-else-if="node.task.resultSummary"
            class="text-[11.5px] text-muted-foreground truncate min-w-0 flex-1"
          >
            {{ plainSummaryExcerpt(node.task.resultSummary, 140) }}
          </span>
        </div>
        <BotMemberChanges
          v-if="!readOnly && node.canOpenConversation && !node.maskedUnauthorized && !node.task.sourceTombstone &&
            node.task.calleeConversationId && node.task.lastCalleeJobId && (node.task.changeFilePaths.length ||
              node.task.worktreeResult === 'candidate' || node.task.worktreeResult === 'written')"
          :key="node.task.lastCalleeJobId" :task="node.task" />
        <BotDelegatedApproval
          v-if="!readOnly && !node.maskedUnauthorized && node.canOpenConversation && node.task.status === 'waiting_human' &&
            node.task.waitingType === 'writeApproval' && node.task.calleeConversationId && node.task.lastCalleeJobId"
          :key="node.task.lastCalleeJobId + ':' + node.task.updatedAt"
          :conversation-id="node.task.calleeConversationId" :job-id="node.task.lastCalleeJobId"
          :stalled="stalled" @changed="emit('changed')" />
        <div v-if="!node.maskedUnauthorized && (node.receipt || node.task.matterId)" class="mt-1 flex flex-wrap items-center gap-2" data-row-control @click.stop>
          <Button v-if="node.task.matterId && !node.task.sourceTombstone" type="button" variant="link" size="sm" class="h-7 px-0 text-xs"
            @click="emit('openMatter', node.task.rootConversationId, node.task.matterId)">返回原话题</Button>
          <BotDelegationReceipt :key="node.receipt?.batchId" :node="node" :read-only="readOnly" :stalled="stalled" @changed="emit('changed')" />
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.bot-dlg-card {
  margin: 6px 0 4px;
  border: 1px solid var(--workbench-glass-edge, var(--border));
  border-radius: 11px;
  background: var(--workbench-glass-card, var(--card));
  box-shadow: var(--workbench-glass-panel-shadow, 0 1px 3px rgba(15, 23, 42, 0.05));
  overflow: hidden;
  transition: border-color var(--workbench-motion-fast, 130ms) ease-out;
}
.bot-dlg-card[data-active="true"] {
  border-color: color-mix(in srgb, var(--yss-color-primary-control, #3e6ae1) 34%, var(--border));
}
.bot-dlg-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px 5px 10px;
  background: color-mix(in srgb, var(--muted) 38%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
}
.bot-dlg-card-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border: 0;
  padding: 1px 2px;
  background: transparent;
  cursor: pointer;
  border-radius: 6px;
}
.bot-dlg-card-toggle:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
.bot-dlg-icon-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--yss-colors-primary-bg, #edf2ff);
  color: var(--yss-color-primary-control, #3e6ae1);
  flex: none;
}
.bot-dlg-icon-badge[data-done="true"] {
  background: #e6f5ec;
  color: #1c6b42;
}
.bot-dlg-progress-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.bot-dlg-progress-track {
  display: inline-block;
  width: 36px;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground) 10%, transparent);
  overflow: hidden;
}
.bot-dlg-progress-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--yss-color-primary-control, #3e6ae1);
  transition: width 210ms var(--workbench-motion-ease, cubic-bezier(.16, 1, .3, 1));
}
.bot-dlg-progress-fill[data-done="true"] {
  background: #1f8a52;
}
.bot-dlg-progress-fill[data-danger="true"] {
  background: var(--brand-color-error-active, #bd3037);
}
.bot-dlg-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground) 6%, transparent);
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.4;
}
.bot-dlg-chip-warn {
  background: #fdf2dc;
  color: #9a5b08;
}
.bot-dlg-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}
.bot-dlg-row {
  padding: 7px 10px;
  transition: background-color var(--workbench-motion-fast, 130ms) ease-out;
}
.bot-dlg-row + .bot-dlg-row {
  border-top: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
}
.bot-dlg-row[data-clickable="true"] {
  cursor: pointer;
}
.bot-dlg-row[data-clickable="true"]:hover {
  background: color-mix(in srgb, var(--yss-color-primary-control, #3e6ae1) 4%, transparent);
}
.bot-dlg-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bot-dlg-row-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-inline-start: auto;
}
.bot-dlg-row-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 3px;
  padding-inline-start: 26px;
  min-width: 0;
}
.bot-dlg-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 11px;
  color: var(--muted-foreground);
}
@media (max-width: 640px) {
  .bot-dlg-row-top {
    flex-wrap: wrap;
  }
  .bot-dlg-row-sub {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding-inline-start: 0;
  }
}
</style>
