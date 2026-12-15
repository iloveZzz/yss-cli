<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
type Option = string | { value:string; label:string; disabled?: boolean }
defineProps<{ label:string; options:Option[]; disabled?:boolean; placeholder?:string }>()
const model = defineModel<string>({ required:true })
</script>

<template>
  <Select v-model="model" :disabled="disabled">
    <SelectTrigger :aria-label="label" class="pick"><SelectValue :placeholder="placeholder" /></SelectTrigger>
    <SelectContent position="popper" :side-offset="4">
      <SelectItem v-for="o in options" :key="typeof o === 'string' ? o : o.value"
        :value="typeof o === 'string' ? o : o.value" :disabled="typeof o !== 'string' && !!o.disabled">
        {{ typeof o === 'string' ? o : o.label }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>
