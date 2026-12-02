<script lang="ts">
let lastGrokDirectory: { models: import('@/services/workbench-agent').AgentModelOption[]; verifiedAt: number } | undefined
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Check, Search } from '@lucide/vue'
import { ListboxContent, ListboxFilter, ListboxItem, ListboxItemIndicator, ListboxRoot } from 'reka-ui'
import { useWorkbenchFeedback, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getPiModels, piModelKey, type AgentModelOption } from '@/services/workbench-agent'
import { ApiError, errorMessage } from '@/services/workbench'
import { agentHostLabels, grokRuntimeLabel, isWorkspaceAgent, piThinkingLabels, type AgentHost, type GrokRuntimeStatus, type PiModel, type PiThinkingLevel } from '@/services/workbench-platform'

const props = withDefaults(defineProps<{
  selectedModel?: PiModel
  currentModel?: PiModel
  defaultLabel?: string
  disabled?: boolean
  showThinking?: boolean
  thinkingLevels?: PiThinkingLevel[]
  thinkingLevel?: PiThinkingLevel
  checkingThinking?: boolean
  cli?: AgentHost
  lockedCli?: AgentHost
  selectionIssue?: string
  nextRound?: boolean
  sessionIssue?: string
  canRecover?: boolean
  issue?: string
}>(), { defaultLabel: '使用 Pi 默认模型' })
const emit = defineEmits<{ select: [model?: PiModel]; thinking: [level: PiThinkingLevel]; target: [host: AgentHost, model?: PiModel]; newSession: [host: AgentHost]; recover: [] }>()

const open = shallowRef(false)
const loading = shallowRef(false)
const query = shallowRef('')
const provider = shallowRef('')
const browsedCli = shallowRef<AgentHost>(props.cli ?? 'pi')
const directories = shallowRef<Partial<Record<AgentHost, AgentModelOption[]>>>({ grok: lastGrokDirectory?.models })
const errors = shallowRef<Partial<Record<AgentHost, string>>>({})
const grokStatus = shallowRef<GrokRuntimeStatus>()
const feedback = computed(() => {
  if (browsedCli.value !== 'grok' || !grokStatus.value) return error.value
  return [grokRuntimeLabel(grokStatus.value), grokStatus.value.message].filter(Boolean).join(' · ')
})
const models = computed(() => directories.value[browsedCli.value] ?? [])
const error = computed(() => errors.value[browsedCli.value] ?? '')
const selectedCli = computed(() => props.cli ?? 'pi')
const browsingSelection = computed(() => browsedCli.value === selectedCli.value)
const otherSessionCli = computed(() => props.lockedCli != null && props.lockedCli !== browsedCli.value)
const selectionDisabled = computed(() => !!props.selectionIssue || otherSessionCli.value)
const cliLabel = computed(() => agentHostLabels[browsedCli.value])
const defaultTargetLabel = computed(() => props.cli
  ? props.lockedCli && browsingSelection.value ? '沿用会话模型' : '使用 ' + cliLabel.value + ' 默认模型'
  : props.defaultLabel)
const listId = useId()
const listViewport = useTemplateRef<HTMLDivElement>('listViewport')
const trigger = useTemplateRef<InstanceType<typeof PopoverTrigger>>('trigger')
const { capture, highlight } = useWorkbenchFeedback()
const selectionKey = computed(() => JSON.stringify([selectedCli.value, props.selectedModel && piModelKey(props.selectedModel)]))
let requested: { key: string; receipt?: WorkbenchFeedbackReceipt } | undefined
watch(selectionKey, (key) => {
  const change = requested
  requested = undefined
  if (change?.key === key) highlight(change.receipt, trigger.value?.$el)
}, { flush: 'post' })
function modelSource(model: AgentModelOption) {
  return model.custom ? '自定义' : model.provider
}
const providers = computed(() => [...new Set(models.value.map(modelSource))])
const showLevels = computed(() => props.showThinking && !props.nextRound && browsingSelection.value &&
  (props.checkingThinking || !!props.thinkingLevels?.length))
