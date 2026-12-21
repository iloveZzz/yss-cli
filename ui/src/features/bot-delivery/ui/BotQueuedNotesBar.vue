<script setup lang="ts">
import { ChevronDown, ListPlus } from '@lucide/vue'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { guideRecipient } from '@yss/protocol/bot-guidance'
import { agentHostLabels } from '@/services/workbench-platform'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  assistantLabel,
  botPermissionLabels,
  guideBotTurn,
  type Assistant,
  type QueueRecipient,
  type TurnGuide,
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
  guidanceJob?: string
  activeAssistantId?: string
  independent?: boolean
  deferIfBusy?: boolean
  channelMembers?: Assistant[]
  waiting?: boolean
  channel?: boolean
  routeQueue?: (text: string, chosen: string) => { recipient?: QueueRecipient; label: string }
  recipient?: QueueRecipient
  recipientLabel?: string
  initialDraft?: string
}>()

const emit = defineEmits<{ changed: []; draft: [id: string, value: string] }>()

const notes = ref<BotQueuedNoteItem[]>([])
const draft = ref(props.initialDraft ?? '')
watch(draft, value => emit('draft', props.targetId, value), { flush: 'sync' })
const panelId = useId()
const expanded = ref(false)
const composing = ref(false)
function togglePanel() {
  expanded.value = !expanded.value
  void nextTick(() => {
    if (expanded.value) document.getElementById(panelId)?.querySelector<HTMLInputElement>('input[placeholder]:enabled')?.focus()
    else document.getElementById(panelId + '-toggle')?.focus()
  })
}

useEventListener(document, 'keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !expanded.value ||
      !compact.value || redirect.value ||
      document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return
  const target = event.target
  const shelf = document.getElementById(panelId)?.parentElement
  if (target !== document.body && (!(target instanceof Node) || !shelf?.contains(target))) return
  event.preventDefault()
  togglePanel()
})

const autoContinue = ref(false)
const editingId = ref<string | null>(null)
const editDraft = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')

type PendingGuide = { job: string; request: TurnGuide }
const receiptKey = 'yss.bot.guide.' + props.targetId
function readPending() {
  if (props.targetKind !== 'conversation' || props.readOnly) return
  try {
    const value: PendingGuide = JSON.parse(sessionStorage.getItem(receiptKey) ?? 'null')
    if (typeof value?.job === 'string' && typeof value.request?.requestId === 'string' &&
        typeof value.request.text === 'string') return value
  } catch { /* In-memory recovery still works if storage is unavailable. */ }
}
function rememberPending(item: PendingGuide, resolved = false) {
  try {
    if (!resolved) sessionStorage.setItem(receiptKey, JSON.stringify(item))
    else if (readPending()?.request.requestId === item.request.requestId) sessionStorage.removeItem(receiptKey)
  } catch { /* Keep the current view usable without session storage. */ }
}
const checking = ref<PendingGuide | undefined>(readPending())
const redirect = ref<{ request: TurnGuide; label: string }>()
watch(() => props.guidanceJob, () => {
  redirect.value = undefined
  if (props.channel) notice.value = ''
})
async function guide(mode: TurnGuide['mode'], note?: BotQueuedNoteItem, confirm = false) {
  if (busy.value || props.readOnly) return
  const job = checking.value?.job ?? props.guidanceJob
  if (!job) return
  const request: TurnGuide | undefined = checking.value?.request ?? (confirm ? redirect.value?.request : {
    requestId: crypto.randomUUID(), mode, text: note?.content ?? draft.value.trim(),
    ...(props.deferIfBusy && mode === 'steer' ? { sendAfterReply: true as const } : {}),
    ...(note ? { withdrawQueuedNoteId: note.id } : {}),
    ...(props.waiting ? { confirmAbortWaiting: true } : {}),
  })
  if (!request?.text) return
  if (!checking.value && mode === 'interrupt' && !confirm) {
    let label = ''
    if (props.channel) {
      const members = props.channelMembers ?? []
      const id = guideRecipient(request.text, members.map(a => ({ id: a.id, name: a.settings.name })), props.activeAssistantId ?? '')
      const target = members.find(a => a.id === id)
      if (!target) {
        error.value = '接手成员不明确或已离开频道，请只 @ 一位当前成员，并在名字后留空格。'
        return
      }
      request.assistantId = target.id
      request.expectedAssistantVersion = target.version
      const { name, runtime } = target.settings
      const model = runtime.model ? runtime.model.provider + ' / ' + runtime.model.id : '当前默认模型'
      if (!runtime.model && runtime.host !== 'dsh') {
        error.value = '请先为接手助手选择模型。'
        return
      }
      label = (id === props.activeAssistantId ? '继续交给' : '改交给') + name + ' · ' + agentHostLabels[runtime.host] + ' · ' + model
    }
    error.value = notice.value = ''
    redirect.value = { request, label }
    return
  }
  redirect.value = undefined
  busy.value = true
  const pending = { job, request }
  rememberPending(pending)
  notice.value = error.value = ''
  try {
    const result = await guideBotTurn(props.targetId, job, request, !!checking.value)
    rememberPending(pending, true)
    checking.value = undefined
    notice.value = result.queuedNoteId && !props.channel ? '已转入下轮，可编辑或撤回。' : result.message
    if (!request.withdrawQueuedNoteId && draft.value.trim() === request.text) draft.value = ''
    await load()
    emit('changed')
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 &&
        String(err.context.uncertain) !== 'true') {
      rememberPending(pending, true)
      checking.value = undefined
      error.value = errorMessage(err)
      if (!draft.value) draft.value = request.text
      else if (draft.value.trim() !== request.text) error.value += ' 未发送的指令为「' + request.text + '」。'
      await load()
    } else {
      checking.value = { job, request }
      notice.value = '送达结果待核对，暂不重发或排队。'
    }
  } finally { busy.value = false }
}

