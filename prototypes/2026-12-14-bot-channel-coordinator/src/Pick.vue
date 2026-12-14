<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
defineProps<{ id?: string; label: string; options: string[]; modelValue: string; disabled?: boolean; errorId?: string; descriptionId?: string; placeholder?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
</script>

<template>
  <Select :model-value="modelValue" :disabled="disabled" @update:model-value="v => { if (typeof v === 'string') emit('update:modelValue', v) }">
    <SelectTrigger :id="id" :aria-label="label" :aria-invalid="errorId ? true : undefined" :aria-describedby="errorId || descriptionId" class="pick"><SelectValue :placeholder="placeholder" /></SelectTrigger>
    <SelectContent><SelectItem v-for="o in options" :key="o" :value="o">{{ o }}</SelectItem></SelectContent>
  </Select>
</template>