const selectedKey = computed(() => {
  const model = browsingSelection.value ? props.selectedModel ?? props.currentModel : undefined
  return model ? piModelKey(model) : ''
})
const filteredModels = computed(() => {
  const terms = query.value.toLowerCase().split(/[\s/]+/u).filter(Boolean)
  return models.value.filter((model) => {
    const source = modelSource(model)
    const text = [source, model.id, model.displayName].join(' ').toLowerCase()
    return (!provider.value || source === provider.value) && terms.every((term) => text.includes(term))
  })
})
let request: AbortController | undefined

function cancelRead() {
  request?.abort()
  request = undefined
  loading.value = false
}

async function readModels(refresh = false) {
  const host = browsedCli.value
  const fresh = host === 'grok' ? !!lastGrokDirectory && Date.now() - lastGrokDirectory.verifiedAt < 20_000 : host === 'pi' && !!directories.value.pi
  if (request) return
  if (!refresh && fresh && !errors.value[host]) {
    if (host === 'grok' && lastGrokDirectory) directories.value = { ...directories.value, grok: lastGrokDirectory.models }
    return
  }
  const current = new AbortController()
  request = current
  loading.value = true
  errors.value = { ...errors.value, [host]: '' }
  try {
    const result = await getPiModels(current.signal, host, refresh)
    if (current.signal.aborted) return
    directories.value = { ...directories.value, [host]: result.models }
    if (host === 'dsh' && !result.models.length) {
      const message = ('message' in result && typeof result.message === 'string' && result.message) || 'DeepSeek Harness 模型尚未就绪'
      errors.value = { ...errors.value, [host]: message }
    }
    if (host === 'grok') {
      lastGrokDirectory = { models: result.models, verifiedAt: Date.now() }
      grokStatus.value = undefined
    }
  } catch (cause) {
    if (current.signal.aborted) return
    const message = errorMessage(cause)
    errors.value = { ...errors.value, [host]: message }
    if (host === 'grok') grokStatus.value = {
      host, available: false, message,
      issue: cause instanceof ApiError && typeof cause.context.grokIssue === 'string' ? cause.context.grokIssue : undefined
    }
  } finally {
    if (request === current) {
      request = undefined
      loading.value = false
    }
  }
}

function browse(host: unknown) {
  if (!isWorkspaceAgent(host) || browsedCli.value === host) return
  cancelRead()
  browsedCli.value = host
  query.value = ''
  provider.value = ''
  void readModels()
}

function choose(model?: PiModel) {
  if (props.disabled || selectionDisabled.value || (model && (error.value || (loading.value && !models.value.length)))) return
  const selection = model && { provider: model.provider, id: model.id }
  const key = JSON.stringify([props.cli ? browsedCli.value : selectedCli.value, selection && piModelKey(selection)])
  requested = key === selectionKey.value ? undefined : { key, receipt: capture() }
  if (props.cli) emit('target', browsedCli.value, selection)
  else {
    emit('select', selection)
    open.value = false
  }
}

function openNewSession() {
  open.value = false
  if (!otherSessionCli.value && props.sessionIssue && props.canRecover) emit('recover')
  else emit('newSession', browsedCli.value)
}

function chooseThinking(level: PiThinkingLevel) {
  emit('thinking', level)
}

