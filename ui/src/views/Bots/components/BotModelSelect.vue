<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, Search, Sparkles, X } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { AgentModelOption } from '@/services/workbench-agent'
import { agentHostLabels, isControlledBotHost, type AgentHost, type PiModel } from '@/services/workbench-platform'
import { controlledModelLabel } from './bot-runtime-label'

interface ModelChoiceItem {
  key: string
  option: AgentModelOption | null
  prefix?: string
  name: string
  displayName?: string
  route?: string
  title?: string
}

const props = defineProps<{
  models: AgentModelOption[]
  emptyMessage?: string
  host: AgentHost
  label: string
  disabled?: boolean
  id?: string
  allowDefaultModel?: boolean
}>()
const model = defineModel<PiModel | null>({ required: true })

const uid = useId()
const listboxId = `${uid}-listbox`
const open = shallowRef(false)
const query = shallowRef('')
const activeKey = shallowRef('')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const listRef = useTemplateRef<HTMLElement>('listRef')

const allowDefault = computed(() => props.host === 'dsh' || props.allowDefaultModel)
const modelKey = (value: PiModel) => JSON.stringify([value.provider, value.id])
const defaultLabel = computed(() =>
  allowDefault.value ? `${agentHostLabels[props.host]} 当前默认模型` : '请选择模型',
)

const choices = computed<AgentModelOption[]>(() =>
  model.value && !props.models.some(item => modelKey(item) === modelKey(model.value!))
    ? [...props.models, model.value]
    : props.models,
)

const searchable = computed(() => choices.value.length >= 6)
const selectedKey = computed(() => (model.value ? modelKey(model.value) : (allowDefault.value ? 'default' : '')))
const selectedLabel = computed(() => {
  if (!isControlledBotHost(props.host) || !model.value) return
  return controlledModelLabel(props.host, choices.value.find(item => modelKey(item) === selectedKey.value) ?? model.value)
})

function splitModelId(id: string) {
  const slash = id.indexOf('/')
  if (slash <= 0 || slash === id.length - 1) return { prefix: '', name: id }
  return { prefix: id.slice(0, slash), name: id.slice(slash + 1) }
}

const tokens = computed(() =>
  query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),
)

function matchesQuery(text: string) {
  if (!tokens.value.length) return true
  const lower = text.toLocaleLowerCase()
  return tokens.value.every(token => lower.includes(token))
}

const showDefault = computed(() =>
  allowDefault.value && matchesQuery(`${defaultLabel.value} 默认 default ${props.host}`),
)

const groupedModels = computed(() => {
  const groups = new Map<string, { provider: string; label: string; items: ModelChoiceItem[] }>()
  for (const option of choices.value) {
    const searchText = `${option.provider} ${option.id} ${option.displayName ?? ''}`
    if (!matchesQuery(searchText)) continue
    const compact = isControlledBotHost(props.host) ? controlledModelLabel(props.host, option) : undefined
    const displayName = !compact && option.displayName
      && option.displayName !== option.id
      && option.displayName !== `${option.provider} / ${option.id}`
      ? option.displayName
      : undefined
    const item: ModelChoiceItem = {
      key: modelKey(option),
      option,
      ...(compact ?? splitModelId(option.id)),
      displayName,
    }
    const group = groups.get(option.provider)
    if (group) group.items.push(item)
    else groups.set(option.provider, { provider: option.provider, label: compact?.source ?? option.provider, items: [item] })
  }
  return Array.from(groups.values())
})

const filteredModelCount = computed(() =>
  groupedModels.value.reduce((sum, group) => sum + group.items.length, 0),
)

const flatItems = computed<ModelChoiceItem[]>(() => {
  const items: ModelChoiceItem[] = []
  if (showDefault.value) {
    items.push({
      key: 'default',
      option: null,
      prefix: '',
      name: defaultLabel.value,
    })
  }
  for (const group of groupedModels.value) {
    items.push(...group.items)
  }
  return items
})

