<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { ArrowRight, CircleCheck, ListTodo } from '@lucide/vue'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { contentReminders } from '@/services/workbench-content'
import type { ReminderItem, WorkbenchOverview } from '@/services/workbench-read'
const props = defineProps<{
  reminders: WorkbenchOverview['reminders']
  readyRefreshing?: boolean
  readyRefreshFailed?: boolean
  projectId?: string
  embedded?: boolean
}>()
const emit = defineEmits<{
  activeCategory: [id: string, label: string]
}>()
const route = useRoute()
const router = useRouter()
const id = useId()
const categories = new Set(contentReminders(undefined).map((group) => group.id))
function category(value: unknown) {
  return typeof value === 'string' && categories.has(value) ? value : undefined
}
const selected = shallowRef(category(route.query.attention) ?? 'decision')
function select(kind: string | number) {
  if (typeof kind !== 'string' || !categories.has(kind)) return
  selected.value = kind
  void router.replace({ query: { ...route.query, attention: kind } })
}
const counts = computed(() =>
  contentReminders(undefined).map((group) => ({
    ...group,
    count: props.reminders[group.id]?.total ?? 0,
    refreshing: group.id === 'ready' && !!props.readyRefreshing
  })).filter(group => group.count || group.refreshing)
)
const selectedLabel = computed(() => counts.value.find((group) => group.id === selected.value)?.label ?? '内容待办')
const hasReminders = computed(() => counts.value.some((group) => group.count > 0 || group.refreshing))
const defaultCategory = computed(() => counts.value.find((group) => group.count || group.refreshing)?.id ?? 'decision')
const refreshing = computed(() => selected.value === 'ready' && !!props.readyRefreshing)
const readyStatus = computed(() =>
  refreshing.value ? (
    props.readyRefreshFailed ? '确认已保存，列表核对失败' : '确认已保存，正在更新列表'
  ) : ''
)
const preview = computed(() => props.reminders[selected.value])
const items = computed(() => preview.value?.items ?? [])
watch(
  () => route.query.attention,
  (value) => {
    const next = category(value)
    selected.value = counts.value.find(group => group.id === next)?.id ?? defaultCategory.value
  }
)
watch(
  counts,
  (value) => {
    if (!value.some((group) => group.id === selected.value))
      selected.value = defaultCategory.value
  },
  { immediate: true }
)
watch(
  [selected, selectedLabel],
  ([cat, label]) => {
    emit('activeCategory', cat, label)
  },
  { immediate: true }
)
function location(item: ReminderItem, questionId?: string) {
  if (item.round) return {
    path: `/specs/${item.specId}`,
    query: { return: route.fullPath, tab: 'lifecycle', team: '1', round: item.round, item: item.item, task: item.task?.id }
  }
  return {
    path: `/specs/${item.specId}`,
    query: {
      return: route.fullPath,
      tab: 'content',
      category: selected.value,
      questionId: questionId ?? item.questions[0]?.id,
      ...(item.needsReconfirmation ? { focus: 'materials' } : {})
    }
  }
}
</script>
<template>
  <p class="sr-only" role="status">{{ readyStatus }}</p>
  <section v-if="!hasReminders && !embedded" class="home-status" :aria-labelledby="id">
    <div class="home-status-row">
      <CircleCheck class="home-status-icon" aria-hidden="true" />
      <div class="home-status-copy">
        <h2 :id="id">内容待办</h2>
        <p>暂无内容待办</p>
      </div>
      <RouterLink :to="{ path: '/specs', query: { project: projectId } }" class="home-status-link">
        查看 Spec <ArrowRight aria-hidden="true" />
      </RouterLink>
    </div>
  </section>
  <div v-else-if="!hasReminders && embedded" class="embedded-attention-empty">
    <Empty class="attention-empty">
      <EmptyDescription>当前没有需要我处理的 Spec</EmptyDescription>
    </Empty>
    <div class="attention-footer embedded-empty-footer">
      <span class="muted">问题答复后由 Agent 继续回写</span>
      <RouterLink :to="{ path: '/specs', query: { project: projectId } }" class="home-panel-link">
        查看 Spec <ArrowRight :size="14" aria-hidden="true" />
      </RouterLink>
    </div>
  </div>
  <section
    v-else
    :class="embedded ? 'content-attention content-attention-embedded' : 'panel home-primary-panel content-attention'"
    :aria-labelledby="embedded ? undefined : id"
    :data-glass-surface="embedded ? undefined : ''"
  >
    <div v-if="!embedded" class="home-panel-heading">
      <div class="home-panel-title">
        <span class="home-panel-icon"><ListTodo :size="17" aria-hidden="true" /></span>
        <h2 :id="id">需要我处理</h2>
      </div>
      <RouterLink :to="{ path: '/specs', query: { reminder: selected, progressBasis: 'effective', showClosed: 'true', project: projectId } }"
        class="home-panel-link" :aria-label="`查看筛选列表 · ${selectedLabel}`">
        查看筛选列表 <ArrowRight :size="14" aria-hidden="true" />
      </RouterLink>
    </div>
    <Tabs class="home-tab-panel" :model-value="selected" activation-mode="manual" @update:model-value="select">
      <TabsList class="attention-filters home-tabs" aria-label="内容提醒类别">
        <TabsTrigger v-for="group in counts" :key="group.id" :value="group.id">
          {{ group.label }}
          <Badge v-if="!group.refreshing" variant="secondary" class="tab-count">{{ group.count }} 项</Badge>
        </TabsTrigger>
      </TabsList>
      <TabsContent v-for="group in counts" :key="group.id" :value="group.id" class="min-w-0">
        <p v-if="refreshing" class="muted px-4 py-3" aria-hidden="true">{{ readyStatus }}</p>
        <div v-if="items.length" class="scroll-frame">
          <div
            v-scroll-edges.frame
            class="table-scroll table-scroll-capped attention-table"
            tabindex="0"
            role="region"
            :aria-label="selectedLabel + '事项'"
          >
            <Table class="spec-table">
              <TableCaption class="sr-only">{{ selectedLabel }}事项</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Spec / 工程</TableHead>
                  <TableHead scope="col">待处理事项</TableHead>
                  <TableHead scope="col">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="item in items" :key="[item.specId, item.task?.id || item.questions[0]?.id || selected].join(':')">
                  <TableHead scope="row">
                    <RouterLink :to="location(item)" :title="item.sourcePath">
                      <MarkdownReading mode="summary" :source="item.title" />
                    </RouterLink>
                    <span class="row-sub">{{ item.projectName }}</span>
                  </TableHead>
                  <TableCell>
                    <ul v-if="item.questions.length" class="attention-questions">
                      <li v-for="question in item.questions" :key="question.id">
                        <RouterLink :to="location(item, question.id)">
                          <MarkdownReading mode="summary" :source="question.title" />
                        </RouterLink>
                        <Badge v-if="question.blocking" variant="outline" class="blocking-label">阻塞</Badge>
                      </li>
                    </ul>
                    <p v-else-if="item.task"><MarkdownReading mode="summary" :source="item.task.title" /></p>
                    <p v-else-if="item.pending">{{ item.pending }} 条验收条件待逐项签收</p>
                    <div v-else-if="item.needsReconfirmation">
                      <strong>新版待确认</strong>
                      <p class="muted">
                        {{ item.materialChange?.reason || '确认范围或采用材料已变化' }}
                      </p>
                      <p v-if="item.materialChange" class="row-sub break-all">{{ item.materialChange.target }}</p>
                    </div>
                    <p v-else class="muted">主规格已具备确认条件</p>
                    <RouterLink
                      v-if="item.count > item.questions.length && item.questions.length"
                      :to="location(item)"
                      class="more-questions"
                    >
                      查看其余 {{ item.count - item.questions.length }} 项
                    </RouterLink>
                  </TableCell>
                  <TableCell class="attention-action">
                    <RouterLink :to="location(item)" class="attention-row-link">
                      {{
                        item.task?.kind === 'adopt' ? '受理变更'
                          : item.task?.kind === 'close' ? '核对结案'
                          : selected === 'signoff' ? '逐项签收' : selected === 'ready'
                          ? (item.needsReconfirmation ? '核对新版' : '检查并确认')
                          : selected === 'writeback'
                            ? '核对回写'
                            : '处理事项'
                      }}
                      <ArrowRight :size="13" aria-hidden="true" />
                    </RouterLink>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
        <Empty v-if="!refreshing && !items.length" class="attention-empty">
          <EmptyDescription>当前没有{{ selectedLabel }}事项</EmptyDescription>
        </Empty>
      </TabsContent>
    </Tabs>
    <Collapsible class="reminder-help">
      <div class="attention-footer">
        <CollapsibleTrigger>提醒规则</CollapsibleTrigger>
        <div class="attention-footer-right">
          <p v-if="!refreshing && preview && preview.specTotal > 0" class="attention-preview-count">
            {{ items.length < preview.total ? `已显示 ${items.length} / ${preview.total} 项` : `共 ${preview.total} 项` }} · {{ preview.specTotal }} 份规格
          </p>
          <RouterLink
            :to="{ path: '/specs', query: { reminder: selected, progressBasis: 'effective', showClosed: 'true', project: projectId } }"
            class="home-panel-link"
          >
            查看完整列表 <ArrowRight :size="14" aria-hidden="true" />
          </RouterLink>
        </div>
      </div>
      <CollapsibleContent class="workbench-scroll reminder-help-copy" tabindex="0" role="region" aria-label="提醒规则">
        <p>
          仅列出当前需要你办理的事项。同一轮的多条签收合并为一项，进入后逐条决定。普通草稿、自动同步和等候 Agent 回写的答复不计入待办。
        </p>
      </CollapsibleContent>
    </Collapsible>
  </section>
