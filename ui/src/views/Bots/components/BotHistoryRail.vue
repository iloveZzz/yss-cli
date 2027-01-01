<script setup lang="ts">
import { boardReviewDisplay } from '@yss/protocol/contracts/board-review-display'
import { handoffText } from '../schemas/round-activity'
import { Search } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { layoutRect } from '@/lib/layout-geometry'
import { computed, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { composerReferenceLabel, type BotRound } from '@/services/workbench-bots'

const props = defineProps<{
  rounds: BotRound[]
  topFor: (id: string) => number | undefined
  viewport: HTMLElement
  list: HTMLElement
  dshReadOnly: boolean
}>()
const emit = defineEmits<{ jump: [id: string] }>()
const track = useTemplateRef<HTMLElement>('track')
const active = shallowRef('')
let chosen = ''
const preview = shallowRef<{ index: number; top: number }>()
const clock = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const messages = computed(() => props.rounds.flatMap(job => {
  const { id, bot, createdAt } = job
  // A DSH matter summary has no visible original message or authorship.
  if (bot.delegation || bot.delegationWakeup || bot.matterContinuation || (props.dshReadOnly && bot.matterId)) return []
  const text = boardReviewDisplay(job)?.title || handoffText(bot) || bot.prompt?.trim() || bot.composerReferences?.map(composerReferenceLabel).join(' ') || (bot.images?.length ? '图片消息' : '引用消息')
  return [{ id, text: text.slice(0, 160), createdAt }]
}))
const query = shallowRef('')
const searchOpen = shallowRef(false)
const matches = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const index = new Map(props.rounds.map(job => [job.id, job]))
  return messages.value.flatMap(message => {
    const row = index.get(message.id)
    const text = message.text.toLowerCase().includes(needle) ? message.text : row?.bot.prompt ?? message.text
    const answer = row?.replyExcerpt ?? ''
    const match = text.toLowerCase().includes(needle) ? text : answer
    const at = match.toLowerCase().indexOf(needle)
    return at < 0 ? [] : [{ ...message, text: match.slice(Math.max(0, at - 30), at + 100) }]
  })
})
const hovered = computed(() => {
  const message = preview.value && messages.value[preview.value.index]
  if (!message) return
  const timestamp = Date.parse(message.createdAt)
  return { text: message.text, time: Number.isFinite(timestamp) ? clock.format(timestamp) : '' }
})

// Older cards are mounted on demand. Missing cards form a prefix of the timeline.
function updatePosition() {
  const rows = messages.value
  const panel = props.viewport
  if (!rows.length) return
  const top = layoutRect(panel).top
  const bottom = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 2
  // Multiple short messages can share the same clamped end position.
  if (bottom) {
    const selected = chosen ? props.topFor(chosen) : undefined
    active.value = selected !== undefined && selected >= top ? chosen : rows[rows.length - 1]!.id
    return
  }
  chosen = ''
  const line = top + Math.min(60, panel.clientHeight * 0.2)
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const position = props.topFor(rows[mid]!.id)
    if (position !== undefined && position > line) hi = mid
    else lo = mid + 1
  }
  const previous = rows[lo - 1]
  active.value = previous && props.topFor(previous.id) !== undefined
    ? previous.id
    : (rows[lo] ?? rows[rows.length - 1])!.id
}
let frame: number | undefined
function schedulePosition() {
  if (frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    updatePosition()
  })
}
onScopeDispose(() => { if (frame !== undefined) cancelAnimationFrame(frame) })
useEventListener(() => props.viewport, 'scroll', schedulePosition, { passive: true })
useResizeObserver(() => [props.viewport, props.list], schedulePosition)
watch(() => props.rounds.at(-1)?.id, () => { chosen = '' })
watch(messages, schedulePosition, { immediate: true, flush: 'post' })

watch(active, () => {
  const current = track.value?.querySelector<HTMLElement>('[aria-current]')
  current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}, { flush: 'post' })

function showPreview(event: Event, index: number) {
  const button = event.currentTarget as HTMLElement
  const parent = track.value?.parentElement
  if (!parent) return
  const rect = layoutRect(button)
  preview.value = { index, top: rect.top + rect.height / 2 - layoutRect(parent).top }
}

function navigate(event: KeyboardEvent, index: number) {
  const last = messages.value.length - 1
  const next = { ArrowDown: Math.min(last, index + 1), ArrowUp: Math.max(0, index - 1), Home: 0, End: last }[event.key]
  if (next === undefined) return
  event.preventDefault()
  const button = track.value?.children[next] as HTMLButtonElement | undefined
  button?.scrollIntoView({ block: 'nearest' })
  button?.focus({ preventScroll: true })
}

