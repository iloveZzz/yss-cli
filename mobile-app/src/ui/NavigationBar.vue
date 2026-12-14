<script setup lang="ts">
import { ref, watch, onBeforeUnmount, onMounted } from 'vue'
import TabIcon from './TabIcon.vue'
const props = defineProps<{ items: string[]; tab: number; count: number; paired: boolean }>()
defineEmits<{ go: [tab: number] }>()
const switched = ref(false)
const countChanged = ref(false)
watch(
  () => props.count,
  () => (countChanged.value = true),
)
watch(
  () => props.tab,
  () => (switched.value = true),
)
const bar = ref<HTMLElement>()
let observer: ResizeObserver | undefined
function updateSpace() {
  const el = bar.value
  const phone = el?.closest<HTMLElement>('.phone')
  // WKWebView can update the safe area after mount without resizing the bar.
  if (el?.offsetHeight && phone)
    phone.style.setProperty('--nav-height', Math.ceil(el.getBoundingClientRect().height) + 'px')
}
function reveal(event: FocusEvent) {
  const node = event.target
  if (!(node instanceof HTMLElement) || !node.closest('.content') || !node.matches(':focus-visible')) return
  const scroller = node.closest<HTMLElement>('.content')!
  if (!bar.value?.offsetHeight || !scroller.closest('.phone')?.contains(bar.value!)) return
  const bounds = scroller.getBoundingClientRect()
  const rect = node.getBoundingClientRect()
  const overlap = rect.bottom - Math.min(bounds.bottom, bar.value!.getBoundingClientRect().top) + 8
  if (overlap > 0) scroller.scrollTop += overlap
}
onMounted(() => {
  observer = new ResizeObserver(updateSpace)
  observer.observe(bar.value!)
  window.addEventListener('resize', updateSpace)
  document.addEventListener('focusin', reveal)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', updateSpace)
  document.removeEventListener('focusin', reveal)
})
</script>
<template>
  <div class="nav-shield" aria-hidden="true" />
  <nav ref="bar" :class="{ switched }" :style="{ '--at': tab }" aria-label="主要页面">
    <button
      type="button"
      data-slot="button"
      v-for="(n, i) in items"
      :key="n"
      data-variant="ghost"
      :aria-current="tab === i ? 'page' : undefined"
      :disabled="!paired && i !== 3"
      @click="$emit('go', i)"
    >
      <TabIcon :index="i" :active="tab === i" />{{ n }}
      <span v-if="i === 0 && count" :key="count" :class="{ 'new-count': countChanged }">{{ count }}</span>
    </button>
  </nav>
</template>
