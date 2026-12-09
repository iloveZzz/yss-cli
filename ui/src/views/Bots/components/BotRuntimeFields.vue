<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { AgentModelOption } from '@/services/workbench-agent'
import { botHosts, getBotModels, type BotRuntime } from '@/services/workbench-bots'
import { classifyPiNotReady } from '@/services/workbench-pi'
import { agentHostLabels, isExecutableAgentHost } from '@/services/workbench-platform'
import PiInstallWizardDialog from '@/views/Settings/components/PiInstallWizardDialog.vue'
import BotModelSelect from './BotModelSelect.vue'

defineProps<{ hostLabel: string; modelLabel: string; disabled?: boolean }>()
const runtime = defineModel<BotRuntime>({ required: true })
const id = useId()
const models = shallowRef<AgentModelOption[]>([])
const failure = shallowRef('')
const retry = shallowRef(0)
const wizardOpen = shallowRef(false)
const { sourceState } = useWorkbench()
const isStalled = computed(() =>
  (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled'
)
const canManagePi = computed(() => !dshWorkbenchView.value && !isStalled.value)
const canRefresh = computed(() => !dshReadOnlyView.value && !isStalled.value)
const failureKind = computed(() =>
  runtime.value.host === 'pi' && failure.value
    ? classifyPiNotReady({ available: false, message: failure.value })
    : 'other'
)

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
    <div class="grid gap-1">
      <Label :for="id + '-host'">{{ hostLabel }}</Label>
      <Select :model-value="runtime.host" :disabled="disabled" @update:model-value="selectHost">
        <SelectTrigger :id="id + '-host'" :aria-label="hostLabel" class="w-full"><SelectValue placeholder="选择 CLI" /></SelectTrigger>
        <SelectContent class="w-(--reka-select-trigger-width)">
          <SelectItem v-for="host in botHosts" :key="host" :value="host">{{ agentHostLabels[host] }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <div class="grid gap-1">
      <Label :for="id + '-model'">{{ modelLabel }}</Label>
      <BotModelSelect :id="id + '-model'" v-model="runtime.model" :host="runtime.host" :models="models" :label="modelLabel" :disabled="disabled" />
      <div v-if="failure" class="muted space-y-1 text-xs" role="status">
        <p>{{ failure }}</p>
        <p v-if="failureKind === 'missing_or_incompatible' && !canManagePi">
          请在本机桌面或本机浏览器工作台安装 / 升级 Pi（或待服务恢复后操作）。
        </p>
        <p v-else-if="failureKind === 'credentials'">
          请在本机终端运行 <code>pi</code> 并执行 <code>/login</code> 完成模型提供方登录后重新核对。
        </p>
        <div class="flex flex-wrap items-center gap-1.5">
          <Button
            v-if="failureKind === 'missing_or_incompatible' && canManagePi"
            type="button"
            variant="outline"
            size="sm"
            @click="wizardOpen = true"
          >
            安装 / 升级 Pi
          </Button>
          <Button
            v-if="isExecutableAgentHost(runtime.host) && canRefresh"
            type="button"
            variant="ghost"
            size="sm"
            @click="retry++"
          >
            {{ failureKind === 'credentials' ? '重新核对凭证' : '重试读取' }}
          </Button>
        </div>
      </div>
    </div>
    <PiInstallWizardDialog v-model:open="wizardOpen" @completed="retry++" />
  </div>
</template>