function jump(id: string) {
  preview.value = undefined
  chosen = id
  active.value = id
  emit('jump', id)
}
</script>

<template>
  <nav v-if="messages.length" class="bot-history" aria-label="定位我的消息">
    <Dialog v-model:open="searchOpen">
      <DialogTrigger as-child>
        <Button type="button" size="icon-sm" class="history-search" variant="ghost" title="话题内查找" aria-label="话题内查找"><Search /></Button>
      </DialogTrigger>
      <DialogContent class="h-[480px] max-h-[80dvh] grid-rows-[auto_auto_auto_minmax(0,1fr)]">
        <DialogTitle>话题内查找</DialogTitle>
        <DialogDescription>查找当前话题中的提问和可用的答复摘要</DialogDescription>
        <Input v-model="query" type="search" aria-label="查找消息" placeholder="输入关键词" />
        <div class="grid content-start gap-1 overflow-y-auto overscroll-contain">
          <p v-if="!matches.length" role="status">没有匹配的消息</p>
          <button v-for="item in matches" :key="item.id" type="button" class="rounded-md p-2 text-left text-sm wrap-anywhere hover:bg-muted focus-visible:bg-muted"
            @click="searchOpen = false; jump(item.id)">{{ item.text }}</button>
        </div>
      </DialogContent>
    </Dialog>
    <div ref="track" class="history-track" @pointerleave="preview = undefined" @keydown.esc="preview = undefined">
      <button v-for="(message, index) in messages" :key="message.id" v-memo="[message.id, message.text, index, active === message.id]" type="button"
        :aria-label="'第 ' + (index + 1) + ' 条消息，' + message.text" :aria-current="active === message.id ? 'location' : undefined"
        :tabindex="active === message.id ? 0 : -1"
        @pointerenter="showPreview($event, index)" @focus="showPreview($event, index)" @blur="preview = undefined"
        @keydown="navigate($event, index)" @click="jump(message.id)" />
    </div>
    <div v-if="preview && hovered" aria-hidden="true" class="history-preview" :style="{ '--anchor': preview.top + 'px' }">
      <div>第 {{ preview.index + 1 }} 条消息<span v-if="hovered.time"> · {{ hovered.time }}</span></div>
      <p>{{ hovered.text }}</p>
    </div>
  </nav>
</template>

<style scoped>
.bot-history {
  --track-width: 26px;
  position: absolute;
  inset: 8px 0 8px auto;
  justify-content: flex-end;
  z-index: 5;
  display: flex;
  align-items: center;
  width: min(316px, 95%);
  pointer-events: none;
}
.history-search {
  pointer-events: auto;
  position: absolute;
  width: 26px;
  height: 26px;
  top: 0;
  right: 0;
  color: var(--muted-foreground);
}
.history-track {
  width: var(--track-width);
  max-height: calc(100% - 54px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  pointer-events: auto;
}
.history-track button {
  display: grid;
  place-items: center;
  width: 100%;
  height: 26px;
  cursor: pointer;
  outline-offset: -2px;
  color: color-mix(in srgb, var(--muted-foreground) 42%, transparent);
}
.history-track button::before {
  content: '';
  width: 7px;
  height: 2px;
  background: currentColor;
  border-radius: 2px;
}
.history-track button[aria-current] { color: var(--foreground); }
.history-track button:is(:hover, :focus-visible) { color: var(--primary); }
.history-track button[aria-current]::before { width: min(14px, 80%); }
.history-preview {
  position: absolute;
  inset-inline-end: var(--track-width);
  top: clamp(44px, var(--anchor), 100% - 44px);
  transform: translateY(-50%);
  max-width: calc(100% - var(--track-width));
  padding: 9px 12px;
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 11px;
  background: var(--brand-color-bg-elevated);
  box-shadow: var(--workbench-glass-popup-shadow);
  color: var(--muted-foreground);
  font-size: 11.5px;
  line-height: 17px;
}
.history-preview p {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin-top: 3px;
  font-size: 13px;
  line-height: 19px;
  color: var(--foreground);
}
@media (prefers-reduced-motion: reduce) {
  .history-track button::before { transition: none; }
}
@media (forced-colors: active) {
  .history-track button::before { background: ButtonText; }
  .history-track button[aria-current]::before { background: Highlight; }
}
</style>
