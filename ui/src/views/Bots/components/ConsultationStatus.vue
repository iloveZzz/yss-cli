<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { assistantLabel, resumeWaitingChannelAnswer, retryChannelAnswer, type Assistant, type BotRound } from '@/services/workbench-bots'
import { BOT_MAX_USER_IMAGES_PER_TURN, uploadBotDraftImage } from '@/services/workbench-media'

const props = defineProps<{ root: BotRound; rounds: BotRound[]; members: Assistant[]; allowRetry: boolean }>()
const emit = defineEmits<{ refresh: [] }>()
const selected = shallowRef('')
const files = shallowRef<File[]>([])
const busy = shallowRef(false)
const message = shallowRef('')
const participants = computed(() => {
  const group = props.root.bot.consultation!
  return group.members.map(id => {
    const bot = props.members.find(m => m.id === id)
    const jobs = props.rounds.filter(job => job.bot.consultation?.root === group.root && job.bot.assistantId === id)
    const last = jobs.at(-1)
    const name = bot ? assistantLabel(bot, props.members) : last?.bot.assistantName || '原成员'
    const status = !last ? group.holds?.[id] || '等待执行'
      : ['completed','succeeded'].includes(last.status) ? '已答复'
      : last.error?.code === 'native_exit_unverified' ? '待核实'
      : last.status === 'failed' ? '失败'
      : ['canceled','cancelled','stopped'].includes(last.status) ? '已停止'
      : ['interrupted','recoveryRequired'].includes(last.status) ? '待核实'
      : last.status === 'waitingInput' ? '等待回复' : last.agentStartedAt ? '回答中' : '等待执行'
    return { id, name, status, last, count: jobs.length,
      retry: bot && jobs.length && jobs.every(job => job.status === 'failed' && job.error?.code !== 'native_exit_unverified') }
  })
})
function choose(id: string) {
  selected.value = id
  message.value = ''
  files.value = []
}
function attach(event: Event) {
  files.value = Array.from((event.target as HTMLInputElement).files ?? [])
}
async function retry(id: string, previous?: string) {
  if (!props.allowRetry || busy.value || files.value.length > BOT_MAX_USER_IMAGES_PER_TURN) return
  const conversation = props.root.bot.conversationId
  busy.value = true
  try {
    if (!previous) {
      await resumeWaitingChannelAnswer(conversation, props.root.id, id)
      choose('')
      return
    }
    const uploads = []
    for (const file of files.value) uploads.push((await uploadBotDraftImage(conversation, file)).mediaId)
    await retryChannelAnswer(conversation, props.root.id, id, previous, uploads)
    choose('')
  } catch (cause) {
    message.value = errorMessage(cause) + ' 请核对原记录。'
  } finally {
    emit('refresh')
    busy.value = false
  }
}
</script>

<template>
  <section class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs text-muted-foreground" aria-label="分别答复" aria-live="polite">
    <strong>分别答复 · 只读</strong>
    <div v-for="item in participants" :key="item.id" class="flex flex-wrap items-center gap-1">
      <span>{{ item.name }}<template v-if="item.last?.bot.checkout"> · {{ item.last.bot.checkout.name }}</template> · {{ item.status }}{{ item.count > 1 ? ' · 第 ' + item.count + ' 次' : '' }}</span>
      <template v-if="!item.last && item.status !== '结果待核实' && allowRetry && (!selected || item.id === selected)">
        <Button v-if="!selected" type="button" variant="outline" size="sm" @click="choose(item.id)">继续等待项</Button>
        <template v-else>
          <span>核对后仅向尚未开始的 {{ item.name }} 交付原问题及原附件。已送达的内容不会重发。</span>
          <Button type="button" size="sm" :disabled="busy" @click="retry(item.id)">确认继续</Button>
          <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="choose('')">取消</Button>
        </template>
      </template>
      <Button v-if="item.retry && allowRetry && !selected" type="button" variant="outline" size="sm" :aria-label="'仅补' + item.name" @click="choose(item.id)">仅补此人</Button>
      <div v-if="item.id === selected && item.retry && item.last" class="flex w-full flex-wrap items-center gap-2">
        <span>只重发原提问的文字给 {{ item.name }}。需要图片时请重新选择，当前草稿不变。</span>
        <input type="file" class="max-w-full" aria-label="重新选择补答图片" accept="image/png,image/jpeg,image/gif,image/webp" multiple :disabled="busy" @change="attach">
        <span v-if="files.length > BOT_MAX_USER_IMAGES_PER_TURN">最多选择 {{ BOT_MAX_USER_IMAGES_PER_TURN }} 张图片</span>
        <Button type="button" size="sm" :disabled="busy || !allowRetry || files.length > BOT_MAX_USER_IMAGES_PER_TURN" @click="retry(item.id, item.last.id)">确认只读补答</Button>
        <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="choose('')">取消</Button>
      </div>
    </div>
    <Button v-if="participants.some(p => !p.last || p.status === '待核实')" type="button" variant="ghost" size="sm" @click="emit('refresh')">核实原记录</Button>
    <span v-if="message" role="alert">{{ message }}</span>
  </section>
</template>
