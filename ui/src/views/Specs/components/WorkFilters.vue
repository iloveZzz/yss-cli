<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useDebounceFn, useMediaQuery } from '@vueuse/core'
import { ListFilter } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Input } from '@/components/ui/input'
import {
  attentionLabels,
  stages,
  statuses,
  contentStatuses,
  type WorkQuery,
  type ProjectRecord
} from '@/services/workbench'
import type { CatalogSpec } from '@/services/workbench-read'
import FilterPopover from './FilterPopover.vue'

const props = defineProps<{
  query: WorkQuery
  projects: ProjectRecord[]
  homeProjectIds?: string[]
  specs: CatalogSpec[]
  catalogReady?: boolean
  embedded?: boolean
}>()
const emit = defineEmits<{
  update: [patch: Partial<WorkQuery>]
  toggle: [
    key: 'projectIds' | 'stages' | 'statuses' | 'contentStatuses' | 'reminderKinds' | 'attention',
    value: string,
    checked: boolean
  ]
  clear: []
}>()
const id = useId()
const search = shallowRef(props.query.q)
function publishSearch() {
  if (search.value !== props.query.q) emit('update', { q: search.value })
}
const waitForSearch = useDebounceFn(publishSearch, 220)
onScopeDispose(waitForSearch.cancel)
watch(() => props.query.q, (q) => {
  waitForSearch.cancel()
  search.value = q
})
function updateSearch(value: string | number) {
  search.value = String(value)
  if (search.value) void waitForSearch()
  else {
    waitForSearch.cancel()
    publishSearch()
  }
}
function searchOnEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  waitForSearch.cancel()
  publishSearch()
}
const desktopFilters = useMediaQuery('(min-width: 720px)')
const mobileFiltersOpen = shallowRef(false)
const filtersOpen = computed({
  get: () => desktopFilters.value || mobileFiltersOpen.value,
  set: (open) => { mobileFiltersOpen.value = open }
})
const root = useTemplateRef<HTMLElement>('root')
const chipList = useTemplateRef<HTMLDivElement>('chipList')
const groups = computed(() => [
  {
    key: 'attention' as const,
    label: '进展提醒',
    options: [
      { value: 'any', label: '有进展提醒' },
      { value: 'awaitingConfirmation', label: attentionLabels.awaitingConfirmation },
      { value: 'unverified', label: '未核实' },
      { value: 'needsReview', label: '需复核' },
      { value: 'conflict', label: '有冲突' }
    ]
  },
  {
    key: 'projectIds' as const,
    label: '工程',
    options: props.projects.filter(project => !props.homeProjectIds || props.homeProjectIds.includes(project.id)).map(p => ({
      value: p.id,
      label: `${p.name}${p.active ? '' : '（停用）'}`
    }))
  },
  {
    key: 'stages' as const,
    label: '阶段',
    options: Object.entries(stages).map(([value, label]) => ({ value, label }))
  },
  {
    key: 'statuses' as const,
    label: '状态',
    options: Object.entries(statuses).map(([value, label]) => ({
      value, label: value === 'todo' && props.query.progressBasis !== 'personal' ? '探索中' : label,
    }))
  },
  {
    key: 'contentStatuses' as const,
    label: '内容状态',
    options: Object.entries(contentStatuses).map(([value, label]) => ({ value, label }))
  },
  {
    key: 'reminderKinds' as const,
    label: 'Spec 待办',
    options: [
      { value: 'decision', label: '待你决定' },
      { value: 'signoff', label: '待签收' },
      { value: 'research', label: '待补充' },
      { value: 'overdue', label: '需要复查' },
      { value: 'writeback', label: '待回写' },
      { value: 'ready', label: '可确认' }
    ]
  }
])
const extraCount = computed(
  () =>
    Number(props.query.activity !== 'active') +
    Number(props.query.includeClosed) +
    Number(props.query.sourceProblemsOnly) +
    Number(props.query.needsReconfirmation)
)
const chips = computed(() => {
  const query = props.query
  const values: { key: string; label: string; missing?: boolean; patch: Partial<WorkQuery> }[] = []
  if (query.q) values.push({ key: 'q', label: `搜索：${query.q}`, patch: { q: '' } })
  for (const group of groups.value) {
    for (const value of query[group.key]) {
      const option = group.options.find((option) => option.value === value)
      const project = group.key === 'projectIds' ? props.projects.find(project => project.id === value) : undefined
      const outsideHome = !!project && !!props.homeProjectIds && !props.homeProjectIds.includes(value)
      const waiting = group.key === 'projectIds' && !props.catalogReady
      values.push({
        key: `${group.key}:${value}`,
        label: `${group.label}：${outsideHome ? project.name + '（当前 Home 外）' : option?.label ?? (waiting ? value : `已失效（${value}）`)}`,
        missing: !option && !waiting && !outsideHome,
        patch: { [group.key]: query[group.key].filter((item) => item !== value) }
      })
    }
  }
  for (const value of query.specIds) {
    const spec = props.specs.find((spec) => spec.id === value)
    values.push({
      key: `spec:${value}`,
      label: `Spec：${spec ? spec.title + (props.homeProjectIds && !props.homeProjectIds.includes(spec.projectId) ? '（当前 Home 外）' : '') : props.catalogReady ? `已失效（${value}）` : value}`,
      missing: props.catalogReady && !spec,
      patch: { specIds: query.specIds.filter((item) => item !== value) }
    })
  }
  if (query.activity !== 'active')
    values.push({
      key: 'activity',
      label: query.activity === 'all' ? '全部记录' : '停用记录',
      patch: { activity: 'active' }
    })
  if (query.includeClosed)
    values.push({ key: 'closed', label: '含已完成／已取消', patch: { includeClosed: false } })
  if (query.needsReconfirmation)
    values.push({ key: 'reconfirm', label: '新版待确认', patch: { needsReconfirmation: false } })
  if (query.sourceProblemsOnly)
    values.push({ key: 'source', label: '仅来源异常', patch: { sourceProblemsOnly: false } })
  return values
})

