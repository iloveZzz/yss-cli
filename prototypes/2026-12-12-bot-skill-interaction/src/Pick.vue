<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
defineProps<{label:string, options:Record<string,string>, disabled?:boolean, placeholder?:string}>()
const model = defineModel<string>({required:true})
</script>
<template>
  <Select v-model="model" :disabled="disabled">
    <SelectTrigger :aria-label="label"><SelectValue :placeholder="placeholder || '请选择'" /></SelectTrigger>
    <SelectContent position="popper" :side-offset="4">
      <SelectItem v-for="(v,k) in options" :key="k" :value="k">{{ v }}</SelectItem>
    </SelectContent>
  </Select>
</template>
