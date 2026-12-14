<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, Loader2, RefreshCw, Search, SlidersHorizontal, Sparkles, X } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { errorMessage } from '@/services/workbench'
import type { AgentModelOption } from '@/services/workbench-agent'
import { getBotModels, type BotRuntime } from '@/services/workbench-bots'
import { agentHostLabels, isControlledBotHost, isExecutableAgentHost, type PiModel } from '@/services/workbench-platform'
import { controlledModelLabel } from './bot-runtime-label'

const props = defineProps<{
  runtime: BotRuntime
  busy?: boolean
  readOnly?: boolean
  archived?: boolean
  saveError?: string
}>()

const emit = defineEmits<{
  selectModel: [model: PiModel | null]
  openSettings: []
}>()

const open = shallowRef(false)
const query = shallowRef('')
const models = shallowRef<AgentModelOption[]>([])
const loading = shallowRef(false)
const fetchError = shallowRef('')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
let fetchController: AbortController | undefined
let loadedHost: string | undefined

const hostLabel = computed(() => agentHostLabels[props.runtime.host] ?? props.runtime.host)
const allowDefault = computed(() => props.runtime.host === 'dsh')
const modelKey = (value: PiModel) => `${value.provider}\u0000${value.id}`
const selectedKey = computed(() => (props.runtime.model ? modelKey(props.runtime.model) : (allowDefault.value ? 'default' : '')))
const canEdit = computed(() => !props.readOnly && !props.archived && isExecutableAgentHost(props.runtime.host))

const compactLabel = computed(() => {
  const model = props.runtime.model
  if (!model) return `${hostLabel.value} ${allowDefault.value ? '默认' : '未选择模型'}`
  if (isControlledBotHost(props.runtime.host)) return controlledModelLabel(props.runtime.host, model).name
  const { id } = model
  const slash = id.lastIndexOf('/')
  return slash >= 0 && slash < id.length - 1 ? id.slice(slash + 1) : id
})

const fullTitle = computed(() => {
  const current = props.runtime.model
    ? `${props.runtime.model.provider} / ${props.runtime.model.id}`
    : `${hostLabel.value} ${allowDefault.value ? '默认模型' : '未选择模型'}`
  return `当前模型：${hostLabel.value} · ${current}`
})

const mergedChoices = computed<AgentModelOption[]>(() => {
  const current = props.runtime.model
  if (current && !models.value.some(item => modelKey(item) === modelKey(current))) {
    return [...models.value, current]
  }
  return models.value
})

const searchable = computed(() => mergedChoices.value.length >= 6)

const groupedModels = computed(() => {
  const tokens = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const groups = new Map<string, AgentModelOption[]>()
  for (const option of mergedChoices.value) {
    if (tokens.length) {
      const hay = `${option.provider} ${option.id} ${option.displayName ?? ''}`.toLocaleLowerCase()
      if (!tokens.every(token => hay.includes(token))) continue
    }
    const list = groups.get(option.provider)
    if (list) list.push(option)
    else groups.set(option.provider, [option])
  }
  return Array.from(groups, ([provider, items]) => {
    const rows = items.map(item => {
      const compact = isControlledBotHost(props.runtime.host) ? controlledModelLabel(props.runtime.host, item) : undefined
      return { item, compact }
    })
    return { provider, label: rows[0]?.compact?.source ?? provider, rows }
  })
})

async function loadModels(forceRefresh = false) {
  const host = props.runtime.host
  if (!isExecutableAgentHost(host)) {
    models.value = []
    fetchError.value = '当前 CLI 已停用，请在基础设置中重新选择。'
    return
  }
  if (!forceRefresh && loadedHost === host && models.value.length > 0) return
  fetchController?.abort()
  const controller = new AbortController()
  fetchController = controller
  loading.value = true
  fetchError.value = ''
  try {
    const result = await getBotModels(host, controller.signal, forceRefresh)
    if (controller.signal.aborted) return
    models.value = result.models
    loadedHost = host
    if (!result.models.length && result.message) fetchError.value = result.message
  } catch (err) {
    if (!controller.signal.aborted) fetchError.value = errorMessage(err)
  } finally {
    if (fetchController === controller) loading.value = false
  }
}

watch(() => props.runtime.host, () => {
  loadedHost = undefined
  models.value = []
  fetchError.value = ''
  if (open.value) void loadModels(false)
})

