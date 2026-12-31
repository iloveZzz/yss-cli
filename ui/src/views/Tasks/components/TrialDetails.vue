<script setup lang="ts">
import { localTime } from '@/features/acceptance-board'
import { scenarioSource } from '../schemas/acceptance'
import type { TrialResult } from '@yss/protocol/board-progress'
defineProps<{ trial: TrialResult; clause: string }>()
</script>
<template>
  <details class="trial-details">
    <summary>{{clause}} · {{trial.scope}} · 复验明细</summary>
    <p v-if="trial.scenario">{{scenarioSource(trial.scenario)}}</p>
    <template v-if="!trial.cases?.length">
      <p v-for="(name,index) in trial.scenario?.examples" :key="index">{{name}}</p>
    </template>
    <p v-if="trial.at"><time :datetime="trial.at">{{localTime(trial.at)}}</time>　{{trial.detail}}</p>
    <p v-for="source in trial.sources" :key="source.entry">{{source.entry}} · {{source.head.slice(0,12)}}
      <template v-if="source.files"> · 已核对 {{source.files}} 个文件</template>
      <template v-if="source.changes"> · 含 {{source.changes}} 处工作区变更</template>
    </p>
    <p v-for="(name,index) in trial.cases" :key="index">{{name}}</p>
    <p v-if="trial.service">{{trial.service.environment}}</p>
    <p v-for="(sample,i) in trial.service?.samples" :key="i">{{sample.action}} · HTTP {{sample.status}}<br>{{sample.readback}}</p>
    <slot />
  </details>
</template>
<style scoped>
.trial-details { color:var(--acb-muted); font-size:12px; overflow-wrap:anywhere; }
summary { cursor:pointer; line-height:28px; }
summary:hover { text-decoration:underline; }
p { margin-block:3px; white-space:pre-wrap; }
@media (width < 720px), (pointer:coarse) { summary { line-height:44px; } }
</style>
