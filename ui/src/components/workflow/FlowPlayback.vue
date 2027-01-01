<script lang="ts">
// A new playback pauses the prior cursor, leaving its selected event available.
let pauseCurrent: (() => void) | undefined

export interface FlowEvent {
  key: string
  label: string
  detail?: string
  time?: string
  state?: 'running' | 'waiting' | 'failed' | 'done'
}
</script>

<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, useId, watch } from 'vue'
import { useElementSize, useEventListener, useMediaQuery } from '@vueuse/core'
import { ChevronLeft, ChevronRight, CircleAlert, Clock3, History, Pause, Play, RotateCcw, X } from '@lucide/vue'

const props = withDefaults(defineProps<{
  events: FlowEvent[]
  title?: string
  label?: string
  visible?: boolean
}>(), { visible: true })
const disclosure = ref<HTMLElement>()
const track = ref<HTMLElement>()
const toggle = ref<HTMLButtonElement>()
const regionId = useId()
const open = ref(false)
const playing = ref(false)
const current = ref(0)
const { width } = useElementSize(disclosure)
const small = computed(() => width.value < 540)
const pageSize = computed(() => width.value < 370 ? 3 : small.value ? 4 : 6)
const total = computed(() => props.events.length)
const selected = computed(() => props.events[current.value])
const last = computed(() => current.value >= total.value - 1)
const start = computed(() => Math.max(0, Math.min(current.value - pageSize.value + 2, total.value - pageSize.value)))
const steps = computed(() => props.events.slice(start.value, start.value + pageSize.value))
const system = useMediaQuery('(prefers-reduced-motion: reduce)')
const byChoice = ref(document.documentElement.hasAttribute('data-reduced'))
const reduce = computed(() => system.value || byChoice.value)
const preference = new MutationObserver(() => {
  byChoice.value = document.documentElement.hasAttribute('data-reduced')
})
preference.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduced'] })

// Never advance the actual workflow. The cursor indexes a chronologically
// ordered, read-only set of already visible events supplied by the caller.
let timer: ReturnType<typeof setTimeout> | undefined
function pause() {
  if (pauseCurrent === pause) pauseCurrent = undefined
  clearTimeout(timer)
  playing.value = false
}
function focusStep() {
  void nextTick(() => {
    if (open.value) track.value?.querySelector<HTMLButtonElement>('[aria-current="step"]')?.focus({ preventScroll: true })
  })
}
function play() {
  pause()
  if (last.value) current.value = 0
  if (reduce.value || document.hidden || props.visible === false || total.value < 2) return
  pauseCurrent?.()
  pauseCurrent = pause
  playing.value = true
  function advance() {
    if (document.hidden || reduce.value || !open.value || !playing.value) return pause()
    const followsCursor = track.value?.contains(document.activeElement)
    current.value++
    if (followsCursor) focusStep()
    if (last.value) pause()
    else timer = setTimeout(advance, 2000)
  }
  timer = setTimeout(advance, 2000)
}
function step(i: number, focus = false) {
  pause()
  current.value = Math.max(0, Math.min(total.value - 1, i))
  if (focus) focusStep()
}
function show() {
  open.value = true
  step(0, true)
  if (!reduce.value) play()
}
function close() {
  pause()
  open.value = false
  void nextTick(() => toggle.value?.focus({ preventScroll: true }))
}
function navigate(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const index = { ArrowLeft: current.value - 1, ArrowRight: current.value + 1, Home: 0, End: total.value - 1 }[event.key]
  if (index === undefined) return
  event.preventDefault()
  event.stopPropagation()
  step(index, true)
}
watch([reduce, () => props.visible], () => {
  pause()
  if (reduce.value && disclosure.value?.querySelector('.flow-play') === document.activeElement) focusStep()
})
watch(() => props.events.map(e => e.key), (keys, before) => {
  if (keys.length === before.length && keys.every((k, i) => k === before[i])) return
  const index = keys.indexOf(before[current.value] ?? '')
  if (index < 0 || keys.length < 2) open.value = false
  step(Math.max(0, index))
})
// A second window can cover a desktop webview without hiding the document.
useEventListener(window, 'blur', pause)
useEventListener(document, 'visibilitychange', () => { if (document.hidden) pause() })
onScopeDispose(() => {
  pause()
  preference.disconnect()
})
</script>

