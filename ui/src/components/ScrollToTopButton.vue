<script setup lang="ts">
import { preferredMotion as reducedMotion } from '@/features/appearance'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { ArrowUp } from '@lucide/vue'
import { Button } from '@/components/ui/button'

const props = withDefaults(defineProps<{
  /** Optional scroll container; defaults to window when omitted. */
  target?: HTMLElement | null
  /** Pixel offset before showing the back-to-top button. */
  threshold?: number
  /**Accessible label for the button.*/
  label?: string
  /** Position inside a local container (`absolute`) vs viewport (`fixed`). */
  local?: boolean
}>(), {
  threshold: 420,
  label: '回到顶部',
  local: false,
})

const visible = shallowRef(false)
let rafId = 0

function readScrollTop(): number {
  return props.target ? props.target.scrollTop : window.scrollY
}

function updateVisibility() {
  rafId = 0
  visible.value = readScrollTop() > props.threshold
}

function onScroll() {
  if (!rafId) rafId = window.requestAnimationFrame(updateVisibility)
}

const scrollSource = computed<Window | HTMLElement>(() => props.target ?? window)

watch(
  scrollSource,
  (source, previous) => {
    previous?.removeEventListener('scroll', onScroll)
    source.addEventListener('scroll', onScroll, { passive: true })
    updateVisibility()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  scrollSource.value.removeEventListener('scroll', onScroll)
  if (rafId) window.cancelAnimationFrame(rafId)
})

function scrollToTop() {
  const behavior: ScrollBehavior = reducedMotion.value === 'reduce' ? 'instant' : 'smooth'
  if (props.target) {
    props.target.scrollTo({ top: 0, behavior })
    props.target.focus({ preventScroll: true })
  } else {
    window.scrollTo({ top: 0, behavior })
  }
}
</script>

<template>
  <Transition name="workbench-feedback">
    <Button
      v-if="visible"
      type="button"
      variant="outline"
      size="sm"
      class="scroll-to-top"
      :class="{ 'scroll-to-top-local': local }"
      :aria-label="label"
      @click="scrollToTop"
    >
      <ArrowUp :size="14" aria-hidden="true" />
      <span>{{ label }}</span>
    </Button>
  </Transition>
</template>

<style scoped>
.scroll-to-top {
  position: fixed;
  --edge-gap: 20px;
  inset-block-end: var(--edge-gap);
  inset-inline-end: 20px;
  z-index: 35;
  gap: 5px;
  height: 32px;
  min-height: 32px;
  padding-inline: 11px;
  border-radius: 999px;
  border-color: var(--workbench-glass-edge);
  background-color: var(--workbench-glass-popup);
  background-image: var(--workbench-glass-wash);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
  box-shadow: var(--workbench-glass-popup-shadow);
  color: var(--brand-color-text);
  font-size: 12px;
}

.scroll-to-top-local {
  position: sticky;
  float: inline-end;
  inset-block-end: 16px;
  inset-inline-end: 16px;
  margin-top: -36px;
}

@media (width < 720px) {
  .scroll-to-top {
    --edge-gap: 14px;
    inset-inline-end: 14px;
    min-height: 40px;
    height: 40px;
  }
}

/* Sticky actions can wrap on small screens or at a high interface zoom. */
.scroll-to-top:not(.scroll-to-top-local) {
  inset-block-end: calc(var(--scroll-dock-fallback, 0px) + var(--edge-gap));
  inset-block-end: calc(anchor-size(--workbench-scroll-dock height, 0px) + var(--edge-gap));
}

@media (forced-colors: active) {
  .scroll-to-top {
    background-image: none;
    box-shadow: none;
    border-color: ButtonText;
  }
}
</style>
