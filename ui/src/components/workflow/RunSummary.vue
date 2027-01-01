<script setup lang="ts" generic="T extends { id:string; label:string; title?:string | null; attention:number; running:number; recent:number }">
import { computed, nextTick, ref, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { layoutRect } from '../../lib/layout-geometry'
import RunMix from './RunMix.vue'

const props = defineProps<{
  bots: T[]
  selected: string
  stale?: boolean
}>()
defineEmits<{ select: [bot: string] }>()
defineSlots<{ avatar(scope:{ bot:T }): unknown }>()
const strip = ref<HTMLElement>()
const visible = computed(() => {
  const rows = [...props.bots]
    .sort((a, b) => b.attention - a.attention || b.running - a.running || b.recent - a.recent)
  const top = rows.slice(0, rows.some(b => b.attention || b.running || b.recent) ? 5 : 6)
  const active = rows.find(b => b.id === props.selected)
  if (active && !top.includes(active)) top.splice(-1, 1, active)
  return top
})

function revealSelection() {
  const el = strip.value
  const active = el?.querySelector<HTMLElement>('button:focus-visible') ??
    el?.querySelector<HTMLElement>('button[aria-pressed=true]')
  if (!el || !active) return
  const rect = layoutRect(el)
  const target = layoutRect(active)
  if (target.left < rect.left) el.scrollLeft += target.left - rect.left
  else if (target.right > rect.right) el.scrollLeft += target.right - rect.right
}

// Returning from a task can mount a pre-filtered strip before the roster arrives.
watch([strip, () => props.selected, () => visible.value.findIndex(bot => bot.id === props.selected)],
  revealSelection, { flush: 'post' })
useResizeObserver(strip, revealSelection)

// A pinned selection outside the top five can leave the strip when cleared.
watch(visible, async (rows, previous) => {
  const el = strip.value
  if (!el || !el.contains(document.activeElement)) return
  const i = Array.from(el.querySelectorAll('button')).findIndex(b => b === document.activeElement)
  if (i < 0 || rows.some(row => row.id === previous[i]?.id)) return
  await nextTick()
  if (strip.value === el && document.activeElement === document.body) {
    el.querySelectorAll('button')[Math.min(i, rows.length - 1)]?.focus({ preventScroll: true })
    revealSelection()
  }
})

function moveFocus(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const buttons = strip.value?.querySelectorAll('button')
  if (!buttons?.length || !(event.target instanceof HTMLButtonElement)) return
  const index = Array.from(buttons).indexOf(event.target)
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key]
  if (typeof next !== 'number') return
  event.preventDefault()
  buttons[next]?.focus({ preventScroll: true })
  revealSelection()
}
</script>
<template>
  <div v-if="visible.length" ref="strip" class="run-summary" role="group" @keydown="moveFocus" aria-label="按接手助手筛选，计数限当前工程和记录类型">
    <button data-slot="bot-control" v-for="bot in visible" :key="bot.id" type="button" :aria-pressed="bot.id === selected"
      :title="[bot.label, bot.title, bot.id === selected ? '再次点击清除助手筛选' : '只看这位助手'].filter(Boolean).join(' · ')"
      @click="$emit('select', bot.id === selected ? 'all' : bot.id)">
      <slot name="avatar" :bot="bot" />
      <span class="run-label">
        <strong>{{ bot.label }}</strong>
        <span>
          <template v-if="stale">待更新</template>
          <template v-else-if="!bot.attention && !bot.running && !bot.recent">{{ bot.title ? bot.title + ' · ' : '' }}暂无动态</template>
          <template v-else>
            <b :class="{ waiting: bot.attention }">待办 {{ bot.attention }}</b>
            <b>进行 {{ bot.running }}</b>
            <b>近期 {{ bot.recent }}</b>
          </template>
        </span>
        <RunMix v-if="!stale" :attention="bot.attention" :running="bot.running" :recent="bot.recent" />
      </span>
    </button>
  </div>
</template>

<style scoped>
.run-summary {
  display: flex;
  gap: 8px;
  max-inline-size: 100%;
  overflow-x: auto;
  overscroll-behavior-inline: contain;
  scrollbar-width: thin;
}
.run-summary button {
  flex: 1 0 167px;
  max-inline-size: 260px;
  height:auto;
  min-height:58px;
  min-inline-size: 0;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  background: var(--card);
  border-radius: 12px;
  text-align: start;
  line-height: 1.45;
  cursor: pointer;
  outline-offset: -3px;
  color:var(--brand-color-text);
  overflow-wrap:anywhere;
}
.run-summary button:focus-visible { outline:2px solid var(--workbench-action); }
.run-summary button:hover { border-color: color-mix(in srgb, var(--workbench-action) 42%, var(--border)); }
.run-summary button[aria-pressed='true'] {
  background: var(--yss-colors-primary-bg);
  border-color: var(--workbench-action);
}
.run-label { min-width: 0; flex: 1; }
.run-label strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
.run-label > span:not(.run-mix) {
  display: flex;
  flex-wrap: wrap;
  gap: 0 8px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.run-label b { font-weight: 450; }
.run-label .waiting { color: var(--workbench-action); font-weight: 650; }
@container bot-overview (width < 520px) {
  .run-summary button { padding: 7px 9px; }
}
</style>
