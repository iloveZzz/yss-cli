<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, useId, watch } from 'vue'
import { CircleCheck, CircleAlert, PlugZap, RefreshCw, Send, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { AgentModelOption } from '@/services/workbench-agent'
import { getBotModels, testAssistantDraftRuntime, type BotRuntime } from '@/services/workbench-bots'
import { classifyPiNotReady } from '@/services/workbench-pi'
import { agentHostLabels, isControlledBotHost, isExecutableAgentHost, type ExecutableAgentHost } from '@/services/workbench-platform'
import { PiInstallWizardDialog } from '@/features/pi-runtime'
import BotAgentSelect from './BotAgentSelect.vue'
import { controlledModelLabel } from './bot-runtime-label'
import BotModelSelect from './BotModelSelect.vue'

const props = defineProps<{
  hostLabel: string
  modelLabel: string
  disabled?: boolean
  lockHost?: boolean
  allowTest?: boolean
  toolLimitShown?: boolean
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
const controlled = computed(() => isControlledBotHost(runtime.value.host))
const isOpenCode = computed(() => runtime.value.host === 'opencode')
const selected = computed(() => models.value.find(m =>
  m.provider === runtime.value.model?.provider && m.id === runtime.value.model?.id))
const destination = computed(() => {
  const model = selected.value
  if (!model) return ''
  if (model.displayName && !model.displayName.endsWith(' · ' + model.id)) return model.displayName
  return controlledModelLabel('opencode', model).source
})
const quotedDir = computed(() => "'" + configDir.value.replaceAll("'", "'\\''") + "'")
const staleModel = computed(() => controlled.value && !!runtime.value.model && !loading.value && !selected.value)
const failure = shallowRef('')
const catalogWarning = shallowRef('')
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
const needsExplicitModel = computed(() => !runtime.value.model && (controlled.value || (!props.allowPiDefault && runtime.value.host === 'pi')))
const levels = computed(() => {
  const options = selected.value?.levels ?? []
  return isOpenCode.value && options.length ? ['default', ...options] : options
})
const invalidLevel = computed(() => isOpenCode.value && !!runtime.value.thinkingLevel && !levels.value.includes(runtime.value.thinkingLevel))
const canTest = computed(() =>
  props.allowTest && !props.disabled && canRefresh.value
  && isExecutableAgentHost(runtime.value.host) && !needsExplicitModel.value && !staleModel.value && !invalidLevel.value && !loading.value,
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
  catalogWarning.value = ''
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
    else if (host === 'opencode') catalogWarning.value = result.message ?? ''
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
  <div class="bot-runtime-fields grid min-w-0" :class="inline ? 'gap-1.5' : 'gap-2'">
    <div class="runtime-selectors" :class="{ 'runtime-inline': inline }">
      <div class="grid min-w-0 gap-1">
        <Label :for="id + '-host'" :class="{ 'sr-only': inline }">{{ hostLabel }}</Label>
        <BotAgentSelect :id="id + '-host'" :label="hostLabel" :model-value="runtime.host"
          :availability="availability" :disabled="disabled || lockHost" @update:model-value="selectHost" />
      </div>
      <div class="grid min-w-0 gap-1">
        <Label :for="id + '-model'" :class="{ 'sr-only': inline }">{{ modelLabel }}</Label>
        <BotModelSelect :id="id + '-model'" :model-value="runtime.model" :host="runtime.host" :models="models"
          :allow-default-model="allowPiDefault && runtime.host === 'pi'"
          :empty-message="loading ? '正在读取模型…' : failure" :label="modelLabel" :disabled="disabled" @update:model-value="selectModel" />
      </div>
    </div>
    <div v-if="!inline" class="grid min-w-0 gap-1.5 text-[12px] text-muted-foreground empty:hidden">
      <div v-if="controlled && levels.length && !loading" class="flex flex-wrap items-center gap-1">
        <span class="mr-1 text-xs text-muted-foreground">推理档位</span>
        <Button v-for="level in levels" :key="level" type="button" size="xs"
          :variant="(runtime.thinkingLevel ?? 'default') === level ? 'secondary' : 'outline'"
          :aria-pressed="(runtime.thinkingLevel ?? 'default') === level"
          :disabled="disabled" @click="runtime = { ...runtime, thinkingLevel: isOpenCode && level === 'default' ? undefined : level }">
          {{ level === 'default' ? '模型默认' : level }}
        </Button>
      </div>
      <div v-if="controlled" class="grid min-w-0 gap-1.5">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span v-if="loading" role="status" class="inline-flex items-center gap-1"><Spinner />正在检测 {{ agentHostLabels[runtime.host] }}…</span>
          <span v-else-if="version" class="inline-flex items-center gap-1">
            <template v-if="!toolLimitShown"><ShieldCheck :size="14" aria-hidden="true" />仅限 YSS 受控工具</template>
            <template v-else>宿主版本</template>
            <span class="rounded bg-muted px-1 font-mono" :title="agentHostLabels[runtime.host] + ' 版本'">v{{ version }}</span>
          </span>
          <Button v-if="canRefresh" type="button" variant="ghost" size="xs" class="ms-auto" :disabled="loading || (isOpenCode && disabled)" @click="retry++">
            <RefreshCw aria-hidden="true" />重新检测
          </Button>
        </div>
        <p v-if="catalogWarning" role="status">{{ catalogWarning }}</p>
        <div v-if="isOpenCode && selected" class="flex items-start gap-1.5 rounded-md bg-muted/60 px-2 py-1.5 leading-relaxed">
          <Send :size="13" aria-hidden="true" class="mt-0.5 shrink-0" />
          <span class="min-w-0 wrap-anywhere" :title="selected.displayName">消息和所选资料发送至 <strong class="font-medium text-foreground">{{ destination }}</strong></span>
        </div>
      </div>
      <template v-if="isOpenCode">
        <p v-if="staleModel || invalidLevel" role="status" class="text-destructive">原服务、授权、模型或档位不可用。已保留选择，请核对配置。</p>
        <details v-if="canRefresh" class="space-y-1.5">
          <summary class="cursor-pointer text-foreground">安装与专用配置</summary>
          <p>在 Apple 芯片 Mac 工作台主机上按
            <a href="https://opencode.ai/docs/" class="underline" target="_blank" rel="noopener noreferrer">官方安装说明</a>
            安装 OpenCode 2.5.1，再重新检测。完全访问也不能运行命令或操作设备。</p>
          <p>免登录模型可直接选择。其他服务使用下方专用文件，不读取个人登录。请勿在对话中填写密钥。</p>
          <template v-if="configDir">
            <code class="block select-all break-all">{{ configDir }}/providers.json</code>
            <p>文件权限设为 600。官方服务填入专用 API 密钥和模型 ID。自配兼容服务另加 baseURL，支持 HTTPS 和本机回环 HTTP。</p>
            <code class="block select-all break-all">{"providers":[{"name":"team","apiKey":"替换为专用密钥","models":[{"id":"模型ID"}]}]}</code>
            <p>本机 Magpie 可设置 <code>"discoverMagpie": true</code>，点击「重新检测」时刷新其模型列表。服务地址使用本机回环地址，API 密钥填 Magpie 的固定客户端标识 <code>magpie</code>。</p>
            <p>确认模型支持图片后，可添加 "image": true，并按服务限制填写 imageLimits。保存后重新检测。密钥可用性以试连为准。</p>
          </template>
        </details>
      </template>
      <template v-if="isMiniMax">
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
      </template>
      <p v-if="loading && needsExplicitModel && runtime.host === 'pi'" class="text-xs" role="status">正在读取模型…</p>
      <p v-else-if="needsExplicitModel && !failure && !loading" class="text-xs text-amber-700 dark:text-amber-300" role="status">
        请为 {{ agentHostLabels[runtime.host] }} 手动选择一个模型。
      </p>
      <div v-if="failure" class="space-y-1 wrap-anywhere" role="status">
        <p class="flex items-start gap-1 text-destructive"><CircleAlert :size="14" aria-hidden="true" class="shrink-0" />{{ failure }}</p>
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
            v-if="!controlled && isExecutableAgentHost(runtime.host) && canRefresh"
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
          <Spinner v-if="testRequest" aria-hidden="true" /><PlugZap v-else aria-hidden="true" />{{ testRequest ? '停止测试' : '测试连接' }}
        </Button>
        <span v-if="controlled" class="min-w-32 flex-1 text-xs text-muted-foreground">仅发送固定测试内容，可能消耗额度。</span>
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

<style scoped>
.bot-runtime-fields {
  container: runtime-fields / inline-size;
  grid-template-columns: minmax(0, 1fr);
}
.runtime-selectors {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.runtime-inline {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 6px;
}
@container runtime-fields (min-width: 410px) {
  .runtime-selectors:not(.runtime-inline) {
    grid-template-columns: minmax(145px, 1fr) minmax(0, 2fr);
    gap: 12px;
  }
}
@media (width < 720px), (pointer: coarse) {
  .runtime-selectors:not(.runtime-inline) :deep([data-slot="select-trigger"]),
  .bot-runtime-fields summary { min-height: 44px; }
  .bot-runtime-fields summary { align-content: center; }
}
</style>
