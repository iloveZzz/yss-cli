<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowUpRight, GitBranch, RotateCcw, Square, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorMessage } from '@/services/workbench'
import {
  cancelAllConversationDelegations,
  retryAllInterruptedDelegations,
  type ConversationDelegationsResponse,
} from '@/services/workbench-delegation'

const props = defineProps<{
  conversationId: string
  data: ConversationDelegationsResponse | null
  readOnly?: boolean
  stalled?: boolean
  stopDialogOpen: boolean
}>()

const emit = defineEmits<{
  'update:stopDialogOpen': [value: boolean]
  openTrace: [traceId: string, focusDelegationId?: string]
  openConversation: [conversationId: string]
  stopParentOnly: []
  stopParentAndChildren: []
  changed: []
}>()

const busy = shallowRef(false)
const confirmAll = shallowRef(false)
const notice = shallowRef('')
const error = shallowRef('')

const activeCount = computed(() => props.data?.summary.activeCount ?? 0)
const queuedCount = computed(() => props.data?.summary.queuedCount ?? 0)
const waitingHumanCount = computed(() => props.data?.summary.waitingHumanCount ?? 0)
const waitingChildrenCount = computed(() => props.data?.summary.waitingChildrenCount ?? 0)
const pendingReceipt = computed(() => props.data?.items.find(i => i.receipt?.canRecover && i.canViewTrace && !i.maskedUnauthorized))
const restartNotice = computed(() => props.data?.restartNotice ?? null)

const firstActiveTraceId = computed(() => {
  const hit = props.data?.items.find(i =>
    ['queued', 'running', 'waiting_children', 'waiting_human', 'canceling'].includes(i.task.status),
  )
  return hit?.task.traceId ?? props.data?.items[0]?.task.traceId ?? ''
})

const firstWaitingHuman = computed(() =>
  props.data?.items.find(i => i.task.status === 'waiting_human' && i.canOpenConversation && i.task.calleeConversationId),
)