const groupSearch = reactive<Record<string, string>>({})
const groupOnlySelected = reactive<Record<string, boolean>>({})

function visibleGroupOptions(group: (typeof groups.value)[number]) {
  const selected = new Set<string>(props.query[group.key])
  const needle = (groupSearch[group.key] ?? '').trim().toLocaleLowerCase()
  const onlyChecked = groupOnlySelected[group.key] === true
  const filtered = group.options.filter((option) => {
    if (onlyChecked && !selected.has(option.value)) return false
    if (!needle) return true
    return option.label.toLocaleLowerCase().includes(needle)
  })
  if (group.options.length < 8 || !selected.size) return filtered
  const checked = filtered.filter((option) => selected.has(option.value))
  const rest = filtered.filter((option) => !selected.has(option.value))
  return [...checked, ...rest]
}

function summary(group: (typeof groups.value)[number]) {
  const selected = props.query[group.key]
  return selected.length === 0
    ? '全部'
    : selected.length === 1
      ? (group.options.find((option) => option.value === selected[0])?.label ??
        (group.key === 'projectIds' && !props.catalogReady ? '正在读取' : '已失效'))
      : undefined
}
async function remove(index: number) {
  const chip = chips.value[index]
  if (!chip) return
  emit('update', chip.patch)
  await nextTick()
  const buttons = chipList.value?.querySelectorAll<HTMLButtonElement>('.filter-chip')
  const next = buttons?.[Math.min(index, buttons.length - 1)]
  const target = next ?? root.value?.querySelector<HTMLInputElement>('input[type=search]')
  target?.focus()
}
async function clear() {
  waitForSearch.cancel()
  search.value = ''
  emit('clear')
  await nextTick()
  root.value?.querySelector<HTMLInputElement>('input[type=search]')?.focus()
}
</script>

