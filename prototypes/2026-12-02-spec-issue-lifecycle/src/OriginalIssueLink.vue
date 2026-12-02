<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { findIssueSource } from './issueSources'
import type { DemoState } from './model'

const props = defineProps<{ platform: DemoState['platform']; issue: string; primary?: boolean }>()
const source = computed(() => findIssueSource(props.platform, props.issue))
</script>

<template>
  <Button v-if="source" as-child :variant="primary ? 'default' : 'outline'">
    <a :href="`?original=${source.key}`" target="_blank" rel="noopener noreferrer">
      <slot>查看原工单</slot><ArrowUpRight aria-hidden="true" />
      <span class="sr-only">（新标签页）</span>
    </a>
  </Button>
</template>
