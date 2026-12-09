<script setup lang="ts">
import { computed, defineAsyncComponent, useTemplateRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import type { ClauseTargetLink } from '@/services/workbench-clauses'
import SpecClausesPanel from './components/SpecClausesPanel.vue'
import TeamLifecyclePanel from './components/TeamLifecyclePanel.vue'
import { useProgressPilotCapability } from './progress-pilot/useProgressPilot'

const route = useRoute()
const router = useRouter()
const progressPilot = useProgressPilotCapability()
const ProgressPilotPanel = defineAsyncComponent(() => import('./progress-pilot/ProgressPilotPanel.vue'))
const clausesPanel = useTemplateRef<InstanceType<typeof SpecClausesPanel>>('team-clauses-panel')

const activeTab = computed<'lifecycle' | 'clauses' | 'analysis'>(() => {
  if (route.query.tab === 'clauses') return 'clauses'
  if (progressPilot.value && route.query.tab === 'analysis') return 'analysis'
  return 'lifecycle'
})

const pageActionsInToolbar = useDshPageActions(() =>
  activeTab.value === 'clauses'
    ? [{ id: 'refresh-clauses', label: '刷新条款', run: () => { void clausesPanel.value?.refresh() } }]
    : [],
)

function openTeamEvidence(link: ClauseTargetLink) {
  void router.replace({
    query: {
      ...route.query,
      tab: undefined,
      round: link.roundId || undefined,
      item: link.itemId || undefined,
    },
  })
}
</script>

<template>
  <WorkbenchBreadcrumb title="团队规格详情" :ancestors="[{ label: '规格管理', to: '/specs' }]" />
  <div class="mb-3 flex flex-wrap gap-2">
    <Button
      size="sm"
      :variant="activeTab === 'lifecycle' ? 'secondary' : 'outline'"
      @click="router.replace({ query: { ...route.query, tab: undefined, analysis: undefined } })"
    >
      团队生命周期
    </Button>
    <Button
      size="sm"
      :variant="activeTab === 'clauses' ? 'secondary' : 'outline'"
      @click="router.replace({ query: { ...route.query, tab: 'clauses', analysis: undefined } })"
    >
      规则与验收
    </Button>
    <Button
      v-if="progressPilot"
      size="sm"
      :variant="activeTab === 'analysis' ? 'secondary' : 'outline'"
      @click="router.replace({ query: { tab: 'analysis' } })"
    >
      下一步与依据
    </Button>
  </div>
  <SpecClausesPanel
    v-if="activeTab === 'clauses'"
    ref="team-clauses-panel"
    :key="String(route.params.teamSpecId)"
    :team-spec-id="String(route.params.teamSpecId)"
    :hide-refresh-button="pageActionsInToolbar"
    @open-evidence="openTeamEvidence"
  />
  <ProgressPilotPanel
    v-else-if="progressPilot && activeTab === 'analysis'"
    :key="String(route.params.teamSpecId)"
    :spec-id="String(route.params.teamSpecId)"
    source="team"
  />
  <TeamLifecyclePanel
    v-else
    :key="String(route.params.teamSpecId)"
    :shared-id="String(route.params.teamSpecId)"
  />
</template>