</template>
<style scoped>
.content-attention { container: attention-panel / inline-size; }
.content-attention-embedded,
.embedded-attention-empty {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.embedded-empty-footer {
  border-block-start: 1px solid var(--yss-colors-border);
  padding-inline: var(--home-gutter);
  font-size: 12px;
}
.attention-table {
  flex: 1;
  min-block-size: 0;
  max-block-size: none;
  scroll-padding-block-start: var(--home-table-header-size);
}
.attention-table :deep(.spec-table) {
  min-inline-size: 400px;
  table-layout: fixed;
}
.attention-table :deep(thead th:first-child) { inline-size: 40%; }
.attention-table :deep(thead th:last-child) { inline-size: 130px; }
.attention-table :deep(:is(th, td)) { white-space: normal; overflow-wrap: anywhere; }
.attention-table :deep(tbody th > a) {
  display: block;
  font-size: 12px;
  font-weight: 600;
}
.attention-table :deep(td) { vertical-align: middle; }
@container attention-panel (inline-size < 400px) {
  .attention-table :deep(thead th:first-child) { inline-size: 132px; }
  .attention-table :deep(thead th:last-child) { inline-size: 114px; }
}
.attention-questions {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
}
.attention-questions li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 8px;
}
.attention-questions a {
  color: var(--yss-color-primary-control-active);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.blocking-label {
  flex: none;
  color: #9b5a0e;
  font-size: 10px;
}
.more-questions {
  display: inline-block;
  margin-top: 8px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
.attention-action {
  font-size: 12px;
  color: var(--yss-color-primary-control-active);
}
.attention-row-link {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 5px;
  min-block-size: 28px;
}
.attention-row-link svg { flex: none; }
.attention-action span { font-variant-numeric: tabular-nums; }
.attention-empty {
  flex: 1;
  min-block-size: 0;
  overflow: auto;
  border: 0;
  padding: 20px 12px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.reminder-help {
  flex: none;
  border-block-start: 1px solid var(--yss-colors-border);
  padding-inline: var(--home-gutter);
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
.reminder-help :deep([data-slot='collapsible-trigger']) { min-block-size: 32px; }
.attention-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 12px;
  padding-block: 3px;
}
.attention-footer-right {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
}
.attention-preview-count { font-variant-numeric: tabular-nums; }
.reminder-help-copy {
  max-block-size: 4rem;
  overflow-y: auto;
}
.reminder-help-copy:focus-visible { outline-offset: -2px; }
.reminder-help-copy p {
  max-inline-size: 68ch;
  padding-block: 2px 10px;
  line-height: 1.7;
}
@media (width < 720px), (pointer: coarse) {
  .attention-row-link {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
</style>
