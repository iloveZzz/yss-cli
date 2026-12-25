<script setup lang="ts">
import { computed } from 'vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { platformLabels } from '../schemas/issues'
import type { IssueRow } from '../hooks/useIssueBrowser'

const props = defineProps<{ sources: IssueRow['source'][] }>()
const selected = defineModel<string>({ required: true })
const options = computed(() => [
  { value: '', label: '全部仓库' },
  ...props.sources.map(s => ({ value: s.url, label: s.slug,
    description: [platformLabels[s.platform], s.origin].join(' · ') }))
])
</script>
<template>
  <SingleSelect v-model="selected" :options="options" aria-label="仓库来源" class="max-w-full" />
</template>
