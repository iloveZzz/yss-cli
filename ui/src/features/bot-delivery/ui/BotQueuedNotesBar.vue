<script setup lang="ts">
import { ChevronDown, ListOrdered, GripVertical, ArrowUp, ArrowDown, Ellipsis, Zap, PencilLine, Undo2 } from '@lucide/vue'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { guideRecipient } from '@yss/protocol/bot-guidance'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import { userMediaAssetUrl } from '@/services/workbench-media'
import { agentHostLabels } from '@/services/workbench-platform'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  assistantLabel, composerReferenceLabel,
  checkBotReceipt,
  botPermissionLabels,
  guideBotTurn,
  type Assistant,
  type QueueRecipient,
  type TurnGuide,
  editBotQueuedNote,
  enqueueBotQueuedNote,
  listBotQueuedNotes,
  requeueBotQueuedNote,
  reorderQueuedMessages,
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
  steerable?: boolean
  originalPrompt?: string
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
    if (expanded.value) document.getElementById(panelId)?.querySelector<HTMLElement>('textarea:enabled,button:enabled')?.focus({ preventScroll: true })
    else document.getElementById(panelId + '-toggle')?.focus()
  })
}

useEventListener(document, 'keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !expanded.value ||
      !compact.value ||
      document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return
  const target = event.target
  const shelf = document.getElementById(panelId)?.parentElement
  if (target !== document.body && (!(target instanceof Node) || !shelf?.contains(target))) return
  event.preventDefault()
  if (redirect.value) { redirect.value = undefined; return }
  if (editingId.value) { if (!busy.value) cancelEdit(); return }
  togglePanel()
})