watch(open, (isOpen) => {
  if (isOpen) {
    browsedCli.value = selectedCli.value
    query.value = ''
    provider.value = ''
    void readModels()
  } else {
    cancelRead()
  }
}, { flush: 'sync' })
watch(() => props.disabled, (disabled) => { if (disabled) open.value = false })
watch([query, provider, browsedCli], () => {
  if (listViewport.value) listViewport.value.scrollTop = 0
}, { flush: 'post' })
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger ref="trigger" as-child>
      <slot name="trigger">
        <Button type="button" variant="outline" size="sm" :disabled="disabled">选择本次模型</Button>
      </slot>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" :side-offset="8" :collision-padding="12" class="pi-model-picker"
      :aria-label="cli ? '选择 CLI 和模型' : '选择本次模型'" :data-thinking="showThinking ? '' : undefined">
      <h2 v-if="cli" class="px-3 pt-3 text-sm font-semibold">选择 CLI 和模型</h2>
      <Tabs :model-value="browsedCli" activation-mode="manual" class="model-picker-tabs" @update:model-value="browse">
        <TabsList v-if="cli" aria-label="浏览 Agent CLI" class="model-cli-tabs mx-3 mt-2 grid w-auto grid-cols-3">
          <TabsTrigger value="grok" class="model-cli-tab">Grok Build</TabsTrigger>
          <TabsTrigger value="pi" class="model-cli-tab">Pi</TabsTrigger>
          <TabsTrigger value="dsh" class="model-cli-tab">DeepSeek Harness</TabsTrigger>
        </TabsList>
        <TabsContent :value="browsedCli" class="model-picker-panel">
          <div v-if="cli && (selectionDisabled || nextRound)" class="model-picker-notice">
            <template v-if="otherSessionCli && lockedCli">
              <span>当前会话使用 {{ agentHostLabels[lockedCli] }}。</span>
              <Button type="button" variant="outline" size="xs" @click="openNewSession">用 {{ cliLabel }} 新建会话</Button>
            </template>
            <template v-else-if="sessionIssue">
              <span>{{ sessionIssue }}</span>
              <Button type="button" variant="ghost" size="xs" @click="openNewSession">{{ canRecover ? '恢复草稿并新建会话' : '新会话' }}</Button>
            </template>
            <span v-else-if="selectionIssue">{{ selectionIssue }}</span>
            <span v-else>所选模型用于下一轮手动发送。</span>
          </div>
          <p v-if="browsingSelection && issue" class="model-picker-error px-3 pt-2 text-xs text-destructive" role="status">{{ issue }}</p>
          <div class="model-picker-body" :data-levels="showLevels ? '' : undefined">
            <ListboxRoot :model-value="selectedKey" highlight-on-hover class="model-picker-content"
              :data-providers="providers.length > 1 ? '' : undefined">
              <div class="model-search">
                <Search :size="16" aria-hidden="true" />
                <ListboxFilter v-model="query" role="combobox" :aria-controls="listId" :aria-expanded="open"
                  aria-autocomplete="list" aria-label="搜索模型" placeholder="搜索模型或供应商…" autocomplete="off" />
              </div>
              <div v-if="providers.length > 1" class="model-providers" role="group" aria-label="模型供应商">
                <Button type="button" variant="ghost" size="xs" :aria-pressed="!provider" @click="provider = ''">全部</Button>
                <Button v-for="name in providers" :key="name" type="button" variant="ghost" size="xs"
                  :aria-pressed="provider === name" @click="provider = name">{{ name }}</Button>
              </div>
              <div ref="listViewport" class="model-list">
                <LoadingSkeleton v-if="loading && !models.length" :rows="3" :label="'正在读取本机 ' + cliLabel + ' 模型'" />
                <div v-if="error" class="model-list-feedback">
                  <p role="alert">{{ models.length ? '目录待核对，以下为上次成功列表。' : '' }} {{ feedback }}</p>
                </div>
                <p v-else-if="!loading && !filteredModels.length" role="status" class="model-list-feedback">
                  {{ models.length ? '没有匹配的模型。' : `本机 ${cliLabel} 没有可选模型，请检查模型和凭据配置。` }}
                </p>
                <ListboxContent :key="browsedCli" :id="listId" :aria-label="'本机 ' + cliLabel + ' 模型'"
                  :class="{ 'model-directory-ready': models.length }">
                  <ListboxItem v-for="model in filteredModels" :key="piModelKey(model)" :value="piModelKey(model)" :disabled="selectionDisabled || !!error"
                    :aria-disabled="selectionDisabled || !!error ? true : undefined" class="model-option" @select="choose(model)">
                    <span class="model-id">
                      {{ model.custom ? model.displayName || model.id : model.id }} <small>{{ modelSource(model) }}</small>
                      <small v-if="model.custom && model.displayName" class="block">{{ model.id }}</small>
                    </span>
                    <span class="model-option-mark" aria-hidden="true">
                      <ListboxItemIndicator class="model-check"><Check :size="15" /></ListboxItemIndicator>
                    </span>
                  </ListboxItem>
                </ListboxContent>
              </div>
            </ListboxRoot>
            <div v-if="showLevels" class="model-thinking">
              <div class="model-thinking-label">推理级别</div>
              <LoadingSkeleton v-if="checkingThinking" :rows="1" label="正在读取模型推理级别" />
              <p v-else-if="thinkingLevels?.length === 1 && thinkingLevels[0] === 'off'" class="model-thinking-note">此模型不提供可调推理级别</p>
              <div v-else role="group" aria-label="推理级别" class="model-thinking-options">
                <Button v-for="level in thinkingLevels" :key="level" type="button" variant="ghost" size="xs"
                  :aria-pressed="level === thinkingLevel" :disabled="selectionDisabled" @click="chooseThinking(level)">{{ piThinkingLabels[level] ?? level }}</Button>
              </div>
            </div>
          </div>
          <div class="model-picker-actions">
            <Button type="button" variant="ghost" size="sm" :disabled="selectionDisabled || (browsingSelection && !selectedModel)" @click="choose()">{{ defaultTargetLabel }}</Button>
            <Button type="button" variant="ghost" size="sm" :disabled="loading" @click="readModels(true)">刷新目录</Button>
            <Button v-if="cli" type="button" variant="outline" size="sm" @click="open = false">完成</Button>
          </div>
        </TabsContent>
      </Tabs>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