<template>
  <div ref="root" role="search" class="work-filter-panel" :class="{ embedded }" aria-label="筛选 Spec">
    <div class="filter-main">
      <div class="search-field">
        <label :for="id + '-search'" class="search-label">搜索</label>
        <div class="search-control">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" stroke="currentColor" stroke-width="1.5" />
            <path d="m13 13 4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
          <Input
            :id="id + '-search'"
            type="search"
            name="q"
            :model-value="search"
            :aria-describedby="id + '-hint'"
            placeholder="搜索标题、工程、路径、下一步或阻塞"
            class="work-search"
            autocorrect="off"
            autocapitalize="none"
            :spellcheck="false"
            @update:model-value="updateSearch"
            @keydown.enter="searchOnEnter"
          />
        </div>
      </div>
      <Collapsible v-model:open="filtersOpen" class="filter-picker">
        <CollapsibleTrigger v-if="!desktopFilters" as-child>
          <Button type="button" variant="outline" class="filter-options-toggle">
            <ListFilter :size="16" aria-hidden="true" />
            {{ filtersOpen ? '收起筛选条件' : '展开筛选条件' }}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent class="filter-selects">
          <FilterPopover
            v-for="group in groups"
            :key="group.key"
            v-model:search="groupSearch[group.key]"
            v-model:only-selected="groupOnlySelected[group.key]"
            :label="group.label"
            :summary="summary(group)"
            :count="query[group.key].length"
            :total-count="group.options.length"
            clearable
            @clear="emit('update', { [group.key]: [] })"
          >
            <div v-if="!group.options.length" class="option-empty">{{ catalogReady ? '暂无可选工程' : '尚未读取工程' }}</div>
            <div v-else-if="!visibleGroupOptions(group).length" class="option-empty">没有匹配的{{ group.label }}</div>
            <label
              v-for="option in visibleGroupOptions(group)"
              :key="option.value"
              :for="`${id}-${group.key}-${option.value}`"
              class="filter-option"
              :class="{ checked: (query[group.key] as string[]).includes(option.value) }"
            >
              <Checkbox
                :id="`${id}-${group.key}-${option.value}`"
                :model-value="(query[group.key] as string[]).includes(option.value)"
                @update:model-value="emit('toggle', group.key, option.value, $event === true)"
              />
              <span>{{ option.label }}</span>
            </label>
          </FilterPopover>
          <FilterPopover
            label="更多条件"
            :count="extraCount"
            :clearable="extraCount > 0"
            @clear="
              emit('update', {
                activity: 'active',
                includeClosed: false,
                sourceProblemsOnly: false,
                needsReconfirmation: false
              })
            "
          >
            <fieldset class="scope-options">
              <legend :id="id + '-activity'">启用范围</legend>
              <RadioGroup
                :model-value="query.activity"
                :aria-labelledby="id + '-activity'"
                class="scope-radio-group"
                @update:model-value="emit('update', { activity: $event as WorkQuery['activity'] })"
              >
                <label
                  v-for="option in [
                    { value: 'active', label: '启用记录' },
                    { value: 'inactive', label: '停用记录' },
                    { value: 'all', label: '全部记录' }
                  ]"
                  :key="option.value"
                  :for="`${id}-${option.value}`"
                  class="filter-option"
                >
                  <RadioGroupItem :id="`${id}-${option.value}`" :value="option.value" />
                  <span>{{ option.label }}</span>
                </label>
              </RadioGroup>
            </fieldset>
            <div class="extra-options">
              <label :for="id + '-closed'" class="filter-option">
                <Checkbox
                  :id="id + '-closed'"
                  :model-value="query.includeClosed"
                  @update:model-value="emit('update', { includeClosed: $event === true })"
                />
                <span>显示已完成／已取消</span>
              </label>
              <label :for="id + '-source'" class="filter-option">
                <Checkbox
                  :id="id + '-source'"
                  :model-value="query.sourceProblemsOnly"
                  @update:model-value="emit('update', { sourceProblemsOnly: $event === true })"
                />
                <span>仅来源异常</span>
              </label>
              <label :for="id + '-reconfirmation'" class="filter-option">
                <Checkbox
                  :id="id + '-reconfirmation'"
                  :model-value="query.needsReconfirmation"
                  @update:model-value="emit('update', { needsReconfirmation: $event === true })"
                />
                <span>新版待确认（含已完成）</span>
              </label>
            </div>
          </FilterPopover>
        </CollapsibleContent>
      </Collapsible>
    </div>
    <div v-if="chips.length" ref="chipList" class="selected-filters" aria-label="已选条件">
      <span class="selected-label">已选</span>
      <Button
        v-for="(chip, index) in chips"
        :key="chip.key"
        type="button"
        variant="outline"
        size="xs"
        class="filter-chip"
        :class="{ missing: chip.missing }"
        :aria-label="`移除${chip.label}`"
        @click="remove(index)"
      >
        <span>{{ chip.label }}</span>
        <span aria-hidden="true">×</span>
      </Button>
      <Button type="button" variant="ghost" class="clear-filters" @click="clear">清空条件</Button>
    </div>
    <p :id="id + '-hint'" class="filter-hint">
      条件实时生效
      <span v-if="!chips.length">· 默认显示启用且未关闭的记录</span>
    </p>
  </div>
