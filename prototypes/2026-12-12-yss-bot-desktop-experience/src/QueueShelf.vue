<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { ChevronDown, ListPlus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { BotQueuedNotesBar } from '@/features/bot-delivery'
import { members } from './catalog'
import { online } from './offline'
import type { Assistant } from '@/services/workbench-bots'
import type { Task } from './model'
const props = defineProps<{
  task: Task
  active: boolean
  recipient?: Assistant
  host: string
  assistant: Assistant
}>()
const open = defineModel<boolean>('open', { required: true })
const region = ref<HTMLElement>()
const toggle = ref<{ $el?: HTMLElement }>()
const id = useId()
const pending = ref('')
const latest = computed(() => props.task.queue.at(-1))
const channel = computed(() => props.task.agent === 3)
function toggleQueue() {
  open.value = !open.value
  if (open.value)
    nextTick(() =>
      region.value?.querySelector<HTMLInputElement>('input:not([type=hidden]):not(:disabled)')?.focus(),
    )
  else toggle.value?.$el?.focus()
}
function recordDraft(event: Event) {
  if (event.target instanceof HTMLInputElement && event.target.placeholder)
    pending.value = event.target.value.trim()
}
async function refresh() {
  await nextTick()
  const input = region.value?.querySelector<HTMLInputElement>('input[placeholder]')
  if (input) pending.value = input.value.trim()
}
</script>
<template>
  <div
    v-if="active || task.queue.length || pending"
    class="queue-shelf"
    :data-open="open"
    @keydown.esc.stop="open && toggleQueue()"
  >
    <Button
      ref="toggle"
      variant="ghost"
      class="queue-trigger"
      :aria-expanded="open"
      :aria-controls="id"
      @click="toggleQueue"
    >
      <ListPlus /><strong>下轮补充队列 · {{ task.queue.length }} 条</strong>
      <span v-if="!open && pending" class="queue-last">未加入 · {{ pending }}</span>
      <span v-else-if="!open && latest" class="queue-last"
        >{{
          latest.status === 'unconsumed_retained'
            ? '已保留'
            : latest.status === 'readyToSend'
              ? '待发送'
              : '最新'
        }}
        · {{ latest.content }}</span
      >
      <span class="queue-action">{{ open ? '收起' : task.queue.length || pending ? '展开' : '添加补充' }}</span>
      <ChevronDown class="queue-arrow" />
    </Button>
    <div v-show="open" :id="id" ref="region" class="queue-panel" @input="recordDraft">
      <BotQueuedNotesBar
        :key="task.id"
        target-kind="conversation"
        :target-id="task.id"
        :waiting="task.phase === 'review'"
        :channel="channel"
        :active="active"
        :read-only="!online || !!task.request"
        :active-assistant-id="assistant.id"
        :channel-members="channel ? members : undefined"
        :recipient="
          recipient ? { assistantId: recipient.id, expectedRuntime: recipient.settings.runtime } : undefined
        "
        :recipient-label="
          recipient
            ? recipient.settings.name +
              ' · ' +
              host +
              ' · ' +
              (recipient.settings.runtime.model?.id || '默认模型')
            : undefined
        "
        @changed="refresh"
      />
      <p v-if="task.request" class="queue-note">核对回执期间保留已有补充。</p>
      <p v-else-if="!active && pending" class="queue-note">文字已暂存，开始新一轮后可继续补充。</p>
      <p v-else-if="!online" class="queue-note">恢复连接后可添加补充。</p>
    </div>
  </div>
</template>
