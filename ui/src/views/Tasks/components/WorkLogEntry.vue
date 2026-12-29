<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { ChevronDown } from '@lucide/vue'
import { localTime } from '@/features/acceptance-board'
import type { Work } from '@/services/acceptance-board'
import { person } from '../schemas/board'

const props = defineProps<{ entry: Work['log'][number] }>()
const contentId = useId()
const body = useTemplateRef('body')
const expanded = shallowRef(false)
const clipped = shallowRef(false)
const showVersion = shallowRef(false)

// Only the first separator belongs to the action. Notes can include their own
// separators, paths and line breaks.
const event = computed(() => {
  const { label } = props.entry
  const split = label.indexOf(' · ')
  return split > 0
    ? { action: label.slice(0, split), note: label.slice(split + 3) }
    : { action: label, note: '' }
})

function measure() {
  const el = body.value
  if (el?.clientHeight && !expanded.value) clipped.value = el.scrollHeight > el.clientHeight
}
useResizeObserver(body, measure)
watch(event, measure, { flush: 'post' })
</script>

<template>
  <li class="work-event">
    <div class="event-meta">
      <strong>{{ event.action }}</strong>
      <span>{{ person(entry.by) }}</span>
      <time :datetime="entry.at" :title="entry.at">{{ localTime(entry.at) }}</time>
    </div>
    <p v-if="event.note" :id="contentId" ref="body" :class="{ 'note-preview': !expanded }">{{ event.note }}</p>
    <button v-if="event.note && (clipped || expanded)" type="button" class="accent" :aria-expanded="expanded"
      :aria-controls="contentId" @click="expanded = !expanded">
      {{ expanded ? '收起' : '展开全文' }}<ChevronDown aria-hidden="true" />
    </button>
    <template v-if="entry.scope?.version">
      <button type="button" class="event-version" :aria-expanded="showVersion" @click="showVersion = !showVersion">
        版本 <code>{{ entry.scope.version.slice(0,12) }}</code><ChevronDown aria-hidden="true" />
      </button>
      <code v-if="showVersion" class="full-version">{{ entry.scope.version }}</code>
    </template>
  </li>
</template>

<style scoped>
.work-event { position: relative; padding-inline-start: 21px; overflow-wrap: anywhere; }
.work-event:not(:last-child) { padding-block-end: 20px; }
.work-event:not(:last-child)::before {
  content: '';
  position: absolute;
  inset: 11px auto -11px 4px;
  border-inline-start: 1px solid var(--acb-line);
}
.work-event::after {
  content: '';
  position: absolute;
  inset: 7px auto auto 0;
  width: 9px;
  height: 9px;
  background: var(--acb-paper);
  border: 2px solid color-mix(in srgb, var(--acb-muted) 55%, var(--acb-paper));
  border-radius: 50%;
}
.work-event:last-child::after { background: var(--acb-accent); border-color: var(--acb-accent); }
.event-meta {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 10px;
  color: var(--acb-muted);
  font-size: 12px;
}
.event-meta strong { color: var(--acb-ink); font-size: 14px; line-height: 1.6; font-weight: 600; }
.event-meta time { margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.work-event p { margin-block-start: 5px; font-size: 1rem; line-height: 1.8; white-space: pre-wrap; }
.note-preview { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: clip; }
.work-event button { display: flex; align-items: center; gap: 4px; min-height: 28px; font-size: 12px; }
.work-event button[aria-expanded=true] svg { transform: rotate(180deg); }
.event-version, .full-version { color: var(--acb-muted); }
.full-version { display: block; user-select: all; font-size: 12px; }
@media (width < 720px), (pointer: coarse) {
  .work-event button { min-height: 44px; }
}
</style>
