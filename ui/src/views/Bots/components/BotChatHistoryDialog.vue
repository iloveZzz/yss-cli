<script setup lang="ts">
import { computed, onScopeDispose, shallowRef } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { errorMessage } from '@/services/workbench'
import { getBotTrace, type BotConversationView, type BotTrace } from '@/services/workbench-bots'
import BotTraceDialog from './BotTraceDialog.vue'

type Command = { action: 'removeChatRound'; roundId: string } |
  { action: 'clearChatHistory'; version: number; historyRevision: string }

const props = defineProps<{
  view: BotConversationView
  clearReason: string
  blockingRound?: string
  submit: (id: string, command: Command) => Promise<void>
}>()
const emit = defineEmits<{ changed: []; locate: [roundId: string] }>()
const request = shallowRef<Command>()
const pending = shallowRef(false)
const failure = shallowRef('')
const { displayed, release } = useDialogSnapshot(() => request.value)
let destination: string | undefined
function returnToRound(event: Event) {
  release()
  if (destination) {
    event.preventDefault()
    emit('locate', destination)
    destination = undefined
  }
}
const cleared = computed(() => displayed.value?.action === 'clearChatHistory')
const reason = computed(() => {
  const command = request.value
  if (!command || command.action !== 'clearChatHistory') return ''
  if (props.clearReason) return props.clearReason
  if (command.version !== props.view.conversation.version || command.historyRevision !== props.view.historyRevision)
    return '话题已变化，请关闭后重新确认。'
  return ''
})
function clear() {
  if (!props.view.historyRevision) return
  failure.value = ''
  request.value = { action: 'clearChatHistory', version: props.view.conversation.version, historyRevision: props.view.historyRevision }
}
function remove(roundId: string) {
  failure.value = ''
  request.value = { action: 'removeChatRound', roundId }
}
async function confirm() {
  if (!request.value || pending.value || reason.value) return
  pending.value = true
  try {
    await props.submit(props.view.conversation.id, request.value)
    request.value = undefined
    emit('changed')
  } catch (error) {
    failure.value = errorMessage(error)
  } finally { pending.value = false }
}

const listOpen = shallowRef(false)
const traceId = shallowRef('')
const trace = shallowRef<BotTrace>()
const traceError = shallowRef('')
const traces = computed(() => [...(props.view.retainedTraces ?? [])].sort((a, b) => b.at.localeCompare(a.at)))
let controller: AbortController | undefined
onScopeDispose(() => controller?.abort())
async function inspect(id: string) {
  controller?.abort()
  const next = controller = new AbortController()
  traceId.value = id
  trace.value = undefined
  traceError.value = ''
  try {
    const data = await getBotTrace(props.view.conversation.id, id, next.signal)
    if (!next.signal.aborted) trace.value = { ...data, contextInjection: undefined, steps: data.steps.filter(s => s.kind !== 'reasoning') }
  } catch (error) {
    if (!next.signal.aborted) traceError.value = errorMessage(error)
  }
}
defineExpose({ clear, remove, showTraces: () => { listOpen.value = true } })
</script>

<template>
  <Dialog :open="!!request" @update:open="!$event && !pending && (request = undefined)">
    <DialogContent class="sm:max-w-[420px]" @close-auto-focus="returnToRound">
      <DialogHeader>
        <DialogTitle>{{ cleared ? '清空当前话题聊天记录？' : '移除本轮对话？' }}</DialogTitle>
        <DialogDescription v-if="cleared">
          将清空「{{ view.conversation.title }}」的聊天记录并重置助手上下文。其他话题、工程文件、执行追踪和回执会保留。已独立授权的任务摘要、采用记录和成果会保留，不能从中恢复聊天。
        </DialogDescription>
        <DialogDescription v-else>
          本轮提问、回复和关联卡片将从聊天、搜索和近期结果中移除。助手仍可沿用本轮上下文，执行追踪和回执会保留。
        </DialogDescription>
      </DialogHeader>
      <p v-if="reason || failure" role="alert" class="text-sm text-destructive">{{ reason || failure }}</p>
      <DialogFooter>
        <Button type="button" size="sm" variant="outline" :disabled="pending" @click="request = undefined">
          {{ reason ? '返回话题' : '取消' }}
        </Button>
        <Button v-if="reason && blockingRound" type="button" size="sm" :disabled="pending"
          @click="destination = blockingRound; request = undefined">前往处理</Button>
        <Button v-else-if="!reason" type="button" size="sm" variant="destructive" :disabled="pending" @click="confirm">
          {{ pending ? '处理中…' : cleared ? '确认清空' : '确认移除' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog v-model:open="listOpen">
    <DialogContent class="sm:max-w-[440px]">
      <DialogHeader>
        <DialogTitle>保留的执行追踪</DialogTitle>
        <DialogDescription>按执行时间查看原轮记录，查看不会恢复聊天或改变助手上下文。</DialogDescription>
      </DialogHeader>
      <div class="max-h-[50vh] overflow-y-auto">
        <Button v-for="item in traces" :key="item.id" class="w-full justify-between" type="button" variant="ghost" size="sm" @click="inspect(item.id)">
          <span>{{ new Date(item.at).toLocaleString() }}</span>
          <span class="ml-auto font-mono text-xs text-muted-foreground">{{ item.id.slice(0, 8) }}</span>
          <ChevronRight />
        </Button>
      </div>
    </DialogContent>
  </Dialog>
  <BotTraceDialog v-if="traceId" :model-value="!!traceId" :trace="trace"
    :assistant="trace?.job.bot.assistantName ?? '助手'" :conversation-id="view.conversation.id" :job-id="traceId"
    :error="traceError" @retry="inspect(traceId)" @update:model-value="!$event && (traceId = '')" />
</template>
