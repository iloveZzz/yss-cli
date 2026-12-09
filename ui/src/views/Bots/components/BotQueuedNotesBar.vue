<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { errorMessage } from '@/services/workbench'
import {
  editBotQueuedNote,
  enqueueBotQueuedNote,
  listBotQueuedNotes,
  requeueBotQueuedNote,
  sendConversationQueuedNotes,
  withdrawBotQueuedNote,
  type BotQueuedNoteItem,
} from '@/services/workbench-bots'

const props = defineProps<{
  targetKind: 'mandate' | 'conversation'
  targetId: string
  active: boolean
  readOnly?: boolean
  projectUnavailable?: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const notes = ref<BotQueuedNoteItem[]>([])
const draft = ref('')
const autoContinue = ref(false)
const editingId = ref<string | null>(null)
const editDraft = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')

const visibleNotes = computed(() =>
  notes.value.filter(n => n.status !== 'withdrawn' && n.status !== 'consumed'),
)
const hasReadyToSend = computed(() =>
  props.targetKind === 'conversation' && visibleNotes.value.some(n => n.status === 'readyToSend'),
)

async function load() {
  if (!props.targetId) { notes.value = []; return }
  try {
    const res = await listBotQueuedNotes(props.targetKind, props.targetId)
    notes.value = res.items
  } catch {
    // Non-blocking background refresh
  }
}

watch([() => props.targetKind, () => props.targetId, () => props.active], () => {
  void load()
}, { immediate: true })

async function submitNote() {
  if (!draft.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await enqueueBotQueuedNote({
      targetKind: props.targetKind,
      targetId: props.targetId,
      content: draft.value.trim(),
      autoContinueReadOnly: props.targetKind === 'conversation' ? autoContinue.value : false,
    })
    draft.value = ''
    notice.value = props.targetKind === 'conversation'
      ? (autoContinue.value ? '已加入下轮队列（本轮结束后将自动以只读继续 1 轮，绝不继承编辑授权）。' : '已加入下轮队列（本轮结束后可一键只读发送）。')
      : '已加入下轮补充队列，将在下一 Mandate 子轮边界生效。'
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

function startEdit(item: BotQueuedNoteItem) {
  editingId.value = item.id
  editDraft.value = item.content
}

async function saveEdit(item: BotQueuedNoteItem) {
  if (!editDraft.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await editBotQueuedNote(item.id, {
      content: editDraft.value.trim(),
      expectedRevision: item.revision,
    })
    editingId.value = null
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleWithdraw(id: string) {
  busy.value = true
  error.value = ''
  try {
    await withdrawBotQueuedNote(id)
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleRequeue(id: string) {
  busy.value = true
  error.value = ''
  try {
    await requeueBotQueuedNote(id)
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleSendReady() {
  if (props.projectUnavailable) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await sendConversationQueuedNotes(props.targetId)
    notice.value = '已以严格只读模式发送队列补充轮次（未改底部草稿与待发送编辑授权）。'
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="active || visibleNotes.length > 0"
    class="mb-2 rounded-md border border-border/80 bg-muted/35 p-2.5 text-xs"
    aria-label="下轮补充队列"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <strong>下轮生效队列（Queued Note · {{ visibleNotes.length }} 条）</strong>
      <Button
        v-if="!readOnly && hasReadyToSend && !active"
        type="button"
        size="sm"
        variant="outline"
        :disabled="busy || projectUnavailable"
        @click="handleSendReady"
      >
        一键以只读发送队列
      </Button>
    </div>
    <p v-if="!readOnly && hasReadyToSend && !active && projectUnavailable" class="mt-1.5 text-muted-foreground">
      当前会话的绑定项目不可用，待发送的队列补充已保留。
    </p>

    <div v-if="!readOnly && active" class="mt-2 space-y-1.5">
      <div class="flex flex-wrap gap-2">
        <Input
          v-model="draft"
          class="flex-1"
          placeholder="当前轮运行中：输入下轮生效的补充指令（零运行时中断）"
          maxlength="2000"
          :disabled="busy"
          @keyup.enter="submitNote"
        />
        <Button type="button" size="sm" variant="outline" :disabled="busy || !draft.trim()" @click="submitNote">
          加入下轮队列
        </Button>
      </div>
      <div v-if="targetKind === 'conversation'" class="flex items-center gap-2">
        <Checkbox
          :id="`qnote-auto-${targetId}`"
          :model-value="autoContinue"
          :disabled="busy"
          @update:model-value="autoContinue = $event === true"
        />
        <Label :for="`qnote-auto-${targetId}`" class="text-xs font-normal text-muted-foreground">
          本轮结束后自动以只读继续 1 轮（绝不继承本轮编辑授权）
        </Label>
      </div>
    </div>

    <ul v-if="visibleNotes.length" class="mt-2 space-y-1.5">
      <li v-for="item in visibleNotes" :key="item.id" class="rounded border border-border/60 bg-background/70 p-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-medium">
            {{ item.status === 'queued' ? '待下轮生效' : item.status === 'readyToSend' ? '待一键只读发送' : '已保留未消费' }}
            <template v-if="item.autoContinueReadOnly"> · 自动只读继续 1 轮</template>
          </span>
          <div v-if="!readOnly" class="flex flex-wrap gap-1">
            <Button v-if="item.status === 'queued' && editingId !== item.id" type="button" size="sm" variant="ghost" :disabled="busy" @click="startEdit(item)">编辑</Button>
            <Button v-if="item.status === 'unconsumed_retained'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleRequeue(item.id)">重新入队</Button>
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleWithdraw(item.id)">撤回</Button>
          </div>
        </div>
        <div v-if="editingId === item.id" class="mt-1.5 flex gap-2">
          <Input v-model="editDraft" class="flex-1" maxlength="2000" :disabled="busy" />
          <Button type="button" size="sm" :disabled="busy || !editDraft.trim()" @click="saveEdit(item)">保存</Button>
          <Button type="button" size="sm" variant="ghost" @click="editingId = null">取消</Button>
        </div>
        <p v-else class="mt-1 whitespace-pre-wrap">{{ item.content }}</p>
        <p v-if="item.status === 'unconsumed_retained' && item.retainedReason" class="mt-0.5 text-amber-700 dark:text-amber-300">
          保留原因：{{ item.retainedReason }}
        </p>
      </li>
    </ul>

    <p v-if="error" role="alert" class="mt-1.5 text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="mt-1.5 text-muted-foreground">{{ notice }}</p>
  </section>
</template>