watch(open, (visible) => {
  if (!visible) {
    query.value = ''
    return
  }
  void loadModels(false)
  void nextTick(() => {
    if (searchable.value) searchInput.value?.focus({ preventScroll: true })
  })
})

onBeforeUnmount(() => {
  fetchController?.abort()
})

function choose(next: PiModel | null) {
  if (!canEdit.value || props.busy) return
  const nextKey = next ? modelKey(next) : 'default'
  if (nextKey === selectedKey.value) {
    open.value = false
    return
  }
  emit('selectModel', next)
  open.value = false
}

function goFullSettings() {
  open.value = false
  emit('openSettings')
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="bot-quick-model-pill topbar-no-drag"
        :data-open="open || undefined"
        :title="fullTitle"
        :aria-label="fullTitle"
      >
        <Loader2 v-if="busy" :size="12" class="bot-quick-model-icon animate-spin" aria-hidden="true" />
        <Sparkles v-else :size="12" class="bot-quick-model-icon" aria-hidden="true" />
        <span class="bot-quick-model-name">{{ compactLabel }}</span>
        <ChevronDown :size="11" class="bot-quick-model-chevron" aria-hidden="true" />
      </button>
    </PopoverTrigger>

    <PopoverContent align="end" :side-offset="8" :collision-padding="10" :data-host="runtime.host" class="bot-quick-model-popover p-0">
      <div class="bqm-head">
        <span class="bqm-host-badge">{{ hostLabel }}</span>
        <span class="bqm-head-title">快捷切换模型</span>
        <button
          type="button"
          class="bqm-refresh-btn"
          :disabled="loading"
          title="重新读取可用模型"
          aria-label="重新读取可用模型"
          @click="loadModels(true)"
        >
          <RefreshCw :size="12" :class="{ 'animate-spin': loading }" aria-hidden="true" />
        </button>
      </div>

      <div v-if="searchable" class="bqm-search">
        <Search :size="13" class="bqm-search-icon" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          placeholder="搜索模型或提供方…"
          aria-label="搜索模型"
          autocomplete="off"
          spellcheck="false"
        >
        <button v-if="query" type="button" class="bqm-clear" aria-label="清除搜索" @click="query = ''">
          <X :size="12" aria-hidden="true" />
        </button>
      </div>

      <div v-scroll-edges class="bqm-list" :class="isControlledBotHost(runtime.host) ? 'bqm-list-compact' : 'scroll-fade-y'" role="listbox" aria-label="可用模型列表">
        <p v-if="saveError" class="bqm-error" role="alert">{{ saveError }}</p>
        <p v-if="fetchError" class="bqm-note" role="status">{{ fetchError }}</p>
        <p v-if="loading && !mergedChoices.length" class="bqm-note">正在读取可用模型…</p>

        <button
          v-if="allowDefault && !query.trim()"
          type="button"
          role="option"
          class="bqm-item"
          :data-active="selectedKey === 'default' || undefined"
          :disabled="!canEdit || busy"
          @click="choose(null)"
        >
          <span class="bqm-item-label">{{ hostLabel }} 默认模型</span>
          <Check v-if="selectedKey === 'default'" :size="13" class="bqm-check" aria-hidden="true" />
        </button>

        <div v-for="group in groupedModels" :key="group.provider" class="bqm-group">
          <div class="bqm-group-title truncate" :title="group.label">{{ group.label }}</div>
          <button
            v-for="{ item, compact } in group.rows"
            :key="modelKey(item)"
            type="button"
            role="option"
            class="bqm-item"
            :data-active="selectedKey === modelKey(item) || undefined"
            :disabled="!canEdit || busy"
            :title="compact?.title ?? `${item.provider} / ${item.id}`"
            :aria-label="compact?.title"
            @click="choose({ provider: item.provider, id: item.id })"
          >
            <span class="bqm-item-label truncate">{{ compact?.name || item.displayName || item.id }}</span>
            <span v-if="compact?.route" class="bqm-route truncate">{{ compact.route }}</span>
            <Check v-if="selectedKey === modelKey(item)" :size="13" class="bqm-check" aria-hidden="true" />
          </button>
        </div>

        <p v-if="!loading && !groupedModels.length && !allowDefault" class="bqm-note">
          {{ query.trim() ? '未找到匹配模型' : '暂无可选模型' }}
        </p>
      </div>

      <div class="bqm-footer">
        <button type="button" class="bqm-settings-link" @click="goFullSettings">
          <SlidersHorizontal :size="12" aria-hidden="true" />
          <span>打开基础与模型设置…</span>
        </button>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.bot-quick-model-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  min-height: 26px;
  max-width: 156px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--workbench-glass-edge) 115%, transparent);
  border-radius: 7px;
  background: rgb(255 255 255 / 58%);
  color: var(--brand-color-text);
  font-size: 11.5px;
  font-weight: 540;
  line-height: 1;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.bot-quick-model-pill:hover,