const visibleNotes = computed(() =>
  notes.value.filter(n => n.status !== 'withdrawn' && n.status !== 'consumed'),
)
const latest = computed(() => visibleNotes.value.reduce<BotQueuedNoteItem | undefined>(
  (last, item) => !last || (item.updatedAt ?? '') >= (last.updatedAt ?? '') ? item : last, undefined))
const compact = computed(() => props.targetKind === 'conversation')
const hasReadyToSend = computed(() =>
  props.targetKind === 'conversation' && visibleNotes.value.some(n => !n.matterId && n.status === 'readyToSend'),
)

watch([checking, redirect, error, notice], ([check, confirm, failure, message]) => {
  if (check || confirm || failure || message) expanded.value = true
}, { immediate: true })
let loadSequence = 0
async function load() {
  const request = ++loadSequence
  if (!props.targetId) { notes.value = []; return }
  try {
    const res = await listBotQueuedNotes(props.targetKind, props.targetId)
    if (request === loadSequence) notes.value = res.items
  } catch {
    // Non-blocking background refresh
  }
}

watch([() => props.targetKind, () => props.targetId, () => props.active, () => props.guidanceJob], () => {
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
    const continued = autoContinue.value
    autoContinue.value = false
    draft.value = ''
    notice.value = props.channel ? '已暂存，当前答复结束后可手动发送。' : props.targetKind === 'conversation'
      ? (continued ? '已加入下轮队列（本轮成功后按发送时权限接续 1 条）。' : '已加入下轮队列（本轮结束后可逐条发送）。')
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

const queueMember = ref('')
const queueText = computed(() => visibleNotes.value.find(n => !n.matterId && n.status === 'readyToSend')?.content ?? '')
watch([queueText, () => props.targetId], () => { queueMember.value = '' }, { flush: 'sync' })
const destination = computed(() => props.routeQueue
  ? props.routeQueue(queueText.value, queueMember.value) : { recipient: props.recipient, label: props.recipientLabel })
async function handleSendReady() {
  if (props.projectUnavailable || props.readOnly || props.active || busy.value || checking.value) return
  if (props.channel && !destination.value.recipient) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const expectedNotes = visibleNotes.value.filter(n => !n.matterId && n.status === 'readyToSend').map(({ id, revision }) => ({ id, revision }))
    await sendConversationQueuedNotes(props.targetId, destination.value.recipient, expectedNotes)
    notice.value = '补充已发送，原草稿保留。'
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
    await load()
    emit('changed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="active || visibleNotes.length > 0 || checking || error || (compact && draft)"
    :class="compact ? 'queue-shelf' : 'mb-2 rounded-md border border-border/80 bg-muted/35 p-2.5 text-xs'"
    :data-open="expanded"
    :aria-label="channel ? '补充消息' : '下轮补充队列'"
  >
    <Button v-if="compact" :id="panelId + '-toggle'" type="button" variant="ghost" class="queue-trigger"
      :aria-expanded="expanded" :aria-controls="panelId" @click="togglePanel">
      <ListPlus /><strong>{{ channel ? '补充消息' : guidanceJob ? '本轮引导与下轮队列' : '下轮补充队列' }}<template v-if="visibleNotes.length"> · {{ visibleNotes.length }} 条</template></strong>
      <span v-if="!expanded" class="queue-last">
        <template v-if="checking">送达待核对</template>
        <template v-else-if="error">{{ error }}</template>
        <template v-else-if="draft">未加入 · {{ draft }}</template>
        <template v-else-if="latest">{{ hasReadyToSend ? '待发送' : latest.status === 'unconsumed_retained' ? '已保留' : '最新' }} · {{ latest.content }}</template>
      </span>
      <span class="queue-action">{{ expanded ? '收起' : visibleNotes.length || draft || checking ? '展开' : '添加补充' }}</span>
      <ChevronDown class="queue-arrow" />
    </Button>
    <div :id="panelId" v-show="!compact || expanded" :class="compact && 'queue-panel px-2.5 pb-2'">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <strong v-if="!compact">下轮补充队列 · {{ visibleNotes.length }} 条</strong>
      <span v-if="channel && hasReadyToSend" class="break-all">发送给 {{ destination.label || '待选成员' }}</span>
      <div v-if="routeQueue && hasReadyToSend && !active && !readOnly" role="group" aria-label="队列接手人" class="flex flex-wrap gap-1">
        <Button v-for="member in channelMembers" :key="member.id" type="button" size="sm"
          :aria-pressed="destination.recipient?.assistantId === member.id"
          :variant="destination.recipient?.assistantId === member.id ? 'secondary' : 'ghost'" :disabled="busy"
          @click="queueMember = queueMember === member.id ? '' : member.id">{{ assistantLabel(member, channelMembers ?? []) }}</Button>
      </div>
      <Button
        v-if="!readOnly && hasReadyToSend && !active"
        type="button"
        size="sm"
        variant="outline"
        :disabled="busy || projectUnavailable || (channel && !destination.recipient) || !!checking"
        @click="handleSendReady()"
      >
        发送下一条补充
      </Button>
    </div>
    <p v-if="!readOnly && hasReadyToSend && !active && projectUnavailable" class="mt-1.5 text-muted-foreground">
      当前会话的绑定项目不可用，待发送的队列补充已保留。
    </p>

    <div v-if="checking" class="mt-2 flex flex-wrap items-center gap-2">
      <span class="break-all">{{ checking.request.text }}</span>
      <Button type="button" size="sm" variant="outline" :disabled="busy" @click="guide(checking.request.mode)">核对原请求</Button>
    </div>
    <div v-else-if="!readOnly && active" class="mt-2 space-y-1.5">
      <div v-if="!redirect" class="flex flex-wrap gap-2">
        <Input
          v-model="draft"
          class="flex-1"
          :placeholder="guidanceJob ? '输入补充指令' : '输入下轮生效的补充指令'"
          maxlength="2000"
          :disabled="busy"
          @compositionstart="composing = true" @compositionend="composing = false"
          @keydown.enter="!$event.isComposing && !composing && !$event.repeat && (guidanceJob ? !waiting && guide('steer') : submitNote())"
        />
        <Button v-if="guidanceJob" type="button" size="sm" :disabled="waiting || busy || !draft.trim()" @click="guide('steer')">{{ channel ? '发送补充' : '追加到本轮' }}</Button>
        <Button v-if="!channel && guidanceJob && !independent" type="button" size="sm" variant="ghost" :disabled="busy || !draft.trim()" @click="guide('interrupt')">中止并改向</Button>
        <Button type="button" size="sm" variant="outline" :disabled="busy || !draft.trim()" @click="submitNote">
          {{ channel ? '仅暂存' : '加入下轮队列' }}
        </Button>
      </div>
      <p v-if="deferIfBusy && !waiting && !checking && !redirect" class="text-xs text-muted-foreground">若无法即时补充，将在当前答复完成后交给原成员处理。</p>
      <div v-if="redirect" class="flex flex-wrap items-center gap-2" role="alert">
        <span class="break-all">确认中止当前轮次并发送「{{ redirect.request.text }}」？{{ waiting ? '中止后当前问题或写入申请将失效。' : '' }}</span>
        <span v-if="redirect.label" class="basis-full break-all font-medium">{{ redirect.label }}</span>
        <Button type="button" size="sm" variant="outline" @click="redirect = undefined">取消</Button>
        <Button type="button" size="sm" variant="destructive" @click="guide('interrupt', undefined, true)">确认中止并改向</Button>
      </div>
      <div v-if="targetKind === 'conversation' && !channel" class="flex items-center gap-2">
        <Checkbox
          :id="`qnote-auto-${targetId}`"
          :model-value="autoContinue"
          :disabled="busy"
          @update:model-value="autoContinue = $event === true"
        />
        <Label :for="`qnote-auto-${targetId}`" class="text-xs font-normal text-muted-foreground">
          本轮成功后自动接续 1 条，权限收紧时立即生效
        </Label>
      </div>
    </div>

    <ul v-if="visibleNotes.length" class="mt-2 space-y-1.5">
      <li v-for="item in visibleNotes" :key="item.id" class="rounded border border-border/60 bg-background/70 p-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-medium">
            {{ item.matterId ? '历史补充，仅保留原文' : item.status === 'queued' ? channel ? item.autoContinueReadOnly ? '回复后发送' : '已暂存' : '待下轮生效' : item.status === 'readyToSend' ? '待发送' : '已保留未消费' }}
            <template v-if="targetKind === 'conversation' && !item.matterId"> · 入队时{{ botPermissionLabels[item.taskAccess?.permission ?? 'readOnly'] }}<span v-if="item.currentPermission && item.currentPermission !== item.taskAccess?.permission">，现已收紧为{{ botPermissionLabels[item.currentPermission] }}</span></template>
            <template v-if="!channel && !item.matterId && item.autoContinueReadOnly"> · 自动接续 1 条</template>
          </span>
          <div v-if="!readOnly && !checking && !redirect" class="flex flex-wrap gap-1">
            <Button v-if="!channel && guidanceJob && !independent && item.status === 'queued'" type="button" size="sm" variant="ghost" :disabled="busy || !!checking" @click="guide('interrupt', item)">中止并改向</Button>
            <Button v-if="!item.matterId && !(channel && item.autoContinueReadOnly) && item.status !== 'unconsumed_retained' && editingId !== item.id" type="button" size="sm" variant="ghost" :disabled="busy" @click="startEdit(item)">编辑</Button>
            <Button v-if="!item.matterId && item.status === 'unconsumed_retained'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleRequeue(item.id)">{{ channel ? '恢复为待发' : '重新入队' }}</Button>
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

    <p v-if="!active && draft" class="break-all select-all">未发送的指令 · {{ draft }}</p>
    <p v-if="error" role="alert" class="mt-1.5 text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="mt-1.5 text-muted-foreground">{{ notice }}</p>
    </div>
  </section>
</template>
