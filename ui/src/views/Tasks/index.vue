<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Bot, Inbox, ListChecks } from '@lucide/vue'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { expired } from '@/services/workbench'
import AcceptanceBoard from './components/AcceptanceBoard.vue'

const route = useRoute()
const router = useRouter()
const tabs = [
  { value: 'scope', label: '需求与验收', icon: ListChecks },
  { value: 'team', label: 'Bot 执行', icon: Bot },
  { value: 'inbox', label: '需要我决定', icon: Inbox },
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
          <TabsTrigger v-for="tab in tabs" :key="tab.value" :value="tab.value">
            <component :is="tab.icon" />{{ tab.label }}
            <span class="total" :title="tab.value === 'inbox' ? '本版待决事项和其他规格可见任务异常，不含个人提醒' : tab.value === 'scope' ? '本版有效验收条款数' : '跨规格交付任务数，含本人处理'">
              {{ totals?.[tab.value] ?? placeholder }}
            </span>
          </TabsTrigger>
        </TabsList>
      </div>
    </AcceptanceBoard>
  </Tabs>
</template>

<style scoped>
.task-page { display:flex; flex:1; flex-direction:column; min-width:0; min-height:min-content; gap:12px; }
.task-nav { container-type:inline-size; }
.task-tabs[data-slot] { max-width:100%; overflow:auto; scrollbar-width:none; padding:0; border-radius:0; height:auto; width:100%; gap:20px; justify-content:flex-start; background:none; border-bottom:1px solid var(--yss-colors-border); }
.task-tabs :deep([data-slot=tabs-trigger]) { flex:none; background:none; box-shadow:none; border:0; border-radius:0; min-height:40px; padding-inline:3px; font-size:14px; }
.total { font-variant-numeric:tabular-nums; padding:1px 5px; border-radius:5px; font-size:11px; color:var(--yss-color-primary-control-active); background:var(--yss-colors-primary-bg); }
@media (width < 720px), (pointer: coarse) {
  .task-tabs :deep([data-slot=tabs-trigger]), .task-page :deep([data-slot=select-trigger]) { min-height:44px; }
}
@media (width < 720px) {
  .task-tabs[data-slot] { gap:8px; }
}
@container (width < 380px) {
  .task-tabs[data-slot] { gap:4px; }
  .task-tabs :deep([data-slot=tabs-trigger]) { gap:3px; font-size:13px; }
}
@container (width < 334px) {
  .task-tabs :deep(svg) { display:none; }
}
@container (width < 284px) {
  .task-tabs :deep([data-slot=tabs-trigger]) { flex:1; flex-direction:column; gap:1px; min-height:50px; }
}
</style>
