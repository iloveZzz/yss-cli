<script setup lang="ts">
import { onMounted, onScopeDispose, shallowRef, useTemplateRef } from 'vue'

const root = useTemplateRef<HTMLElement>('root')
const visible = shallowRef(false)
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (!root.value || typeof IntersectionObserver === 'undefined') {
    visible.value = true
    return
  }
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      visible.value = true
      observer?.disconnect()
    }
  }, { root: root.value.closest('.bot-conversation'), rootMargin: '180px' })
  observer.observe(root.value)
})
onScopeDispose(() => observer?.disconnect())
</script>

<template>
  <div ref="root">
    <slot v-if="visible" />
    <div v-else class="h-40" aria-label="滚动到此处加载内容" />
  </div>
</template>