:global(.pi-model-picker[data-slot='popover-content']) {
  display: flex; flex-direction: column; width: 28rem; padding: 0; overflow: hidden; border-radius: 12px;
  overflow: clip;
  max-width: min(calc(100vw - 24px), var(--reka-popover-content-available-width, 100vw));
  max-height: min(29rem, var(--reka-popover-content-available-height, calc(100dvh - 24px)));
  color: var(--brand-color-text);
}
.model-picker-tabs, .model-picker-panel { display: flex; flex-direction: column; min-height: 0; }
.model-picker-tabs, .model-picker-body, .model-picker-content { flex: 1 1 auto; }
.model-cli-tabs, .model-search, .model-picker-notice, .model-picker-error { flex: none; }
.model-cli-tab {
  transition: color 130ms ease-out, background-color 160ms ease-out, box-shadow 160ms ease-out;
}
.model-cli-tabs .model-cli-tab[data-state='active'] {
  color: var(--yss-color-primary-control-active);
  border-color: var(--yss-colors-border);
  box-shadow: 0 1px 2px rgb(0 0 0 / 12%);
}
.model-picker-notice {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px;
  margin: 6px 12px 0; padding: 5px 8px; border-radius: 7px;
  background: var(--brand-color-bg-layout); color: var(--brand-color-text-secondary); font-size: 12px;
}
.model-picker-content { display: flex; flex-direction: column; min-height: 0; }
.model-picker-body { min-height: 0; display: flex; flex-direction: column; }
.model-search {
  display: flex; align-items: center; gap: 9px; margin-inline: 12px; padding-inline: 4px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.model-search:focus-within { border-bottom-color: var(--yss-color-primary-control); }
.model-search svg { flex: none; color: var(--brand-color-text-secondary); }
.model-search input { width: 100%; min-width: 0; height: 42px; border: 0; outline: 0; background: transparent; font-size: 14px; }
.model-search:has(input:focus-visible) { box-shadow: inset 0 -1px var(--yss-color-primary-control); }
.model-providers { display: flex; flex: none; gap: 4px; padding: 6px 12px; overflow-x: auto; scrollbar-width: thin; }
.model-providers [aria-pressed='true'] {
  background: var(--yss-colors-primary-bg); color: var(--yss-color-primary-control-active); font-weight: 600;
}
.model-list {
  min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 5px 6px;
  scroll-padding-block: 5px; scrollbar-gutter: stable;
}
.model-option {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-height: 34px; padding: 6px 9px; border-radius: 6px; font-size: 13px; font-weight: 500;
  cursor: pointer; user-select: none;
  transition: background-color 130ms ease-out, color 130ms ease-out;
}
.model-option[data-disabled] { color: var(--brand-color-text-secondary); cursor: default; }
.model-option[data-highlighted]:not([data-disabled]) {
  background: color-mix(in srgb, var(--yss-color-primary-control) 7%, var(--brand-color-bg-elevated));
}
.model-option[data-state='checked'] {
  background: var(--yss-colors-primary-bg); color: var(--yss-color-primary-control-active);
}
.model-option[data-highlighted][data-state='checked']:not([data-disabled]) {
  background: color-mix(in srgb, var(--yss-color-primary-control) 17%, var(--brand-color-bg-elevated));
}
.model-option:focus-visible { outline: 2px solid var(--yss-color-primary-control); outline-offset: -2px; }
.model-option-mark { display: grid; flex: 0 0 22px; place-items: center; min-height: 22px; }
.model-check { display: grid; place-items: center; }
.model-id { min-width: 0; overflow-wrap: anywhere; }
.model-id small { margin-inline-start: 5px; font-size: 11px; color: var(--brand-color-text-secondary); }
.model-list-feedback { display: grid; gap: 8px; padding: 8px 10px; justify-items: start; color: var(--brand-color-text-secondary); font-size: 13px; }
.model-picker-actions {
  display: flex; flex: none; flex-wrap: wrap; justify-content: flex-end; gap: 3px;
  padding: 4px 7px; border-top: 1px solid var(--yss-colors-border);
}
.model-thinking { flex: none; padding: 8px 12px; border-top: 1px solid var(--yss-colors-border); }
.model-thinking-label, .model-thinking-note { font-size: 12px; color: var(--brand-color-text-secondary); }
.model-thinking-options { display: flex; flex-wrap: wrap; gap: 2px; margin-top: 4px; }
.model-thinking-options [aria-pressed='true'] { background: var(--yss-colors-primary-bg); }
@media (width >= 700px) {
  :global(.pi-model-picker[data-slot='popover-content'][data-thinking]) { width: 42rem; }
  .model-picker-body[data-levels] { display: grid; grid-template-columns: minmax(0, 1fr) minmax(126px, 24%); }
  .model-picker-content[data-providers] {
    display: grid; grid-template-columns: minmax(96px, 28%) minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .model-picker-content[data-providers] .model-search, .model-picker-content[data-providers] .model-list { grid-column: 2; }
  .model-picker-content[data-providers] .model-list { grid-row: 2; }
  .model-providers {
    grid-area: 1 / 1 / 3; flex-direction: column; padding: 7px; overflow: auto;
    border-inline-end: 1px solid var(--yss-colors-border); overscroll-behavior: contain;
  }
  .model-providers button { justify-content: flex-start; min-height: 28px; height: auto; white-space: normal; overflow-wrap: anywhere; }
  .model-thinking { border-inline-start: 1px solid var(--yss-colors-border); border-block-start: 0; padding-block: 11px; overflow: auto; }
  .model-thinking-options { flex-direction: column; align-items: stretch; }
  .model-thinking-options button { justify-content: flex-start; min-height: 30px; }
}
@media (width < 600px) { .model-search input { font-size: 16px; } .model-option { min-height: 42px; } }
@media (prefers-reduced-motion: no-preference) {
  .model-directory-ready { animation: model-directory-in 160ms cubic-bezier(.2, .8, .2, 1); }
  .model-check { animation: model-check-in 180ms cubic-bezier(.16, 1, .3, 1); }
}
@keyframes model-directory-in {
  from { opacity: .68; transform: translateY(3px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes model-check-in {
  from { opacity: .5; transform: scale(.72); }
  to { opacity: 1; transform: scale(1); }
}
@media (forced-colors: active) {
  .model-search input:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .model-option[data-state='checked'] { outline: 1px solid Highlight; outline-offset: -1px; }
  .model-option:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
