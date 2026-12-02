<script setup lang="ts">
import { computed, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ListOrdered } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMessageScroller, useMessageScrollerScrollable, useMessageScrollerVisibility } from '@/components/ui/message-scroller/useMessageScroller'
import { dateLabel } from '@/services/workbench'
import { jobStatusLabels, type JobRecord } from '@/services/workbench-platform'

const props = defineProps<{ rounds: JobRecord[]; previews: Record<string, string> }>()
const emit = defineEmits<{ seek: [id: string] }>()
const { scrollToMessage } = useMessageScroller()
const scrollable = useMessageScrollerScrollable()
const visibility = useMessageScrollerVisibility()
const marks = useTemplateRef<HTMLOListElement>('marks')
const choices = useTemplateRef<HTMLOListElement>('choices')
const compact = useMediaQuery('(width < 960px), (pointer: coarse)')
const open = shallowRef(false)
const keyboardId = shallowRef('')
const soughtId = shallowRef('')
let seeking = 0
let selectedFromList = false

const entries = computed(() => props.rounds.map((round, index) => ({
  id: round.id,
  label: '第 ' + (index + 1) + ' 轮',
  preview: props.previews[round.id] || round.title,
  status: jobStatusLabels[round.status] ?? round.status,
  time: dateLabel(round.createdAt)
})))
const latestEntry = computed(() => entries.value.at(-1))
const currentId = computed(() => {
  const visible = visibility.value.visibleMessageIds
  const last = latestEntry.value?.id
  if (soughtId.value && visible.includes(soughtId.value)) return soughtId.value
  if (last && visible.includes(last) && !scrollable.value.end) return last
  return visible[0] ?? last
})

watch(visibility, ({ visibleMessageIds }) => {
  if (visibleMessageIds.length && !visibleMessageIds.includes(soughtId.value)) soughtId.value = ''
})
watch(currentId, async () => {
  await nextTick()
  const list = marks.value
  if (!list || list.matches(':hover, :focus-within')) return
  const current = list.querySelector<HTMLElement>('[aria-current="location"]')
  if (!current) return
  const offset = current.getBoundingClientRect().top - list.getBoundingClientRect().top
  if (offset < 0) list.scrollTop += offset
  else if (offset + current.offsetHeight > list.clientHeight)
    list.scrollTop += offset + current.offsetHeight - list.clientHeight
}, { immediate: true })

async function seek(id: string) {
  selectedFromList = open.value
  open.value = false
  const request = ++seeking
  emit('seek', id)
  await nextTick()
  if (request !== seeking) return
  const target = document.getElementById('pi-turn-' + id)
  if (!target || !scrollToMessage(id, { align: 'start', behavior: 'instant', scrollMargin: 18 })) return
  soughtId.value = id
  const focus = target.querySelector<HTMLElement>('article') ?? target
  focus.focus({ preventScroll: true })
}
onScopeDispose(() => seeking++)

function moveMarker(event: KeyboardEvent, index: number) {
  let target = index
  switch (event.key) {
    case 'ArrowUp': target--; break
    case 'ArrowDown': target++; break
    case 'Home': target = 0; break
    case 'End': target = entries.value.length - 1; break
    default: return
  }
  event.preventDefault()
  const buttons = marks.value?.querySelectorAll<HTMLButtonElement>('button')
  buttons?.[Math.max(0, Math.min(entries.value.length - 1, target))]?.focus()
}
function leaveMarkers(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Node) || !marks.value?.contains(event.relatedTarget)) keyboardId.value = ''
}
function openList(event: Event) {
  const current = choices.value?.querySelector<HTMLButtonElement>('[aria-current="location"]')
  if (!current) return
  event.preventDefault()
  current.focus()
}
function closeList(event: Event) {
  if (selectedFromList) event.preventDefault()
  selectedFromList = false
}
</script>

