<script setup lang="ts">
import { useRoute } from 'vue-router'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import TeamLifecyclePanel from './components/TeamLifecyclePanel.vue'

const route = useRoute()
</script>

<template>
  <WorkbenchBreadcrumb title="团队规格详情" :ancestors="[{ label: '规格管理', to: '/specs' }]" />
  <TeamLifecyclePanel :key="String(route.params.teamSpecId)" :shared-id="String(route.params.teamSpecId)" />
</template>

