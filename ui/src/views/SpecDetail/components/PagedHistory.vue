<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { RotateCcw, Search, X } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import HistoryList from '@/components/HistoryList.vue'
import {
  getHistory,
  type HistoryCategoryFilter,
  type HistoryCounts
} from '@/services/workbench-platform'
import { HISTORY_FILTER_TABS } from '@/services/workbench-history'
import { errorMessage, type ChangeEvent, type Stage } from '@/services/workbench'

const props = defineProps<{ specId: string }>()

const emit = defineEmits<{
  openQuestion: [questionId: string]
  openConfirmation: []
  openLifecycle: [stage?: Stage | null]
}>()

const events = shallowRef<ChangeEvent[]>([])
const total = shallowRef(0)
const counts = shallowRef<HistoryCounts>({
  all: 0,
  confirmation: 0,
  question: 0,
  lifecycle: 0,
  spec: 0,
  visit: 0
})
const category = shallowRef<HistoryCategoryFilter>('all')
const includeVisits = shallowRef(false)
const searchInput = shallowRef('')
const appliedQuery = shallowRef('')
const pending = shallowRef<'replace' | 'append'>()
const error = shallowRef('')

let controller: AbortController | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined

onBeforeUnmount(() => {
  controller?.abort()
  if (searchTimer) clearTimeout(searchTimer)
})

const hasActiveFilter = computed(
  () => category.value !== 'all' || appliedQuery.value.trim().length > 0
)

const emptyText = computed(() => {
  if (hasActiveFilter.value) return '当前筛选条件下没有匹配的变更记录。'
  if (!includeVisits.value && counts.value.visit > 0) {
    return `暂无业务变更记录（另有 ${counts.value.visit} 条访问记录已隐藏）。`
  }
  return '暂无个人变更记录，接入前过程尚未记录。'
})

async function read(append = false) {
  if (append && pending.value) return
  controller?.abort()
  const request = new AbortController()
  controller = request
  const specId = props.specId
  pending.value = append ? 'append' : 'replace'
  error.value = ''
  try {
    const page = await getHistory(specId, append ? events.value.length : 0, 30, request.signal, {
      category: category.value,
      includeVisits: includeVisits.value,
      excludeTaskEvents: true,
      q: appliedQuery.value
    })
    if (request.signal.aborted || specId !== props.specId) return
    events.value = append ? [...events.value, ...page.items] : page.items
    total.value = page.total
    if (page.counts) counts.value = page.counts
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (controller === request && !request.signal.aborted) pending.value = undefined
  }
}

function selectCategory(next: HistoryCategoryFilter) {
  if (category.value === next) return
  category.value = next
  void read(false)
}

function updateIncludeVisits(checked: boolean | 'indeterminate') {
  const next = checked === true
  if (includeVisits.value === next) return
  includeVisits.value = next
  void read(false)
}

function updateSearch(value: string | number) {
  searchInput.value = String(value)
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    const trimmed = searchInput.value.trim()
    if (appliedQuery.value === trimmed) return
    appliedQuery.value = trimmed
    void read(false)
  }, 240)
}

function clearSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchInput.value = ''
  if (!appliedQuery.value) return
  appliedQuery.value = ''
  void read(false)
}

function resetFilters() {
  if (searchTimer) clearTimeout(searchTimer)
  searchInput.value = ''
  appliedQuery.value = ''
  category.value = 'all'
  void read(false)
}

watch(
  () => props.specId,
  () => {
    if (searchTimer) clearTimeout(searchTimer)
    pending.value = undefined
    events.value = []
    total.value = 0
    counts.value = { all: 0, confirmation: 0, question: 0, lifecycle: 0, spec: 0, visit: 0 }
    category.value = 'all'
    includeVisits.value = false
    searchInput.value = ''
    appliedQuery.value = ''
    void read(false)
  },
  { immediate: true }
)
</script>

