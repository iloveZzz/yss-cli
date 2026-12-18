<script setup lang="ts">
import BotWorktreeManager from './BotWorktreeManager.vue'
import { computed, onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { ArrowRight, ArrowUpRight, FileCode2, GitBranch, RotateCcw, Search, X } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { rowAction } from '@/lib/press'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { dateLabel, errorMessage } from '@/services/workbench'
import { botPermissionLabels, type Assistant } from '@/services/workbench-bots'
import {
  DELEGATION_STATUS_LABELS,
  delegationStatusTone,
  formatDelegationDuration,
  listOverviewDelegations,
  plainSummaryExcerpt,
  type DelegationFilterBucket,
  type DelegationTreeNodeView,
  type OverviewDelegationsResponse,
} from '@/services/workbench-delegation'
import BotAvatar from './BotAvatar.vue'
import BotDelegationReceipt from './BotDelegationReceipt.vue'

const props = defineProps<{
  assistants: ReadonlyMap<string, Assistant>
  stalled?: boolean
  bots: Array<{ id: string; name: string; title: string }>
  readOnly?: boolean
}>()

const emit = defineEmits<{
  openTrace: [traceId: string, focusDelegationId?: string]
  openConversation: [conversationId: string]
  openMatter: [conversationId: string, matterId: string]
}>()

const bucket = shallowRef<DelegationFilterBucket>('all')
const callerFilter = shallowRef('all')
const calleeFilter = shallowRef('all')
const keyword = shallowRef('')
const loading = shallowRef(false)
const loadingMore = shallowRef(false)
const error = shallowRef('')
const response = shallowRef<OverviewDelegationsResponse | null>(null)
const items = shallowRef<DelegationTreeNodeView[]>([])
let activeController: AbortController | null = null

const capsules: Array<{ id: DelegationFilterBucket; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '进行中' },
  { id: 'waiting_human', label: '待人工确认' },
  { id: 'failed_or_interrupted', label: '失败或中断' },
  { id: 'completed', label: '已完成' },
]

const counts = computed(() => response.value?.counts ?? {
  all: 0,
  active: 0,
  waiting_human: 0,
  failed_or_interrupted: 0,
  completed: 0,
})

const hasFilters = computed(() =>
  bucket.value !== 'all' || callerFilter.value !== 'all' || calleeFilter.value !== 'all' || keyword.value.trim().length > 0,
)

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

function resetFilters() {
  bucket.value = 'all'
  callerFilter.value = 'all'
  calleeFilter.value = 'all'
  keyword.value = ''
}

function onRowClick(node: DelegationTreeNodeView) {
  if (props.readOnly || !node.canViewTrace || node.maskedUnauthorized) return
  emit('openTrace', node.task.traceId, node.task.id)
}

async function fetchList(append = false) {
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  if (append) loadingMore.value = true
  else loading.value = true
  error.value = ''
  try {
    const res = await listOverviewDelegations(
      {
        bucket: bucket.value,
        callerAssistantId: callerFilter.value === 'all' ? undefined : callerFilter.value,
        calleeAssistantId: calleeFilter.value === 'all' ? undefined : calleeFilter.value,
        q: keyword.value.trim() || undefined,
        limit: 30,
        offset: append ? items.value.length : 0,
      },
      controller.signal,
    )
    if (!controller.signal.aborted) {
      response.value = res
      items.value = append ? [...items.value, ...res.items] : res.items
    }
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!controller.signal.aborted) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

watch([bucket, callerFilter, calleeFilter], () => {
  void fetchList(false)
})

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(keyword, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void fetchList(false) }, 240)
})

onMounted(() => { void fetchList(false) })
onScopeDispose(() => {
  activeController?.abort()
  if (searchTimer) clearTimeout(searchTimer)
})

defineExpose({ refresh: () => fetchList(false) })
</script>

