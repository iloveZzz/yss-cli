<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Columns3, History, Inbox, ListChecks } from '@lucide/vue'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { expired } from '@/services/workbench'
import AcceptanceBoard from './components/AcceptanceBoard.vue'

const route = useRoute()
const router = useRouter()
const tabs = [
  { value: 'scope', label: '需求与验收', compact:'需求', icon: ListChecks },
  { value: 'board', label: '任务看板', compact:'看板', icon: Columns3 },
  { value: 'team', label: '执行记录', compact:'执行', icon: History },
  { value: 'inbox', label: '我的事项', compact:'事项', icon: Inbox },
] as const
const view = computed(() => tabs.find(t => t.value === route.query.view)?.value ?? (route.query.work ? 'team' : 'scope'))

function selectView(value: string | number) {
  const next = tabs.find(t => t.value === value)?.value
  if (!next || next === view.value) return
  void router.push({ query: { ...route.query, view: next, work: undefined, request: undefined } })
}
</script>

<template>
  <Tabs v-if="!expired" as="section" class="task-page" :model-value="view" activation-mode="manual" @update:model-value="selectView">
    <AcceptanceBoard active :view="view" v-slot="{ totals, placeholder }">
      <div class="task-nav">
        <TabsList class="task-tabs" aria-label="任务视图" moving-indicator>
          <TabsTrigger v-for="tab in tabs.filter(t=>t.value!=='inbox' || view==='inbox' || !!totals?.inbox)" :key="tab.value" :value="tab.value" :aria-label="(tab.value==='inbox' && totals?.inbox ? '需要我决定' : tab.label) + (tab.value==='team' || tab.value==='board' || (tab.value==='inbox' && !totals?.inbox) ? '' : ' ' + (totals?.[tab.value] ?? placeholder))">
            <component :is="tab.icon" /><span class="normal">{{ tab.value==='inbox' && totals?.inbox ? '需要我决定' : tab.label }}</span><span class="compact">{{ tab.value==='inbox' && totals?.inbox ? '待决定' : tab.compact }}</span>
            <span v-if="tab.value==='scope' || (tab.value==='inbox' && totals?.inbox)" class="total" :title="tab.value === 'inbox' ? '待我决定的事项，不含个人提醒与人工跟进' : '当前规格的需求数'">
              {{ totals?.[tab.value] ?? placeholder }}
            </span>
          </TabsTrigger>
        </TabsList>
      </div>
    </AcceptanceBoard>
  </Tabs>
</template>

<style scoped>
.task-page {
  display:flex; flex:1; flex-direction:column; min-width:0; min-height:min-content; gap:12px;
  /* Overlay scrollbars paint inside the scrollport even with scrollbar-gutter: stable. */
  padding-inline-end:calc(var(--workbench-scrollbar-size) + 8px);
}
.task-nav { container-type:inline-size; flex:1 1 475px; min-width:0; }
.task-tabs[data-slot] { max-width:100%; overflow:auto; scrollbar-width:none; padding:0; border-radius:0; height:auto; width:100%; gap:20px; justify-content:flex-start; background:none; border:0; }
.task-tabs :deep([data-slot=tabs-trigger]) { flex:none; background:none; box-shadow:none; border:0; border-radius:0; min-height:40px; padding-inline:3px; font-size:14px; }
.total { font-variant-numeric:tabular-nums; padding:1px 5px; border-radius:5px; font-size:11px; color:var(--yss-color-primary-control-active); background:var(--yss-colors-primary-bg); }
@media (width < 720px), (pointer: coarse) {
  .task-tabs :deep([data-slot=tabs-trigger]), .task-page :deep([data-slot=select-trigger]) { min-height:44px; }
}
@media (width < 720px) {
  .task-tabs[data-slot] { gap:8px; }
  .task-page { gap:7px; }
}
@container task-navigation (width < 560px) {
  .task-nav { flex:1 1 0%; }
}
@container (width < 500px) {
  .task-tabs[data-slot] { gap:4px; }
  .task-tabs :deep([data-slot=tabs-trigger]) { gap:3px; font-size:13px; }
}
@container (width < 406px) {
  .task-tabs :deep(svg) { display:none; }
}
.compact { display:none; }
@container (width < 365px) {
  .normal { display:none; }
  .compact { display:inline; }
  .task-tabs[data-slot] { gap:1px; }
  .total { padding-inline:3px; }
  .task-tabs :deep([data-slot=tabs-trigger]) { flex:1 1 auto; padding-inline:0; font-size:12px; gap:2px; min-height:44px; }
}
@container (width < 162px) {
  .task-tabs :deep([data-slot=tabs-trigger]:first-of-type .total) { display:none; }
}
@container (width < 117px) {
  .total { display:none; }
}
</style>
