<script setup lang="ts">
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/registry/new-york-v4/ui/select'
defineProps<{ id: string; value: string; label: string; options: ReadonlyArray<readonly [string, string]> }>()
defineEmits<{ change: [string] }>()
</script>
<template>
  <Select :model-value="value" @update:model-value="(v) => v && $emit('change', String(v))">
    <SelectTrigger :id="id" :aria-label="label" class="picker"><SelectValue /></SelectTrigger>
    <SelectContent :side-offset="4" :collision-padding="8">
      <SelectItem v-for="[key, title] of options" :key="key" :value="key">{{ title }}</SelectItem>
    </SelectContent>
  </Select>
</template>

<style scoped>
.picker[data-slot='select-trigger'] {
  min-width: 0;
  max-width: 100%;
  padding-inline: 8px;
  gap: 4px;
}
.picker :deep([data-slot='select-value']) {
  min-width: 0;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
