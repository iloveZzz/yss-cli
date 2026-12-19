<script setup lang="ts">
import { computed, nextTick, shallowRef } from 'vue'
import { ContactRound, Ellipsis, Layers, LoaderCircle, Monitor, RotateCcw, Send, SlidersHorizontal, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Assistant, BotRound } from '@/services/workbench-bots'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'
import { directState } from '../hooks/useDirectRequests'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  assistant: Assistant
  scope: string
  service: string
  offline: boolean
  unavailable: boolean
  readiness: string
  active?: BotRound
  stopping: boolean
  stopped: boolean
  pending?: DirectRequest
  linked?: DirectRequest
  busy: boolean
  canPropose: boolean
}>()
const emit = defineEmits<{
  scope: [event: Event]
  stop: []
  retry: []
  check: []
  progress: [item: DirectRequest]
  preview: []
  propose: []
}>()
const pane = shallowRef<'assistant' | 'service'>()
const primary = computed(() => {
  if (props.offline) return { state: '服务中断', tone: 'text-destructive', label: '检查服务', icon: Monitor, action: 'service' }
  if (props.active) return { state: props.stopping ? '停止核对中' : props.active.status === 'waitingInput' ? '等待答复' : '回复中',
    tone: 'text-primary', label: '停止回复', icon: Square, action: 'stop' }
  if (props.stopped) return { state: '已停止', tone: 'text-muted-foreground', label: '重新回答', icon: RotateCcw, action: 'retry' }
  if (props.pending) return { state: '待转交', tone: 'text-(--ap-wait)', label: '预览转交', icon: Send, action: 'preview' }
  if (props.linked) return { state: directState(props.linked), tone: props.linked.link?.pendingAuthorization
    ? 'text-(--ap-wait)' : 'text-primary', label: '查看进度', icon: Layers, action: 'progress' }
  if (props.unavailable) return { state: props.readiness, tone: 'text-destructive', label: '检查服务', icon: Monitor, action: 'service' }
  return { state: props.readiness, tone: props.readiness === '已就绪' ? 'text-(--ap-good)' : 'text-muted-foreground',
    label: '运行设置', icon: SlidersHorizontal, action: 'scope' }
})
function run(event: Event) {
  switch (primary.value.action) {
    case 'service': inspect('service', event); break
    case 'stop': emit('stop'); break
    case 'retry': emit('retry'); break
    case 'preview': emit('preview'); break
    case 'progress': if (props.linked) emit('progress', props.linked); break
    default: emit('scope', event)
  }
}
let origin: HTMLElement | undefined
function inspect(which: 'assistant' | 'service', event?: Event) {
  origin = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.getElementById('direct-more') ?? undefined
  void nextTick(() => { pane.value = which })
}
function restore(event: Event) {
  if (origin?.isConnected) { event.preventDefault(); origin.focus() }
  origin = undefined
}
</script>

<template>
  <header class="matter-channel-bar direct-bar" aria-label="单聊操作栏">
    <Button type="button" variant="ghost" size="sm" class="direct-name" :title="assistant.settings.name"
      :aria-label="assistant.settings.name + '的信息'" @click="inspect('assistant', $event)">
      <BotAvatar :avatar="assistant.settings.avatar" :identity="assistant.id" :size="22" />
      <span class="truncate font-semibold">{{ assistant.settings.name }}</span>
    </Button>
    <span class="direct-scope truncate text-xs text-muted-foreground" :title="scope">{{ scope }}</span>
    <span class="flex-1" aria-hidden="true" />
    <span role="status" class="direct-status inline-flex shrink-0 items-center text-xs" :class="primary.tone">
      <LoaderCircle v-if="active && !offline" :size="13" class="motion-safe:animate-spin" aria-hidden="true" />
      <i v-else class="size-[7px] rounded-full bg-current" aria-hidden="true" />{{ primary.state }}
    </span>
    <Button id="bot-run-settings-trigger" type="button" class="direct-action shrink-0" variant="ghost" size="sm"
      :disabled="primary.action === 'stop' ? stopping || busy : busy && primary.action !== 'service'" @click="run">
      <component :is="primary.icon" />{{ primary.label }}
    </Button>
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button id="direct-more" type="button" size="sm" variant="ghost" aria-label="更多单聊操作" title="更多单聊操作"><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem @select="inspect('assistant')"><ContactRound />助手信息</DropdownMenuItem>
        <DropdownMenuItem v-if="primary.action !== 'scope'" @select="emit('scope', $event)"><SlidersHorizontal />运行设置</DropdownMenuItem>
        <DropdownMenuItem v-if="!offline" @select="inspect('service')"><Monitor />本机执行状态</DropdownMenuItem>
        <DropdownMenuItem v-if="canPropose" @select="emit('propose')"><Send />预览转交本次输入</DropdownMenuItem>
        <DropdownMenuItem v-if="linked && primary.action !== 'progress'" :disabled="offline" @select="emit('progress', linked)">
          <Layers />查看原事项
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </header>
  <Dialog :open="!!pane" @update:open="!$event && (pane = undefined)">
    <DialogContent class="sm:max-w-md" @close-auto-focus="restore">
      <DialogHeader>
        <DialogTitle>{{ pane === 'assistant' ? '助手信息' : '本机执行状态' }}</DialogTitle>
        <DialogDescription>{{ service }}</DialogDescription>
      </DialogHeader>
      <div v-if="pane === 'assistant'" class="space-y-2 text-sm break-words">
        <div class="flex items-center gap-2"><BotAvatar :avatar="assistant.settings.avatar" :identity="assistant.id" :size="32" />
          <strong>{{ assistant.settings.name }}</strong></div>
        <p v-if="assistant.settings.title !== assistant.settings.name">{{ assistant.settings.title }}</p>
        <p>本话题范围 · {{ scope }}</p>
        <p class="text-xs text-muted-foreground">转交前可以核对接收人和摘要。更改本话题范围不会授予频道权限。</p>
      </div>
      <p v-else class="text-sm">检查服务只更新连接与运行状态，输入会保留，恢复后不会自动重发。</p>
      <DialogFooter>
        <Button type="button" variant="outline" @click="pane = undefined">返回</Button>
        <Button v-if="pane === 'assistant'" type="button" @click="pane = undefined; emit('scope', $event)">运行设置</Button>
        <Button v-else type="button" @click="emit('check')">重新检查</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.direct-bar .direct-name { flex: 0 1 auto; min-width: 0; justify-content: flex-start; }
.direct-name :deep(.bot-avatar) { flex: none; }
.direct-scope { max-width: 42%; }
.direct-status { margin-inline: 6px 9px; gap: 6px; }
@container channel-bar (max-width: 560px) {
  .direct-scope { display: none; }
  .direct-bar > button { padding-inline: 6px; }
  .direct-status { margin-inline: 3px; gap: 4px; }
}
@container channel-bar (max-width: 360px) {
  .direct-action :deep(svg) { display: none; }
  .direct-bar > button { padding-inline: 3px; }
}
</style>
