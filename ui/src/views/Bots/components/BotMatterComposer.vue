<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { AtSign, Layers, Plus, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import type { ProfessionalIntent as ChannelIntent } from '@yss/protocol/contracts/bot-professional-routing.js'
import type { Assistant, BotDraft } from '@/services/workbench-bots'
import type { ChannelMatter } from '@/services/workbench-matters'
import { matterName, matterStatusLabel, nameOf } from '../schemas/channel-matter'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  draft: BotDraft
  members: Assistant[]
  recipientIds: string[]
  hostId?: string
  localInfo?: boolean
  intent: ChannelIntent
  previewRoute: (ids: string[]) => ChannelIntent
  answerId?: string
  defaultId: string
  sourceId: string
  target?: ChannelMatter
  invalid: string[]
  candidates: ChannelMatter[]
  conflict?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  select: [ids: string[]]
  resolve: [id: string, create: boolean, text: string, ids: string[]]
}>()
const mention = defineModel<boolean>('mention', { required: true })
const selection = defineModel<string[] | undefined>('selection')
const mode = shallowRef<'recipients' | 'new' | 'target'>()
// 退场期间保留当前视图和候选范围，避免关闭时切换表单。
const dialogOpen = shallowRef(false)
const targetIds = shallowRef<string[]>()
const draftText = shallowRef('')
const error = shallowRef('')
const ids = shallowRef<string[]>([])
const search = shallowRef('')
const selected = computed(() => new Set(props.recipientIds))
const visibleMembers = computed(() => available.value.filter(m => !search.value.trim() ||
  name(m.id).toLowerCase().includes(search.value.trim().toLowerCase())))
const quickMembers = computed(() => available.value.filter(m => selected.value.has(m.id)))
function shortName(id: string) {
  const member = props.members.find(m => m.id === id)
  if (!member) return '已失效'
  const label = member.settings.name
  return props.members.some(m => m.id !== id && m.settings.name === label) ? label + ' · ' + id.slice(0, 6) : label
}
function quickSelect(id: string) {
  if (props.disabled) return
  emit('select', selected.value.has(id) ? props.recipientIds.filter(other => other !== id) : [...props.recipientIds, id])
}
const host = computed(() => props.hostId ? shortName(props.hostId) : '主持不可用')
const candidates = computed(() => props.candidates.filter(row => !targetIds.value?.length || targetIds.value.includes(row.id)))
const available = computed(() => props.members.filter(row => !row.archived))
const missing = computed(() => ids.value.filter(id => !available.value.some(row => row.id === id)))
const name = (id: string) => nameOf(id, props.members)
const selectionPreview = computed(() => {
  if (mode.value === 'new') return name(props.hostId || props.defaultId) + (ids.value.length ? ' 主持分工' : ' 接收')
  if (!ids.value.length) return '未点名，返回输入区查看分配结果'
  const route = props.previewRoute(ids.value)
  if (route.mode === 'clarify') return route.reason
  if (route.mode === 'direct' && ids.value.length === 1) return '直达 ' + name(ids.value[0]!)
  return route.independent ? route.reason + ' · ' + route.independent.map(shortName).join('、') : host.value + ' 主持分工'
})
function open(next: 'recipients' | 'new' | 'target') {
  const panel = dialogOpen.value ? document.getElementById('bot-composer-dialog') : null
  if (next === 'target') targetIds.value = selection.value
  dialogOpen.value = true
  search.value = ''
  draftText.value = props.draft.text
  ids.value = [...props.recipientIds]
  mode.value = next
  error.value = ''
  if (panel) void nextTick(() => {
    if (next === 'new') panel.querySelector('textarea')?.focus({ preventScroll: true })
  })
}
watch(mention, value => { if (value) open('recipients') }, { immediate: true })
watch(selection, value => { if (value) open('target') }, { immediate: true })
function close() {
  dialogOpen.value = false
  selection.value = undefined
  mention.value = false
}
function toggle(id: string) {
  ids.value = ids.value.includes(id) ? ids.value.filter(row => row !== id) : [...ids.value,id]
}
function apply(id = '') {
  if (props.disabled) return
  if (missing.value.length) { error.value = '请移除已失效的成员并核对名单。'; return }
  if (mode.value === 'new' && !draftText.value.trim()) {
    error.value = '请填写新事项的目标。'
    document.getElementById('matter-new-draft')?.focus()
    return
  }
  if (mode.value === 'recipients') emit('select', ids.value)
  else emit('resolve', id, mode.value === 'new', draftText.value, ids.value)
  close()
}
function focusInput(event: Event) {
  event.preventDefault()
  if (dialogOpen.value) return
  targetIds.value = undefined
  void nextTick(() => document.getElementById('bot-draft')?.focus({ preventScroll: true }))
}
</script>

