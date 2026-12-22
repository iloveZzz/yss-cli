<script setup lang="ts">
import { computed, ref } from 'vue'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { dateLabel } from '@/services/workbench'
import { editBotQueuedNote, listBotQueuedNotes, requeueBotQueuedNote, withdrawBotQueuedNote, type BotQueuedNoteItem } from '@/services/workbench-bots'

const props = defineProps<{ targetKind: 'mandate' | 'conversation'; readOnly: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const notes = ref<BotQueuedNoteItem[]>([])
const history = ref(false)
const editing = ref<Pick<BotQueuedNoteItem, 'id' | 'revision' | 'content'>>()
async function saveEdit() {
  const draft = editing.value
  if (props.readOnly || !draft?.content.trim()) return
  await runAction(async () => {
    await editBotQueuedNote(draft.id, { expectedRevision: draft.revision, content: draft.content.trim() })
    editing.value = undefined
  }, '已保存补充。')
}
const visible = computed(() => notes.value.filter(note => history.value === ['consumed', 'withdrawn'].includes(note.status)))
const labels = { queued: '等待下一轮', readyToSend: '待发送', consumed: '已采用', unconsumed_retained: '已保留', withdrawn: '已撤回' }
const { busy, errorBanner, statusBanner, runAction } = useBotRecordActions(async signal => {
  const result = await listBotQueuedNotes(props.targetKind, undefined, signal, true)
  if (!signal.aborted) notes.value = result.items.filter(item => item.targetKind === props.targetKind)
}, () => emit('changed'), { clearRecords: () => { notes.value = [] } })
</script>
<template>
  <div class="space-y-2 text-xs">
    <Button size="sm" variant="ghost" :aria-pressed="history" @click="history = !history">{{ history ? '返回待处理' : '查看已采用和已撤回' }}</Button>
    <p v-if="errorBanner" role="alert" class="text-destructive">{{ errorBanner }}</p>
    <p v-else-if="!visible.length" class="text-muted-foreground">暂无补充记录。</p>
    <p v-if="statusBanner" role="status">{{ statusBanner }}</p>
    <article v-for="note in visible" :key="note.id" class="space-y-2 rounded-md border p-3">
      <div class="flex flex-wrap justify-between gap-2">
        <strong>{{ labels[note.status] }}</strong><span>{{ dateLabel(note.updatedAt) }}</span>
      </div>
      <form v-if="!readOnly && editing?.id === note.id" class="flex flex-wrap gap-1" @submit.prevent="saveEdit">
        <Input v-model="editing.content" class="flex-1" aria-label="补充内容" maxlength="2000" required />
        <Button type="submit" size="sm" :disabled="busy || !editing.content.trim()">保存</Button>
        <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="editing = undefined">取消</Button>
      </form>
      <p v-else class="whitespace-pre-wrap break-words text-sm">{{ note.content }}</p>
      <p class="break-all text-muted-foreground">{{ targetKind === 'mandate' ? '原任务' : '原话题' }} · {{ note.targetId }}</p>
      <p v-if="note.retainedReason">{{ note.retainedReason }}</p>
      <template v-if="!readOnly && !history && editing?.id !== note.id">
        <Button v-if="targetKind === 'conversation' && note.status === 'queued'" size="sm" variant="outline" :disabled="busy || !!editing"
          @click="editing = { id: note.id, content: note.content, revision: note.revision }">编辑</Button>
        <Button v-if="targetKind === 'conversation' && note.status === 'unconsumed_retained'" size="sm" variant="outline" :disabled="busy"
          @click="runAction(async () => { await requeueBotQueuedNote(note.id, note.revision) }, '已放回原队列。')">放回原队列</Button>
        <Button size="sm" variant="ghost" :disabled="busy"
          @click="runAction(async () => { await withdrawBotQueuedNote(note.id) }, '已撤回补充。')">撤回</Button>
      </template>
    </article>
  </div>
</template>
