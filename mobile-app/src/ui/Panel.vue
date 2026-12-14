<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { X } from '@lucide/vue'
import Control from './Control.vue'
import { move, reducedMotion, spring } from './motion'

const props = defineProps<{ title: string; busy?: boolean; protected?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const el = ref<HTMLDialogElement>()
const body = ref<HTMLElement>()
const closing = ref(false)
const dirty = ref(false)
let trigger: HTMLElement | null
let observer: ResizeObserver | undefined
let pointer: number | undefined
let start = 0,
  y = 0,
  last = 0,
  speed = 0
let slide: Animation | undefined
let clicksBlockedUntil = 0
const position = (offset: number) => 'translateY(' + offset + 'px)'
function reset() {
  pointer = undefined
  y = speed = 0
  el.value?.style.removeProperty('transform')
}
function rebound() {
  if (y && el.value)
    slide = move(el.value, [{ transform: position(y) }, { transform: 'none' }], 250, 0, spring)
  reset()
}
function canPull() {
  return (
    !props.busy &&
    !closing.value &&
    !dirty.value &&
    !props.protected &&
    !reducedMotion() &&
    (el.value?.scrollTop ?? 0) <= 1 &&
    !document.documentElement.classList.contains('typing')
  )
}
async function close(explicit = false) {
  const dialog = el.value
  if (!dialog || closing.value || props.busy || (!explicit && (dirty.value || props.protected))) return
  const title = props.title
  const from = getComputedStyle(dialog).transform
  closing.value = true
  reset()
  slide = move(
    dialog,
    [
      { transform: from, opacity: 1 },
      { transform: 'translateY(100%)', opacity: 0.4 },
    ],
    220,
    0,
    'cubic-bezier(.36,0,.8,.4)',
  )
  if (slide) await slide.finished.catch(() => {})
  if (!dialog.isConnected || !dialog.open) return
  if (!props.busy && props.title === title) emit('close')
  closing.value = false
}
function begin(e: PointerEvent) {
  if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('button') || !canPull()) return
  const handle = e.currentTarget as HTMLElement
  const transform = getComputedStyle(el.value!).transform
  y = transform === 'none' ? 0 : Math.max(0, new DOMMatrix(transform).m42)
  slide?.cancel()
  pointer = e.pointerId
  start = e.clientY - y
  last = performance.now()
  handle.setPointerCapture(pointer)
}
function drag(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  if (!canPull()) return rebound()
  const now = performance.now()
  const next = Math.max(0, e.clientY - start)
  speed = (next - y) / Math.max(1, now - last)
  y = next
  last = now
  if (y > 5) clicksBlockedUntil = now + 400
  el.value!.style.transform = position(y)
}
function release(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  if (
    canPull() &&
    (y > Math.min(130, el.value!.offsetHeight * 0.3) ||
      (y > 36 && speed > 0.6 && performance.now() - last < 85))
  )
    void close()
  else rebound()
}
function backdrop(e: MouseEvent) {
  const rect = el.value!.getBoundingClientRect()
  if (
    performance.now() >= clicksBlockedUntil &&
    (e.clientY < rect.top || e.clientX < rect.left || e.clientX > rect.right)
  )
    void close()
}
function multitouch(e: TouchEvent) {
  if (e.touches.length > 1 && pointer != null) rebound()
}
watch(
  () => props.busy,
  (busy) => {
    if (busy) {
      reset()
      slide?.cancel()
    }
  },
)
onMounted(() => {
  trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const dialog = el.value!
  dialog.showModal()
  document.addEventListener('yss-cancel-motion', reset)
  slide = move(
    dialog,
    [
      { transform: 'translateY(100%)', opacity: 0.5 },
      { transform: 'none', opacity: 1 },
    ],
    320,
    0,
    spring,
  )
  let previous = dialog.offsetHeight
  let resize: Animation | undefined
  observer = new ResizeObserver(() => {
    if (pointer != null || closing.value) return
    if (resize?.playState === 'running') {
      previous = dialog.offsetHeight
      resize.cancel()
    }
    const height = dialog.offsetHeight
    if (
      previous !== height &&
      !document.documentElement.classList.contains('typing') &&
      slide?.playState !== 'running'
    ) {
      resize = move(dialog, [{ height: previous + 'px' }, { height: height + 'px' }], 220)
    }
    previous = height
  })
  observer.observe(body.value!)
})
onBeforeUnmount(() => {
  document.removeEventListener('yss-cancel-motion', reset)
  observer?.disconnect()
  slide?.cancel()
  el.value?.close()
  if (trigger?.isConnected && !document.hidden && !trigger.matches('input,textarea'))
    trigger.focus({ preventScroll: true })
})
</script>
<template>
  <dialog
    ref="el"
    :aria-label="title"
    :aria-busy="!!busy"
    class="native-panel"
    :class="{ closing }"
    @cancel.prevent="close(true)"
    @click.self="backdrop"
    @touchstart.passive="multitouch"
    @input="dirty = true"
  >
    <div ref="body" class="stack" :inert="closing || undefined">
      <div
        class="row heading"
        :class="{ pullable: !busy && !dirty && !props.protected }"
        @pointerdown="begin"
        @pointermove="drag"
        @pointerup="release"
        @pointercancel="rebound"
        @lostpointercapture="pointer != null && rebound()"
      >
        <h3 class="grow">{{ title }}</h3>
        <Control class="icon orb" aria-label="关闭" variant="ghost" :disabled="busy" @click="close(true)"
          ><X
        /></Control>
      </div>
      <slot :dismiss="() => close(true)" />
    </div>
  </dialog>
</template>
<style scoped>
.heading.pullable {
  touch-action: none;
  user-select: none;
}
.heading.pullable::before {
  content: '';
  position: absolute;
  inset: 7px auto auto 50%;
  width: 36px;
  height: 5px;
  margin-left: -18px;
  border-radius: 4px;
  background: var(--muted);
  opacity: 0.42;
}
.native-panel[open]::backdrop {
  animation: shade-in 280ms var(--ease);
}
.native-panel.closing::backdrop {
  animation: shade-out 220ms ease-in both;
}
@keyframes shade-in {
  from {
    opacity: 0;
  }
}
@keyframes shade-out {
  to {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .heading.pullable::before {
    display: none;
  }
  .heading.pullable {
    touch-action: auto;
  }
  .native-panel[open]::backdrop {
    animation: none;
  }
}
</style>
