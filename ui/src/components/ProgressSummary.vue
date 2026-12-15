<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, shallowRef } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
  strip?: boolean
  verificationNote?: string
  shared?: { summary: RemoteRound; scope: RoundScope | null; outcome: RoundOutcome | null } | null
  target?: DeliveryTarget | null
  reviewTo?: { path: string; query: Record<string, string> }
}>()
const expanded = shallowRef(false)
const completionTitle = '阶段进度'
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
const attention = computed(() => props.progress?.attention.filter((item) =>
  item !== 'goalMissing' && item !== 'manualOverride' && item !== 'needsSync'
) ?? [])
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
  return `${count.completed} / ${count.total}`
})
const acceptance = computed(() => props.progress?.acceptance)
const acceptanceLabel = computed(() => {
  const coverage = acceptance.value
  return coverage?.total == null ? '覆盖待核对' : `${coverage.passed} / ${coverage.total}`
})
const acceptanceIssues = computed(() => acceptance.value?.items?.filter((item) => item.status !== 'passed') ?? [])
const resultText = {
  passed: '通过', failed: '失败', missing: '缺依据', pendingSignoff: '待业务方签收',
  rejected: '已人工退回', pendingReview: '验收条件变化，待复核',
}
const reviews = computed(() => props.progress?.targetedReviews ?? [])
const reviewText = {
  pending: '等待定向审查',
  clear: '审查已核实',
  needsAttribution: '归因待核对',
  regression: '本次回归待修复',
  unrelated: '与本轮无关',
}
const lastVerifiedText = computed(() => {
  const ts = result.value?.verifiedAt || props.progress?.lastVerifiedAt
  return ts ? dateLabel(ts) : '尚未核实'
})
const hasExpandableDetails = computed(() => Boolean(
  hasGoal.value
  || remote.value
  || target.value
  || acceptance.value
  || reviews.value.length > 0
  || props.progress?.blocker
  || props.progress?.nextAction
  || attention.value.length > 0
))
const distinctVerificationNote = computed(() => {
  const note = props.verificationNote?.trim()
  if (!note) return ''
  if (note === '进度待核实。' && (!props.progress || title.value.includes('待核实'))) return ''
  return note
})
</script>
<template>
  <Card
    v-if="strip"
    class="progress-strip block gap-0 shadow-none"
    :class="{ expanded: expanded && hasExpandableDetails }"
    role="region"
    aria-label="自动进展摘要"
    data-glass-surface=""
  >
    <div class="strip-bar">
      <div class="strip-summary">
        <span v-if="hasGoal" class="summary-status">
          <span class="sr-only">有效进度</span>
          <Badge v-if="remote?.state" variant="outline">{{ roundLabels[remote.state] }}</Badge>
          <StatusBadge v-else-if="progress" :status="progress.status" />
        </span>
        <span v-else class="strip-dot" aria-hidden="true" />
        <strong v-if="title" class="strip-title">{{ title }}</strong>
        <Badge v-if="progress?.hasOverride" variant="outline" class="summary-tag">人工更正</Badge>
        <span v-if="remote" class="strip-meta">
          {{ platformNames[remote.issue.platform] }} #{{ remote.issue.number }}
        </span>
        <span v-if="completion" class="strip-progress-inline">
          <span class="strip-meta">阶段 {{ completionLabel }}</span>
          <Progress
            :key="`${progress?.goalVersion}:strip`"
            :model-value="completionPercent"
            :get-value-label="() => completionTitle"
            :get-value-text="() => completionLabel"
            class="strip-progress-track"
          />
        </span>
        <span v-if="acceptance" class="strip-meta">必验 {{ acceptanceLabel }}</span>
        <span v-if="progress?.blocker" class="strip-blocker" :title="progress.blocker">
          阻塞：<MarkdownReading mode="summary" :source="progress.blocker" />
        </span>
        <span v-else-if="progress?.nextAction" class="strip-next" :title="progress.nextAction">
          下一步：<MarkdownReading mode="summary" :source="progress.nextAction" />
        </span>
        <span v-if="attention.length" class="strip-attention">
          <Badge variant="outline" class="summary-tag">
            {{ attentionLabels[attention[0]!] ?? attention[0] }}<template v-if="attention.length > 1"> +{{ attention.length - 1 }}</template>
          </Badge>
        </span>
        <span v-if="distinctVerificationNote" class="strip-meta" role="status">{{ distinctVerificationNote }}</span>
        <span v-else class="strip-meta">最近核实 {{ lastVerifiedText }}</span>
      </div>
      <Button
        v-if="hasExpandableDetails"
        type="button"
        variant="ghost"
        size="xs"
        class="strip-toggle"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起详情' : '展开详情' }}
        <ChevronDown :size="13" class="strip-chevron" :class="{ open: expanded }" aria-hidden="true" />
      </Button>
    </div>

    <div v-if="expanded && hasExpandableDetails" class="strip-details">
      <p v-if="remote" class="summary-target">
        远程工单 · {{ platformNames[remote.issue.platform] }} #{{ remote.issue.number }}
        <template v-if="remote.pending"> · 待核对</template>
      </p>
      <p v-if="target" class="summary-target">{{ targetLabel(target) }}</p>
      <p v-if="hasGoal && progress" class="muted strip-validity">{{ progress.remoteIssue ? '本机进展' : '进展' }} {{ validityLabels[progress.validity] }}</p>
      <div v-if="attention.length" class="summary-attention">
        <template v-for="item in attention" :key="item">
          <RouterLink v-if="item === 'needsReview' && reviewTo" class="text-link summary-tag" :to="reviewTo">
            {{ attentionLabels[item] }}
          </RouterLink>
          <Badge v-else variant="outline" class="summary-tag">{{ attentionLabels[item] ?? item }}</Badge>
        </template>
      </div>
      <p v-if="pendingTarget" class="summary-target">
        <template v-if="verifiedSteps !== undefined">已核实 {{ verifiedSteps }} 项计划步骤 · </template>总体进度待终点明确
      </p>
      <div v-else-if="hasGoal && remote?.state !== 'canceled' && progress?.status !== 'canceled'" class="summary-progress">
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
      <div v-if="acceptance" class="summary-acceptance">
        <p><strong>必验项</strong> {{ acceptanceLabel }}</p>
        <p v-if="acceptance.adoptedSourceCurrent === false">显示采用版本的原结果，当前材料待核对。</p>
        <p v-if="acceptance.pendingAdoption?.length">待采用 {{ acceptance.pendingAdoption.join('、') }}</p>
        <details v-if="acceptance.items?.length" :open="acceptanceIssues.length > 0 || undefined">
          <summary>逐项验收</summary>
          <ul>
            <li v-for="item in acceptance.items ?? []" :key="item.reference">
              <span>{{ item.reference }} · {{ resultText[item.status] }}</span>
              <small v-if="item.reportId">报告 {{ item.reportId }}</small>
              <small v-if="item.observedAt">{{ dateLabel(item.observedAt) }}</small>
              <small v-if="item.signedBy">签收来源 {{ item.signedBy }}</small>
              <small v-if="item.rejection">
                退回 {{ item.rejection.source }} · {{ dateLabel(item.rejection.recordedAt) }}
                <template v-if="item.rejection.reason"> · <MarkdownReading mode="summary" :source="item.rejection.reason" /></template>
              </small>
            </li>
          </ul>
        </details>
      </div>
      <ul v-if="reviews.length" class="summary-acceptance">
        <li v-for="review in reviews" :key="review.id">
          <strong>{{ reviewText[review.state] }}</strong> · {{ review.entries.join('、') }}
          <small v-if="review.observation"><MarkdownReading mode="summary" :source="review.observation" /></small>
        </li>
      </ul>
      <dl class="summary-facts">
        <div v-if="progress?.blocker || hasGoal">
          <dt>{{ progress?.remoteIssue ? '本机阻塞' : '阻塞' }}</dt>
          <dd><MarkdownReading :source="progress?.blocker || '尚无已核实阻塞'" mode="disclosure" label="阻塞说明" /></dd>
        </div>
        <div v-if="progress?.nextAction">
          <dt>{{ progress?.remoteIssue ? '本机下一步' : '下一步' }}</dt>
          <dd><MarkdownReading :source="progress.nextAction" mode="disclosure" label="下一步" /></dd>
        </div>
        <div>
          <dt>最近核实</dt>
          <dd>{{ lastVerifiedText }}</dd>
        </div>
      </dl>
    </div>
  </Card>
  <Card
    v-else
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
      <p v-if="hasGoal && progress && !compact" class="muted">{{ progress.remoteIssue ? '本机进展' : '进展' }} {{ validityLabels[progress.validity] }}</p>
      <div v-if="attention.length" class="summary-attention">
        <template v-for="item in attention" :key="item">
          <RouterLink v-if="item === 'needsReview' && reviewTo" class="text-link summary-tag" :to="reviewTo">
            {{ attentionLabels[item] }}
          </RouterLink>
          <Badge v-else variant="outline" class="summary-tag">{{ attentionLabels[item] ?? item }}</Badge>
        </template>
      </div>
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
    <div v-if="acceptance" class="summary-acceptance">
      <p><strong>必验项</strong> {{ acceptanceLabel }}</p>
      <p v-if="acceptance.adoptedSourceCurrent === false">显示采用版本的原结果，当前材料待核对。</p>
      <p v-if="acceptance.pendingAdoption?.length">待采用 {{ acceptance.pendingAdoption.join('、') }}</p>
      <p v-if="compact && acceptanceIssues.length">
        {{ acceptanceIssues.slice(0, 2).map((item) => `${item.reference} ${resultText[item.status]}`).join(' · ') }}
        <template v-if="acceptanceIssues.length > 2"> · 另有 {{ acceptanceIssues.length - 2 }} 项</template>
      </p>
      <details v-else-if="!compact && acceptance.items?.length" :open="acceptanceIssues.length > 0 || undefined">
        <summary>逐项验收</summary>
        <ul>
          <li v-for="item in acceptance.items ?? []" :key="item.reference">
            <span>{{ item.reference }} · {{ resultText[item.status] }}</span>
            <small v-if="item.reportId">报告 {{ item.reportId }}</small>
            <small v-if="item.observedAt">{{ dateLabel(item.observedAt) }}</small>
            <small v-if="item.signedBy">签收来源 {{ item.signedBy }}</small>
            <small v-if="item.rejection">
              退回 {{ item.rejection.source }} · {{ dateLabel(item.rejection.recordedAt) }}
              <template v-if="item.rejection.reason"> · <MarkdownReading mode="summary" :source="item.rejection.reason" /></template>
            </small>
          </li>
        </ul>
      </details>
    </div>
    <ul v-if="reviews.length" class="summary-acceptance">
      <li v-for="review in reviews" :key="review.id">
        <strong>{{ reviewText[review.state] }}</strong> · {{ review.entries.join('、') }}
        <small v-if="!compact && review.observation"><MarkdownReading mode="summary" :source="review.observation" /></small>
      </li>
    </ul>
    <dl class="summary-facts">
      <div v-if="progress?.blocker || (!compact && hasGoal)">
        <dt>{{ progress?.remoteIssue ? '本机阻塞' : '阻塞' }}</dt>
        <dd><MarkdownReading :source="progress?.blocker || '尚无已核实阻塞'" mode="disclosure" label="阻塞说明" /></dd>
      </div>
      <div v-if="progress?.nextAction">
        <dt>{{ progress?.remoteIssue ? '本机下一步' : '下一步' }}</dt>
        <dd><MarkdownReading :source="progress.nextAction" mode="disclosure" label="下一步" /></dd>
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
.summary-acceptance {
  display: grid;
  gap: 4px;
  margin-top: 10px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.summary-acceptance ul {
  margin: 4px 0 0 16px;
  list-style: disc;
}
.summary-acceptance small {
  margin-inline-start: 0.65rem;
  color: var(--brand-color-text-secondary);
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
.progress-strip {
  min-width: 0;
  padding: 6px 12px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  background: var(--brand-color-bg-container);
  margin-bottom: 10px;
}
.strip-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-height: 24px;
}
.strip-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
}
.strip-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid #a0a7b2;
  flex: none;
}
.strip-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand-color-text-heading);
}
.strip-meta {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  white-space: nowrap;
}
.strip-progress-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.strip-progress-track {
  inline-size: 56px;
  block-size: 5px;
}
.strip-blocker,
.strip-next {
  max-inline-size: 22rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.strip-blocker {
  color: #9b5a0e;
}
.strip-next {
  color: var(--brand-color-text-secondary);
}
.strip-attention {
  display: inline-flex;
  align-items: center;
}
.strip-toggle {
  flex: none;
  gap: 3px;
  height: 24px;
  min-height: 24px;
  padding: 0 7px;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}
.strip-chevron {
  transition: transform var(--workbench-motion-fast) var(--workbench-motion-ease);
}
.strip-chevron.open {
  transform: rotate(180deg);
}
.strip-details {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--yss-colors-border);
}
.strip-validity {
  margin-top: 4px;
  font-size: 12px;
}
@media (width < 720px) {
  .summary-facts {
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .progress-summary {
    padding: 14px;
  }
  .progress-strip {
    padding: 8px 10px;
  }
  .strip-bar {
    align-items: flex-start;
  }
  .strip-blocker,
  .strip-next {
    max-inline-size: 100%;
  }
  .compact {
    padding: 0;
  }
}
</style>
