<script setup lang="ts">
import { ref, watch } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
const props = defineProps<{ options: string[]; value: string; label: string; disabled?: boolean }>()
const emit = defineEmits<{ change: [s: string] }>()
const open = ref(false)
watch(
  () => props.disabled,
  (v) => {
    if (v) open.value = false
  },
)
function move(e: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
  e.preventDefault()
  const options = [...(e.currentTarget as HTMLElement).querySelectorAll('button')]
  options[
    (options.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + options.length) %
      options.length
  ].focus()
}
function choose(value: string) {
  open.value = false
  emit('change', value)
}
</script>
<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child
      ><button class="field" :disabled="disabled" :aria-label="label">
        <span>{{ value }}</span
        ><ChevronDown /></button
    ></PopoverTrigger>
    <PopoverContent class="appearance-panel picker compact-options" align="end" :collision-padding="8">
      <div class="options" @keydown="move">
        <button
          v-for="s of options"
          :key="s"
          :aria-pressed="s === value"
          @click="choose(s)"
        >
          {{ s }} <Check v-if="s === value" class="checked" />
        </button>
      </div>
    </PopoverContent>
  </Popover>
</template>
