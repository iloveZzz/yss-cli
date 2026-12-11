<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { Search, X } from '@lucide/vue'
import {
  Select, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue, SelectContent,
} from '@/components/ui/select'

export interface SingleSelectOption {
  value: string
  label: string
  description?: string
  disabled?: boolean
  group?: string
}

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  modelValue?: string
  options: readonly SingleSelectOption[]
  placeholder?: string
  contentClass?: string
  disabled?: boolean
  name?: string
  required?: boolean
  searchable?: boolean
  searchPlaceholder?: string
  size?: 'mini' | 'xs' | 'sm' | 'default' | 'lg'
}>(), { modelValue: '', placeholder: '请选择', searchable: undefined, searchPlaceholder: '筛选选项…', size: 'mini' })
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
// Reka 的空值通过 null 表示，确保隐藏表单控件仍提交空字符串并执行 required 校验。
const internalValue = computed(() => props.modelValue === '' ? null : props.modelValue)
const emptyLabel = computed(() => props.options.find((option) => option.value === '')?.label ?? props.placeholder)
const selectedOption = computed(() => props.options.find((option) => option.value === props.modelValue))
const searchQuery = shallowRef('')
const searchableActive = computed(() => props.searchable ?? props.options.length >= 8)

const filteredOptions = computed(() => {
  const needle = searchQuery.value.trim().toLocaleLowerCase()
  if (!searchableActive.value || !needle) return props.options
  return props.options.filter((option) =>
    `${option.label} ${option.description ?? ''} ${option.group ?? ''}`.toLocaleLowerCase().includes(needle),
  )
})

const groupedOptions = computed(() => {
  const hasGroups = filteredOptions.value.some((option) => option.group)
  if (!hasGroups) return null
  const groups = new Map<string, SingleSelectOption[]>()
  for (const option of filteredOptions.value) {
    const key = option.group ?? ''
    const list = groups.get(key)
    if (list) list.push(option)
    else groups.set(key, [option])
  }
  return Array.from(groups.entries(), ([group, items]) => ({ group, items }))
})

function updateValue(value: unknown) {
  if (value === null || typeof value === 'string') emit('update:modelValue', value ?? '')
}
const trigger = useTemplateRef<InstanceType<typeof SelectTrigger>>('trigger')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
function focusTrigger() {
  trigger.value?.$el?.focus()
}
defineExpose({ focus: focusTrigger })

function onOpenChange(open: boolean) {
  if (!open) {
    searchQuery.value = ''
    return
  }
  void nextTick(() => {
    const selected = document.querySelector<HTMLElement>("[data-slot='select-content'] [data-slot='select-item'][data-state='checked']")
    selected?.scrollIntoView({ block: 'nearest' })
  })
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && searchQuery.value) {
    event.stopPropagation()
    searchQuery.value = ''
    return
  }
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    event.stopPropagation()
  }
}

function clearSearch() {
  searchQuery.value = ''
  searchInput.value?.focus()
}
</script>

<template>
  <Select
    :model-value="internalValue"
    :disabled="disabled"
    :name="name"
    :required="required"
    @update:model-value="updateValue"
    @update:open="onOpenChange"
  >
    <SelectTrigger ref="trigger" :size="size" v-bind="$attrs" class="single-select-trigger">
      <SelectValue class="single-select-value" :placeholder="emptyLabel">
        {{ selectedOption?.label ?? emptyLabel }}
      </SelectValue>
    </SelectTrigger>
    <SelectContent
      :class="['single-select-content', contentClass]"
      position="popper"
      side="bottom"
      align="start"
      position-strategy="fixed"
      :side-offset="4"
      :collision-padding="8"
    >
      <template v-if="searchableActive" #header>
        <div class="single-select-search" @pointerdown.stop @click.stop>
          <Search :size="13" class="single-select-search-icon" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="searchQuery"
            type="search"
            :placeholder="searchPlaceholder"
            aria-label="筛选下拉选项"
            autocomplete="off"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="single-select-search-clear"
            aria-label="清除筛选"
            @click="clearSearch"
          >
            <X :size="12" aria-hidden="true" />
          </button>
          <span class="single-select-count" aria-live="polite">
            {{ searchQuery ? `${filteredOptions.length}/${options.length}` : `${options.length} 项` }}
          </span>
        </div>
      </template>
      <template v-if="groupedOptions">
        <SelectGroup v-for="section in groupedOptions" :key="section.group || '_ungrouped'">
          <SelectLabel v-if="section.group">{{ section.group }}</SelectLabel>
          <SelectItem
            v-for="option in section.items"
            :key="option.value"
            :value="option.value === '' ? null : option.value"
            :text-value="option.label"
            :disabled="option.disabled"
          >
            <span class="single-select-option" :title="option.description ? option.label : undefined">{{ option.label }}</span>
            <small v-if="option.description" class="single-select-description">{{ option.description }}</small>
          </SelectItem>
        </SelectGroup>
      </template>
      <template v-else>
        <SelectItem
          v-for="option in filteredOptions"
          :key="option.value"
          :value="option.value === '' ? null : option.value"
          :text-value="option.label"
          :disabled="option.disabled"
        >
          <span class="single-select-option" :title="option.description ? option.label : undefined">{{ option.label }}</span>
          <small v-if="option.description" class="single-select-description">{{ option.description }}</small>
        </SelectItem>
      </template>
      <div v-if="searchableActive && !filteredOptions.length" class="single-select-empty">
        <span>没有匹配的选项</span>
        <button type="button" @click="clearSearch">清除搜索</button>
      </div>
    </SelectContent>
  </Select>
  <!-- Reka 仅为具名字段生成原生 select，补齐无 name 的必填校验。 -->
  <select
    v-if="required && !name"
    :value="modelValue"
    :disabled="disabled"
    required
    tabindex="-1"
    aria-hidden="true"
    class="single-select-validation"
    @invalid="focusTrigger"
    @change="updateValue(($event.target as HTMLSelectElement).value)"
  >
    <option value="">{{ emptyLabel }}</option>
    <option
      v-for="option in options.filter(option => option.value !== '')"
      :key="option.value"
      :value="option.value"
      :disabled="option.disabled"
    >{{ option.label }}</option>
  </select>
</template>

<style scoped>
.single-select-trigger .single-select-description { display: none; }
.single-select-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--yss-colors-border);
  background: var(--workbench-glass-popup);
  flex: none;
}
.single-select-search-icon {
  position: absolute;
  left: 15px;
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
.single-select-search input {
  flex: 1;
  min-width: 0;
  height: 28px;
  min-height: 28px;
  padding: 2px 24px 2px 24px;
  border: 1px solid var(--yss-colors-border-control);
  border-radius: 6px;
  background: var(--brand-color-bg-container);
  font-size: 12px;
}
.single-select-search-clear {
  position: absolute;
  right: 52px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--brand-color-text-secondary);
}
.single-select-search-clear:hover {
  background: var(--brand-color-fill-secondary);
  color: var(--brand-color-text);
}
.single-select-count {
  flex: none;
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.single-select-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}
.single-select-empty button {
  border: 0;
  background: transparent;
  color: var(--yss-color-primary-control);
  font-size: 12px;
  padding: 2px 4px;
}
.single-select-validation {
  position: absolute;
  width: 1px;
  min-height: 0;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@media (width < 720px) {
  .single-select-search input {
    min-height: 36px;
    font-size: 16px;
  }
}
</style>