.bot-quick-model-pill[data-open='true'] {
  background: rgb(255 255 255 / 92%);
  border-color: var(--yss-colors-border-control);
  color: var(--yss-colors-text-title);
}
.bot-quick-model-icon {
  flex: none;
  color: var(--yss-color-primary-control);
}
.bot-quick-model-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bot-quick-model-chevron {
  flex: none;
  opacity: 0.6;
}
@media (width < 1080px) {
  .bot-quick-model-pill {
    max-width: 110px;
  }
}
@media (width < 880px) {
  .bot-quick-model-name,
  .bot-quick-model-chevron {
    display: none;
  }
  .bot-quick-model-pill {
    width: 28px;
    padding: 0;
    justify-content: center;
  }
}

:global(.bot-quick-model-popover[data-slot='popover-content']) {
  width: 286px;
  max-width: min(320px, calc(100vw - 16px));
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--workbench-glass-edge);
  background: var(--workbench-glass-popup);
}
:global(.bot-quick-model-popover:is([data-host='mcode'], [data-host='opencode'])) {
  width: 320px;
}
.bqm-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.bqm-host-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
  font-size: 11px;
  font-weight: 600;
}
.bqm-head-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.bqm-refresh-btn {
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--brand-color-text-secondary);
}
.bqm-refresh-btn:hover:not(:disabled) {
  background: var(--brand-color-fill-secondary);
  color: var(--yss-colors-text-title);
}
.bqm-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.bqm-search-icon {
  flex: none;
  color: var(--brand-color-text-secondary);
}
.bqm-search input {
  flex: 1;
  min-width: 0;
  height: 24px;
  min-height: 24px;
  border: 0;
  background: transparent;
  font-size: 12px;
  outline: none;
}
.bqm-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  min-height: 18px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: rgb(23 26 32 / 8%);
  color: var(--brand-color-text-secondary);
}
.bqm-list {
  max-height: 260px;
  overflow-y: auto;
  padding: 5px;
  overscroll-behavior: contain;
}
.bqm-group + .bqm-group {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgb(23 26 32 / 6%);
}
.bqm-group-title {
  padding: 2px 8px 3px;
  font-size: 10.5px;
  font-weight: 620;
  color: var(--brand-color-text-secondary);
}
.bqm-list:not(.bqm-list-compact) .bqm-group-title {
  text-transform: uppercase;
}
.bqm-list-compact {
  scroll-padding-block-start: 24px;
}
.bqm-list-compact .bqm-group-title {
  position: sticky;
  top: -5px;
  z-index: 1;
  background: var(--brand-color-bg-elevated);
}
.bqm-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 5px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--brand-color-text);
  font-size: 12px;
  text-align: left;
  transition: background-color 110ms ease;
}
.bqm-item:hover:not(:disabled) {
  background: var(--brand-color-fill-secondary);
}
.bqm-item[data-active='true'] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
  font-weight: 600;
}
.bqm-item-label {
  min-width: 0;
  flex: 1 1 auto;
}
.bqm-route {
  flex: none;
  max-width: 46%;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-weight: 400;
}
.bqm-check {
  flex: none;
  color: var(--yss-color-primary-control);
}
.bqm-note,
.bqm-error {
  margin: 0;
  padding: 7px 8px;
  font-size: 11.5px;
}
.bqm-note {
  color: var(--brand-color-text-secondary);
}
.bqm-error {
  color: var(--yss-colors-error-text);
}
.bqm-footer {
  padding: 5px;
  border-top: 1px solid var(--yss-colors-border);
  background: rgb(245 246 249 / 65%);
}
.bqm-settings-link {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 30px;
  padding: 5px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
}
.bqm-settings-link:hover {
  background: rgb(23 26 32 / 6%);
  color: var(--yss-colors-text-title);
}
</style>
