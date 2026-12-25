<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
defineProps<{ label: string; items: string[] }>()
const model = defineModel<string>()
</script>
<template>
  <Select v-model="model"
    ><SelectTrigger :aria-label="label"><slot /><SelectValue /></SelectTrigger>
    <SelectContent
      ><SelectItem v-for="item in items" :key="item" :value="item">{{ item }}</SelectItem></SelectContent
    >
  </Select>
</template>