const activeOptionId = computed(() => {
  const index = flatItems.value.findIndex(item => item.key === activeKey.value)
  return index >= 0 ? `${uid}-opt-${index}` : undefined
})

const optionIdMap = computed(() => {
  const map = new Map<string, string>()
  flatItems.value.forEach((item, index) => {
    map.set(item.key, `${uid}-opt-${index}`)
  })
  return map
})

const triggerTitle = computed(() =>
  selectedLabel.value?.title ?? (model.value ? `${model.value.provider} / ${model.value.id}` : defaultLabel.value),
)

watch(() => props.host, () => {
  query.value = ''
})

watch(flatItems, (items) => {
  if (!open.value) return
  if (!items.some(item => item.key === activeKey.value)) {
    activeKey.value = items[0]?.key ?? ''
  }
})

watch(open, (visible) => {
  if (!visible) {
    query.value = ''
    return
  }
  activeKey.value = flatItems.value.some(item => item.key === selectedKey.value)
    ? selectedKey.value
    : (flatItems.value[0]?.key ?? '')
})

function scrollKeyIntoView(targetKey: string, block: ScrollLogicalPosition = 'nearest') {
  const container = listRef.value
  if (!container || !targetKey) return
  const targetId = optionIdMap.value.get(targetKey)
  if (!targetId) return
  const element = container.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`)
  element?.scrollIntoView({ block })
}

function onOpenAutoFocus(event: Event) {
  event.preventDefault()
  void nextTick(() => {
    const finePointer = typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches
    if (searchable.value && finePointer) {
      searchInput.value?.focus({ preventScroll: true })
    } else {
      listRef.value?.focus({ preventScroll: true })
    }
    scrollKeyIntoView(selectedKey.value, 'center')
  })
}

function pick(item: ModelChoiceItem) {
  model.value = item.option ? { provider: item.option.provider, id: item.option.id } : null
  open.value = false
}

function clearQuery() {
  query.value = ''
  searchInput.value?.focus({ preventScroll: true })
}

function moveActive(delta: number) {
  const items = flatItems.value
  if (!items.length) return
  const current = items.findIndex(item => item.key === activeKey.value)
  const nextIndex = current < 0
    ? (delta >= 0 ? 0 : items.length - 1)
    : (current + delta + items.length) % items.length
  const next = items[nextIndex]
  if (!next) return
  activeKey.value = next.key
  void nextTick(() => scrollKeyIntoView(next.key, 'nearest'))
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (props.disabled) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    open.value = true
  }
}

function onListKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
    return
  }
  if (event.key === 'Home' && event.target !== searchInput.value) {
    event.preventDefault()
    const first = flatItems.value[0]
    if (first) {
      activeKey.value = first.key
      void nextTick(() => scrollKeyIntoView(first.key, 'nearest'))
    }
    return
  }
  if (event.key === 'End' && event.target !== searchInput.value) {
    event.preventDefault()
    const last = flatItems.value[flatItems.value.length - 1]
    if (last) {
      activeKey.value = last.key
      void nextTick(() => scrollKeyIntoView(last.key, 'nearest'))
    }
    return
  }
  if (event.key === 'Enter') {
    const active = flatItems.value.find(item => item.key === activeKey.value)
    if (active) {
      event.preventDefault()
      pick(active)
    }
    return
  }
  if (event.key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    clearQuery()
  }
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <button
        :id="id"
        type="button"
        data-slot="select-trigger"
        data-size="default"
        :data-state="open ? 'open' : 'closed'"
        :data-unset="!model && !allowDefault ? 'true' : undefined"
        role="combobox"
        aria-haspopup="listbox"
        :aria-expanded="open"
        :aria-controls="listboxId"
        :aria-label="label"
        :title="triggerTitle"
        :disabled="disabled"
        class="bot-model-trigger group border-input hover:border-foreground/25 hover:bg-background focus-visible:border-ring focus-visible:ring-ring/25 data-[state=open]:border-ring data-[state=open]:ring-ring/20 flex h-6 min-h-6 w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border bg-background/95 px-2 py-0 text-left text-xs shadow-xs transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:ring-3 data-[state=open]:ring-3 disabled:cursor-not-allowed disabled:opacity-50"
        @keydown="onTriggerKeydown"
      >
        <span class="bot-model-trigger-value">
          <template v-if="model">
            <span class="bot-model-trigger-provider">{{ selectedLabel?.service ?? model.provider }}</span>
            <span class="bot-model-trigger-id">{{ selectedLabel?.name ?? model.id }}</span>
            <span v-if="selectedLabel?.route" class="bot-model-route">{{ selectedLabel.route }}</span>
          </template>
          <template v-else>
            <span :class="allowDefault ? 'bot-model-trigger-default' : 'bot-model-trigger-placeholder'">{{ defaultLabel }}</span>
          </template>
        </span>
        <ChevronDown
          class="size-3 shrink-0 text-muted-foreground opacity-55 transition-transform duration-200 ease-out group-hover:opacity-80 group-data-[state=open]:rotate-180 group-data-[state=open]:opacity-90"
          aria-hidden="true"
        />
      </button>
    </PopoverTrigger>

    <PopoverContent
      align="start"
      :side-offset="6"
      :collision-padding="12"
      :data-host="host"
      class="bot-model-popover p-0"
      @open-auto-focus="onOpenAutoFocus"
    >
      <div v-if="searchable" class="bot-model-search">
        <Search class="bot-model-search-icon" :size="14" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          role="searchbox"
          :aria-label="`搜索${label}`"
          :aria-controls="listboxId"
          :aria-activedescendant="activeOptionId"
          placeholder="搜索模型名称或提供方…"
          autocomplete="off"
          spellcheck="false"
          @keydown="onListKeydown"
        >
        <button
          v-if="query"
          type="button"
          class="bot-model-search-clear"
          aria-label="清除搜索"
          @click="clearQuery"
        >
          <X :size="13" aria-hidden="true" />
        </button>
        <span class="bot-model-count" aria-live="polite">
          {{ query.trim() ? `${filteredModelCount}/${choices.length}` : `${choices.length} 项` }}
        </span>
      </div>

      <div
        :id="listboxId"
        ref="listRef"
        v-scroll-edges
        role="listbox"
        :aria-label="label"
        :aria-activedescendant="activeOptionId"
        tabindex="-1"
        class="bot-model-list workbench-scroll"
        :class="isControlledBotHost(host) ? 'bot-model-list-compact' : 'scroll-fade-y'"
        @keydown="onListKeydown"
      >
        <div
          v-if="showDefault"
          :id="optionIdMap.get('default')"
          role="option"
          :aria-selected="selectedKey === 'default'"
          :data-state="selectedKey === 'default' ? 'checked' : 'unchecked'"
          :data-highlighted="activeKey === 'default' || undefined"
          class="bot-model-item bot-model-item-default"
          @mousedown.prevent
          @pointermove="activeKey = 'default'"
          @click="pick(flatItems[0]!)"
        >
          <Sparkles class="bot-model-default-icon" :size="14" aria-hidden="true" />
          <span class="bot-model-item-main">
            <span class="bot-model-item-name">{{ defaultLabel }}</span>
          </span>
          <span class="bot-model-badge">默认</span>
          <span class="bot-model-check" aria-hidden="true">
            <Check v-if="selectedKey === 'default'" :size="14" :stroke-width="2.25" />
          </span>
        </div>

        <div v-if="showDefault && groupedModels.length" class="bot-model-divider" role="separator" />

        <div
          v-for="group in groupedModels"
          :key="group.provider"
          role="group"
          :aria-label="group.label"
          class="bot-model-group"
        >
          <div class="bot-model-group-header">
            <span class="bot-model-group-title" :title="group.label">{{ group.label }}</span>
            <span v-if="!isControlledBotHost(host) || groupedModels.length > 1" class="bot-model-group-count">{{ group.items.length }}</span>
          </div>
          <div
            v-for="item in group.items"
            :id="optionIdMap.get(item.key)"
            :key="item.key"
            role="option"
            :title="item.title"
            :aria-label="item.title"
            :aria-selected="selectedKey === item.key"
            :data-state="selectedKey === item.key ? 'checked' : 'unchecked'"
            :data-highlighted="activeKey === item.key || undefined"
            class="bot-model-item"
            @mousedown.prevent
            @pointermove="activeKey = item.key"
            @click="pick(item)"
          >
            <span class="bot-model-item-main">
              <span class="bot-model-item-line">
                <template v-if="item.displayName">
                  <span class="bot-model-item-name">{{ item.displayName }}</span>
                </template>
                <template v-else>
                  <span v-if="item.prefix" class="bot-model-item-prefix">{{ item.prefix }} /</span>
                  <span class="bot-model-item-name">{{ item.name }}</span>
                </template>
              </span>
              <span v-if="item.displayName" class="bot-model-item-sub">{{ item.option?.id }}</span>
            </span>
            <span v-if="item.route" class="bot-model-route">{{ item.route }}</span>
            <span class="bot-model-check" aria-hidden="true">
              <Check v-if="selectedKey === item.key" :size="14" :stroke-width="2.25" />
            </span>
          </div>
        </div>

        <div v-if="!flatItems.length" class="bot-model-empty">
          <template v-if="query.trim()">
            <span>没有匹配「{{ query.trim() }}」的模型</span>
            <button type="button" class="bot-model-empty-reset" @click="clearQuery">清除搜索</button>
          </template>
          <span v-else role="status">{{ emptyMessage || '暂无可选模型，请核对模型配置并重新检测。' }}</span>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.bot-model-trigger-value {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}

.bot-model-trigger-provider {
  flex: none;
  max-width: 35%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.06);
  color: var(--brand-color-text-secondary);
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.45;
}

.bot-model-trigger-id,
.bot-model-trigger-default,
.bot-model-trigger-placeholder {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bot-model-trigger-placeholder {
  color: color-mix(in srgb, var(--brand-color-text-secondary) 85%, transparent);
}

.bot-model-trigger[data-unset='true'] {
  border-color: color-mix(in srgb, #d97706 42%, var(--color-input));
}

:global(.bot-model-popover[data-slot='popover-content']) {
  z-index: 60;
  display: flex;
  flex-direction: column;
  width: var(--reka-popover-trigger-width);
  min-width: min(260px, var(--reka-popover-content-available-width, 100vw));
  max-width: min(calc(100vw - 24px), var(--reka-popover-content-available-width, 100vw));
  max-height: min(340px, var(--reka-popover-content-available-height, 340px));
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background-color: var(--workbench-glass-popup);
  box-shadow: 0 16px 38px -12px rgba(15, 23, 42, 0.2), 0 4px 12px -4px rgba(15, 23, 42, 0.08);
}

:global(.bot-model-popover:is([data-host='mcode'], [data-host='opencode'])) {
  max-height: min(282px, var(--reka-popover-content-available-height, 282px));
}

.bot-model-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(250, 250, 252, 0.9);
}

.bot-model-search-icon {
  flex: none;
  color: var(--brand-color-text-secondary);
  opacity: 0.75;
}

.bot-model-search input {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--brand-color-text);
  font-size: 12.5px;
  line-height: 1.4;
  outline: none;
}

.bot-model-search input:focus-visible,
.bot-model-list:focus-visible {
  outline: none;
}

.bot-model-search:focus-within {
  background: #ffffff;
  border-bottom-color: rgba(62, 106, 225, 0.26);
}

.bot-model-search input::placeholder {
  color: var(--brand-color-text-secondary);
  opacity: 0.72;
}

.bot-model-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  color: var(--brand-color-text-secondary);
  transition: background-color 120ms ease, color 120ms ease;
}

.bot-model-search-clear:hover {
  background: rgba(15, 23, 42, 0.12);
  color: var(--brand-color-text);
}

.bot-model-count {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.05);
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}

.bot-model-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  outline: none;
}

.bot-model-divider {
  height: 1px;
  margin: 5px 6px;
  background: rgba(15, 23, 42, 0.07);
}

.bot-model-group + .bot-model-group {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.bot-model-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 8px 4px;
}

.bot-model-list-compact {
  scroll-padding-block-start: 26px;
}

.bot-model-list-compact .bot-model-group-header {
  position: sticky;
  top: -6px;
  z-index: 1;
  background: var(--brand-color-bg-elevated);
}

.bot-model-list:not(.bot-model-list-compact) .bot-model-group-title {
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.bot-model-group-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 620;
  color: var(--brand-color-text-secondary);
}

.bot-model-group-count {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--brand-color-text-secondary);
  opacity: 0.72;
}

.bot-model-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 6px 8px;
  border-radius: 8px;
  color: var(--brand-color-text);
  font-size: 13px;
  line-height: 1.35;
  cursor: pointer;
  user-select: none;
  transition: background-color 110ms ease, color 110ms ease;
}

.bot-model-item[data-highlighted='true'] {
  background: var(--brand-color-fill-secondary);
}

.bot-model-item[data-state='checked'] {
  background: var(--yss-colors-primary-bg);
  color: #315dcf;
}

.bot-model-item[data-state='checked'][data-highlighted='true'] {
  background: #e4ecff;
}

.bot-model-default-icon {
  flex: none;
  color: var(--brand-color-text-secondary);
  opacity: 0.8;
}

.bot-model-item[data-state='checked'] .bot-model-default-icon {
  color: #315dcf;
  opacity: 1;
}

.bot-model-item-main {
  display: grid;
  gap: 1px;
  flex: 1 1 auto;
  min-width: 0;
}

.bot-model-item-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.bot-model-item-prefix {
  flex: none;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 450;
}

.bot-model-item[data-state='checked'] .bot-model-item-prefix {
  color: color-mix(in srgb, #315dcf 72%, transparent);
}

.bot-model-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 480;
}

.bot-model-route {
  flex: none;
  max-width: 42%;
  margin-inline-start: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--brand-color-text-secondary);
  font-size: 11.5px;
  font-weight: 400;
}

.bot-model-item[data-state='checked'] .bot-model-item-name {
  font-weight: 580;
}

.bot-model-item-sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--brand-color-text-secondary);
  font-size: 11.5px;
}

.bot-model-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-weight: 520;
  line-height: 1.45;
}

.bot-model-item[data-state='checked'] .bot-model-badge {
  background: rgba(62, 106, 225, 0.14);
  color: #315dcf;
}

.bot-model-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  color: #315dcf;
}

.bot-model-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 10px;
  color: var(--brand-color-text-secondary);
  font-size: 12.5px;
}

.bot-model-empty-reset {
  flex: none;
  padding: 3px 8px;
  min-height: 26px;
  border: 0;
  border-radius: 6px;
  background: var(--yss-colors-primary-bg);
  color: #315dcf;
  font-size: 12px;
  font-weight: 520;
  transition: background-color 120ms ease;
}

.bot-model-empty-reset:hover {
  background: #dfe9ff;
}

@media (width < 720px) {
  .bot-model-search input {
    font-size: 16px;
  }
  .bot-model-item {
    min-height: 40px;
  }
}

@media (forced-colors: active) {
  .bot-model-item[data-highlighted='true'] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}
</style>
