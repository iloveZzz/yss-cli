<script setup lang="ts">
import { ArrowRight, CircleCheck } from '@lucide/vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Alert } from '@/components/ui/alert'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { dateLabel, errorMessage } from '@/services/workbench'
import { jobStatusLabels } from '@/services/workbench-platform'
import { loadWorkbenchJobs, setWorkbenchJobDismissed, type WorkbenchJob, type WorkbenchJobs } from '@/services/workbench-read'
import { useWorkbench } from '@/hooks/useWorkbench'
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
const changing = shallowRef<string>()
const changeError = shallowRef('')
const lastChange = shallowRef<{ job: WorkbenchJob; dismissed: boolean }>()
let controller: AbortController | undefined
let mutation: AbortController | undefined
let version: string | undefined
let invalidateWhileReading = false
function applyPreview(value: WorkbenchJobs) {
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
    if (!current.signal.aborted) applyPreview(value)
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorMessage(cause)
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
], ([next]) => {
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
  return job.status === 'waitingInput'
    ? '处理输入'
    : job.status === 'recoveryRequired'
      ? '核对恢复'
      : job.status === 'failed'
        ? '查看原因'
        : '查看运行'
}
</script>
<template>
  <section :class="idle ? 'home-status' : 'work-section'" :aria-labelledby="id">
    <div :class="idle ? 'home-status-row' : 'section-heading jobs-heading'">
      <CircleCheck v-if="idle" class="home-status-icon" aria-hidden="true" />
      <div :class="{ 'home-status-copy': idle }">
        <h2 :id="id" ref="heading" tabindex="-1">执行与待处理</h2>
        <p v-if="idle">暂无待处理的执行</p>
      </div>
      <span v-if="!idle && jobs.length < total" class="muted text-xs">已显示 {{ jobs.length }} / {{ total }} 条</span>
      <RouterLink :to="{ path: '/jobs', query: { scope: 'all' } }" :class="{ 'home-status-link': idle }">
        全部执行记录 <ArrowRight v-if="idle" aria-hidden="true" /><span v-else aria-hidden="true">→</span>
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
    <Card
      v-if="jobs.length"
      class="panel block gap-0 py-0 shadow-none table-scroll active-jobs"
      :aria-busy="pending === 'retry'"
      tabindex="0"
      role="region"
      :aria-labelledby="id"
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
                <RouterLink :to="`/jobs/${job.id}`" class="job-action">
                  {{ action(job) }} →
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
    </Card>
    <LoadingSkeleton
      v-else-if="initialLoading"
      variant="table"
      :rows="3"
      label="正在读取执行记录"
    />
  </section>
</template>
<style scoped>
.jobs-heading { flex-wrap: wrap; column-gap: 10px; row-gap: 2px; }
.job-actions, .jobs-feedback { display: flex; align-items: center; gap: 8px; }
.jobs-feedback { flex-wrap: wrap; font-size: 12px; }
.jobs-feedback-visible { padding: 4px 0; }
.active-jobs :deep(table) {
  min-width: 620px;
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
.active-jobs :deep(tbody th) {
  position: sticky;
  inset-inline-start: 0;
  z-index: 1;
  background: #fff;
  min-width: 190px;
  max-width: 340px;
  padding: 12px 16px;
  text-align: left;
  font-size: 12px;
  font-weight: 550;
}
.job-roots {
  max-width: 310px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
}
.active-jobs :deep(td) {
  font-size: 12px;
  white-space: nowrap;
}
.job-time {
  color: var(--brand-color-text-secondary);
  font-size: 11px !important;
}
.job-action {
  color: #315dcf;
}
</style>