<template>
  <div v-if="total > 1" class="flow-playback" :data-open="open || undefined">
    <button ref="toggle" type="button" class="flow-trigger" :aria-expanded="open"
      :aria-controls="regionId" :title="title" @click="open ? close() : show()"><History />{{ label || '回放流程' }}</button>
    <div :id="regionId" ref="disclosure" class="flow-reveal" :inert="!open" :aria-hidden="!open">
      <div class="flow-clip">
        <div v-if="selected" role="group" :aria-label="title || '流程回放'" class="flow-history"
          @keydown.esc.stop.prevent="close" @keydown="navigate">
          <div class="flow-toolbar">
            <strong>{{ title || '流程回放' }}</strong>
            <span>{{ current + 1 }} / {{ total }}</span>
            <div class="flow-controls">
              <button type="button" aria-label="上一步" title="上一步" :disabled="!current" @click="step(current - 1, current === 1)"><ChevronLeft /></button>
              <button v-if="!reduce" type="button" class="flow-play" :aria-label="playing ? '暂停回放' : last ? '重新回放' : '继续回放'"
                @click="playing ? pause() : play()">
                <Pause v-if="playing" /><RotateCcw v-else-if="last" /><Play v-else />
                {{ playing ? '暂停' : last ? '重播' : '继续' }}
              </button>
              <button type="button" aria-label="下一步" title="下一步" :disabled="last" @click="step(current + 1, current === total - 2)"><ChevronRight /></button>
              <button type="button" aria-label="收起流程" title="收起流程" @click="close"><X /></button>
            </div>
          </div>
          <div ref="track" class="flow-track">
            <button v-for="(event, i) in steps" :key="event.key" type="button" class="flow-step"
              :aria-label="(start + i + 1) + ' ' + (event.state === 'failed' ? '失败 · ' : event.state === 'waiting' ? '等待 · ' : '') + event.label" :data-tone="event.state" :title="event.label" :data-past="start + i < current || undefined"
              :aria-current="start + i === current ? 'step' : undefined" :tabindex="start + i === current ? 0 : -1"
              @click="step(start + i)">
              <i v-if="i" aria-hidden="true"><b /></i>
              <span class="flow-node">
                <CircleAlert v-if="event.state === 'failed'" />
                <Clock3 v-else-if="event.state === 'waiting'" />
                <span v-else>{{ start + i + 1 }}</span>
              </span>
              <span class="flow-caption">{{ event.label }}</span>
            </button>
          </div>
          <div class="flow-readout" :aria-live="playing ? 'off' : 'polite'" aria-atomic="true">
            <time v-if="selected.time">{{ selected.time }}</time>
            <span>{{ selected.detail || selected.label }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.flow-playback {
  --flow-ink: var(--acb-ink, var(--workbench-text, var(--ap-ink, currentColor)));
  --flow-bg: var(--acb-paper, var(--card, var(--ap-bg, Canvas)));
  --flow-line: var(--acb-line, var(--border, var(--ap-line)));
  --flow-active: var(--acb-accent, var(--workbench-action, var(--ap-link)));
  --flow-sub: var(--acb-muted, var(--brand-color-text-secondary, var(--ap-dim)));
  --flow-tint: color-mix(in srgb, var(--flow-active) 8%, var(--flow-bg));
  min-width: 0;
  max-width: 100%;
  color: var(--flow-ink);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.flow-playback.flow-inline { display: contents; }
.flow-reveal {
  display: grid;
  grid-template-rows: 1fr;
  container-type: inline-size;
  min-width: 0;
  width: 100%;
  flex: 1 1 100%;
  order: 5;
}
.flow-reveal[aria-hidden='true'] { grid-template-rows: 0fr; opacity: 0; visibility: hidden; }
.flow-clip { min-height: 0; overflow: hidden; }
.flow-history { margin-top: 4px; }
.flow-playback .flow-trigger[aria-expanded='true'] { background-color: var(--flow-tint); }
.flow-playback button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 4px 7px;
  font-size: 12px;
  border: 0;
  font-weight: 500;
  color: inherit;
  background: none;
  min-height: 30px;
  border-radius: 6px;
  line-height: 1.45;
}
.flow-playback button:not(:disabled) { cursor: pointer; }
.flow-playback button:not(:disabled):hover { background-color: var(--flow-tint); }
.flow-playback button:disabled { opacity: .35; }
.flow-playback button:focus-visible { outline: 2px solid var(--flow-active); outline-offset: 1px; }
.flow-playback .flow-trigger { color: var(--flow-active); white-space: nowrap; }
.flow-playback svg { width: 15px; height: 15px; flex: none; }
.flow-history {
  border: 1px solid var(--flow-line);
  padding: 6px 12px 10px;
  background: var(--flow-bg);
  border-radius: 12px;
  text-align: start;
}
.flow-toolbar, .flow-controls, .flow-track, .flow-readout { display: flex; align-items: center; gap: 8px; }
.flow-toolbar { flex-wrap: wrap; gap: 2px 10px; }
.flow-toolbar strong { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
.flow-toolbar > span, .flow-readout time { color: var(--flow-sub); white-space: nowrap; }
.flow-controls { margin-inline-start: auto; gap: 1px; }
.flow-controls .flow-play { color: var(--flow-active); }
.flow-track { gap: 0; margin-block: 5px 8px; }
.flow-playback .flow-step {
  flex: 1;
  flex-direction: column;
  height: auto;
  position: relative;
  min-width: 0;
  padding: 6px 2px;
  color: var(--flow-sub);
  cursor: pointer;
  /* Switch selection in the same paint as the readout. Only the
     connector and ring animate as the cursor moves. */
  transition-property: background-color;
}
.flow-caption { flex: none; width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: center; }
.flow-node {
  box-sizing: border-box;
  position: relative;
  flex: none;
  width: 22px;
  height: 22px;
  border: 1px solid var(--flow-line);
  background: var(--flow-bg);
  display: grid;
  place-items: center;
  font-size: 11px;
  border-radius: 50%;
}
.flow-step i {
  position: absolute;
  height: 2px;
  inset: 16px calc(50% + 13px) auto auto;
  width: calc(100% - 26px);
  background: var(--flow-line);
  pointer-events: none;
}
.flow-step i b {
  position: absolute;
  inset: 0;
  background: var(--flow-active);
  transform: scaleX(0);
  transform-origin: left;
}
.flow-step:is([data-past], [aria-current]) i b { transform: scaleX(1); }
.flow-step[data-past] .flow-node { border-color: var(--flow-active); color: var(--flow-active); }
.flow-playback .flow-step[aria-current] { color: var(--flow-active); font-weight: 650; }
.flow-playback .flow-step[data-tone='failed'] { --flow-active: var(--workbench-danger, light-dark(#bc362e, #ffa89e)); color: var(--flow-active); }
.flow-playback .flow-step[data-tone='waiting'] { --flow-active: var(--workbench-warning, light-dark(#945209, #f6c785)); color: var(--flow-active); }
.flow-step:is([data-tone='failed'], [data-tone='waiting']):not([aria-current]) .flow-node {
  color: var(--flow-active); border-color: var(--flow-active);
}
.flow-step[aria-current] .flow-node { color: var(--flow-bg); background: var(--flow-active); border-color: var(--flow-active); }
.flow-step[aria-current] .flow-node::after {
  content: ''; position: absolute; inset: -4px; opacity: .85; border: 1px solid var(--flow-active); border-radius: 50%;
}
.flow-readout { line-height: 1.55; flex-wrap: wrap; gap: 2px 10px; overflow-wrap: anywhere; }
.flow-readout span { min-width: min(100%, 12em); flex: 1; max-height: 5em; overflow: auto; }
@container (width < 365px) {
  .flow-toolbar { justify-content: center; }
  .flow-controls { justify-content: center; width: 100%; }
}
@media (prefers-reduced-motion: no-preference) {
  :root:not([data-reduced]) .flow-reveal {
    transition: grid-template-rows 280ms cubic-bezier(.28,.14,.2,1), opacity 200ms ease-out;
  }
  :root:not([data-reduced]) .flow-reveal[aria-hidden='true'] {
    transition: grid-template-rows 230ms ease-in-out, opacity 180ms ease-in, visibility 0s linear 230ms;
  }
  :root:not([data-reduced]) .flow-controls button { transition: opacity 150ms ease-out; }
  :root:not([data-reduced]) .flow-step i b { transition: transform 410ms cubic-bezier(.22,.75,.2,1); }
  :root:not([data-reduced]) .flow-playback[data-open] .flow-step[aria-current] .flow-node::after { animation: flow-receive 340ms 140ms ease-out both; }
}
@keyframes flow-receive {
  from { transform: scale(.72); opacity: .3; }
  to { transform: scale(1); opacity: .85; }
}
@media (width < 720px), (pointer: coarse) {
  .flow-playback button { min-height: 44px; }
  .flow-controls button { min-width: 44px; }
}
@media (forced-colors: active) {
  .flow-step[aria-current] .flow-node { outline: 2px solid Highlight; }
}
</style>
