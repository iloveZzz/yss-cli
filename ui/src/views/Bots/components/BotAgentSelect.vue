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
  availability?: Partial<Record<ExecutableAgentHost, { available: boolean }>>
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
    <SelectTrigger :id="id" :size="size" :aria-label="label" class="bot-agent-select w-full min-w-0">
      <SelectValue placeholder="选择 CLI" />
    </SelectTrigger>
    <SelectContent align="start" class="w-(--reka-select-trigger-width)">
      <SelectItem v-for="host in botHosts.filter(item => !availability || item in availability)" :key="host" :value="host">
        {{ agentHostLabels[host] }}{{ availability?.[host]?.available === false ? '（未就绪）' : '' }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>
