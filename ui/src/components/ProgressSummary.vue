<script setup lang="ts">
import { computed } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import StatusBadge from './StatusBadge.vue'
import {
  dateLabel,
  stages,
  attentionLabels,
  targetLabel,
  validityLabels,
  type DeliveryTarget,
  type ProgressSummary
} from '@/services/workbench'
import type { CompactProgress } from '@/services/workbench-read'
import { platformNames, roundLabels, type RemoteRound, type RoundScope, type RoundOutcome } from '@/services/workbench-issue-lifecycle'
const props = defineProps<{
  progress?: CompactProgress & Pick<ProgressSummary, 'completion'>
  compact?: boolean
  shared?: { summary: RemoteRound; scope: RoundScope | null; outcome: RoundOutcome | null } | null
  target?: DeliveryTarget | null
  reviewTo?: { path: string; query: Record<string, string> }
  syncTo?: { path: string; query: Record<string, string> }
}>()
const completionTitle = '总体进度'
const remote = computed(() => props.shared?.summary ?? props.progress?.remoteIssue)
const result = computed(() => props.shared?.outcome)
const target = computed(() => {
  const scope = props.shared?.scope
  return scope ? { kind: scope.target, label: scope.plan?.targetLabel ?? '', reference: scope.targetReference }
    : props.target ?? props.progress?.target
})
const pendingTarget = computed(() => target.value?.kind === 'pending')
const verifiedSteps = computed(() => result.value?.steps?.filter((step) => step.progress === 'done' && step.validity === 'current').length)
const hasGoal = computed(() => !!remote.value || !!props.progress?.goalVersion)
const title = computed(() => {
  const progress = props.progress
  if (remote.value) {
    if (props.compact) return ''
    const stage = result.value?.primaryStage ?? progress?.primaryStage
    return remote.value.state && stage ? `当前阶段 · ${stages[stage]}` : '工单结果待核对'
  }
  if (!progress) return props.compact ? '' : '目标与进展待核实'
  if (!hasGoal.value) return props.compact ? '' : '未设置本轮目标'
  if (progress.status === 'canceled') return props.compact ? '' : '本轮目标已取消'
  return progress.status === 'done'
    ? props.compact ? '' : progress.lastDelivery ? `目标已完成 · ${dateLabel(progress.lastDelivery.recordedAt)}` : '目标已完成'
    : props.compact ? progress.summary : `${stages[progress.primaryStage]} · ${progress.summary || '进展待核实'}`
})
const attention = computed(() => props.progress?.attention.filter((item) => item !== 'goalMissing' && item !== 'manualOverride') ?? [])
const syncEvidence = computed(() => props.progress?.syncEvidence?.[0])
const syncContext = computed(() => {
  const evidence = syncEvidence.value
  if (!evidence) return ''
  return [stages[evidence.stage], evidence.projectName ?? evidence.projectId].filter(Boolean).join(' · ')
})
const completion = computed(() => {
  const completion = result.value?.completion ?? props.progress?.completion
  return completion && completion.total > 0 ? completion : undefined
})
const completionPercent = computed(() => {
  const count = completion.value
  return count ? (count.completed / count.total) * 100 : null
})
const completionLabel = computed(() => {
  const count = completion.value
  if (!count) return '待核实'
  return props.progress?.status === 'done' && !props.progress.remoteIssue && count.completed === count.total ? '已完成 · 100%' : `已核实 ${count.completed} / ${count.total} 项`
})
</script>
<template>
  <Card
    class="progress-summary block gap-0 shadow-none"
    :class="{ compact }"
    :role="compact ? undefined : 'region'"
    :aria-label="compact ? undefined : '自动进展摘要'"
    :data-glass-surface="compact ? undefined : ''"
  >
    <div class="summary-main">
      <div class="summary-heading">
        <span v-if="!compact && hasGoal" class="summary-status">
          <span class="sr-only">有效进度</span>
          <Badge v-if="remote?.state" variant="outline">{{ roundLabels[remote.state] }}</Badge>
          <StatusBadge v-else-if="progress" :status="progress.status" />
        </span>
        <strong v-if="title">{{ title }}</strong>
        <Badge v-if="progress?.hasOverride" variant="outline" class="summary-tag">人工更正</Badge>
      </div>
      <p v-if="remote" class="summary-target">
        远程工单 · {{ platformNames[remote.issue.platform] }} #{{ remote.issue.number }}
        <template v-if="compact && remote.state"> · {{ roundLabels[remote.state] }}</template>
        <template v-if="remote.pending"> · 待核对</template>
      </p>
      <p v-if="target" class="summary-target">{{ targetLabel(target) }}</p>
      <p v-if="hasGoal && progress && !compact" class="muted">{{ progress.remoteIssue ? '本机证据' : '证据' }} {{ validityLabels[progress.validity] }}</p>
      <div v-if="attention.length" class="summary-attention">
        <template v-for="item in attention" :key="item">
          <RouterLink v-if="item === 'needsSync' && syncTo" class="text-link summary-tag" :to="syncTo">
            {{ attentionLabels[item] }}
          </RouterLink>
          <RouterLink v-else-if="item === 'needsReview' && reviewTo" class="text-link summary-tag" :to="reviewTo">
            {{ attentionLabels[item] }}
          </RouterLink>
          <Badge v-else variant="outline" class="summary-tag">{{ attentionLabels[item] ?? item }}</Badge>
        </template>
      </div>
      <p v-if="syncEvidence" class="summary-target">
        <strong>{{ syncContext }}</strong> · {{ syncEvidence.reason }}
      </p>
      <p v-if="syncEvidence?.nextAction && syncEvidence.nextAction !== progress?.nextAction && progress?.nextAction" class="summary-target">
        {{ syncEvidence.nextAction }}
      </p>
    </div>
    <p v-if="!compact && pendingTarget" class="summary-target">
      <template v-if="verifiedSteps !== undefined">已核实 {{ verifiedSteps }} 项计划步骤 · </template>总体进度待终点明确
    </p>
    <div v-else-if="!compact && hasGoal && remote?.state !== 'canceled' && progress?.status !== 'canceled'" class="summary-progress">
      <div class="summary-progress-label">
        <span>{{ completionTitle }}</span>
        <span>{{ completionLabel }}</span>
      </div>
      <Progress
        :key="`${progress?.goalVersion}:${completion !== undefined}`"
        :model-value="completionPercent"
        :get-value-label="() => completionTitle"
        :get-value-text="() => completionLabel"
        class="summary-progress-track"
      />
    </div>
    <dl class="summary-facts">
      <div v-if="progress?.blocker || (!compact && hasGoal)">
        <dt>{{ progress?.remoteIssue ? '本机阻塞' : '阻塞' }}</dt>
        <dd>{{ progress?.blocker || '尚无已核实阻塞' }}</dd>
      </div>
      <div v-if="syncEvidence?.nextAction || progress?.nextAction">
        <dt>{{ progress?.remoteIssue ? '本机下一步' : '下一步' }}</dt>
        <dd>{{ progress?.nextAction || syncEvidence?.nextAction }}</dd>
      </div>
      <div v-if="!compact">
        <dt>最近核实</dt>
        <dd>
          {{
            (result?.verifiedAt || progress?.lastVerifiedAt)
              ? dateLabel((result?.verifiedAt || progress?.lastVerifiedAt)!)
              : '尚未核实'
          }}
        </dd>
      </div>
    </dl>
  </Card>
