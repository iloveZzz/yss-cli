<script setup lang="ts">
import { computed } from 'vue'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'

defineOptions({ inheritAttrs:false })
const props = defineProps<{ options:readonly SingleSelectOption[]; modelValue:string; disabled?:boolean }>()
const emit = defineEmits<{ 'update:modelValue':[value:string] }>()
// Never 'fix' a missing saved selection by silently switching identities.
const fixed = computed(() => {
  const [item] = props.options
  return props.options.length===1 && item?.value && item.value===props.modelValue && !item.disabled ? item : undefined
})
</script>
<template>
  <span v-if="fixed" class="resolved">{{ fixed.label }}</span>
  <SingleSelect v-else v-bind="$attrs" :model-value="modelValue" :options="options" :disabled="disabled"
    @update:model-value="emit('update:modelValue',$event)" />
</template>
<style scoped>
.resolved { display:block; font-size:13px; font-weight:500; color:var(--acb-ink); overflow-wrap:anywhere; }
</style>
