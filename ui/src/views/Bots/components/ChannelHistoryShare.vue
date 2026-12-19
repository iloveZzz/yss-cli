<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Share2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { apiRequest } from '@/services/workbench'
import type { BotRound } from '@/services/workbench-bots'

const props = defineProps<{ job: BotRound; members: {id: string; settings: {name: string}}[] }>()
const recipients = computed(() => props.members.filter(m => m.id !== props.job.bot.assistantId))
const recipient = ref('')
const preview = ref<{ texts: string[]; digest: string }>()
const choice = ref(0)
const start = ref(0)
const end = ref(0)
const busy = ref(false)
const note = ref('')
const selection = computed(() => preview.value?.texts[choice.value]?.slice(start.value, end.value) ?? '')
const name = computed(() => recipients.value.find(m => m.id === recipient.value)?.settings.name)
function select(event: Event) {
  const field = event.currentTarget as HTMLTextAreaElement
  start.value = field.selectionStart
  end.value = field.selectionEnd
}
watch(choice, () => { start.value = end.value = 0 })
watch(() => props.job.id, () => { recipient.value = ''; preview.value = undefined; note.value = '' })
async function request(save: boolean) {
  const { id: jobId, bot } = props.job
  const target = recipient.value
  const pick = save ? { digest: preview.value?.digest, index: choice.value, start: start.value, end: end.value } : {}
  busy.value = true
  note.value = ''
  if (!save) { preview.value = undefined; choice.value = 0; start.value = end.value = 0 }
  try {
    const result = await apiRequest<{texts: string[]; digest: string; shared?: boolean}>(
      '/api/bots/conversations/' + bot.conversationId + '/history-share',
      { body: { jobId, recipient: target, ...pick } })
    if (jobId !== props.job.id || target !== recipient.value) return
    if (save && result.shared) {
      note.value = '已分享给' + name.value + '，下一轮可读取选文。'
      preview.value = undefined
      recipient.value = ''
    } else preview.value = result
  } catch (error) {
    note.value = error instanceof Error ? error.message : '暂时无法分享，请重新选择。'
  } finally { busy.value = false }
}
</script>
<template>
  <details v-if="recipients.length" class="text-xs text-muted-foreground">
    <summary class="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"><Share2 :size="13" />分享历史片段</summary>
    <div class="mt-2 grid gap-2 rounded-lg border p-3">
      <select v-model="recipient" :disabled="busy" class="rounded border bg-background p-1" aria-label="接收助手" @change="recipient && request(false)">
        <option disabled value="">选择接收助手</option>
        <option v-for="member in recipients" :key="member.id" :value="member.id">{{ member.settings.name }}</option>
      </select>
      <template v-if="preview && name">
        <select v-model="choice" class="rounded border bg-background p-1" aria-label="来源消息">
          <option v-for="(_, i) in preview.texts" :key="i" :value="i">{{ i ? '助手消息 ' + i : '用户消息' }}</option>
        </select>
        <textarea :key="choice" readonly class="min-h-24 rounded border bg-background p-2 text-foreground" aria-label="选中要分享的文字" :value="preview.texts[choice]" @select="select" />
        <p>只分享选中文字，最多 4000 字。附件和相邻消息保持原范围。</p>
        <blockquote v-if="selection" class="max-h-36 overflow-auto whitespace-pre-wrap border-l-2 pl-2 text-foreground">{{ selection }}</blockquote>
        <Button size="sm" class="justify-self-end" :disabled="busy || !selection.trim() || selection.length > 4000" @click="request(true)">分享给{{ name }} · {{ selection.length }} 字</Button>
      </template>
      <p v-if="note" role="status">{{ note }}</p>
    </div>
  </details>
</template>
