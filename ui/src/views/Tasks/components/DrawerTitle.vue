<script setup lang="ts">
import { ref, useId, useTemplateRef, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { ChevronDown } from '@lucide/vue'

const props = defineProps<{ title: string }>()
const expanded = defineModel<boolean>('expanded', { default: false })
const heading = useTemplateRef('heading')
const id = useId()
const clipped = ref(false)

function measure() {
  const el = heading.value
  if (el) clipped.value = el.scrollHeight > el.clientHeight
}
useResizeObserver(heading, measure)
watch(() => props.title, measure, { flush: 'post' })
</script>

<template>
  <div class="drawer-title">
    <h3 :id="id" ref="heading" :class="{ collapsed: !expanded }">{{ title }}</h3>
    <button v-if="expanded || clipped" type="button" class="accent" :aria-controls="id"
      :aria-expanded="expanded" @click="expanded = !expanded">
      {{ expanded ? '收起标题' : '展开全文' }}<ChevronDown aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.drawer-title { min-width: 0; }
.collapsed { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
button { display: flex; align-items: center; gap: 4px; min-height: 26px; font-size: 12px; }
button[aria-expanded=true] svg { transform: rotate(180deg); }
</style>
