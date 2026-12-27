<script setup lang="ts">
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { botHosts } from '@/services/workbench-bots'
import { agentHostLabels, isExecutableAgentHost, type AgentHost, type ExecutableAgentHost } from '@/services/workbench-platform'

const props = withDefaults(defineProps<{
  modelValue: AgentHost
  label: string
  id?: string
  disabled?: boolean
  size?: 'mini' | 'xs' | 'sm' | 'default'
  availability?: Partial<Record<ExecutableAgentHost, { available: boolean | null }>>
}>(), {
  size: 'default',
})
const emit = defineEmits<{ 'update:modelValue': [value: ExecutableAgentHost] }>()

function select(host: unknown) {
  if (isExecutableAgentHost(host) && host !== props.modelValue) emit('update:modelValue', host)
}
</script>

<template>
  <Select :model-value="modelValue" :disabled="disabled" @update:model-value="select">
    <SelectTrigger :id="id" :size="size" :aria-label="label" :title="agentHostLabels[modelValue]" class="w-full min-w-0">
      <SelectValue placeholder="选择宿主"><span class="min-w-0 truncate">{{ agentHostLabels[modelValue] }}</span></SelectValue>
    </SelectTrigger>
    <SelectContent align="start" class="w-max min-w-(--reka-select-trigger-width) max-w-(--reka-select-content-available-width)">
      <SelectItem v-for="host in botHosts().filter(item => !availability || item in availability)" :key="host" :value="host">
        <span class="whitespace-nowrap">{{ agentHostLabels[host] }}</span>
        <span v-if="availability?.[host]?.available === false" class="ms-1.5 whitespace-nowrap text-xs text-muted-foreground">未就绪</span>
      </SelectItem>
    </SelectContent>
  </Select>
</template>