const editingId = ref<string | null>(null)
const editDraft = ref('')
const editRevision = ref<number>()
const confirmationKey = 'yss.bot.queue-confirm.' + props.targetId
const confirming = ref<string>()
if (props.targetKind === 'conversation' && !props.readOnly) {
  try { confirming.value = sessionStorage.getItem(confirmationKey) ?? undefined } catch { /* Session storage is optional. */ }
}
function rememberConfirmation(id?: string) {
  confirming.value = id
  try {
    if (id) sessionStorage.setItem(confirmationKey, id)
    else sessionStorage.removeItem(confirmationKey)
  } catch { /* The queue and execution receipt remain server-side. */ }
}
async function checkConfirmation() {
  const id = confirming.value
  if (!id || busy.value) return
  busy.value = true
  try {
    const result = await checkBotReceipt(props.targetId, 'qsend_' + id)
    if (result.state === 'pending') return
    rememberConfirmation()
    error.value = result.state === 'accepted' ? '' : '尚未确认发送，请核对原队列项。'
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally { busy.value = false }
}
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
async function guide(mode: TurnGuide['mode'], note?: BotQueuedNoteItem, confirm = false, text?: string) {
  if (busy.value || props.readOnly) return
  const job = checking.value?.job ?? props.guidanceJob
  if (!job) return
  const request: TurnGuide | undefined = checking.value?.request ?? (confirm ? redirect.value?.request : {
    requestId: crypto.randomUUID(), mode, text: text ?? note?.content ?? draft.value.trim(),
    ...(note ? { withdrawQueuedNoteId: note.id, expectedQueuedRevision: note.revision, assistantId: note.assistantId } : {}),
    ...(props.waiting ? { confirmAbortWaiting: true } : {}),
  })
  if (!request?.text) return
  if (!checking.value && mode === 'interrupt' && !confirm) {
    let label = props.recipientLabel ? '继续交给' + props.recipientLabel : '当前助手'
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
      if (!request.withdrawQueuedNoteId) {
        if (!draft.value) draft.value = request.text
        else if (draft.value.trim() !== request.text) error.value += ' 未发送的指令为「' + request.text + '」。'
      }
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
const head = computed(() => {
  const next = visibleNotes.value.find(n => !n.matterId && (n.manualRequestId || n.status === 'readyToSend'))
  return next?.status === 'readyToSend' ? next : undefined
})
const first = computed(() => head.value ?? visibleNotes.value[0])
const compact = computed(() => props.targetKind === 'conversation')
const hasReadyToSend = computed(() => compact.value && !!head.value && !head.value.transfer)
const movable = computed(() => visibleNotes.value.filter(n => n.manualRequestId))
const dragging = ref('')
const movableIndex = (id: string) => movable.value.findIndex(n => n.id === id)
const canMove = computed(() => !busy.value && !props.readOnly && !editingId.value && !checking.value &&
  !confirming.value && !redirect.value && movable.value.length > 1 && !movable.value.some(n => n.transfer))
function member(note: BotQueuedNoteItem) {
  if (!props.channel) return props.recipientLabel?.split(' · ')[0] || '当前助手'
  const ids = note.draft?.recipientIds?.length ? note.draft.recipientIds : [note.assistantId]
  return ids.map(id => {
    const bot = props.channelMembers?.find(a => a.id === id)
    return bot ? assistantLabel(bot, props.channelMembers ?? []) : '请核对接手成员'
  }).join('、')
}
function canTransfer(note: BotQueuedNoteItem) {
  return !checking.value && props.guidanceJob && !props.independent && note.status === 'queued' && !note.draft && note.content.length <= 2000 && !note.transfer &&
    (!note.originJobId || note.originJobId === props.guidanceJob) && (!note.assistantId || note.assistantId === props.activeAssistantId)
}
async function move(id: string, to: number) {
  const from = movableIndex(id)
  const ids = movable.value.map(n => n.id)
  if (!canMove.value || from < 0 || to < 0 || to >= ids.length || from === to) return
  ids.splice(from, 1)
  ids.splice(to, 0, id)
  busy.value = true
  error.value = ''
  try {
    await reorderQueuedMessages(props.targetId, movable.value, ids)
    await load()
    emit('changed')
  } catch (err) { await mutationError(err) }
  finally {
    busy.value = false
    void nextTick(() => document.getElementById(panelId + '-move-' + id)?.focus())
  }
}

watch([checking, redirect, error, notice, confirming], flags => {
  if (flags.some(Boolean)) expanded.value = true
}, { immediate: true })
const loaded = ref(false)
let loadSequence = 0
async function load() {
  const request = ++loadSequence
  if (!props.targetId) { notes.value = []; return }
  try {
    const res = await listBotQueuedNotes(props.targetKind, props.targetId)
    if (request === loadSequence) {
      notes.value = res.items
      // The owning window can close before the host returns. Only look up the recorded request.
      const transfer = res.items.find(item => item.transfer?.request)?.transfer
      if (transfer?.request && !checking.value && !props.readOnly && !busy.value)
        checking.value = { job: transfer.job, request: transfer.request }
      loaded.value = true
    }
  } catch (err) {
    if (request === loadSequence) { loaded.value = false; error.value = errorMessage(err) }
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
      autoContinueReadOnly: false,
    })
    draft.value = ''
    notice.value = '已加入下轮补充队列，将在下一 Mandate 子轮边界生效。'
    await load()
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

const editingNote = computed(() => visibleNotes.value.find(note => note.id === editingId.value))
const staleEdit = computed(() => !!editingId.value && editingNote.value?.revision !== editRevision.value)
const editLimit = computed(() => editingNote.value?.manualRequestId ? 32768 : 2000)
const editTooLong = computed(() => editDraft.value.trim().length > editLimit.value)
const canSaveEdit = computed(() => !busy.value && !props.readOnly && !staleEdit.value &&
  !editTooLong.value && !!(editDraft.value.trim() || editingNote.value?.draft?.images?.length ||
    editingNote.value?.draft?.composerReferences?.some(r => r.kind === 'skill')))

function cancelEdit() {
  const id = editingId.value
  editingId.value = null
  void nextTick(() => document.getElementById(panelId + '-edit-' + id)?.focus())
  editDraft.value = ''
  error.value = ''
}

async function mutationError(err: unknown) {
  if (err instanceof ApiError && err.status === 409) await load()
  error.value = staleEdit.value ? '' : errorMessage(err)
}

function startEdit(item: BotQueuedNoteItem) {
  error.value = ''
  editRevision.value = item.revision
  editingId.value = item.id
  editDraft.value = item.content
  void nextTick(() => document.getElementById(panelId)?.querySelector('textarea')?.focus())
}

async function saveEdit(item: BotQueuedNoteItem) {
  if (!canSaveEdit.value || editingId.value !== item.id) return
  busy.value = true
  error.value = ''
  try {
    await editBotQueuedNote(item.id, {
      content: editDraft.value.trim(),
      expectedRevision: editRevision.value,
    })
    cancelEdit()
    await load()
    emit('changed')
  } catch (err) {
    await mutationError(err)
  } finally {
    busy.value = false
  }
}

async function handleWithdraw(id: string) {
  busy.value = true
  error.value = ''
  try {
    await withdrawBotQueuedNote(id, notes.value.find(n => n.id === id)?.revision)
    await load()
    if (compact.value && !visibleNotes.value.length) {
      expanded.value = false
      if (document.getElementById(panelId)) document.getElementById('bot-draft')?.focus()
    }
    emit('changed')
  } catch (err) {
    await mutationError(err)
  } finally {
    busy.value = false
  }
}

async function handleRequeue(id: string) {
  busy.value = true
  error.value = ''
  try {
    await requeueBotQueuedNote(id, notes.value.find(n => n.id === id)?.revision)
    await load()
    emit('changed')
  } catch (err) {
    await mutationError(err)
  } finally {
    busy.value = false
  }
}

const queueMember = ref('')
watch([() => head.value?.id, () => head.value?.revision, () => props.targetId], () => { queueMember.value = '' }, { flush: 'sync' })
const destination = computed(() => {
  if (!props.routeQueue) return { recipient: props.recipient, label: props.recipientLabel }
  const chosen = queueMember.value || head.value?.assistantId
  const route = chosen ? props.routeQueue(head.value?.content ?? '', chosen) : { recipient: undefined, label: '请先选择接手成员' }
  if ((head.value?.draft?.recipientIds?.length ?? 0) > 1)
    return { ...route, label: [member(head.value!), ...route.label.split(' · ').slice(1)].join(' · ') }
  return route
})
defineExpose({ load, empty: computed(() => loaded.value && !visibleNotes.value.length && !confirming.value && !checking.value) })
async function handleSendReady() {
  if (props.projectUnavailable || props.readOnly || props.active || busy.value || checking.value || confirming.value || editingId.value) return
  const id = head.value?.id
  if (!id) return
  if (props.channel && !destination.value.recipient) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const expectedNotes = visibleNotes.value.filter(n => !n.matterId && n.status === 'readyToSend').map(({ id, revision }) => ({ id, revision }))
    // Keep just the head ID across a reload. Never replay a confirmation automatically.
    try { sessionStorage.setItem(confirmationKey, id) } catch { /* The in-memory busy guard still applies. */ }
    await sendConversationQueuedNotes(props.targetId, destination.value.recipient, expectedNotes, queueMember.value ? id : undefined)
    rememberConfirmation()
    await load()
    emit('changed')
  } catch (err) {
    if (!(err instanceof ApiError) || !err.status || err.status >= 500 || err.status === 408 || String(err.context.uncertain) === 'true') {
      rememberConfirmation(id)
    } else {
      rememberConfirmation()
      error.value = errorMessage(err)
    }
    await load()
    emit('changed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="(!compact && active) || visibleNotes.length || editingId || checking || confirming || redirect || error || (compact && draft)"
    :class="compact ? 'queue-shelf' : 'mb-2 rounded-md border border-border/80 bg-muted/35 p-2.5 text-xs'"
    :data-open="expanded"
    :aria-label="channel ? '补充消息' : '下轮补充队列'"
  >
    <Button v-if="compact" :id="panelId + '-toggle'" type="button" variant="ghost" class="queue-trigger"
      :aria-expanded="expanded" :aria-controls="panelId" @click="togglePanel">
      <ListOrdered /><strong>{{ redirect ? '中止并发送' : !active && hasReadyToSend ? '待继续' : '待发送' }}<span v-if="visibleNotes.length" class="ml-1">{{ visibleNotes.length }}</span></strong>
      <span v-if="!expanded" class="queue-last">
        <template v-if="checking || confirming">送达待核对</template>
        <template v-else-if="error">{{ error }}</template>
        <template v-else-if="draft">未加入 · {{ draft }}</template>
        <template v-else-if="first">{{ first.transfer ? '送达待核对 · ' : first.continueOnce ? '自动一次 · ' : first.status === 'unconsumed_retained' ? '已保留 · ' : '' }}{{ member(first) }} · {{ first.content || (first.draft?.images?.length ? '图片' : '技能') }}</template>
      </span>
      <span class="queue-action">{{ expanded ? '收起' : '展开' }}</span>
      <ChevronDown class="queue-arrow" />
    </Button>
    <div :id="panelId" v-show="!compact || expanded" :class="compact && 'queue-panel px-2.5 pb-2'">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <strong v-if="!compact">下轮补充队列 · {{ visibleNotes.length }} 条</strong>
      <span v-if="channel && hasReadyToSend" class="break-all">发送给 {{ destination.label || '待选成员' }}</span>
      <div v-if="routeQueue && !head?.draft && hasReadyToSend && !active && !readOnly" role="group" aria-label="队列接手人" class="flex flex-wrap gap-1">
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
        :disabled="busy || projectUnavailable || (channel && !destination.recipient) || !!checking || !!confirming || !!editingId"
        @click="handleSendReady()"
      >
        {{ head?.manualRequestId ? '继续发送' : '确认只读发送' }}{{ destination.recipient && destination.label ? '给 ' + destination.label.split(' · ')[0] : '下一条补充' }}
      </Button>
    </div>
    <p v-if="!readOnly && hasReadyToSend && !active && projectUnavailable" class="mt-1.5 text-muted-foreground">
      当前会话的绑定项目不可用，待发送的队列补充已保留。
    </p>

    <div v-if="confirming" class="mt-2 flex flex-wrap items-center gap-2" role="status">
      <span>上一条发送结果待核对，暂不发送下一条。</span>
      <Button type="button" size="sm" variant="outline" :disabled="busy" @click="checkConfirmation">核对发送结果</Button>
    </div>
    <div v-else-if="checking" class="mt-2 flex flex-wrap items-center gap-2">
      <span class="break-all">{{ checking.request.text }}</span>
      <Button type="button" size="sm" variant="outline" :disabled="busy" @click="guide(checking.request.mode)">核对原请求</Button>
    </div>
    <div v-else-if="!readOnly && active && (!compact || redirect)" class="mt-2 space-y-1.5">
      <div v-if="!compact" class="flex flex-wrap gap-2">
        <Input
          v-model="draft"
          class="flex-1"
          placeholder="输入下轮生效的补充指令"
          maxlength="2000"
          :disabled="busy"
          @compositionstart="composing = true" @compositionend="composing = false"
          @keydown.enter="!$event.isComposing && !composing && !$event.repeat && submitNote()"
        />
        <Button type="button" size="sm" variant="outline" :disabled="busy || !draft.trim()" @click="submitNote">加入下轮队列</Button>
      </div>
      <div v-if="redirect" class="flex flex-wrap items-center gap-2" role="alert">
        <span class="break-all">中止「{{ originalPrompt }}」并发送「{{ redirect.request.text }}」？已完成的外部操作不会回滚。{{ waiting ? '中止后当前问题或写入申请将失效。' : '' }}</span>
        <span v-if="redirect.label" class="basis-full break-all font-medium">{{ redirect.label }}</span>
        <Button type="button" size="sm" variant="outline" @click="redirect = undefined">取消</Button>
        <Button type="button" size="sm" variant="destructive" @click="guide('interrupt', undefined, true)">确认中止并改向</Button>
      </div>
    </div>

    <ul v-if="visibleNotes.length" class="mt-2 space-y-1.5">
      <li v-for="item in visibleNotes" :key="item.id" class="rounded border border-border/60 bg-background/70 p-2"
        @dragover="dragging && item.manualRequestId && $event.preventDefault()"
        @drop="dragging && item.manualRequestId && move(dragging, movableIndex(item.id))">
        <div v-if="compact" class="queued-recipient flex flex-wrap items-center gap-1.5">
          <Button v-if="item.manualRequestId && !readOnly && movable.length > 1" :id="panelId + '-move-' + item.id"
            size="icon" variant="ghost" class="size-6 cursor-grab" :disabled="!canMove" :draggable="canMove"
            :aria-label="'移动第 ' + (movableIndex(item.id)+1) + ' 条，按上下键排序'"
            @dragstart="dragging = item.id; $event.dataTransfer?.setData('text/plain', item.id)" @dragend="dragging = ''"
            @keydown.up.prevent="move(item.id, movableIndex(item.id)-1)" @keydown.down.prevent="move(item.id, movableIndex(item.id)+1)">
            <GripVertical />
          </Button>
          <strong>{{ member(item) }}</strong>
          <span v-if="!item.manualRequestId">旧补充，只读</span>
          <span v-if="item.transfer">送达待核对</span>
          <span v-if="item.continueOnce">本轮成功后自动继续一次</span>
          <template v-for="img in item.draft?.images" :key="img.mediaId">
            <AuthenticatedMediaImage class="queued-image" :url="userMediaAssetUrl(targetId, img.mediaId)"
              :alt="img.name" :download-name="img.name" :purged="img.purged" :source-deleted="img.sourceDeleted" compact />
          </template>
          <span v-if="item.draft?.reference">引用 · {{ item.draft.reference.roundId }}</span>
          <span v-for="(ref, i) in item.draft?.composerReferences" :key="i">{{ ref.kind === 'skill' ? '技能' : '引用' }} · {{ composerReferenceLabel(ref) }}</span>
          <span v-for="(goal, i) in item.draft?.expectedDelivery" :key="'goal'+i" class="break-all">交付 · {{ goal }}</span>
        </div>
        <div class="queued-controls flex flex-wrap items-center justify-between gap-2">
          <span class="font-medium">
            {{ item.matterId ? '历史补充，仅保留原文' : item.manualRequestId && item.status === 'queued' ? item.continueOnce ? '已排队' : '待确认' : item.status === 'queued' ? channel ? item.autoContinueReadOnly ? '回复后发送' : '已暂存' : '待下轮生效' : item.status === 'readyToSend' ? '待确认发送' : '已保留未消费' }}
            <template v-if="targetKind === 'conversation' && !item.matterId"> · 入队时{{ botPermissionLabels[item.taskAccess?.permission ?? 'readOnly'] }}<span v-if="item.currentPermission && item.currentPermission !== item.taskAccess?.permission">，现已收紧为{{ botPermissionLabels[item.currentPermission] }}</span></template>
            <template v-if="!channel && !item.matterId && item.autoContinueReadOnly"> · 自动接续 1 条</template>
          </span>
          <div v-if="!readOnly && !confirming && !redirect && !editingId && !item.transfer && checking?.request.withdrawQueuedNoteId !== item.id" class="flex flex-wrap gap-1">
            <DropdownMenu v-if="item.manualRequestId && (movable.length > 1 || canTransfer(item))">
              <DropdownMenuTrigger as-child><Button size="sm" variant="ghost" :disabled="busy" aria-label="更多待发操作"><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem v-if="canTransfer(item)" :disabled="!steerable" @select="guide('steer', item)"><Zap />立即追加</DropdownMenuItem>
                <DropdownMenuItem :disabled="!canMove || movableIndex(item.id) === 0" @select="move(item.id, movableIndex(item.id)-1)"><ArrowUp />上移</DropdownMenuItem>
                <DropdownMenuItem :disabled="!canMove || movableIndex(item.id) === movable.length-1" @select="move(item.id, movableIndex(item.id)+1)"><ArrowDown />下移</DropdownMenuItem>
                <DropdownMenuItem v-if="canTransfer(item)" class="text-destructive" @select="guide('interrupt', item)">中止当前任务并发送</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button v-else-if="canTransfer(item)" type="button" size="sm" variant="ghost" :disabled="busy" @click="guide('interrupt', item)">中止并改向</Button>
            <Button v-if="!item.matterId && !(channel && item.autoContinueReadOnly) && item.status !== 'unconsumed_retained'" type="button" size="sm" variant="ghost" :disabled="busy" :id="panelId + '-edit-' + item.id" @click="startEdit(item)"><PencilLine />编辑</Button>
            <Button v-if="!item.matterId && item.status === 'unconsumed_retained'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleRequeue(item.id)">{{ channel ? '恢复为待发' : '重新入队' }}</Button>
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleWithdraw(item.id)"><Undo2 />撤回</Button>
          </div>
        </div>
        <div v-if="editingId === item.id" class="mt-1.5 space-y-1.5">
          <Textarea v-model="editDraft" aria-label="编辑补充消息" class="max-h-36 resize-y"
            :aria-invalid="editTooLong" :disabled="busy || readOnly" />
          <p v-if="editTooLong" role="alert" class="text-destructive">消息最多 {{ editLimit }} 字，请缩短后保存。</p>
          <p v-if="staleEdit" role="alert" class="whitespace-pre-wrap break-words">这条补充已变化，请复制需要保留的内容，取消后重新编辑。当前内容为「{{ item.content }}」</p>
          <div class="flex justify-end gap-2">
            <Button type="button" size="sm" :disabled="!canSaveEdit" @click="saveEdit(item)">保存</Button>
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="cancelEdit">取消</Button>
          </div>
        </div>
        <p v-else class="mt-1 whitespace-pre-wrap break-words">{{ item.content || (item.draft?.images?.length ? '图片消息' : '技能消息') }}</p>
        <p v-if="item.status === 'unconsumed_retained' && item.retainedReason" class="mt-0.5 text-amber-700 dark:text-amber-300">
          保留原因：{{ item.retainedReason }}
        </p>
      </li>
    </ul>

    <div v-if="editingId && !editingNote" role="alert" class="mt-1.5 space-y-1.5">
      <p>原消息已移出队列。请复制需要保留的内容后关闭。</p>
      <Textarea :model-value="editDraft" readonly aria-label="未保存的补充消息" class="max-h-36" />
      <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="cancelEdit">关闭</Button>
    </div>
    <p v-if="(compact || !active) && draft" class="break-all select-all">未发送的指令 · {{ draft }}</p>
    <p v-if="error" role="alert" class="mt-1.5 text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="mt-1.5 text-muted-foreground">{{ notice }}</p>
    </div>
  </section>
</template>

<style scoped>
.queue-panel li { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; column-gap:6px; overflow-wrap:anywhere; }
.queue-panel .queued-recipient { color:var(--color-muted-foreground); font-size:11px; }
.queue-panel .queued-controls { display:contents; }
.queue-panel .queued-controls > span { grid-column:1; font-size:11px; color:var(--color-muted-foreground); }
.queue-panel .queued-controls > div { grid-area:1 / 2 / 4 / 3; align-self:center; justify-content:end; }
.queue-panel li > :not(.queued-controls,.queued-recipient) { grid-column:1/-1; }
.queue-panel li:has(.queued-controls > div) > p:first-of-type { grid-column:1; }
.queue-panel .queued-controls button { min-height:26px; height:26px; padding:0 6px; }
.queue-panel .queued-controls button svg { width:13px; height:13px; }
.queue-panel .queued-image { height:34px; width:42px; overflow:hidden; border-radius:5px; }
.queue-panel .queued-image :deep(img) { width:100%; height:34px; object-fit:cover; }
.queue-panel { container-type:inline-size; }
@container (width < 415px) {
  .queue-panel li { display:flex; flex-direction:column; align-items:stretch; }
  .queue-panel .queued-controls > div { order:4; align-self:end; }
}
</style>
