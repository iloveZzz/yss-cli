<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { refDebounced } from '@vueuse/core'
import { LockKeyhole } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { DirectRequest, DirectTarget } from '@yss/protocol/contracts/bot-direct.js'
import type { BotCatalog } from '@/services/workbench-bots'
import { errorMessage } from '@/services/workbench'
import { directCancel, directConfirm, directPreview, initialSummary } from '../hooks/useDirectRequests'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{ source: string; request: DirectRequest; catalog: BotCatalog; offline: boolean }>()
const emit = defineEmits<{ create: []; accepted: [request: DirectRequest]; refresh: [] }>()
const open = defineModel<boolean>('open', { required: true })
const channels = computed(() => props.catalog.catalog.channels.filter(row => !row.archived && row.currentId))
const selected = shallowRef(channels.value.length === 1 ? channels.value[0]!.currentId : '')
const channel = computed(() => channels.value.find(c => c.currentId === selected.value))
const summary = shallowRef(initialSummary(props.request.prompt))
const versionHint = computed(() => summary.value.trim())
const reviewedHint = refDebounced(versionHint, 250)
const target = shallowRef<DirectTarget>()
const error = shallowRef('')
const saving = shallowRef(false)
const reading = shallowRef(false)
const revision = shallowRef(0)
const rosterChange = shallowRef('')
const members = computed(() => props.catalog.catalog.assistants.filter(a => target.value?.recipients.some(m => m.id === a.id)))
const canSend = computed(() => !!summary.value.trim() && target.value?.project && target.value.recipients.some(m => m.host) &&
  !target.value.issue && versionHint.value === reviewedHint.value && !reading.value && !saving.value && !cancelling.value && !props.offline && channel.value?.currentId === target.value.conversationId)

function compare(previous: DirectTarget, next: DirectTarget) {
  const missing = (a: DirectTarget, b: DirectTarget) =>
    a.recipients.filter(m => !b.recipients.some(o => o.id === m.id)).map(m => m.name).join('、')
  const added = missing(next, previous)
  const removed = missing(previous, next)
  return [added && '新增 ' + added, removed && '移除 ' + removed,
    next.project !== previous.project && '工程改为 ' + (next.project || '仅讨论'),
    next.spec?.version !== previous.spec?.version && '规格确认版已变化',
    next.name !== previous.name && '频道改名为 ' + next.name].filter(Boolean).join('，') || '接收人设置或工程范围已变化'
}

let trigger: HTMLElement | undefined
watch(open, value => {
  if (value) trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
})
function restore(event: Event) {
  const el = trigger?.isConnected && trigger !== document.body ? trigger : document.getElementById('bot-run-settings-trigger')
  if (el) { event.preventDefault(); el.focus() }
}

watch([open, selected, revision, reviewedHint, () => props.offline, () => channel.value?.currentId], async (_, __, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  target.value = undefined
  reading.value = false
  error.value = rosterChange.value = ''
  if (!open.value || !channel.value || props.offline) return
  reading.value = true
  try {
    const result = await directPreview(props.source, props.request.id, selected.value, reviewedHint.value, controller.signal)
    if (!controller.signal.aborted) target.value = result
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!controller.signal.aborted) reading.value = false
  }
}, { immediate: true })

const cancelling = shallowRef(false)
async function cancel() {
  if (saving.value || cancelling.value) return
  if (props.offline) {
    // A disconnected preview can close, but the server request remains pending.
    open.value = false
    return
  }
  cancelling.value = true
  try {
    await directCancel(props.source, props.request.id)
    open.value = false
    emit('refresh')
  } catch (cause) {
    error.value = errorMessage(cause)
    emit('refresh')
  } finally { cancelling.value = false }
}

async function submit() {
  const old = target.value
  if (!old || !canSend.value) return
  saving.value = true
  error.value = rosterChange.value = ''
  try {
    const result = await directConfirm(props.source, props.request.id, old, summary.value.trim())
    if (result.accepted) {
      open.value = false
      emit('accepted', props.request)
    } else if (open.value && selected.value === old.conversationId && !props.offline) {
      rosterChange.value = compare(old, result.target)
      target.value = result.target
    }
  } catch (cause) {
    error.value = errorMessage(cause)
    target.value = undefined
    emit('refresh')
  } finally { saving.value = false }
}
</script>