<template>
  <div class="matter-composer flex flex-wrap items-center gap-1.5 text-xs">
    <div v-if="quickMembers.length" class="recipients" role="group" aria-label="本次点名">
      <button v-for="m in quickMembers" :key="m.id" type="button" :disabled="disabled" :aria-pressed="selected.has(m.id)"
        :title="name(m.id)" @click="quickSelect(m.id)">
        <BotAvatar :identity="m.id" :avatar="m.settings.avatar" :size="17" />
        <span class="truncate">{{ shortName(m.id) }}</span><X v-if="selected.has(m.id)" :size="12" />
      </button>
    </div>
    <Button type="button" size="sm" variant="ghost" class="min-w-0 max-w-[36%] text-primary" :title="target ? [target.displayTitle, target.goal].filter(Boolean).join(' · ') : '选择消息归属'" :disabled="disabled" @click="open('target')">
      <Layers /><span class="truncate">{{ draft.newMatter ? '新事项' : target ? matterName(target, props.candidates) : '频道消息' }}</span>
    </Button>
    <span v-if="conflict" class="text-amber-800">引用与当前事项不同，发送前请核对归属。</span>
    <span v-if="invalid.length" class="text-destructive">所选成员已失效，请重新点名。原稿已保留。</span>
    <span v-else-if="localInfo" role="status" class="text-muted-foreground">工作台直接答复 · 当前频道</span>
    <template v-else-if="intent.idle" />
    <span v-else-if="intent.independent" role="status">{{ intent.reason }} · {{ intent.independent.map(shortName).join('、') }}</span>
    <template v-else-if="intent.mode === 'clarify'">
      <span role="status" class="text-amber-800 dark:text-amber-300">
        {{ intent.reason }}
        <template v-if="!intent.choices?.length || (intent.candidates?.length ?? 0) > 5">{{ intent.candidates?.map(shortName).join('、') }}</template>
      </span>
      <div v-if="intent.choices?.length && (intent.candidates?.length ?? 0) <= 5" class="flex flex-wrap gap-1" role="group" aria-label="选择本次接手人">
        <Button v-for="id in intent.candidates" :key="id" type="button" size="sm" variant="outline"
          :disabled="disabled || !intent.choices.includes(id)" :aria-label="'本次点名 ' + shortName(id)"
          class="h-6 max-w-40 px-2" @click="emit('select', [id])">
          <span class="truncate">{{ shortName(id) }}</span>
        </Button>
      </div>
    </template>
    <span v-else-if="recipientIds.length === 1 && intent.mode === 'coordinate'" role="status">{{ host }} 主持分工</span>
    <span v-else-if="recipientIds.length === 1" role="status">点名直达 · {{ shortName(recipientIds[0]!) }}</span>
    <span v-else-if="recipientIds.length" role="status">{{ host }} 主持分工 · 已指定 {{ recipientIds.length }} 人</span>
    <Button v-else-if="intent.chooseMatter" type="button" size="sm" variant="outline" :disabled="disabled" @click="open('target')">
      有 {{ props.candidates.length }} 件未结事项，选择要继续的事项
    </Button>
    <span v-else role="status" :class="!answerId && 'text-amber-800'">{{ intent.reason }}{{ answerId ? ' · ' + shortName(answerId) : ' · 接手人不可用，请核对设置' }}</span>
    <div class="ms-auto flex items-center gap-1">
      <Button type="button" size="sm" variant="ghost" aria-label="点名成员" :disabled="disabled" @click="open('recipients')"><AtSign />点名</Button>
      <Button type="button" size="sm" variant="ghost" title="另建事项" aria-label="另建事项" :disabled="disabled" @click="open('new')"><Plus /></Button>
    </div>
    <Dialog :open="dialogOpen" @update:open="value => { if (!value) close() }">
      <DialogContent id="bot-composer-dialog" class="bot-composer-dialog max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain sm:max-w-[410px]" @close-auto-focus="focusInput">
        <DialogHeader class="text-start pe-6">
          <DialogTitle class="text-[15px] font-semibold">{{ mode === 'target' ? '选择消息归属' : mode === 'recipients' ? '点名成员' : '另建事项' }}</DialogTitle>
          <DialogDescription class="text-xs leading-relaxed" v-if="mode === 'target'">选择后返回输入区，暂不发送。<br>保留正文、附件和点名。跨事项会移除原引用。</DialogDescription>
          <DialogDescription class="text-xs leading-relaxed" v-else-if="mode === 'recipients'">点名可指定接手人。请协调员安排工作时，先查看分工。正文中的 @名字 仅作文本。</DialogDescription>
          <DialogDescription class="text-xs leading-relaxed" v-else>保留草稿和点名，移除原引用。回到输入区发送后创建事项。</DialogDescription>
        </DialogHeader>
        <div v-if="mode === 'target'" class="grid max-h-[55dvh] gap-2 overflow-y-auto p-1">
          <Button v-if="!sourceId && !targetIds && (draft.newMatter || target)" type="button" variant="outline" size="lg" @click="apply()">取消指定，回到频道消息</Button>
          <div v-if="targetIds && candidates.length" class="rounded-lg bg-amber-50 p-3 text-[13px] leading-5 text-amber-900">
            新描述可能指向另一件事。同一路径的修改许可不能作为续办依据。<p class="mt-1 font-medium">{{ draftText }}</p>
          </div>
          <p v-if="!candidates.length" class="text-xs text-muted-foreground">暂无可继续的事项</p>
          <Button v-for="item in candidates" :key="item.id" variant="outline" type="button" size="lg"
            class="h-auto! min-h-12 justify-start whitespace-normal! py-2 text-start" @click="apply(item.id)">
            <span><strong v-if="targetIds" class="block text-primary">同一缺陷，继续办理</strong>{{ matterName(item, props.candidates) }} · {{ name(item.hostId) }}主持 · {{ matterStatusLabel(item) }}</span>
          </Button>
        </div>
        <div v-else class="grid max-h-[55dvh] gap-2 overflow-y-auto p-1">
          <label v-if="mode === 'new'" for="matter-new-draft" class="grid gap-2 text-sm">事项目标
            <Textarea id="matter-new-draft" v-model="draftText" :aria-invalid="!!error && !draftText.trim()" maxlength="32000" />
          </label>
          <p class="text-xs text-muted-foreground" role="status">{{ selectionPreview }}</p>
          <Button v-for="id in missing" :key="id" variant="outline" type="button" size="lg" class="text-destructive" @click="toggle(id)">{{ name(id) }} · 已失效，移除<X /></Button>
          <input v-if="available.length > 6" v-model="search" type="search" aria-label="搜索频道成员"
            class="rounded-md border bg-background px-3 py-2 text-sm" placeholder="搜索姓名或职责" />
          <p v-if="!visibleMembers.length" class="text-xs text-muted-foreground">没有匹配的成员</p>
          <label v-for="member in visibleMembers" :key="member.id" class="flex cursor-pointer items-center gap-3 rounded-lg p-2 text-[13px] hover:bg-muted">
            <Checkbox :model-value="ids.includes(member.id)" @update:model-value="toggle(member.id)" />
            <BotAvatar :identity="member.id" :size="26" :avatar="member.settings.avatar" />
            {{ name(member.id) }}
          </label>
        </div>
        <p v-if="error" class="text-xs text-destructive" role="alert">{{ error }}</p>
        <DialogFooter class="flex-row flex-wrap justify-end border-t pt-3">
          <Button v-if="mode === 'recipients'" variant="ghost" type="button" size="lg" class="me-auto" @click="ids = []">取消点名</Button>
          <Button type="button" variant="outline" size="lg" @click="close">取消</Button>
          <Button v-if="mode === 'target'" variant="default" type="button" size="lg" @click="open('new')"><Plus />另建事项</Button>
          <Button v-else variant="default" type="button" size="lg" :disabled="disabled" @click="apply()">{{ mode === 'new' ? '带入输入区' : '确认选择' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.matter-composer { line-height: 1.5; overflow-wrap: anywhere; padding-bottom: 4px; }
.matter-composer :deep(button) { border-radius: 8px; }
.recipients { display: flex; flex-wrap: wrap; gap: 5px; width: 100%; max-height: 80px; overflow-y: auto; padding: 2px; }
.recipients button { display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px; font-size: 11px; max-width: 100%;
  background: var(--card); border: 1px solid var(--border); color: var(--muted-foreground); }
.recipients button:not(:disabled) { cursor: pointer; }
.recipients button:hover { border-color: var(--primary); }
.recipients button[aria-pressed=true] { color: var(--primary); border-color: color-mix(in srgb, var(--primary) 45%, var(--border));
  background: color-mix(in srgb, var(--primary) 7%, var(--card)); }
</style>
