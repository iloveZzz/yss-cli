<script setup lang="ts">
import { computed, defineAsyncComponent, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import type { ClauseTargetLink } from '@/services/workbench-clauses'
import { nextTeamAction, type TeamRoundSummary } from '@/services/workbench-team'
import RoundSummaryStrip from './components/RoundSummaryStrip.vue'
import SpecClausesPanel from './components/SpecClausesPanel.vue'
import TeamLifecyclePanel from './components/TeamLifecyclePanel.vue'
import { useProgressPilotCapability } from './progress-pilot/useProgressPilot'
import './components/detail-tabs.css'

const route = useRoute()
const router = useRouter()
const progressPilot = useProgressPilotCapability()
const ProgressPilotPanel = defineAsyncComponent(() => import('./progress-pilot/ProgressPilotPanel.vue'))
const clausesPanel = shallowRef<InstanceType<typeof SpecClausesPanel>>()
const specId = computed(() => String(route.params.teamSpecId))
const summary = shallowRef<TeamRoundSummary>()
watch(specId, () => { summary.value = undefined })
const next = computed(() => summary.value && nextTeamAction(summary.value))
const activeTab = computed(() => route.query.tab === 'clauses' || route.query.tab === 'analysis' ? route.query.tab : 'lifecycle')
const back = computed(() => typeof route.query.return === 'string' && /^\/specs\/[^/?#]+(?:\?|$)/.test(route.query.return) ? route.query.return : undefined)
const list = computed(() => {
  const target = back.value ? router.resolve(back.value).query.return : route.query.return
  return typeof target === 'string' && /^\/specs(?:\?|$)/.test(target) ? target : '/specs'
})
const pageActionsInToolbar = useDshPageActions(() =>
  activeTab.value === 'clauses'
    ? [{ id: 'refresh-clauses', label: '刷新条款', run: () => { void clausesPanel.value?.refresh() } }]
    : [],
)

function select(tab: string) {
  void router.replace({ query: { ...route.query, tab, analysis: undefined } })
}
function openTeamEvidence(link?: ClauseTargetLink) {
  void router.replace({ query: {
    ...route.query, tab: 'lifecycle', round: link?.roundId || route.query.round,
    item: link ? link.itemId || undefined : next.value?.item, task: link ? undefined : next.value?.task, stage: undefined,
  } })
}
</script>

<template>
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <WorkbenchBreadcrumb :title="summary ? '团队规格详情 · ' + summary.title : '团队规格详情'" :ancestors="[{ label: '规格管理', to: list }]" />
    <Badge v-if="summary" variant="secondary">{{ summary.online ? summary.label : '待核实' }}</Badge>
    <Badge v-if="summary?.review.length" variant="outline">证据待复核</Badge>
    <Button v-if="back" as-child size="sm" variant="outline" class="ml-auto">
      <RouterLink :to="back">返回规格详情</RouterLink>
    </Button>
  </div>
  <RoundSummaryStrip v-if="summary && next" :team="summary" :label="summary.label" :next="next.label" @follow="openTeamEvidence()" />
  <Tabs :model-value="activeTab" :unmount-on-hide="false" activation-mode="manual" @update:model-value="select(String($event))">
    <TabsList v-scroll-edges class="tabs spec-detail-tabs scroll-fade-x" aria-label="团队规格内容">
      <TabsTrigger value="lifecycle">团队生命周期
        <Badge v-if="summary?.pending" variant="secondary">待签 {{ summary.pending }}</Badge>
      </TabsTrigger>
      <TabsTrigger value="clauses">规则与验收</TabsTrigger>
      <TabsTrigger value="analysis">下一步与依据</TabsTrigger>
    </TabsList>
    <TabsContent value="clauses">
      <SpecClausesPanel v-if="activeTab === 'clauses'" ref="clausesPanel" :key="specId" :team-spec-id="specId"
        :hide-refresh-button="pageActionsInToolbar" @open-evidence="openTeamEvidence" />
    </TabsContent>
    <TabsContent value="analysis">
      <div v-if="summary && next" class="team-card mb-3">
        <h2>{{ next.label }}</h2>
        <p>{{ summary.holds[0]?.reason || summary.blockers[0] || summary.scope }}</p>
        <div class="inline-actions">
          <Button size="sm" @click="openTeamEvidence()">查看对应事项</Button>
          <Button size="sm" variant="outline" @click="router.replace({ query: { ...route.query, tab: 'lifecycle', stage: 'spec', item: undefined } })">查看八阶段依据</Button>
        </div>
      </div>
      <ProgressPilotPanel v-if="progressPilot && activeTab === 'analysis'" :key="specId" :spec-id="specId" source="team" />
      <Button v-else-if="!summary" variant="outline" @click="select('lifecycle')">查看团队轮次</Button>
    </TabsContent>
    <TabsContent value="lifecycle">
      <TeamLifecyclePanel :key="specId" :shared-id="specId" @summary="summary = $event" />
    </TabsContent>
  </Tabs>
</template>
