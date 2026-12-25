<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FolderOpen, RefreshCw } from '@lucide/vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useWorkbenchCatalog, useWorkbenchRefreshAction } from '@/hooks/useWorkbenchReads'
import { useProjectScope } from '@/hooks/useProjectScope'
import { expired } from '@/services/workbench'
import IssueList from './IssueList.vue'
import Requests from './MergeRequests.vue'
import type { MergeRequestOrder, MergeRequestListStatus } from '@/services/workbench-merge-requests'

const route = useRoute()
const router = useRouter()
const { catalog } = useWorkbenchCatalog()
const { projectId } = useProjectScope()
const refresh = useWorkbenchRefreshAction()
const requests = ref<InstanceType<typeof Requests>>()
const tabs = [{ value: 'issues', label: '议题' }, { value: 'merges', label: 'PR/MR' }] as const
const platforms = [{ value: '', label: '全部平台' }, { value: 'github', label: 'GitHub' }, { value: 'gitlab', label: 'GitLab' }]
const view = computed(() => route.query.view === 'merges' ? 'merges' : 'issues')
const platform = computed(() => platforms.find(p => p.value === route.query.platform)?.value ?? '')
const projects = computed(() => {
  const options = (catalog.value?.projects ?? []).filter(p => p.active).map(p => ({ value: p.id, label: p.name }))
  if (projectId.value && !options.some(p => p.value === projectId.value))
    options.push({ value: projectId.value, label: '所选工程' })
  return [{ value: '', label: '全部工程' }, ...options]
})
const searches = reactive({ issues: '', merges: '' })
const issueFilter = reactive({ state: 'open', repo: '', collapsed: true, order: 'updated' })
const mrFilter = reactive({ state: 'open' as MergeRequestListStatus, repo: '', collapsed: true, order: 'updated' as MergeRequestOrder })
const count = ref<number>()
watch([view, () => route.query.q], ([tab, q]) => {
  searches[tab] = typeof q === 'string' ? q : ''
}, { immediate: true })
watch([platform, projectId], () => {
  issueFilter.repo = mrFilter.repo = ''
})
watch([view, platform, projectId, expired], () => { count.value = undefined })

function selectView(value: string | number) {
  const next = tabs.find(t => t.value === value)?.value
  if (!next || next === view.value) return
  void router.push({ query: { ...route.query, view: next, q: searches[next] || undefined } })
}
function scope(key: 'platform' | 'project', value: string) {
  void router.push({ query: { ...route.query, [key]: value || undefined } })
}
</script>

<template>
  <section v-if="!expired" class="repository-page">
    <header class="repository-heading">
      <h1>仓库</h1>
      <div class="platforms" role="group" aria-label="平台">
        <button v-for="p in platforms" :key="p.value" type="button" :aria-pressed="platform === p.value" @click="scope('platform', p.value)">
          <svg v-if="p.value" aria-hidden="true" viewBox="0 0 24 24">
            <path v-if="p.value === 'gitlab'" d="M2 14 5 3l3 7h8l3-7 3 11-10 8zM2 14l6-4 4 12 4-12 6 4" />
            <path v-else d="M9 22v-4c-4 1-4-2-6-3m12 7v-4l-1-2c4 0 7-2 7-7l-1-3V2l-5 2H9L4 2v4L3 9c0 5 3 7 7 7l-1 2" />
          </svg>
          {{ p.label }}
        </button>
      </div>
      <SingleSelect aria-label="工程" class="project-choice" :options="projects" :model-value="projectId ?? ''" @update:model-value="scope('project', $event)" />
      <div class="repository-actions">
        <Button v-if="view === 'merges'" variant="outline" @click="requests?.showSources()"><FolderOpen />仓库来源</Button>
        <Button variant="outline" :disabled="refresh.disabled.value || refresh.busy.value" @click="refresh.refresh()"><RefreshCw />刷新</Button>
      </div>
    </header>
    <Tabs class="repository-body" :model-value="view" activation-mode="manual" @update:model-value="selectView">
      <TabsList class="repository-tabs" aria-label="仓库视图" moving-indicator>
        <TabsTrigger v-for="tab in tabs" :key="tab.value" :value="tab.value">
          {{ tab.label }}<span v-if="view === tab.value && count !== undefined" class="total">{{ count }}</span>
        </TabsTrigger>
      </TabsList>
      <TabsContent :value="view" class="repository-content">
        <Requests v-if="view === 'merges'" ref="requests" :filters="mrFilter" :platform="platform" @count="count = $event" @search="searches[view] = $event" />
        <IssueList v-else :platform="platform"
          :filters="issueFilter" @count="count = $event" @search="searches[view] = $event" />
      </TabsContent>
    </Tabs>
  </section>
</template>

<style scoped>
.repository-page, .repository-body, .repository-content { display:flex; flex:1; flex-direction:column; min-width:0; min-height:min-content; gap:12px; }
.repository-heading,.platforms,.platforms button,.repository-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.repository-heading h1 { font-size:24px; font-weight:650; }
.platforms { padding:2px; gap:2px; border:1px solid var(--yss-colors-border); border-radius:9px; background:var(--brand-color-fill-secondary); }
.platforms button { justify-content:center; border-radius:6px; padding:3px 9px; min-height:25px; font-size:12px; gap:5px; color:var(--brand-color-text-secondary); }
.platforms button:hover { color:var(--brand-color-text); }
.platforms button[aria-pressed=true] { color:var(--brand-color-text); background:var(--brand-color-bg-elevated); font-weight:600; box-shadow:0 1px 4px #0002; }
.platforms svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linejoin:round; stroke-linecap:round; }
.project-choice { width:clamp(112px,16vw,220px); }
.repository-actions { margin-inline-start:auto; gap:6px; }
.repository-tabs[data-slot] { max-width:100%; overflow:auto; scrollbar-width:none; padding:0; border-radius:0; height:auto; width:100%; gap:20px; justify-content:flex-start; background:none; border-bottom:1px solid var(--yss-colors-border); }
.repository-tabs :deep([data-slot=tabs-trigger]) { flex:none; background:none; box-shadow:none; border:0; border-radius:0; min-height:40px; padding-inline:3px; font-size:14px; }
.total { padding:1px 5px; border-radius:5px; font-size:11px; color:var(--yss-color-primary-control-active); background:var(--yss-colors-primary-bg); }
@media (width < 720px), (pointer: coarse) {
  .platforms button,.repository-tabs :deep([data-slot=tabs-trigger]),.repository-page :deep([data-slot=select-trigger]),.repository-actions :deep(button) { min-height:44px; }
}
@media (width < 720px) {
  .repository-heading { gap:6px; }
  .repository-heading h1 { font-size:20px; }
  .platforms { order:3; width:100%; }
  .platforms button { flex:1; padding-inline:2px; }
  .repository-tabs[data-slot] { gap:8px; justify-content:flex-start; }
}
</style>
