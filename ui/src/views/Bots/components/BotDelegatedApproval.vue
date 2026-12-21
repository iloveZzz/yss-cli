<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import { useOnline } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { getBotConversation, type BotRound } from '@/services/workbench-bots'
import { useBotDecision } from '../hooks/useBotDecision'

const props = defineProps<{ conversationId: string; jobId: string; stalled?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const round = shallowRef<BotRound>()
const pending = computed(() => round.value?.bot.writeApproval)
const problem = shallowRef('')
const controller = new AbortController()
const online = useOnline()
const blocked = () => !online.value || !!props.stalled || round.value?.status !== 'waitingInput' || !!problem.value
async function refresh() {
  try {
    const view = await getBotConversation(props.conversationId, controller.signal)
    if (controller.signal.aborted) return
    round.value = view.rounds.find(row => row.id === props.jobId)
    problem.value = ''
    if (pending.value?.status !== 'pending') emit('changed')
  } catch (error) {
    if (!controller.signal.aborted) problem.value = errorMessage(error)
  }
}
const { busy, failure, conflict, uncertain, verifying, check, decide } = useBotDecision(
  () => round.value ?? { id: props.jobId, status: 'waitingInput' },
  () => pending.value, blocked, refresh, updated => { round.value = updated },
)
onMounted(check)
onUnmounted(() => controller.abort())
</script>

<template>
  <section class="my-2 grid min-w-0 gap-2 rounded-md border p-3 text-xs" aria-label="委派写入确认" data-row-control @click.stop>
    <template v-if="pending?.status === 'pending' && round">
      <strong>{{ round.bot.assistantName }} · {{ pending.project }} · {{ pending.path }}</strong>
      <span class="break-all">{{ pending.checkoutPath }} · {{ pending.branch ?? pending.head }}</span>
      <pre v-if="pending.diff" class="max-h-44 overflow-auto whitespace-pre-wrap break-all">{{ pending.diff }}</pre>
      <div class="flex gap-2">
        <Button type="button" size="sm" :disabled="busy || blocked() || !pending.diff || round.bot.liveAccessMode === 'readOnly'"
          @click="decide('allow')">允许本次写入</Button>
        <Button type="button" size="sm" variant="outline" :disabled="busy || blocked()" @click="decide('deny')">继续只读</Button>
      </div>
    </template>
    <span v-if="problem || conflict || failure || uncertain" role="status">{{ problem || conflict || failure || '正在核对写入决定' }}</span>
    <Button v-if="problem || uncertain || conflict || !pending?.diff" type="button" size="sm" variant="link"
      :disabled="verifying" @click="check">重新核对</Button>
  </section>
</template>
