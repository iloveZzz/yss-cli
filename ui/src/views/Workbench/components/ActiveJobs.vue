<script setup lang="ts">
import { ArrowRight, CircleCheck, ListRestart } from '@lucide/vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Alert } from '@/components/ui/alert'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ApiError, dateLabel, errorMessage } from '@/services/workbench'
import { jobStatusLabels } from '@/services/workbench-platform'
import { loadWorkbenchJobs, setWorkbenchJobDismissed, type WorkbenchJob, type WorkbenchJobs } from '@/services/workbench-read'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchFeedback, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import { jobNeedsAttention, readJobListChanges, useJobListMotion, type JobListChanges } from '@/views/Jobs/hooks/useJobListMotion'
const props = defineProps<{ projectId?: string }>()
const { sourceState, expired } = useWorkbench()
const jobs = shallowRef<WorkbenchJob[]>([])
const total = shallowRef(0)
const error = shallowRef('')
const pending = shallowRef<'initial' | 'retry' | 'poll' | null>('initial')
const loading = computed(() => pending.value !== null)
const loaded = shallowRef(false)
const initialLoading = computed(() => !loaded.value && loading.value && pending.value !== 'poll')
const idle = computed(() => loaded.value && !jobs.value.length && !error.value)
const id = useId()
const heading = useTemplateRef<HTMLElement>('heading')
const region = useTemplateRef<HTMLElement>('region')
const runningSummary = useTemplateRef<HTMLElement>('runningSummary')
const attentionSummary = useTemplateRef<{ $el: Element }>('attentionSummary')
const attentionCount = computed(() => jobs.value.filter(job => jobNeedsAttention(job.status)).length)
const runningCount = computed(() => jobs.value.filter(job => job.status === 'running').length)
const feedback = useWorkbenchFeedback()
const listMotion = useJobListMotion(() => region.value, () => runningSummary.value, () => attentionSummary.value?.$el)
const runningMotion = listMotion.playing
const changes = shallowRef<JobListChanges>()
watch(jobs, (items) => listMotion.render(items, changes.value), { flush: 'post' })
const changing = shallowRef<string>()
const changeError = shallowRef('')
const lastChange = shallowRef<{ job: WorkbenchJob; dismissed: boolean }>()
let controller: AbortController | undefined
let mutation: AbortController | undefined
let version: string | undefined
let invalidateWhileReading = false
let liveUpdate: { version: string; receipt: WorkbenchFeedbackReceipt } | undefined
function applyPreview(value: WorkbenchJobs, receipt?: WorkbenchFeedbackReceipt) {
  changes.value = loaded.value
    ? readJobListChanges(jobs.value, value.items, receipt, jobs.value.length === total.value)
    : undefined
  jobs.value = value.items
  total.value = value.total
  version = value.version
  loaded.value = true
  error.value = ''
}
async function refresh(kind: 'initial' | 'retry' | 'poll') {
  if (expired.value) return
  if (controller) {
    invalidateWhileReading = true
    return
  }
  const current = new AbortController()
  controller = current
  pending.value = kind
  try {
    const value = await loadWorkbenchJobs(current.signal, props.projectId)
    if (current.signal.aborted) return
    const matchingVersion = props.projectId ? sourceState.value?.jobsVersion : value.version
    const receipt = liveUpdate?.version === matchingVersion ? liveUpdate?.receipt : undefined
    if (receipt) liveUpdate = undefined
    applyPreview(value, receipt)
  } catch (cause) {
    if (current.signal.aborted) return
    liveUpdate = undefined
    if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
      jobs.value = []
      total.value = 0
      lastChange.value = undefined
      loaded.value = false
    }
    error.value = errorMessage(cause)
  } finally {
    if (controller === current) {
      controller = undefined
      pending.value = null
      if (invalidateWhileReading) {
        invalidateWhileReading = false
        if (!current.signal.aborted && (props.projectId || sourceState.value?.jobsVersion !== version)) void refresh('poll')
      }
    }
  }
}
watch([
  () => sourceState.value?.jobsVersion,
  () => props.projectId ? sourceState.value?.revision : undefined
], ([next], [previous]) => {
  if (next !== previous) {
    const receipt = feedback.captureLive()
    liveUpdate = loaded.value && next && receipt ? { version: next, receipt } : undefined
  }
  if (!loaded.value || (next !== undefined && (props.projectId || version !== next)))
    void refresh(loaded.value ? 'poll' : 'initial')
}, { immediate: true })
onBeforeUnmount(() => {
  controller?.abort()
  mutation?.abort()
})
function canDismiss(job: WorkbenchJob) {
  return job.status === 'failed' || job.status === 'recoveryRequired'
}
async function changeVisibility(job: WorkbenchJob, dismissed: boolean, event: MouseEvent) {
  if (mutation || expired.value || !canDismiss(job)) return
  const trigger = event.currentTarget
  const wasFocused = trigger === document.activeElement
  const current = new AbortController()
  mutation = current
  changing.value = job.id
  changeError.value = ''
  try {
    const value = await setWorkbenchJobDismissed(job, dismissed, current.signal, props.projectId)
    if (current.signal.aborted) return
    controller?.abort()
    controller = undefined
    pending.value = null
    invalidateWhileReading = false
    liveUpdate = undefined
    applyPreview(value)
    lastChange.value = { job, dismissed }
    await nextTick()
    if (wasFocused && !current.signal.aborted &&
      (document.activeElement === trigger || document.activeElement === document.body)) {
      heading.value?.focus({ preventScroll: true })
    }
  } catch (cause) {
    if (!current.signal.aborted) {
      changeError.value = `${dismissed ? '移除' : '撤销'}未能确认。${errorMessage(cause)}`
      void refresh('poll')
    }
  } finally {
    mutation = undefined
    changing.value = undefined
  }
}
function action(job: WorkbenchJob) {
  const labels: Record<string, string> = {
    waitingInput: '处理输入', waitingApproval: '处理授权', recoveryRequired: '核对恢复', failed: '查看原因'
  }
  return labels[job.status] ?? '查看运行'
}
</script>
<template>
  <section ref="region" :class="idle ? 'home-status' : ['panel active-jobs-panel', { 'home-primary-panel': jobs.length }]"
    :aria-labelledby="id" data-glass-surface>
    <div :class="idle ? 'home-status-row' : 'home-panel-heading'">
      <div :class="idle ? 'contents' : 'home-panel-title'">
        <CircleCheck v-if="idle" class="home-status-icon" aria-hidden="true" />
        <span v-else class="home-panel-icon"><ListRestart :size="17" aria-hidden="true" /></span>
        <div :class="{ 'home-status-copy': idle }">
          <h2 :id="id" ref="heading" tabindex="-1">执行与待处理</h2>
          <p v-if="idle">暂无待处理的执行</p>
          <div v-else-if="runningCount || attentionCount || jobs.length < total" class="jobs-meta muted">
            <span v-if="runningCount" ref="runningSummary">
              <span class="workbench-run-dot mr-1 text-emerald-700 dark:text-emerald-400"
                :data-workbench-run-motion="runningMotion || undefined" aria-hidden="true" />{{ runningCount }} 项运行中
            </span>
            <span v-if="attentionCount">{{ attentionCount }} 项待处理</span>
            <span v-if="jobs.length < total">已显示 {{ jobs.length }} / {{ total }} 条</span>
          </div>
        </div>
      </div>
      <RouterLink ref="attentionSummary" :to="{ path: '/jobs', query: { scope: 'all' } }"
        :class="idle ? 'home-status-link' : 'home-panel-link'">
        全部执行记录 <ArrowRight :size="14" aria-hidden="true" />
      </RouterLink>
    </div>
    <Alert v-if="error" role="alert" class="notice warning">
      执行记录读取失败。{{ error }}
      <Button type="button" variant="outline" :disabled="loading" @click="refresh('retry')">
        <LoadingIndicator :active="pending === 'retry' && loaded" />
        {{ pending === 'retry' ? '重试中…' : '重试' }}
      </Button>
    </Alert>
    <Alert v-if="changeError" role="alert" class="notice warning">{{ changeError }}</Alert>
    <div class="jobs-feedback" :class="{ 'jobs-feedback-visible': lastChange }">
      <p role="status" class="muted">
        <template v-if="lastChange">
          {{ lastChange.dismissed ? '已从首页移除' : '已恢复在首页显示' }}「{{ lastChange.job.title }}」
          <template v-if="lastChange.dismissed">，可在全部执行记录中查看。</template>
        </template>
      </p>
      <Button v-if="lastChange?.dismissed" type="button" variant="ghost" size="xs"
        :disabled="changing !== undefined || expired"
        @click="changeVisibility(lastChange.job, false, $event)">
        {{ changing === lastChange.job.id ? '撤销中…' : '撤销' }}
      </Button>
    </div>
    <div v-if="jobs.length" class="scroll-frame">
      <div
        v-scroll-edges.frame
        class="table-scroll table-scroll-capped active-jobs"
        tabindex="0"
        role="region"
        :aria-labelledby="id"
        :aria-busy="pending === 'retry'"
      >
        <Table class="spec-table">
          <TableCaption class="sr-only">执行与待处理记录</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">执行</TableHead>
              <TableHead scope="col">状态</TableHead>
              <TableHead scope="col">最近更新</TableHead>
              <TableHead scope="col">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="job in jobs" :key="job.id">
              <TableHead scope="row">
                <RouterLink :to="`/jobs/${job.id}`">{{ job.title }}</RouterLink>
                <span
                  v-if="job.roots.length"
                  class="row-sub job-roots"
                  :title="job.roots.join(' · ')"
                >
                  {{ job.roots.join(' · ') }}
                </span>
              </TableHead>
              <TableCell>
                <Badge
                  v-if="canDismiss(job)"
                  variant="outline"
                  class="warning-text"
                >
                  {{ jobStatusLabels[job.status] ?? job.status }}
                </Badge>
                <Badge v-else variant="secondary">{{ jobStatusLabels[job.status] ?? job.status }}</Badge>
              </TableCell>
              <TableCell class="job-time">
                <time :datetime="job.updatedAt">{{ dateLabel(job.updatedAt) }}</time>
              </TableCell>
              <TableCell>
                <div class="job-actions">
                  <RouterLink :to="{ path: '/jobs/' + job.id, query: job.status === 'waitingApproval' ? { detail: '1' } : {} }"
                    class="job-action" :data-workbench-job="job.id">
                    {{ action(job) }} <ArrowRight :size="13" aria-hidden="true" />
                  </RouterLink>
                  <Button v-if="canDismiss(job)" type="button" variant="ghost" size="xs"
                    :disabled="changing !== undefined || expired"
                    :aria-label="`从执行与待处理中移除：${job.title}`"
                    @click="changeVisibility(job, true, $event)">
                    {{ changing === job.id ? '移除中…' : '移除' }}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
    <footer v-if="jobs.length" class="home-panel-footer">
      <RouterLink to="/jobs" class="home-panel-link">
        查看完整执行记录 <ArrowRight :size="14" aria-hidden="true" />
      </RouterLink>
      <span v-if="total > 0" class="home-panel-footer-count muted">
        {{ jobs.length < total ? `已显示 ${jobs.length} / ${total} 条` : `共 ${total} 条` }}
      </span>
    </footer>
    <LoadingSkeleton
      v-else-if="initialLoading"
      variant="table"
      :rows="3"
      label="正在读取执行记录"
    />
  </section>