<template>
  <Dialog :open="open" @update:open="!$event && cancel()">
    <DialogContent class="flex max-h-[min(90dvh,720px)] flex-col p-4 sm:max-w-lg sm:p-5"
      :show-close-button="!saving && !cancelling" @close-auto-focus="restore">
      <DialogHeader>
        <DialogTitle>转交给研发频道</DialogTitle>
        <DialogDescription>核对接收人、目标和 Spec 版本。只发送你确认的摘要。</DialogDescription>
      </DialogHeader>
      <div class="min-w-0 space-y-4 overflow-y-auto px-1 py-0.5 text-sm">
        <Field v-if="channels.length" class="gap-1.5">
          <FieldLabel for="direct-channel">目标频道</FieldLabel>
          <Select v-model="selected" :disabled="saving">
            <SelectTrigger id="direct-channel" class="w-full">
              <BotChannelAvatar v-if="members.length" :members="members" :size="24" />
              <SelectValue placeholder="选择目标频道" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="c in channels" :key="c.id" :value="c.currentId">
                {{ c.settings.name }} · {{ catalog.projects.find(p => p.id === c.topicProjectId)?.name || '核对工程' }}
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <p v-else>还没有可用频道。请先新建频道，再回到本话题继续。</p>
        <p v-if="offline" role="alert">服务中断。恢复后将重新核对接收人。</p>
        <p v-else-if="reading" role="status">正在核对接收人和工程…</p>
        <template v-else-if="target">
          <p v-if="rosterChange" role="alert" class="text-amber-800 dark:text-amber-300">
            {{ rosterChange }}。尚未转交，请重新核对。
          </p>
          <div class="space-y-2">
            <p class="text-xs text-muted-foreground">{{ target.name }} · {{ target.project || '仅讨论' }} · 仅以下成员接收摘要</p>
            <div class="flex flex-wrap gap-2">
              <span v-for="m in target.recipients" :key="m.id" class="inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs">
                <BotAvatar :identity="m.id" :avatar="members.find(a => a.id === m.id)?.settings.avatar" :size="20" />
                <span class="wrap-anywhere">{{ m.name }}{{ m.host ? ' · 接手' : '' }}</span>
              </span>
            </div>
          </div>
          <p v-if="target.spec" class="wrap-anywhere text-xs">
            {{ target.spec.title }} · 确认版 {{ target.spec.version.slice(0, 10) }} · {{ target.spec.checks }} 项验收
          </p>
          <p v-if="target.issue" role="alert" class="text-destructive">{{ target.issue }}</p>
          <p v-if="!target.project" role="alert">这个频道仅用于讨论。请先在频道设置中绑定工程，再回来转交开发。</p>
          <p v-else-if="!target.recipients.some(m => m.host)" role="alert">请先在频道设置中确定接手人。</p>
        </template>
        <Field class="gap-1.5">
          <FieldLabel for="direct-summary">待发送摘要</FieldLabel>
          <Textarea id="direct-summary" v-model="summary" :disabled="saving" rows="4" :maxlength="32768"
            :aria-invalid="!summary.trim()" aria-describedby="direct-summary-hint"
            placeholder="填写目标、Spec 名称与版本、需要的协作和限制" />
          <p v-if="!summary.trim()" class="text-xs text-destructive">请填写要转交的内容。</p>
        </Field>
        <div id="direct-summary-hint" class="flex gap-2 rounded-md bg-muted p-2.5 text-xs leading-relaxed">
          <LockKeyhole class="mt-0.5 size-4 shrink-0" />原始私聊、内部备注和附件留在这里。转交只发送上方摘要，工程授权另行核对。
        </div>
        <p v-if="error" role="alert" class="text-destructive">
          {{ error }} <Button type="button" size="xs" variant="outline" @click="revision++">重新核对</Button>
        </p>
      </div>
      <DialogFooter class="flex-wrap">
        <Button type="button" variant="ghost" :disabled="saving || cancelling" @click="open = false; emit('create')">新建频道</Button>
        <Button type="button" variant="outline" :disabled="saving || cancelling" @click="cancel">{{ offline ? '关闭预览' : cancelling ? '正在取消…' : '取消' }}</Button>
        <Button type="button" :disabled="!canSend" @click="submit">{{ saving ? '正在转交…' : '确认转交' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
