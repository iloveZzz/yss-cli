<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AlertTriangle, ArrowRight, CircleCheck, ListTodo } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { contentReminders } from '@/services/workbench-content'
import { hiddenScopeSummary, type WorkbenchHomeSummary } from '@/services/workbench-home'
import type { WorkbenchOverview } from '@/services/workbench-read'
import AiAttentionPanel from './AiAttentionPanel.vue'
import ContentAttention from './ContentAttention.vue'

type InboxDomain = 'ai' | 'spec'

const props = defineProps<{
  reminders: WorkbenchOverview['reminders']
  aiAttention?: WorkbenchHomeSummary['aiAttention']
  aiLoaded?: boolean
  aiLoading?: boolean
  aiError?: string
  readyRefreshing?: boolean
  readyRefreshFailed?: boolean
  projectId?: string
}>()

const emit = defineEmits<{
  retryAi: []
}>()

const route = useRoute()
const router = useRouter()
const headingId = useId()

const specTotal = computed(() =>
  contentReminders(undefined).reduce((sum, group) => sum + (props.reminders[group.id]?.total ?? 0), 0),
)
const aiItems = computed(() => props.aiAttention?.items.filter(item => !item.reminderDismissed) ?? [])
const aiTotal = computed(() => props.aiAttention?.undismissedTotal ?? aiItems.value.length)
const hasAnyAttention = computed(
  () => specTotal.value > 0 || aiTotal.value > 0 || !!props.readyRefreshing,
)

const hiddenGlobal = computed(() => props.aiAttention?.scopedHiddenGlobalCount ?? 0)
const hiddenOther = computed(() => props.aiAttention?.scopedHiddenOtherCount ?? 0)
const hasHiddenScopeItems = computed(() => Boolean(props.projectId && (hiddenGlobal.value > 0 || hiddenOther.value > 0)))
const hiddenScopeCopy = computed(() => hiddenScopeSummary(hiddenGlobal.value, hiddenOther.value, ' AI 待办'))

function parseDomain(value: unknown): InboxDomain | undefined {
  return value === 'ai' || value === 'spec' ? value : undefined
}

const defaultDomain = computed<InboxDomain>(() => {
  if (aiTotal.value > 0) return 'ai'
  if (specTotal.value > 0 || props.readyRefreshing) return 'spec'
  return 'spec'
})

const selected = shallowRef<InboxDomain>(parseDomain(route.query.inbox) ?? defaultDomain.value)
const userTouched = shallowRef(Boolean(parseDomain(route.query.inbox)))

const activeSpecCategory = shallowRef(
  typeof route.query.attention === 'string' && route.query.attention ? route.query.attention : 'decision',
)
const activeSpecLabel = shallowRef('内容待办')

function onSpecCategoryChange(categoryId: string, label: string) {
  activeSpecCategory.value = categoryId
  activeSpecLabel.value = label
}

watch(
  () => route.query.inbox,
  (val) => {
    const next = parseDomain(val)
    userTouched.value = Boolean(next)
    selected.value = next ?? defaultDomain.value
  },
)

watch(
  [aiTotal, specTotal, () => props.readyRefreshing],
  ([nextAi, nextSpec, refreshing]) => {
    if (userTouched.value) return
    if (selected.value === 'ai' && nextAi === 0 && (nextSpec > 0 || refreshing)) {
      selected.value = 'spec'
    } else if (selected.value === 'spec' && nextSpec === 0 && !refreshing && nextAi > 0) {
      selected.value = 'ai'
    }
  },
  { immediate: true },
)

function selectDomain(value: string | number) {
  if (value !== 'ai' && value !== 'spec') return
  if (selected.value === value) return
  selected.value = value
  userTouched.value = true
  void router.replace({ query: { ...route.query, inbox: value } })
}

const specFilterLink = computed(() => ({
  path: '/specs',
  query: {
    reminder: activeSpecCategory.value,
    progressBasis: 'effective',
    showClosed: 'true',
    project: props.projectId,
  },
}))
</script>