</template>

<style scoped>
.work-filter-panel {
  background: #fff;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  padding: 16px;
  margin-bottom: 14px;
  min-width: 0;
}
.work-filter-panel.embedded {
  border: 0;
  border-radius: 0;
  margin: 0;
}
.filter-main {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px 16px;
}
.search-field {
  flex: 1 1 280px;
  min-width: 0;
}
.search-label {
  display: block;
  margin-bottom: 6px;
  color: #555d6a;
  font-size: 12px;
  font-weight: 500;
}
.search-control {
  position: relative;
}
.search-control > svg {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
.work-search {
  width: 100%;
  height: var(--workbench-field-height);
  min-height: var(--workbench-field-height);
  font-size: var(--workbench-field-font);
  padding-left: 33px;
  background: #fafbfc;
  border-color: var(--yss-colors-border-control);
}
@media (min-width: 720px) and (pointer: fine) {
  .search-control > svg { left: 8px; width: 14px; height: 14px; }
  .work-search { padding-left: 28px; }
}
.filter-picker {
  min-width: 0;
}
.filter-selects {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.filter-option {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 8px;
  border-radius: 6px;
  cursor: pointer;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.filter-option:hover,
.filter-option:focus-within {
  background: #f4f6fa;
}
.filter-option.checked {
  color: #315dcf;
  background: #f3f6ff;
}
.filter-option :is([data-slot="checkbox"], [data-slot="radio-group-item"]) {
  flex: none;
}
.scope-radio-group {
  gap: 0;
}
.filter-option > span {
  min-width: 0;
}
.scope-options {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.scope-options legend {
  padding: 6px 8px 3px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.extra-options {
  border-top: 1px solid #edf0f4;
  margin-top: 6px;
  padding-top: 6px;
}
.option-empty {
  padding: 16px 8px;
  color: var(--brand-color-text-secondary);
}
.selected-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  border-top: 1px solid #edf0f4;
  margin-top: 13px;
  padding-top: 12px;
  min-width: 0;
}
.selected-label {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  margin-right: 2px;
}
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-width: 0;
  border: 1px solid #dce5fa;
  border-radius: 6px;
  background: #f3f6ff;
  color: #4564a4;
  padding: 3px 7px;
  text-align: left;
  font-size: 11px;
  line-height: 1.6;
}
.filter-chip > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.filter-chip > span:last-child {
  flex: none;
  font-size: 15px;
  line-height: 1;
}
.filter-chip:hover {
  border-color: #9fb5e9;
  background: #eaf0ff;
}
.filter-chip.missing {
  color: #96601e;
  background: #fff8ec;
  border-color: #ecd6b3;
}
.clear-filters {
  height: 26px;
  min-height: 26px;
  padding: 0 6px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
.filter-hint {
  margin-top: 10px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
@media (width < 720px) {
  .work-filter-panel {
    padding: 12px;
  }
  .search-field {
    flex-basis: 100%;
  }
  .work-search {
    min-height: 44px;
    font-size: 16px;
  }
  .filter-picker {
    flex-basis: 100%;
  }
  .filter-options-toggle {
    min-height: 44px;
  }
  .filter-selects {
    gap: 7px;
    margin-top: 8px;
  }
  .filter-selects[hidden] {
    display: none;
  }
  .filter-option,
  .filter-chip,
  .clear-filters {
    min-height: 44px;
  }
  .filter-chip {
    min-height: 36px;
  }
  .clear-filters {
    min-height: 40px;
  }
  .filter-hint {
    line-height: 1.7;
  }
}
@media (max-height: 680px), (width < 820px) {
  .work-filter-panel.embedded { padding: 6px 10px; }
  .filter-main, .filter-selects { gap: 6px; }
  .search-field { display: flex; align-items: center; gap: 8px; flex-basis: 280px; }
  .search-label { margin: 0; }
  .search-control { flex: 1; min-width: 0; }
  .filter-hint { margin-top: 4px; }
  .filter-picker:has(.filter-options-toggle[aria-expanded='false']) { flex-basis: auto; }
}
</style>
