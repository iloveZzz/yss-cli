<script setup lang="ts">
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Alert } from '@/components/ui/alert'
import { computed, nextTick, shallowRef, watch, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import {
  FileCheck2,
  History,
  ShieldCheck,
  Target,
  Wrench,
  XCircle,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import {
  dateLabel,
  decisionLabel,
  errorMessage,
  loadLifecycle,
  stages,
  progressLabels,
  validityLabels,
  roleLabels,
  type GoalRecord,
  type GoalCancellation,
  type ReportRecord,
  type OverrideRecord,
  type DecisionRecord,
  type HistoricalReview,
  type ProgressHistory
} from '@/services/workbench'
import ProgressEvidence from './ProgressEvidence.vue'
import { sorted } from '@/lib/collections'
const props = defineProps<{ specId: string; goalVersion: string | null; roundId?: string | null }>()
const emit = defineEmits<{ currentRound: [] }>()
const route = useRoute()
const requestedReport = computed(() => typeof route.query.progressReport === 'string' ? route.query.progressReport : '')
const { snapshot } = useWorkbench()
const expanded = shallowRef(!!requestedReport.value)
const history = shallowRef<ProgressHistory>()
const limit = shallowRef(50)
const error = shallowRef('')
const loading = shallowRef(false)
let controller: AbortController | undefined
async function read() {
  controller?.abort()
  if (!expanded.value) {
    loading.value = false
    return
  }
  const own = new AbortController()
  controller = own
  loading.value = true
  try {
    const result = await loadLifecycle(props.specId, own.signal)
    if (!own.signal.aborted) {
      history.value = result.progressHistory
      error.value = ''
    }
  } catch (cause) {
    if (!own.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (controller === own) loading.value = false
  }
}
watch(
  [
    expanded,
    () => props.specId,
    () => snapshot.value?.revision,
    () => snapshot.value?.progress?.[props.specId]?.evidenceDigest
  ],
  () => void read(), { immediate: true }
)
onBeforeUnmount(() => controller?.abort())
type HistoryEntry =
  | { kind: 'goal'; at: string; id: string; record: GoalRecord }
  | { kind: 'cancellation'; at: string; id: string; record: GoalCancellation }
  | { kind: 'report'; at: string; id: string; record: ReportRecord }
  | { kind: 'override'; at: string; id: string; record: OverrideRecord }
  | { kind: 'decision'; at: string; id: string; record: DecisionRecord }
const entries = computed<HistoryEntry[]>(() => {
  const value = history.value
  if (!value) return []
  const result: HistoryEntry[] = [
    ...value.goals.map((record) => ({
      kind: 'goal' as const,
      at: record.createdAt,
      id: record.goalVersion,
      record
    })),
    ...(value.cancellations ?? []).map((record) => ({
      kind: 'cancellation' as const,
      at: record.recordedAt,
      id: record.goalVersion,
      record
    })),
    ...value.reports.map((record) => ({
      kind: 'report' as const,
      at: record.recordedAt,
      id: record.id,
      record
    })),
    ...value.overrides.map((record) => ({
      kind: 'override' as const,
      at: record.clearedAt ?? record.recordedAt,
      id: record.id,
      record
    })),
    ...value.decisions.map((record) => ({
      kind: 'decision' as const,
      at: record.recordedAt,
      id: record.id,
      record
    }))
  ]
  return sorted(result, (left, right) => right.at.localeCompare(left.at))
})
const visibleEntries = computed(() => {
  const list = entries.value.slice(0, limit.value)
  const report = entries.value.find(entry => entry.kind === 'report' && entry.id === requestedReport.value)
  return report && !list.includes(report) ? [report, ...list] : list
})
watch(requestedReport, value => { if (value) expanded.value = true })
let focused = ''
watch([visibleEntries, requestedReport], async ([entries, id]) => {
  if (!id || focused === id || !entries.some(entry => entry.kind === 'report' && entry.id === id)) return
  await nextTick()
  if (requestedReport.value !== id) return
  const report = document.getElementById('lifecycle-report-' + id)
  if (!report) return
  focused = id
  report.scrollIntoView({ block: 'center' })
  report.querySelector('button')?.focus({ preventScroll: true })
}, { immediate: true })
const historicalReviews = computed(() => {
  const byGoal = new Map<string, HistoricalReview[]>()
  for (const review of history.value?.historicalReviews ?? []) {
    const items = byGoal.get(review.goalVersion)
    if (items) items.push(review)
    else byGoal.set(review.goalVersion, [review])
  }
  return byGoal
})
const labels = {
  goal: '交付目标',
  cancellation: '已取消目标',
  report: '阶段上报',
  override: '人工更正'
}
function reopenedFrom(goalVersion: string) {
  return history.value?.reopens?.find((item) => item.goalVersion === goalVersion)?.previousGoalVersion
}
function versionState(goalVersion: string) {
  if (goalVersion === props.goalVersion) return '当前轮次'
  const round = history.value?.roundIds?.[goalVersion]
  const currentRound = props.roundId ?? (props.goalVersion ? history.value?.roundIds?.[props.goalVersion] : undefined)
  return round && round === currentRound ? '本轮旧版' : '历史轮次'
}
function lateReport(record: ReportRecord) {
  return history.value?.lateReports?.find((item) => item.goalVersion === record.goalVersion && item.reportId === record.id)
}
function projectName(id: string | null | undefined) {
  return (
    snapshot.value?.projects.find((project) => project.record.id === id)?.record
      .name ??
    id ??
    '整个阶段'
  )
}
function participantsFor(goalVersion: string) {
  return (
    history.value?.goals.find((goal) => goal.goalVersion === goalVersion)
      ?.participants ?? []
  )
}
function entryIcon(kind: HistoryEntry['kind']) {
  switch (kind) {
    case 'goal':
      return Target
    case 'cancellation':
      return XCircle
    case 'report':
      return FileCheck2
    case 'override':
      return Wrench
    default:
      return ShieldCheck
  }
}
</script>
<template>
  <Collapsible
    class="progress-history"
    data-glass-surface=""
    v-model:open="expanded"
  >
    <CollapsibleTrigger class="history-header-trigger">
      <span class="history-header-left">
        <History :size="15" class="text-primary" aria-hidden="true" />
        <strong>版本与进展时间轴</strong>
        <Badge v-if="history" variant="secondary" class="text-[11px] font-normal">
          {{ entries.length }} 条记录
        </Badge>
      </span>
      <span class="history-header-hint">
        {{ expanded ? '收起时间轴' : '展开查看目标换版、上报与确认记录' }}
      </span>
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div v-if="expanded" class="history-body">
        <LoadingSkeleton v-if="loading && !history" variant="text" :rows="4" label="正在读取历史…" />
        <LoadingIndicator v-else :active="loading" label="正在更新历史…" />
        <Alert v-if="error" role="alert" class="notice error">
          {{ error }}
          <Button type="button" variant="outline" @click="read">重试</Button>
        </Alert>
        <p v-if="!loading && !entries.length" class="muted">
          暂无进展记录。开启本轮目标或记录阶段进展后，每条操作会按时间顺序沉淀在此。
        </p>
        <ol v-if="entries.length" class="history-entries">
          <li
            v-for="entry in visibleEntries"
            :id="entry.kind === 'report' ? 'lifecycle-report-' + entry.id : undefined"
            :key="entry.kind + ':' + entry.id"
            class="timeline-row"
          >
            <span class="timeline-dot" :class="`kind-${entry.kind}`" aria-hidden="true">
              <component :is="entryIcon(entry.kind)" :size="12" />
            </span>
            <Collapsible class="history-entry" :default-open="entry.kind === 'report' && entry.id === requestedReport">
              <CollapsibleTrigger>
                <span class="entry-title-group">
                  <strong>{{ entry.kind === 'decision' ? decisionLabel(entry.record) : labels[entry.kind] }}</strong>
                  <Badge v-if="'stage' in entry.record" variant="outline" class="entry-stage-badge">
                    {{ stages[entry.record.stage] }}
                  </Badge>
                  <span v-if="entry.kind === 'decision' && entry.record.acceptanceRefs?.length" class="entry-refs">
                    {{ entry.record.acceptanceRefs.join('、') }}
                  </span>
                  <span class="version-state">
                    {{ versionState(entry.record.goalVersion) }}
                  </span>
                </span>
                <time :datetime="entry.at">{{ dateLabel(entry.at) }}</time>
              </CollapsibleTrigger>
            <CollapsibleContent>
              <div class="entry-detail">
                <code class="version-code">
                  目标 {{ entry.record.goalVersion }}
                </code>
                <template v-if="entry.kind === 'goal'">
                  <div v-if="historicalReviews.has(entry.record.goalVersion)" class="notice warning">
                    <p v-for="review in historicalReviews.get(entry.record.goalVersion)" :key="review.acceptanceRef">
                      <strong>{{ review.corrected ? '原自动结案已纠正' : '原自动结案待核对' }}</strong>
                      · {{ review.acceptanceRef }} {{ review.corrected ? '在原结案候选上失败' : '缺可比的原候选记录' }}。
                      原结案 {{ dateLabel(review.confirmedAt) }}，失败上报 <code>{{ review.reportId }}</code>。
                    </p>
                    <Button type="button" variant="outline" size="sm" @click="emit('currentRound')">返回当前轮次</Button>
                  </div>
                  <p v-if="reopenedFrom(entry.record.goalVersion)">
                    重开自 <code>{{ reopenedFrom(entry.record.goalVersion) }}</code>
                  </p>
                  <p>{{ entry.record.scope }}</p>
                  <p>
                    交付位置 · {{ entry.record.target.label }}
                    <code>{{ entry.record.target.reference }}</code>
                  </p>
                  <code>规格摘要 {{ entry.record.specDigest }}</code>
                  <ul class="scope-history">
                    <li v-for="scope in entry.record.stages" :key="scope.stage">
                      {{ stages[scope.stage] }} ·
                      {{ scope.applicable ? '适用' : '不适用' }}
                      <span v-if="scope.reason">· {{ scope.reason }}</span>
                    </li>
                  </ul>
                  <p v-if="entry.record.participants.length">
                    参与工程 ·
                    {{
                      entry.record.participants
                        .map(
                          (participant) =>
                            roleLabels[participant.role] +
                            ' · ' +
                            participant.label
                        )
                        .join('，')
                    }}
                  </p>
                  <ul>
                    <li
                      v-for="reference in entry.record.acceptanceRefs"
                      :key="reference"
                    >
                      {{ reference }}
                    </li>
                  </ul>
                </template>
                <template v-else-if="entry.kind === 'cancellation'">
                  <p class="preserve-lines">取消原因 · {{ entry.record.reason }}</p>
                  <p v-if="entry.record.source">记录来源 · {{ entry.record.source }}</p>
                </template>
                <template v-else-if="entry.kind === 'report'">
                  <div v-if="lateReport(entry.record)" class="notice warning">
                    <p>原轮次的迟到上报</p>
                    <ul>
                      <li v-for="limitation in lateReport(entry.record)?.inputLimitations" :key="limitation">{{ limitation }}</li>
                    </ul>
                  </div>
                  <p>
                    {{ roleLabels[entry.record.role] }} ·
                    {{ projectName(entry.record.projectId) }} ·
                    {{ progressLabels[entry.record.progress] }} ·
                    {{ validityLabels[entry.record.validity] }}
                  </p>
                  <p class="preserve-lines">{{ entry.record.summary }}</p>
                  <p v-if="entry.record.blocker" class="warning-text">
                    {{ entry.record.blocker }}
                  </p>
                  <p v-if="entry.record.nextAction">
                    下一步 · {{ entry.record.nextAction }}
                  </p>
                  <code>上报 {{ entry.record.id }}</code>
                  <code>规格摘要 {{ entry.record.specDigest }}</code>
                  <ProgressEvidence
                    :evidence="entry.record.evidence"
                    :versions="entry.record.versions"
                    :participants="participantsFor(entry.record.goalVersion)"
                  />
                </template>
                <template v-else-if="entry.kind === 'override'">
                  <p>
                    {{ projectName(entry.record.projectId) }} ·
                    {{ progressLabels[entry.record.progress] }} ·
                    {{ entry.record.clearedAt ? '已清除' : '更正记录' }}
                  </p>
                  <p class="preserve-lines">原因 · {{ entry.record.reason }}</p>
                  <p>记录时间 · {{ dateLabel(entry.record.recordedAt) }}</p>
                  <p v-if="entry.record.clearedAt">
                    清除时间 · {{ dateLabel(entry.record.clearedAt) }}
                  </p>
                </template>
                <template v-else>
                  <p>{{ entry.record.source }}</p>
                  <p class="preserve-lines">{{ entry.record.scope }}</p>
                  <p v-if="entry.record.sharedReason" class="preserve-lines">{{ entry.record.sharedReason }}</p>
                  <code>凭证摘要 {{ entry.record.evidenceDigest }}</code>
                  <code v-if="entry.record.stageEvidenceDigest">
                    阶段凭证摘要 {{ entry.record.stageEvidenceDigest }}
                  </code>
                </template>
              </div>
            </CollapsibleContent>
            </Collapsible>
          </li>
        </ol>
        <Button
          v-if="entries.length > limit"
          type="button"
          variant="outline"
          @click="limit += 50"
        >
          继续显示（{{ Math.min(limit, entries.length) }} / {{ entries.length }}）
        </Button>
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>
<style scoped>
.progress-history {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-card, #fff);
  padding: 0 16px;
}
.history-header-trigger {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 13px 0;
  cursor: pointer;
  font-size: 13px;
}
.history-header-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--yss-colors-text-title);
}
.history-header-hint {
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}
.history-body {
  padding-top: 6px;
  padding-bottom: 16px;
  border-top: 1px solid var(--yss-colors-border);
}
.history-entries {
  position: relative;
  list-style: none;
  padding: 8px 0 0;
  margin: 0 0 14px;
  display: grid;
  gap: 10px;
}
.history-entries::before {
  content: '';
  position: absolute;
  left: 11px;
  top: 18px;
  bottom: 18px;
  width: 2px;
  background: #e5e8ef;
}
.timeline-row {
  position: relative;
  padding-left: 32px;
}
.timeline-dot {
  position: absolute;
  left: 0;
  top: 10px;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 2px solid #fff;
  background: #edf2ff;
  color: #3e6ae1;
  box-shadow: 0 0 0 1px #d7e1fb;
}
.timeline-dot.kind-report {
  background: #eef6ff;
  color: #2d54c0;
}
.timeline-dot.kind-decision {
  background: #eaf8f2;
  color: #1f6b53;
  box-shadow: 0 0 0 1px #c3e6d8;
}
.timeline-dot.kind-override {
  background: #fff6e8;
  color: #9b5a0e;
  box-shadow: 0 0 0 1px #f0d7b5;
}
.timeline-dot.kind-cancellation {
  background: #fef0f1;
  color: #b42c33;
  box-shadow: 0 0 0 1px #f1c6c9;
}
.history-entry {
  border: 1px solid #eceef3;
  border-radius: 9px;
  background: #fafbfd;
  padding: 0 12px;
}
.history-entry > [data-slot='collapsible-trigger'] {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  cursor: pointer;
  font-size: 12px;
  text-align: left;
}
.entry-title-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.history-entry strong {
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.entry-stage-badge {
  font-size: 10.5px;
  height: 19px;
  padding: 0 6px;
  background: #fff;
}
.entry-refs {
  color: var(--brand-color-text-secondary);
  font-size: 11.5px;
}
.version-state {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
time {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.entry-detail {
  padding: 2px 0 14px;
  border-top: 1px solid #eceef3;
  font-size: 12px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.entry-detail p {
  margin-top: 8px;
}
.entry-detail code {
  display: block;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.version-code {
  margin-top: 8px;
  margin-bottom: 6px;
}
.scope-history {
  padding-left: 18px;
}
@media (width < 600px) {
  .history-entry > [data-slot='collapsible-trigger'] {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
}
</style>
