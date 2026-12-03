<script setup lang="ts">
import { computed } from 'vue'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { AgentModelOption } from '@/services/workbench-agent'
import { agentHostLabels, type AgentHost, type PiModel } from '@/services/workbench-platform'

const props = defineProps<{ models: AgentModelOption[]; host: AgentHost; label: string; disabled?: boolean }>()
const model = defineModel<PiModel | null>({ required: true })
const key = (value: PiModel) => JSON.stringify([value.provider, value.id])
const choices = computed(() => model.value && !props.models.some(item => key(item) === key(model.value!))
  ? [...props.models, model.value] : props.models)
function select(value: unknown) {
  const item = choices.value.find(option => key(option) === value)
  model.value = item ? { provider: item.provider, id: item.id } : null
}
</script>

<template>
  <Select :model-value="model ? key(model) : 'default'" :disabled="disabled" @update:model-value="select">
    <SelectTrigger :aria-label="label" class="w-full min-w-0"><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value="default">{{ agentHostLabels[host] }} 当前默认模型</SelectItem>
      <SelectItem v-for="option in choices" :key="key(option)" :value="key(option)">{{ option.provider }} / {{ option.id }}</SelectItem>
    </SelectContent>
  </Select>
</template>
