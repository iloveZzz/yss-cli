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
import { PiInstallWizardDialog } from '@/features/pi-runtime'
import BotAgentSelect from './BotAgentSelect.vue'
import BotModelSelect from './BotModelSelect.vue'

const props = defineProps<{
  hostLabel: string
  modelLabel: string
  disabled?: boolean
  lockHost?: boolean
  allowTest?: boolean
  allowPiDefault?: boolean
  inline?: boolean
  availability?: Partial<Record<ExecutableAgentHost, { available: boolean | null }>>
}>()
const runtime = defineModel<BotRuntime>({ required: true })
const id = useId()
const models = shallowRef<AgentModelOption[]>([])
const configDir = shallowRef('')
const version = shallowRef('')
const loading = shallowRef(false)
const isMiniMax = computed(() => runtime.value.host === 'mcode')
const quotedDir = computed(() => "'" + configDir.value.replaceAll("'", "'\\''") + "'")
const staleModel = computed(() => isMiniMax.value && !!runtime.value.model && !loading.value &&
  !models.value.some(m => m.provider === runtime.value.model?.provider && m.id === runtime.value.model?.id))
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
const needsExplicitModel = computed(() => !runtime.value.model && (runtime.value.host === 'mcode' || (!props.allowPiDefault && runtime.value.host === 'pi')))
const levels = computed(() => models.value.find(m =>
  m.provider === runtime.value.model?.provider && m.id === runtime.value.model?.id)?.levels ?? [])
const canTest = computed(() =>
  props.allowTest && !props.disabled && canRefresh.value
  && isExecutableAgentHost(runtime.value.host) && !needsExplicitModel.value && !staleModel.value && !loading.value,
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
  configDir.value = ''
  version.value = ''
  loading.value = false
  failure.value = ''
  if (!isExecutableAgentHost(host)) {
    failure.value = 'Grok Build 已下线，请重新选择 CLI。'
    return
  }
  loading.value = true
  void getBotModels(host, controller.signal, attempt > 0).then(result => {
    if (controller.signal.aborted) return
    models.value = result.models
    configDir.value = result.configDir ?? ''
    version.value = result.version ?? ''
    if (!result.models.length) failure.value = result.message ?? ''
  }).catch(cause => {
    if (!controller.signal.aborted) failure.value = errorMessage(cause)
  }).finally(() => { if (!controller.signal.aborted) loading.value = false })
}, { immediate: true })

function selectHost(host: ExecutableAgentHost) {
  runtime.value = { host, model: null }
}

function selectModel(nextModel: BotRuntime['model']) {
  runtime.value = { host: runtime.value.host, model: nextModel }
}

function clearTest() {
  testRequest.value?.abort()
  testRequest.value = undefined
  testResult.value = undefined
}

watch([
  retry, canTest, () => runtime.value.thinkingLevel, () => runtime.value.host, () => runtime.value.model?.provider, () => runtime.value.model?.id,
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
  <div class="grid min-w-0" :class="inline ? 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-1.5' : 'gap-3'">
    <div class="grid gap-1">
      <Label :for="id + '-host'" :class="{ 'sr-only': inline }">{{ hostLabel }}</Label>
      <BotAgentSelect :id="id + '-host'" :label="hostLabel" :model-value="runtime.host"
        :availability="availability" :disabled="disabled || lockHost" @update:model-value="selectHost" />
    </div>
    <div class="grid gap-1">
      <Label :for="id + '-model'" :class="{ 'sr-only': inline }">{{ modelLabel }}</Label>
      <BotModelSelect :id="id + '-model'" :model-value="runtime.model" :host="runtime.host" :models="models"
        :allow-default-model="allowPiDefault && runtime.host === 'pi'"
        :empty-message="loading ? '正在读取模型…' : failure" :label="modelLabel" :disabled="disabled" @update:model-value="selectModel" />
      <div v-if="!inline && isMiniMax && levels.length && !loading" class="flex flex-wrap items-center gap-1">
        <span class="mr-1 text-xs text-muted-foreground">推理档位</span>
        <Button v-for="level in levels" :key="level" type="button" size="xs"
          :variant="(runtime.thinkingLevel ?? 'default') === level ? 'secondary' : 'outline'"
          :aria-pressed="(runtime.thinkingLevel ?? 'default') === level"
          :disabled="disabled" @click="runtime = { ...runtime, thinkingLevel: level }">
          {{ level === 'default' ? '默认' : level }}
        </Button>
      </div>
      <div v-if="!inline && isMiniMax" class="grid gap-1 text-xs text-muted-foreground">
        <div class="flex flex-wrap items-center gap-2">
          <span v-if="loading" role="status">正在检测 MiniMax Code…</span>
          <span v-else-if="version">MiniMax Code {{ version }} · YSS 受控工具</span>
          <Button v-if="canRefresh" size="xs" type="button" variant="outline" :disabled="loading" @click="retry++">重新检测</Button>
        </div>
        <details v-if="canRefresh" class="space-y-1.5">
          <summary class="cursor-pointer text-foreground">查看安装和专用配置指引</summary>
          <p>使用 Magpie 时，在 Magpie 中为 MiniMax Code 启用模型，再点击「重新检测」。无需登录 MiniMax 官方账号。</p>
          <a class="underline" href="https://github.com/MiniMax-AI/minimax-code#quick-start" target="_blank" rel="noopener noreferrer">查看官方安装说明</a>
          <template v-if="configDir">
            <p>如需使用官方模型或单独配置服务，请在工作台主机的终端中操作。请勿把密钥粘贴到对话中。</p>
            <p>登录官方账号</p>
            <code class="block break-all select-all">MINIMAX_DATA_DIR={{ quotedDir }}/oauth mcode login</code>
            <p>使用官方密钥或自配服务时，先在终端安全设置 MCODE_PROVIDER_API_KEY，再按需执行。</p>
            <code class="block break-all select-all">MINIMAX_DATA_DIR={{ quotedDir }} mcode provider set-minimax-key</code>
            <code class="block break-all select-all">MINIMAX_DATA_DIR={{ quotedDir }} mcode provider add --help</code>
            <p>完成后返回此处重新检测。完全访问也不允许操作终端、桌面或浏览器。</p>
          </template>
        </details>
        <p v-if="!loading && models.some(m => m.custom)">第三方模型可直接选择，无需登录 MiniMax 官方账号。</p>
        <p v-if="staleModel" class="text-destructive" role="status">原接收服务、账号或模型不可用，已保留原选择。请核对配置。</p>
      </div>
      <p v-if="!inline && needsExplicitModel && !failure && !loading" class="text-xs text-amber-700 dark:text-amber-300" role="status">
        请为 {{ agentHostLabels[runtime.host] }} 手动选择一个模型。
      </p>
      <div v-if="!inline && failure" class="muted space-y-1 text-xs" role="status">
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
            v-if="!isMiniMax && isExecutableAgentHost(runtime.host) && canRefresh"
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
        <span v-if="isMiniMax" class="text-xs text-muted-foreground">仅发送固定测试内容，可能消耗所选服务的额度。</span>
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