async function handleCancelAll() {
  if (busy.value || props.readOnly) return
  confirmAll.value = false
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await cancelAllConversationDelegations(props.conversationId)
    notice.value = res.canceledIds.length > 0 ? `已请求中止 ${res.canceledIds.length} 项后台委派，请核对退出状态。` : '当前无在途委派任务。'
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function handleRetryInterrupted() {
  if (busy.value || props.readOnly || props.stalled) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await retryAllInterruptedDelegations(props.conversationId)
    notice.value = res.retriedIds.length > 0
      ? `已重新发起 ${res.retriedIds.length} 项中断委派任务。`
      : '没有可重试的中断任务。'
    if (res.skipped.length) notice.value += ' 已跳过 ' + res.skipped.map(item => item.id + ' · ' + item.reason).join('，')
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Transition name="dlg-dock">
    <div v-if="activeCount > 0 || data?.summary.pendingWakeup || (restartNotice && restartNotice.interruptedCount > 0) || notice || error" class="bot-dlg-dock">
      <div v-if="data?.summary.pendingWakeup" class="bot-dlg-strip" data-tone="warn" role="status">
        <div class="bot-dlg-strip-main">
          <TriangleAlert :size="13" aria-hidden="true" />
          <span>有结果待汇总<template v-if="restartNotice?.pendingSummaryCount"> · 重启后保留 {{ restartNotice.pendingSummaryCount }} 份回执，未自动恢复</template></span>
        </div>
        <Button v-if="!readOnly && pendingReceipt" type="button" size="sm" variant="outline"
          @click="emit('openTrace', pendingReceipt.task.traceId, pendingReceipt.task.id)">核对回执</Button>
      </div>
      <!-- Cold restart interruption notice -->
      <div
        v-if="restartNotice && restartNotice.interruptedCount > 0"
        class="bot-dlg-strip"
        data-tone="warn"
        role="status"
      >
        <div class="bot-dlg-strip-main">
          <TriangleAlert :size="13" class="shrink-0" aria-hidden="true" />
          <span class="truncate">
            重启前有 <strong class="tabular-nums">{{ restartNotice.interruptedCount }}</strong> 项委派已中断（未自动重跑）
            <template v-if="restartNotice.completedCount > 0">· 已完成 {{ restartNotice.completedCount }} 项</template>
          </span>
        </div>
        <div class="bot-dlg-strip-actions">
          <Button
            v-if="!readOnly"
            type="button"
            size="sm"
            variant="outline"
            class="h-6 px-2 text-[11px]"
            :disabled="busy || stalled"
            @click="handleRetryInterrupted"
          >
            <RotateCcw :size="11" aria-hidden="true" />
            <span>重试全部</span>
          </Button>
          <Button
            v-if="!readOnly && restartNotice.traceIds[0]"
            type="button"
            size="sm"
            variant="ghost"
            class="h-6 px-2 text-[11px]"
            @click="emit('openTrace', restartNotice.traceIds[0])"
          >
            记录
          </Button>
        </div>
      </div>

      <!-- In-flight non-blocking async delegation bar -->
      <div
        v-if="activeCount > 0"
        class="bot-dlg-strip"
        :data-tone="waitingHumanCount > 0 ? 'warn' : 'active'"
        role="status"
        aria-live="polite"
      >
        <div class="bot-dlg-strip-main">
          <span class="bot-dlg-pulse-dot" aria-hidden="true" />
          <GitBranch :size="12.5" class="shrink-0 opacity-85" aria-hidden="true" />
          <span class="truncate">
            后台委派 <strong class="tabular-nums">{{ activeCount }}</strong> 项运行中
            <template v-if="queuedCount > 0"> · 排队 {{ queuedCount }}</template>
            <template v-if="waitingChildrenCount > 0"> · 等下属 {{ waitingChildrenCount }}</template>
            <template v-if="waitingHumanCount > 0"> · <strong>待确认 {{ waitingHumanCount }}</strong></template>
            <span class="hidden sm:inline opacity-75"> · 主会话可继续对话</span>
          </span>
        </div>
        <div class="bot-dlg-strip-actions">
          <Button
            v-if="firstWaitingHuman?.task.calleeConversationId"
            type="button"
            size="sm"
            class="h-6 px-2 text-[11px]"
            @click="emit('openConversation', firstWaitingHuman.task.calleeConversationId)"
          >
            前往处理
          </Button>
          <Button
            v-if="!readOnly && firstActiveTraceId"
            type="button"
            size="sm"
            variant="ghost"
            class="h-6 px-2 text-[11px]"
            @click="emit('openTrace', firstActiveTraceId)"
          >
            <span>调用树</span>
            <ArrowUpRight :size="11" aria-hidden="true" />
          </Button>
          <Button
            v-if="!readOnly"
            type="button"
            size="sm"
            variant="outline"
            class="h-6 px-2 text-[11px]"
            :disabled="busy"
            @click="confirmAll = true"
          >
            <Square :size="10" aria-hidden="true" />
            <span>全部中止</span>
          </Button>
        </div>
      </div>

      <p v-if="error" class="rounded-md bg-destructive/10 px-2.5 py-1 text-[11.5px] text-destructive" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="rounded-md bg-muted/70 px-2.5 py-1 text-[11.5px] text-muted-foreground" role="status">{{ notice }}</p>
    </div>
  </Transition>

  <Dialog v-model:open="confirmAll">
    <DialogContent>
      <DialogHeader>
        <DialogTitle>中止本对话全部委派</DialogTitle>
        <DialogDescription>将请求中止本对话所有事项的后台委派，共 {{ activeCount }} 项。若只需停止一项，请在调用树中选择对应任务。</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" type="button" @click="confirmAll = false">取消</Button>
        <Button variant="destructive" type="button" :disabled="readOnly || busy || !activeCount" @click="handleCancelAll">确认全部中止</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <!-- Two-choice Stop Confirmation Dialog (FR-07.2 / Q6) -->
  <Dialog :open="stopDialogOpen" @update:open="emit('update:stopDialogOpen', $event)">
    <DialogContent class="bot-dialog bot-dialog-compact">
      <DialogHeader class="bot-dialog-header">
        <DialogTitle class="bot-dialog-title">停止当前主轮次</DialogTitle>
        <DialogDescription class="bot-dialog-description">
          本对话仍有 {{ activeCount }} 项委派在途。全部中止会影响本对话内所有事项的子任务。
        </DialogDescription>
      </DialogHeader>
      <DialogFooter class="bot-dialog-footer flex-wrap gap-2">
        <Button type="button" variant="outline" @click="emit('update:stopDialogOpen', false)">取消</Button>
        <Button
          type="button"
          variant="secondary"
          @click="emit('update:stopDialogOpen', false); emit('stopParentOnly')"
        >
          仅停主轮次（子任务继续）
        </Button>
        <Button
          type="button"
          variant="destructive"
          @click="emit('update:stopDialogOpen', false); emit('stopParentAndChildren')"
        >
          停止主轮次和本对话全部子任务
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.bot-dlg-dock {
  display: grid;
  gap: 5px;
  margin-bottom: 6px;
}
.bot-dlg-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 5px 8px 5px 10px;
  border-radius: 9px;
  border: 1px solid var(--border);
  font-size: 12px;
  line-height: 1.35;
}
.bot-dlg-strip[data-tone="active"] {
  border-color: color-mix(in srgb, var(--yss-color-primary-control, #3e6ae1) 28%, var(--border));
  background: color-mix(in srgb, var(--yss-colors-primary-bg, #edf2ff) 72%, var(--card));
  color: #1e429f;
}
.bot-dlg-strip[data-tone="warn"] {
  border-color: color-mix(in srgb, #d97706 32%, var(--border));
  background: color-mix(in srgb, #fef3c7 68%, var(--card));
  color: #92400e;
}
.bot-dlg-strip-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.bot-dlg-strip-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.bot-dlg-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  flex: none;
  animation: bot-dlg-pulse 1.6s ease-in-out infinite;
}
@keyframes bot-dlg-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.42; transform: scale(0.84); }
}
@media (prefers-reduced-motion: reduce) {
  .bot-dlg-pulse-dot { animation: none; }
}
.dlg-dock-enter-active,
.dlg-dock-leave-active {
  transition: opacity var(--workbench-motion-panel, 210ms) var(--workbench-motion-ease, cubic-bezier(.16, 1, .3, 1)),
    transform var(--workbench-motion-panel, 210ms) var(--workbench-motion-ease, cubic-bezier(.16, 1, .3, 1));
}
.dlg-dock-enter-from,
.dlg-dock-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
</style>
