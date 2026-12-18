<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
defineOptions({ inheritAttrs: false })
defineProps<{ title: string; options: string[] }>()
const model = defineModel<string>({ required: true })
</script>
<template>
  <Select v-model="model">
    <SelectTrigger v-bind="$attrs" :aria-label="title"
      ><SelectValue>{{ model }}</SelectValue></SelectTrigger
    >
    <SelectContent position="popper" :side-offset="4">
      <SelectItem v-for="o in options" :key="o" :value="o">{{ o }}</SelectItem>
    </SelectContent>
  </Select>
</template>
