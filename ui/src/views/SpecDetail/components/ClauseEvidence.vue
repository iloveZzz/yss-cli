<script setup lang="ts">
import type { ProjectedAcClause } from '@/services/workbench-clauses'

const props = defineProps<{ ac: ProjectedAcClause }>()
</script>

<template>
  <p v-if="props.ac.originRestricted" class="muted detail-sub-meta">
    凭证原件访问受限（当前账号无项目原件查阅权，仅展示共享状态与摘要）。
  </p>
  <div v-if="props.ac.decisionSummary || props.ac.evidenceSummary || props.ac.exclusionReason" class="evidence-stack">
    <p v-if="props.ac.decisionSummary" class="detail-body">{{ props.ac.decisionSummary }}</p>
    <p v-if="props.ac.evidenceSummary" class="detail-body">{{ props.ac.evidenceSummary }}</p>
    <p v-if="props.ac.exclusionReason" class="detail-body">
      授权排除：{{ props.ac.exclusionReason }}<template v-if="props.ac.exclusionSource">（出处：{{ props.ac.exclusionSource }}）</template>
    </p>
  </div>
  <p v-else class="muted detail-sub-meta">暂无实测证据或签收记录。</p>
</template>

<style scoped>
.evidence-stack { display: grid; gap: 6px; }
p { margin: 0; font-size: 13px; line-height: 1.7; white-space: pre-line; overflow-wrap: anywhere; }
</style>
