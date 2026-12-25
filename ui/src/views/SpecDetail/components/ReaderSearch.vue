<script setup lang="ts">
import { computed, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Search, X } from '@lucide/vue'
import { Input } from '@/components/ui/input'

const props = defineProps<{ placeholder: string; active: boolean }>()
const query = defineModel<string>({ required: true })
const field = ref<HTMLDivElement>()
const input = computed(() => field.value?.querySelector('input'))
function clear() {
  query.value = ''
  input.value?.focus()
}
function escape(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || !query.value) return
  event.preventDefault()
  event.stopPropagation()
  clear()
}
useEventListener(document, 'keydown', event => {
  if (!props.active || event.key !== '/' || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || document.querySelector('[role="dialog"],[role="menu"],[data-reader-find-layer]')) return
  if ((event.target as Element)?.closest?.('input,textarea,select,[contenteditable]')) return
  event.preventDefault()
  input.value?.focus()
})
defineExpose({ focus: () => input.value?.focus() })
</script>
<template>
  <div ref="field" class="spec-search-box">
    <Search :size="15" aria-hidden="true" />
    <Input v-model="query" :placeholder="placeholder" :aria-label="placeholder" autocomplete="off" @keydown.esc="escape" />
    <button v-if="query" type="button" aria-label="清空查找" @click="clear"><X :size="14" /></button>
    <kbd v-else aria-hidden="true">/</kbd>
  </div>
</template>
<style scoped>
.spec-search-box { position:relative; min-width:0; color:var(--workbench-secondary) }
.spec-search-box input { width:100%; height:34px; font-size:13px; background:var(--workbench-surface); padding-inline:34px; border:1px solid var(--workbench-border); border-radius:7px }
.spec-search-box > svg { position:absolute; left:11px; top:50%; transform:translateY(-50%); pointer-events:none }
kbd,button { position:absolute; top:50%; right:10px; transform:translateY(-50%); display:grid; place-items:center }
button { right:0; width:33px; height:33px; border-radius:6px }
kbd { width:18px; font:11px/18px monospace; border:1px solid var(--workbench-border); border-radius:4px }
</style>
