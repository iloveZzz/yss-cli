<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorMessage } from '@/services/workbench'
import type { AgentModelOption } from '@/services/workbench-agent'
import { botHosts, getBotModels, type BotRuntime } from '@/services/workbench-bots'
import { agentHostLabels, isExecutableAgentHost } from '@/services/workbench-platform'
import BotModelSelect from './BotModelSelect.vue'

defineProps<{ hostLabel: string; modelLabel: string; disabled?: boolean }>()
const runtime = defineModel<BotRuntime>({ required: true })
const models = shallowRef<AgentModelOption[]>([])
const failure = shallowRef('')
const retry = shallowRef(0)

watch([() => runtime.value.host, retry], ([host, attempt], _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  models.value = []
  failure.value = ''
  if (!isExecutableAgentHost(host)) {
    failure.value = 'Grok Build 已下线，请重新选择 CLI。'
    return
  }
  void getBotModels(host, controller.signal, attempt > 0).then(result => {
    if (controller.signal.aborted) return
    models.value = result.models
    if (!result.models.length) failure.value = result.message ?? ''
  }).catch(cause => {
    if (!controller.signal.aborted) failure.value = errorMessage(cause)
  })
}, { immediate: true })

function selectHost(host: unknown) {
  if (isExecutableAgentHost(host) && host !== runtime.value.host) {
    runtime.value = { host, model: null }
  }
}
</script>

<template>
  <div class="grid gap-3">
    <div>
      <p class="text-sm font-medium">{{ hostLabel }}</p>
      <Select :model-value="runtime.host" :disabled="disabled" @update:model-value="selectHost">
        <SelectTrigger :aria-label="hostLabel" class="w-full"><SelectValue placeholder="选择 CLI" /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="host in botHosts" :key="host" :value="host">{{ agentHostLabels[host] }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <div>
      <p class="text-sm font-medium">{{ modelLabel }}</p>
      <BotModelSelect v-model="runtime.model" :host="runtime.host" :models="models" :label="modelLabel" :disabled="disabled" />
      <p v-if="failure" class="muted" role="status">
        {{ failure }} <Button v-if="isExecutableAgentHost(runtime.host)" type="button" variant="ghost" size="sm" @click="retry++">重试读取</Button>
      </p>
    </div>
  </div>
</template>