<template>
  <section v-if="!hasAnyAttention" class="home-status" :aria-labelledby="headingId">
    <div class="home-status-row">
      <AlertTriangle v-if="aiError" class="home-status-icon is-warning" aria-hidden="true" />
      <CircleCheck v-else class="home-status-icon" aria-hidden="true" />
      <div class="home-status-copy">
        <h2 :id="headingId">需要我处理</h2>
        <p v-if="aiError">
          暂无 Spec 待办；AI 待办读取失败（{{ aiError }}）
        </p>
        <p v-else>
          暂无 AI 审批与 Spec 待办
          <template v-if="hasHiddenScopeItems">
            · {{ hiddenScopeCopy }}
          </template>
        </p>
      </div>
      <div class="status-links">
        <Button v-if="aiError" type="button" variant="outline" size="sm" :disabled="aiLoading" @click="emit('retryAi')">
          重试 AI 待办
        </Button>
        <RouterLink v-if="hasHiddenScopeItems" to="/workbench" class="home-status-link">
          切回总览 <ArrowRight aria-hidden="true" />
        </RouterLink>
        <RouterLink to="/bots" class="home-status-link">
          Bot 总览 <ArrowRight aria-hidden="true" />
        </RouterLink>
        <RouterLink :to="{ path: '/specs', query: { project: projectId } }" class="home-status-link">
          查看 Spec <ArrowRight aria-hidden="true" />
        </RouterLink>
      </div>
    </div>
  </section>

  <section
    v-else
    class="panel home-primary-panel unified-inbox"
    :aria-labelledby="headingId"
    data-glass-surface
  >
    <Tabs class="unified-inbox-tabs" :model-value="selected" activation-mode="manual" @update:model-value="selectDomain">
      <div class="home-panel-heading unified-inbox-heading">
        <div class="home-panel-title">
          <span class="home-panel-icon"><ListTodo :size="17" aria-hidden="true" /></span>
          <h2 :id="headingId">需要我处理</h2>
          <TabsList class="inbox-domain-switch" aria-label="待办领域切换">
            <TabsTrigger value="ai" class="inbox-domain-btn">
              <span>AI 审批与协同</span>
              <Badge variant="secondary" class="tab-count">{{ aiTotal }}</Badge>
            </TabsTrigger>
            <TabsTrigger value="spec" class="inbox-domain-btn">
              <span>Spec 待办</span>
              <Badge variant="secondary" class="tab-count">{{ specTotal }}</Badge>
            </TabsTrigger>
          </TabsList>
        </div>

        <RouterLink
          v-if="selected === 'ai'"
          to="/bots"
          class="home-panel-link"
          aria-label="进入 Bot 总览"
        >
          进入 Bot 总览 <ArrowRight :size="14" aria-hidden="true" />
        </RouterLink>
        <RouterLink
          v-else
          :to="specFilterLink"
          class="home-panel-link"
          :aria-label="`查看筛选列表 · ${activeSpecLabel}`"
        >
          查看筛选列表 <ArrowRight :size="14" aria-hidden="true" />
        </RouterLink>
      </div>

      <TabsContent value="ai" class="unified-inbox-content min-w-0">
        <AiAttentionPanel
          :items="aiItems"
          :total="aiTotal"
          :scoped-hidden-global-count="hiddenGlobal"
          :scoped-hidden-other-count="hiddenOther"
          :project-id="projectId"
          :error="aiError"
          :loading="aiLoading"
          @retry="emit('retryAi')"
        />
      </TabsContent>
      <TabsContent value="spec" class="unified-inbox-content min-w-0">
        <ContentAttention
          :reminders="reminders"
          :ready-refreshing="readyRefreshing"
          :ready-refresh-failed="readyRefreshFailed"
          :project-id="projectId"
          embedded
          @active-category="onSpecCategoryChange"
        />
      </TabsContent>
    </Tabs>
  </section>
</template>

<style scoped>
.unified-inbox {
  min-inline-size: 0;
}
.unified-inbox-tabs {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  gap: 0;
  min-inline-size: 0;
  min-block-size: 0;
}
.unified-inbox-tabs > .unified-inbox-content[data-state='active'] {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.unified-inbox .home-panel-heading.unified-inbox-heading {
  gap: 6px 12px;
  padding-block-end: 6px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.unified-inbox .inbox-domain-switch {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  block-size: auto;
  gap: 4px;
  margin-inline-start: 4px;
  padding: 2px;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
  background: color-mix(in srgb, var(--brand-color-bg-layout) 72%, transparent);
}
.unified-inbox .inbox-domain-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  min-block-size: 26px;
  block-size: auto;
  padding: 2px 8px;
  border: 0;
  border-radius: var(--brand-border-radius-sm);
  background: transparent;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  box-shadow: none;
  cursor: pointer;
}
.unified-inbox .inbox-domain-btn[data-state='active'] {
  color: var(--yss-color-primary-control-active);
  background: var(--brand-color-bg-container);
  font-weight: 600;
  box-shadow: 0 1px 2px color-mix(in srgb, #19263e 8%, transparent);
}
.unified-inbox .inbox-domain-btn:focus-visible {
  outline: 2px solid var(--yss-color-primary-control-active);
  outline-offset: 1px;
}
.home-status-icon.is-warning {
  color: var(--workbench-warning, #85531b);
  background: var(--workbench-warning-bg, #fff5e4);
}
.status-links {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
@media (width < 720px), (pointer: coarse) {
  .unified-inbox .inbox-domain-btn {
    min-block-size: var(--yss-control-min-height, 44px);
    padding-inline: 10px;
  }
}
@media (forced-colors: active) {
  .unified-inbox .inbox-domain-switch {
    border-color: CanvasText;
  }
  .unified-inbox .inbox-domain-btn[data-state='active'] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}
</style>