<template>
  <section class="space-y-2.5" aria-label="跨 Bot 委派记录">
    <!-- Unified compact frosted filter toolbar -->
    <div class="dlg-ov-toolbar">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="dlg-ov-seg" role="tablist" aria-label="按委派状态筛选">
          <button
            v-for="cap in capsules"
            :key="cap.id"
            type="button"
            class="dlg-ov-seg-btn"
            role="tab"
            :data-active="bucket === cap.id || undefined"
            :aria-selected="bucket === cap.id"
            @click="bucket = cap.id"
          >
            <span>{{ cap.label }}</span>
            <span class="dlg-ov-seg-count tabular-nums">{{ counts[cap.id] }}</span>
          </button>
        </div>

        <div class="flex items-center gap-1.5">
          <BotWorktreeManager v-if="!readOnly" :stalled="stalled" @changed="fetchList(false)"/>
          <Button
            v-if="hasFilters"
            type="button"
            size="sm"
            variant="ghost"
            class="h-7 px-2 text-xs text-muted-foreground"
            @click="resetFilters"
          >
            重置
          </Button>
          <Button type="button" size="sm" variant="outline" class="h-7 px-2.5 text-xs" :disabled="loading" @click="fetchList(false)">
            <RotateCcw :size="12" aria-hidden="true" />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      <div class="dlg-ov-filters">
        <Select v-model="callerFilter">
          <SelectTrigger class="h-8 w-full text-xs" aria-label="按发起助手筛选"><SelectValue placeholder="全部发起助手" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部发起助手</SelectItem>
            <SelectItem v-for="b in bots" :key="b.id" :value="b.id">{{ b.name }}</SelectItem>
          </SelectContent>
        </Select>
        <Select v-model="calleeFilter">
          <SelectTrigger class="h-8 w-full text-xs" aria-label="按目标助手筛选"><SelectValue placeholder="全部目标助手" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部目标助手</SelectItem>
            <SelectItem v-for="b in bots" :key="b.id" :value="b.id">{{ b.name }}</SelectItem>
          </SelectContent>
        </Select>
        <div class="relative flex items-center">
          <Search :size="13" class="pointer-events-none absolute left-2.5 text-muted-foreground" aria-hidden="true" />
          <Input
            v-model="keyword"
            class="h-8 text-xs"
            style="padding-left: 1.9rem; padding-right: 1.8rem"
            placeholder="搜索任务标题、助手或 traceId…"
          />
          <button
            v-if="keyword"
            type="button"
            class="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            aria-label="清除搜索"
            @click="keyword = ''"
          >
            <X :size="12" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

    <Alert v-if="error" variant="destructive" role="alert">{{ error }}</Alert>
    <LoadingSkeleton v-else-if="loading && !items.length" variant="text" :rows="4" label="正在读取跨 Bot 委派记录" />

    <div v-else-if="!items.length" class="dlg-ov-empty">
      <GitBranch :size="18" class="mx-auto mb-1.5 opacity-45" aria-hidden="true" />
      <p>当前筛选条件下暂无跨 Bot 委派记录。</p>
    </div>

    <!-- Single compact ledger container with hairline dividers -->
    <ul v-else class="dlg-ov-ledger">
      <li
        v-for="node in items"
        :key="node.task.id"
        class="dlg-ov-item"
        v-bind="rowAction(() => onRowClick(node), !readOnly && node.canViewTrace && !node.maskedUnauthorized)"
      >
        <div class="dlg-ov-item-head">
          <BotAvatar
            :avatar="assistants.get(node.task.calleeAssistantId)?.settings.avatar"
            :identity="node.task.calleeAssistantId"
            :size="20"
            class="shrink-0"
          />
          <strong class="text-[12.5px] font-semibold text-foreground truncate min-w-0">
            {{ node.task.title }}
          </strong>
          <span
            class="inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10.5px] font-medium leading-none"
            :class="statusPillClass(node.task.status)"
          >
            {{ node.task.paused ? '已暂停，尚未启动' : DELEGATION_STATUS_LABELS[node.task.status] }}
          </span>
          <span v-if="node.calleeArchived" class="dlg-ov-pill">已归档</span>

          <div class="ms-auto flex items-center gap-2 shrink-0" data-row-control @click.stop>
            <span class="hidden sm:inline text-[11px] text-muted-foreground tabular-nums">
              {{ formatDelegationDuration(node.task.durationMs, node.task.startedAt) }}
            </span>
            <span class="hidden md:inline text-[11px] text-muted-foreground tabular-nums">
              {{ dateLabel(node.task.updatedAt) }}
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
              v-if="!readOnly && node.canViewTrace && !node.maskedUnauthorized"
              type="button"
              size="sm"
              variant="ghost"
              class="h-6 px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
              @click="emit('openTrace', node.task.traceId, node.task.id)"
            >
              <span>调用树</span>
              <ArrowUpRight :size="11.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div class="dlg-ov-item-body">
          <div class="dlg-ov-meta">
            <span class="inline-flex items-center gap-1 font-medium text-foreground/80">
              {{ node.task.callerAssistantNameSnapshot }}
              <ArrowRight :size="10.5" class="text-muted-foreground" aria-hidden="true" />
              {{ node.task.calleeAssistantNameSnapshot }}
            </span>
            <span aria-hidden="true">·</span>
            <span>深度 {{ node.task.hopDepth }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ node.task.targetProjectName ?? '无工程' }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ botPermissionLabels[node.task.effectivePermission] }}</span>
            <template v-if="node.task.changeFilePaths.length > 0">
              <span aria-hidden="true">·</span>
              <span class="inline-flex items-center gap-0.5 text-foreground/80">
                <FileCode2 :size="10.5" aria-hidden="true" />
                <span>{{ node.task.changeFilePaths.length }} 文件</span>
              </span>
            </template>
          </div>

          <p v-if="node.task.waitingReason" class="text-[11.5px] text-[#9a5b08] dark:text-amber-300 truncate">
            等待处理：{{ node.task.waitingReason }}
          </p>
          <p v-else-if="node.task.failureDetail" class="text-[11.5px] text-destructive truncate">
            {{ node.task.failureDetail }}
          </p>
          <p v-else-if="node.task.resultSummary" class="text-[11.5px] text-muted-foreground truncate">
            {{ plainSummaryExcerpt(node.task.resultSummary, 170) }}
          </p>
        </div>
        <div v-if="!node.maskedUnauthorized && (node.receipt || node.task.matterId)" class="mt-1 flex flex-wrap items-center gap-2" data-row-control @click.stop>
          <Button v-if="node.task.matterId && !node.task.sourceTombstone" type="button" variant="link" size="sm" class="h-7 px-0 text-xs"
            @click="emit('openMatter', node.task.rootConversationId, node.task.matterId)">返回原事项</Button>
          <BotDelegationReceipt :key="node.receipt?.batchId" :node="node" :read-only="readOnly" :stalled="stalled" @changed="fetchList(false)" />
        </div>
      </li>
    </ul>

    <div v-if="response?.hasMore" class="flex justify-center pt-1">
      <Button type="button" size="sm" variant="outline" class="h-7 text-xs" :disabled="loadingMore" @click="fetchList(true)">
        {{ loadingMore ? '加载中…' : '加载更多记录' }}
      </Button>
    </div>
  </section>
