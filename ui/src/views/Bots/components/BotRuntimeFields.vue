<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, useId, watch } from 'vue'
import { CircleCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { AgentModelOption } from '@/services/workbench-agent'
import { getBotModels, testAssistantDraftRuntime, type BotRuntime } from '@/services/workbench-bots'
import { classifyPiNotReady } from '@/services/workbench-pi'
import { agentHostLabels, isExecutableAgentHost, type ExecutableAgentHost } from '@/services/workbench-platform'
import PiInstallWizardDialog from '@/views/Settings/components/PiInstallWizardDialog.vue'
import BotAgentSelect from './BotAgentSelect.vue'
import BotModelSelect from './BotModelSelect.vue'

const props = defineProps<{ hostLabel: string; modelLabel: string; disabled?: boolean; lockHost?: boolean; allowTest?: boolean }>()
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
const testRequest = shallowRef<AbortController>()
const testResult = shallowRef<{ ok: boolean; message: string }>()
const needsExplicitModel = computed(() => runtime.value.host === 'pi' && !runtime.value.model)
const canTest = computed(() =>
  props.allowTest && !props.disabled && canRefresh.value
  && isExecutableAgentHost(runtime.value.host) && !needsExplicitModel.value,
)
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

function selectHost(host: ExecutableAgentHost) {
  runtime.value = { host, model: null }
}

function clearTest() {
  testRequest.value?.abort()
  testRequest.value = undefined
  testResult.value = undefined
}

watch([
  canTest, () => runtime.value.host, () => runtime.value.model?.provider, () => runtime.value.model?.id,
], clearTest, { flush: 'sync' })
onScopeDispose(clearTest)

async function testConnection() {
  if (!canTest.value || testRequest.value) return
  clearTest()
  const controller = new AbortController()
  const selected = runtime.value
  testRequest.value = controller
  try {
    const { model } = await testAssistantDraftRuntime(selected, controller.signal)
    if (!controller.signal.aborted) {
      testResult.value = { ok: true, message: `连接成功 · ${agentHostLabels[selected.host]} · ${model.provider}/${model.id}` }
    }
  } catch (cause) {
    if (!controller.signal.aborted) testResult.value = { ok: false, message: errorMessage(cause) }
  } finally {
    if (testRequest.value === controller) testRequest.value = undefined
  }
}
</script>

<template>
  <div class="grid gap-3">
    <div class="grid gap-1">
      <Label :for="id + '-host'">{{ hostLabel }}</Label>
      <BotAgentSelect :id="id + '-host'" :label="hostLabel" :model-value="runtime.host"
        :disabled="disabled || lockHost" @update:model-value="selectHost" />
    </div>
    <div class="grid gap-1">
      <Label :for="id + '-model'">{{ modelLabel }}</Label>
      <BotModelSelect :id="id + '-model'" v-model="runtime.model" :host="runtime.host" :models="models" :label="modelLabel" :disabled="disabled" />
      <p v-if="needsExplicitModel && !failure" class="text-xs text-amber-700 dark:text-amber-300" role="status">
        请为 Pi 手动选择一个模型（Pi 不默认选用模型）。
      </p>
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
    <div v-if="allowTest && !dshReadOnlyView" class="grid min-w-0 gap-1">
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" :disabled="!canTest" @click="testRequest ? clearTest() : testConnection()">
          <Spinner v-if="testRequest" aria-hidden="true" />{{ testRequest ? '停止测试' : '测试连接' }}
        </Button>
        <p v-if="testRequest" class="muted">正在测试所选模型…</p>
      </div>
      <p role="status" class="flex items-start gap-1.5 empty:sr-only"
        :class="testResult?.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-destructive'">
        <CircleCheck v-if="testResult?.ok" :size="14" class="mt-0.5 shrink-0" aria-hidden="true" />
        <span v-if="testResult" class="min-w-0 wrap-anywhere">{{ testResult.message }}</span>
      </p>
    </div>
    <PiInstallWizardDialog v-model:open="wizardOpen" @completed="retry++" />
  </div>
</template>