</template>
<style scoped>
.active-jobs-panel { container: jobs-panel / inline-size; }
.jobs-meta,
.job-actions,
.jobs-feedback {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 10px;
}
.jobs-meta,
.jobs-feedback { font-size: 11px; }
.jobs-feedback-visible,
.active-jobs-panel :deep(.notice) { margin: 4px var(--home-gutter) 8px; }
.active-jobs-panel > .scroll-frame { border-block-start: 1px solid var(--yss-colors-border); }
.active-jobs {
  flex: 1;
  min-block-size: 0;
  max-block-size: none;
  scroll-padding-block-start: var(--home-table-header-size);
}
.active-jobs :deep(.spec-table) { min-inline-size: 560px; }
.active-jobs :deep(tbody th) {
  min-inline-size: 160px;
  text-align: start;
  font-weight: 600;
  overflow-wrap: anywhere;
}
@container jobs-panel (inline-size < 560px) {
  .active-jobs :deep(tbody th) { inline-size: 160px; }
}
@container jobs-panel (440px <= inline-size < 560px) {
  .active-jobs { scroll-padding-inline-start: 160px; }
}
.job-roots {
  max-inline-size: min(320px, 36cqi);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
}
.active-jobs :deep(td) { white-space: nowrap; }
.job-time {
  color: var(--brand-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.job-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-block-size: 28px;
  color: var(--yss-color-primary-control-active);
}
</style>