</template>
<style scoped>
.progress-summary {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  background: #fff;
  margin-bottom: 20px;
}
.summary-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}
.summary-heading strong {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.summary-status {
  display: inline-flex;
  align-items: center;
}
.summary-tag {
  font-size: 11px;
  color: #9b5a0e;
}
.summary-target {
  margin-top: 5px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.summary-attention {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-top: 6px;
}
.summary-progress {
  display: grid;
  gap: 6px;
  margin-top: 14px;
}
.summary-progress-label {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.summary-progress-label > :first-child {
  font-weight: 600;
  color: var(--brand-color-text);
}
.summary-progress-track[data-state='indeterminate'] :deep([data-slot='progress-indicator']) {
  display: none;
}
@media (forced-colors: active) {
  .summary-progress-track {
    outline: 1px solid CanvasText;
    outline-offset: -1px;
  }
  .summary-progress-track :deep([data-slot='progress-indicator']) {
    forced-color-adjust: none;
    background-color: Highlight;
  }
}
.summary-facts {
  display: grid;
  grid-template-columns: 1fr 1.6fr auto;
  gap: 12px 24px;
  margin: 16px 0 0;
}
.summary-facts > div {
  min-width: 0;
}
dt {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  margin-bottom: 4px;
}
dd {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.compact {
  border: 0;
  padding: 0;
  margin: 8px 0 0;
  background: transparent;
}
.compact .summary-heading strong {
  font-size: 12px;
  font-weight: 400;
  color: var(--brand-color-text-secondary);
}
.compact .summary-facts {
  display: block;
  margin-top: 6px;
}
.compact .summary-facts > div {
  margin-top: 5px;
}
.compact dt {
  display: inline;
  margin-right: 6px;
}
.compact dd {
  display: inline;
}
@media (width < 720px) {
  .summary-facts {
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .progress-summary {
    padding: 14px;
  }
  .compact {
    padding: 0;
  }
}
</style>
