<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import TeamLifecyclePanel from './components/TeamLifecyclePanel.vue'
import { useProgressPilotCapability } from './progress-pilot/useProgressPilot'

const route = useRoute()
const router = useRouter()
const progressPilot = useProgressPilotCapability()
const ProgressPilotPanel = defineAsyncComponent(() => import('./progress-pilot/ProgressPilotPanel.vue'))
</script>

<template>
  <WorkbenchBreadcrumb title="团队规格详情" :ancestors="[{ label: '规格管理', to: '/specs' }]" />
  <div v-if="progressPilot" class="flex flex-wrap gap-2">
    <Button size="sm" :variant="route.query.tab === 'analysis' ? 'outline' : 'secondary'"
      @click="router.replace({ query: { ...route.query, tab: undefined, analysis: undefined } })">团队生命周期</Button>
    <Button size="sm" :variant="route.query.tab === 'analysis' ? 'secondary' : 'outline'"
      @click="router.replace({ query: { tab: 'analysis' } })">下一步与依据</Button>
  </div>
  <ProgressPilotPanel v-if="progressPilot && route.query.tab === 'analysis'" :key="String(route.params.teamSpecId)"
    :spec-id="String(route.params.teamSpecId)" source="team" />
  <TeamLifecyclePanel v-else :key="String(route.params.teamSpecId)" :shared-id="String(route.params.teamSpecId)" />
</template>