</template>

<style scoped>
.dlg-ov-toolbar {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--workbench-glass-edge, var(--border));
  border-radius: 12px;
  background: var(--workbench-glass-card, var(--card));
  box-shadow: var(--workbench-glass-panel-shadow, none);
}
.dlg-ov-seg {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: color-mix(in srgb, var(--muted) 55%, var(--card));
}
.dlg-ov-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.45;
  cursor: pointer;
  transition: background-color 130ms ease-out, color 130ms ease-out, box-shadow 130ms ease-out;
}
.dlg-ov-seg-btn:hover {
  color: var(--foreground);
}
.dlg-ov-seg-btn[data-active="true"] {
  background: var(--card);
  color: var(--foreground);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.dlg-ov-seg-count {
  font-size: 10.5px;
  opacity: 0.72;
}
.dlg-ov-filters {
  display: grid;
  grid-template-columns: minmax(0, 150px) minmax(0, 150px) minmax(0, 1fr);
  gap: 8px;
}
@media (max-width: 680px) {
  .dlg-ov-filters {
    grid-template-columns: minmax(0, 1fr);
  }
}
.dlg-ov-empty {
  padding: 28px 16px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  text-align: center;
  font-size: 12px;
  color: var(--muted-foreground);
  background: color-mix(in srgb, var(--card) 55%, transparent);
}
.dlg-ov-ledger {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--workbench-glass-edge, var(--border));
  border-radius: 12px;
  background: var(--workbench-glass-card, var(--card));
  box-shadow: var(--workbench-glass-panel-shadow, none);
  overflow: hidden;
}
.dlg-ov-item {
  padding: 9px 12px;
  transition: background-color 130ms ease-out;
}
.dlg-ov-item + .dlg-ov-item {
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.dlg-ov-item[data-clickable="true"] {
  cursor: pointer;
}
.dlg-ov-item[data-clickable="true"]:hover {
  background: color-mix(in srgb, var(--yss-color-primary-control, #3e6ae1) 4%, transparent);
}
.dlg-ov-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.dlg-ov-item-body {
  display: grid;
  gap: 2px;
  margin-top: 3px;
  padding-inline-start: 27px;
  min-width: 0;
}
.dlg-ov-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--muted-foreground);
}
.dlg-ov-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 10px;
}
</style>