<template>
  <nav class="pi-round-nav" aria-label="对话轮次导航">
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <Button type="button" variant="ghost" class="round-nav-trigger" aria-label="查看对话轮次"
          title="查看对话轮次" :disabled="!entries.length">
          <ListOrdered :size="17" aria-hidden="true" />
          <span>对话轮次</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent :side="compact ? 'bottom' : 'right'" align="start" :side-offset="8"
        class="round-nav-popover" aria-label="对话轮次"
        @open-auto-focus="openList" @close-auto-focus="closeList">
        <header class="round-nav-header">
          <h2>对话轮次</h2>
          <Button v-if="latestEntry && entries.length > 1" type="button" size="sm" variant="ghost"
            @click="seek(latestEntry.id)">最新轮</Button>
        </header>
        <ol ref="choices" class="round-nav-choices">
          <li v-for="entry in entries" :key="entry.id">
            <button type="button" class="round-choice" :aria-current="currentId === entry.id ? 'location' : undefined"
              @click="seek(entry.id)">
              <span class="round-choice-meta"><strong>{{ entry.label }}</strong><span>{{ entry.status }}</span></span>
              <span class="round-choice-preview">{{ entry.preview }}</span>
              <span class="round-time">{{ entry.time }}</span>
            </button>
          </li>
        </ol>
      </PopoverContent>
    </Popover>
    <ol ref="marks" class="round-marks" @focusout="leaveMarkers">
      <li v-for="(entry, index) in entries" :key="entry.id">
        <Tooltip>
          <TooltipTrigger as-child>
            <button type="button" class="round-marker" :aria-current="currentId === entry.id ? 'location' : undefined"
              :aria-label="entry.label + ' · ' + entry.preview" :tabindex="(keyboardId || currentId) === entry.id ? 0 : -1"
              @focus="keyboardId = entry.id" @keydown="moveMarker($event, index)" @click="seek(entry.id)">
              <span aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" :side-offset="8" class="round-preview">
            <strong>{{ entry.label }} · {{ entry.status }}</strong>
            <p>{{ entry.preview }}</p>
            <span class="round-time">{{ entry.time }}</span>
          </TooltipContent>
        </Tooltip>
      </li>
    </ol>
  </nav>
</template>

<style scoped>
.pi-round-nav {
  position: absolute; inset-block: 12px 14px; inset-inline-start: max(2px, calc(var(--read-start) - 42px));
  width: 26px; z-index: 1; display: flex; flex-direction: column; gap: 6px; pointer-events: none;
}
.round-nav-trigger, .round-marks { pointer-events: auto; }
.round-nav-trigger {
  width: 26px; min-height: 30px; height: 30px; padding: 0; color: var(--pi-ink);
  border-radius: 7px;
}
.round-nav-trigger span { display: none; }
.round-marks {
  position: relative; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: none;
  list-style: none; margin: 0; padding: 1px 2px;
}
.round-marker {
  width: 100%; height: 22px; display: grid; place-items: center;
  border-radius: 6px; color: color-mix(in srgb, var(--pi-ink) 65%, var(--muted-foreground)); cursor: pointer;
}
.round-marker span { width: 5px; height: 5px; border-radius: 99px; background: currentColor; }
.round-marker:hover { color: var(--pi-ink); background: var(--pi-chrome-hover); }
.round-marker[aria-current='location'] { color: var(--pi-ink); background: var(--pi-chrome-selected); }
.round-marker[aria-current='location'] span { width: 14px; height: 4px; }
.round-marker:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
:global(.round-nav-popover[data-slot='popover-content']) {
  display: flex; flex-direction: column; gap: 8px; width: min(19rem, var(--reka-popover-content-available-width, 90vw));
  max-height: min(28rem, var(--reka-popover-content-available-height, 65vh)); padding: 11px 7px 7px;
  background-color: var(--brand-color-bg-elevated);
}
.round-nav-header { display: flex; align-items: center; justify-content: space-between; padding-inline: 7px 2px; }
.round-nav-header h2 { margin: 0; font-size: 14px; font-weight: 650; }
.round-nav-choices { min-height: 0; margin: 0; padding: 2px; overflow: auto; overscroll-behavior: contain; list-style: none; }
.round-choice {
  width: 100%; display: grid; gap: 3px; padding: 8px 9px; min-height: 44px; border-radius: 8px;
  text-align: start; overflow-wrap: anywhere; font-size: 13px; cursor: pointer;
}
.round-choice:hover, .round-choice[aria-current='location'] { background: var(--accent); }
.round-choice[aria-current='location'] .round-choice-meta strong { color: var(--primary); }
.round-choice:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
.round-choice-meta { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
.round-choice-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.round-choice-meta > span, .round-time { color: var(--muted-foreground); font-size: 11px; font-variant-numeric: tabular-nums; }
:global(.round-preview[data-slot='tooltip-content']) {
  display: grid; gap: 4px; max-width: min(18rem, 80vw); padding: 8px 10px;
  overflow-wrap: anywhere; font-size: 12px;
}
:global(.round-preview .round-time) { color: inherit; opacity: .9; }
@media (width < 960px), (pointer: coarse) {
  .pi-round-nav { inset-block: 0 auto; inset-inline-start: var(--read-start); width: auto; }
  .round-marks { display: none; }
  .round-nav-trigger { width: auto; height: 44px; padding-inline: 8px; }
  .round-nav-trigger span { display: inline; }
}
</style>