<template>
  <p v-if="pending" role="status" class="sr-only">
    {{ pending === 'append' ? '正在加载更多历史…' : '正在读取变更历史…' }}
  </p>

  <Card class="panel gap-0 p-0 shadow-none" :aria-busy="!!pending">
    <div class="history-toolbar">
      <div class="history-filter-tabs" role="tablist" aria-label="变更类别筛选">
        <button
          v-for="tab in HISTORY_FILTER_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          class="history-filter-pill"
          :aria-selected="category === tab.id"
          @click="selectCategory(tab.id)"
        >
          <span>{{ tab.label }}</span>
          <span class="history-filter-count">{{ counts[tab.id] }}</span>
        </button>
      </div>

      <div class="history-toolbar-right">
        <div class="history-search-wrap">
          <Search class="history-search-icon size-3.5" aria-hidden="true" />
          <Input
            :model-value="searchInput"
            size="sm"
            class="history-search-input"
            placeholder="搜索问题号、范围、版本号…"
            aria-label="搜索变更历史"
            @update:model-value="updateSearch"
          />
          <button
            v-if="searchInput"
            type="button"
            class="history-search-clear"
            aria-label="清空搜索"
            @click="clearSearch"
          >
            <X class="size-3.5" />
          </button>
        </div>

        <label class="history-visit-toggle">
          <Checkbox
            :model-value="includeVisits"
            @update:model-value="updateIncludeVisits"
          />
          <span>
            显示访问记录
            <template v-if="counts.visit > 0">（{{ counts.visit }}）</template>
          </span>
        </label>
      </div>
    </div>

    <Alert v-if="error" class="notice error m-4" role="alert">
      {{ error }}
      <Button variant="outline" @click="read()">重试</Button>
    </Alert>

    <LoadingSkeleton
      v-if="pending === 'replace' && !events.length"
      variant="text"
      :rows="4"
      class="p-5"
    />

    <div v-else-if="!error || events.length" class="relative">
      <HistoryList
        :events="events"
        :empty-text="emptyText"
        @open-question="emit('openQuestion', $event)"
        @open-confirmation="emit('openConfirmation')"
        @open-lifecycle="emit('openLifecycle', $event)"
      >
        <template #empty-action>
          <div class="mt-3 flex flex-wrap justify-center gap-2">
            <Button v-if="hasActiveFilter" variant="outline" size="sm" @click="resetFilters">
              <RotateCcw class="size-3.5" />
              重置筛选
            </Button>
            <Button
              v-else-if="!includeVisits && counts.visit > 0"
              variant="outline"
              size="sm"
              @click="updateIncludeVisits(true)"
            >
              显示 {{ counts.visit }} 条访问记录
            </Button>
          </div>
        </template>
      </HistoryList>
      <LoadingIndicator :active="pending === 'replace'" placement="overlay" />
    </div>

    <div v-if="events.length < total" class="history-load-more">
      <Button variant="outline" size="sm" :disabled="!!pending" @click="read(true)">
        <LoadingIndicator :active="pending === 'append'" />
        {{ pending === 'append' ? '正在加载更多…' : '加载更多历史' }}（{{ events.length }} /
        {{ total }}）
      </Button>
    </div>
  </Card>
</template>

<style scoped>
.history-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 12px 20px;
  border-bottom: 1px solid #ebeef3;
  background: rgb(250 251 253 / 78%);
}

.history-filter-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.history-filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  transition:
    background-color var(--workbench-motion-fast, 130ms) ease,
    color var(--workbench-motion-fast, 130ms) ease,
    border-color var(--workbench-motion-fast, 130ms) ease;
}

.history-filter-pill:hover {
  background: #eef1f6;
  color: var(--brand-color-text);
}

.history-filter-pill[aria-selected='true'] {
  background: var(--yss-colors-primary-bg, #edf2ff);
  border-color: #cbd9fc;
  color: var(--yss-color-primary-control, #3e6ae1);
  font-weight: 600;
}

.history-filter-count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
}

.history-toolbar-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-left: auto;
}

.history-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 220px;
}

.history-search-icon {
  position: absolute;
  left: 9px;
  color: #8a919e;
  pointer-events: none;
}

.history-search-input {
  width: 100%;
  padding-left: 28px;
  padding-right: 26px;
}

.history-search-clear {
  position: absolute;
  right: 6px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #7c8491;
}

.history-search-clear:hover {
  background: #eceff4;
  color: var(--brand-color-text);
}

.history-visit-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.history-load-more {
  display: flex;
  justify-content: center;
  padding: 14px 20px 18px;
  border-top: 1px solid #f0f2f6;
}

@media (max-width: 720px) {
  .history-toolbar {
    padding: 12px 14px;
  }

  .history-toolbar-right {
    width: 100%;
    margin-left: 0;
  }

  .history-search-wrap {
    flex: 1;
    min-width: 180px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .history-filter-pill {
    transition: none;
  }
}
</style>
