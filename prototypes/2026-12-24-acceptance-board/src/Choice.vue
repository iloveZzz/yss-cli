<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { preserveOutsideFocus } from './appearance/focus'
defineProps<{ options: Record<string, string>; label: string }>()
const model = defineModel<string>({ required: true })
</script>
<template>
  <Select v-model="model">
    <SelectTrigger :aria-label="label"><SelectValue placeholder="请选择" /></SelectTrigger>
    <SelectContent :side-offset="4" @close-auto-focus="preserveOutsideFocus">
      <SelectItem v-for="(v, k) in options" :key="k" :value="k">{{ v }}</SelectItem>
    </SelectContent>
  </Select>
</template>
