<script setup lang="ts">
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import TableLoadingOverlay from '@/components/TableLoadingOverlay.vue'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { ApiError, dateLabel, errorMessage } from '@/services/workbench'
import { getJobActivities, piCommandExecutionLabels, type ActivityPage, type JobActivity } from '@/services/workbench-platform'
import { activityFailed, activityLabels, stepResult } from '@/features/assistant-conversation'
import { ActivityDetail } from '@/features/assistant-conversation'
import RawJobEvents from './RawJobEvents.vue'

const props = defineProps<{
  jobId: string
  latest?: ActivityPage
  status: string
  error: string
  visible: boolean
  activityTarget?: number | null
}>()
const emit = defineEmits<{ retry: []; clearActivityTarget: [] }>()
const log = useTemplateRef<HTMLElement>('log')
const pagination = useTemplateRef<HTMLElement>('pagination')
const detailId = useId()
const bounds = shallowRef<number[]>([])
const history = shallowRef<ActivityPage>()
const frozen = shallowRef<ActivityPage>()
const open = shallowRef<number>()
const busy = shallowRef(false)
const unseenCount = shallowRef(0)
const loadingHistory = useDelayedBusy(busy, () => 180)
const historyError = shallowRef('')
const activityError = shallowRef('')
const activityNotice = shallowRef('')
const activityRetry = shallowRef(0)
const page = computed(() => history.value ?? frozen.value ?? props.latest)
const following = computed(() => !history.value && !frozen.value)
const rows = computed(() => page.value?.items ?? [])
function activityLabel(row: JobActivity) {
  return row.commandExecution ? piCommandExecutionLabels[row.commandExecution] : activityLabels[row.kind]
}
let controller: AbortController | undefined
onBeforeUnmount(() => controller?.abort())
async function navigate(nextBounds: number[], activityId?: number | null, knownPage?: ActivityPage) {
  const focused = document.activeElement
  const fromPagination = pagination.value?.contains(focused)
  controller?.abort()
  const request = new AbortController()
  controller = request
  busy.value = true
  historyError.value = ''
  activityError.value = ''
  activityNotice.value = ''
  try {
    const before = nextBounds.at(-1)
    const result = before === undefined
      ? undefined
      : knownPage ?? await getJobActivities(props.jobId, before, request.signal).catch((cause: unknown) => {
        if (activityId !== undefined && cause instanceof ApiError && cause.status === 404) return undefined
        throw cause
      })
    if (request.signal.aborted) return
    const targetPage = knownPage ?? result ?? props.latest
    const found = typeof activityId === 'number' && targetPage?.items.some((row) => row.id === activityId)
    const missed = activityId !== undefined && !found
    if (missed) {
      activityNotice.value = activityId === null
        ? '无效的活动链接，已显示本轮最新日志。'
        : '未找到指定活动，已显示本轮最新日志。'
    }
    bounds.value = missed || !result ? [] : nextBounds
    history.value = missed ? undefined : result
    frozen.value = found && !result ? targetPage : undefined
    open.value = found ? activityId : undefined
    await nextTick()
    if (request.signal.aborted || !props.visible) return
    if (log.value) {
      if (found) {
        const trigger = log.value.querySelector<HTMLElement>(`[data-activity-trigger="${activityId}"]`)
        trigger?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        trigger?.focus({ preventScroll: true })
      } else {
        log.value.scrollTop = history.value ? 0 : log.value.scrollHeight
        if (fromPagination && focused && !focused.isConnected) log.value.focus({ preventScroll: true })
      }
    }
  } catch (cause) {
    if (!request.signal.aborted) {
      if (activityId === undefined) historyError.value = errorMessage(cause)
      else activityError.value = errorMessage(cause)
    }
  } finally {
    if (controller === request) {
      controller = undefined
      busy.value = false
    }
  }
}
function locateActivity() {
  const activityId = props.activityTarget
  if (activityId === undefined || !props.visible) return
  if (activityId === null) void navigate([], null)
  else if (page.value?.items.some((row) => row.id === activityId)) void navigate(bounds.value, activityId, page.value)
  else if (props.latest?.items.some((row) => row.id === activityId)) void navigate([], activityId, props.latest)
  else void navigate([activityId + 1], activityId)
}
watch(
  [() => props.activityTarget, () => props.visible, () => !!props.latest, activityRetry],
  ([activityId, visible, ready], _, onCleanup) => {
    if (activityId === undefined) {
      activityError.value = ''
      activityNotice.value = ''
      return
    }
    if (!visible || !ready) return
    locateActivity()
    const request = controller
    onCleanup(() => request?.abort())
  },
  { immediate: true, flush: 'post' }
)
function browse(nextBounds: number[]) {
  emit('clearActivityTarget')
  void navigate(nextBounds)
}
function older() {
  const first = rows.value[0]
  if (first) browse([...bounds.value, first.id])
}
function scrolled() {
  const el = log.value
  if (!el || !props.visible || history.value || busy.value) return
  if (el.scrollHeight - el.scrollTop - el.clientHeight > 24) frozen.value ??= props.latest
  else if (!open.value) {
    frozen.value = undefined
    unseenCount.value = 0
  }
}
function jumpToLatestLogs() {
  unseenCount.value = 0
  if (history.value) {
    browse([])
    return
  }
  frozen.value = undefined
  open.value = undefined
  void nextTick(() => {
    if (log.value) log.value.scrollTop = log.value.scrollHeight
  })
}
watch(
  () => props.latest?.items.length ?? 0,
  (nextLen, prevLen) => {
    if (following.value) {
      unseenCount.value = 0
      return
    }
    const frozenLast = frozen.value?.items.at(-1)?.id ?? 0
    const latestItems = props.latest?.items ?? []
    if (nextLen > prevLen || latestItems.some((row) => row.id > frozenLast)) {
      const newer = latestItems.filter((row) => row.id > frozenLast).length
      unseenCount.value = newer || Math.max(0, nextLen - (frozen.value?.items.length ?? 0))
    }
  },
)
function toggle(id: number) {
  open.value = open.value === id ? undefined : id
  if (open.value && !history.value) frozen.value ??= props.latest
  else scrolled()
}
// Keep the same page boundaries while reading. An older, long-running command may
// still receive output after it has fallen off the latest page.
watch(
  () => [props.latest?.cursor, props.visible, busy.value],
  async (_, __, onCleanup) => {
    if (!props.visible || busy.value) return
    if (following.value) {
      await nextTick()
      if (props.visible && !busy.value && following.value && log.value) log.value.scrollTop = log.value.scrollHeight
      return
    }
    const pinned = history.value ?? frozen.value
    const last = pinned?.items.at(-1)
    if (!last || pinned?.cursor === props.latest?.cursor) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const result = await getJobActivities(props.jobId, last.id + 1, request.signal)
      if (request.signal.aborted) return
      if (history.value === pinned) history.value = result
      else if (frozen.value === pinned) frozen.value = result
    } catch (cause) {
      if (!request.signal.aborted) historyError.value = errorMessage(cause)
    }
  },
  { immediate: true, flush: 'post' }
)
function summary(text: string, command: boolean) {
  if (!command) return text
  const shell = /^(?:\/[^ ]*\/)?(?:zsh|bash|sh) -[a-z]*c\s+/.exec(text)
  if (!shell) return text
  const body = text.slice(shell[0].length)
  const quote = body[0]
  if (quote !== '"' && quote !== "'") return body
  return body.endsWith(quote) ? body.slice(1, -1) : body.slice(1)
}
</script>
<template>
  <section class="platform-section log-section">
    <div class="section-heading">
      <div class="log-heading">
        <h2>执行活动</h2>
        <span v-if="page" class="muted">{{ page.total }} 条</span>
      </div>
      <span class="muted" role="status">{{ loadingHistory ? '正在读取执行活动' : status }}</span>
    </div>
    <Alert v-if="error || historyError" class="notice warning">
      <AlertDescription class="text-current">
        <p>{{ error || historyError }}</p>
        <Button v-if="error" type="button" variant="ghost" @click="emit('retry')">重新连接</Button>
      </AlertDescription>
    </Alert>
    <Alert v-if="activityError" class="notice warning">
      <AlertDescription class="text-current">
        <p>无法定位指定活动。{{ activityError }}</p>
        <Button type="button" variant="ghost" :disabled="busy" @click="activityRetry++">重试定位</Button>
      </AlertDescription>
    </Alert>
    <p v-if="activityNotice" class="muted" role="status">{{ activityNotice }}</p>
    <LoadingSkeleton v-if="!page && !error" variant="table" label="正在读取执行活动" />
    <div class="activity-result scroll-frame">
      <div
        v-show="!!page"
        ref="log"
        v-scroll-edges.frame
        class="activity-scroll workbench-scroll workbench-scroll-gutter"
        role="region"
        aria-label="执行活动列表"
        tabindex="0"
        :aria-busy="busy"
        @scroll.passive="scrolled"
      >
        <Table class="activity-table">
          <TableCaption class="sr-only">
            本轮执行活动，按时间顺序排列
          </TableCaption>
          <colgroup>
            <col class="time-col" />
            <col class="type-col" />
            <col />
            <col class="result-col" />
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">时间</TableHead>
              <TableHead scope="col">活动</TableHead>
              <TableHead scope="col">内容摘要</TableHead>
              <TableHead scope="col">单步结果</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <template v-for="row in rows" :key="row.id">
              <TableRow>
                <TableCell>
                  <time :datetime="row.createdAt" :title="dateLabel(row.createdAt)">{{
                    dateLabel(row.createdAt).split(' ').at(-1)
                  }}</time>
                </TableCell>
                <TableHead scope="row">{{ activityLabel(row) }}</TableHead>
                <TableCell class="summary-cell">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    :data-activity-trigger="row.id"
                    :aria-controls="`${detailId}-${row.id}`"
                    :aria-disabled="busy"
                    :aria-expanded="open === row.id"
                    :aria-label="`${open === row.id ? '收起' : '展开'}${activityLabel(row)}：${(row.displayPath || row.text).slice(0, 80)}`"
                    @click="!busy && toggle(row.id)"
                  >
                    <span aria-hidden="true" class="chevron">{{ open === row.id ? '▾' : '▸' }}</span>
                    <span class="summary-text" :class="{ mono: row.kind === 'command' }">{{
                      row.displayPath || summary(row.text, row.kind === 'command') || '查看详情'
                    }}</span>
                  </Button>
                </TableCell>
                <TableCell class="result-cell" :class="{ 'warning-text': activityFailed(row) }">
                  {{ stepResult(row) }}
                </TableCell>
              </TableRow>
              <TableRow v-show="open === row.id" :id="`${detailId}-${row.id}`">
                <TableCell colspan="4" class="activity-detail">
                  <div v-if="open === row.id" class="activity-detail-content" data-workbench-reveal>
                    <ActivityDetail :job-id="jobId" :row="row" :terminal="latest?.terminal || page?.terminal" />
                  </div>
                </TableCell>
              </TableRow>
            </template>
          </TableBody>
        </Table>
        <Empty v-if="!rows.length" class="p-5" role="status">
          <EmptyDescription>{{ latest?.terminal ? '此执行暂无可展示的活动' : '等待运行活动…' }}</EmptyDescription>
        </Empty>
        <TableLoadingOverlay :active="busy && !!page" label="正在读取执行活动" />
      </div>
      <Transition name="workbench-feedback">
        <Button
          v-if="page && !following"
          type="button"
          size="sm"
          variant="outline"
          class="activity-latest-pill"
          @click="jumpToLatestLogs"
        >
          {{ unseenCount > 0 ? `有 ${unseenCount} 条新活动 · 回到最新 ↓` : '回到最新日志 ↓' }}
        </Button>
      </Transition>
    </div>
    <nav v-if="page" ref="pagination" class="log-nav" aria-label="执行活动分页">
      <Button type="button" variant="outline" :aria-disabled="busy || !page.hasOlder" @click="!busy && page.hasOlder && older()"
        >较早活动</Button
      >
      <Button
        v-if="bounds.length"
        type="button"
        variant="outline"
        :aria-disabled="busy"
        @click="!busy && browse(bounds.slice(0, -1))"
        >较新活动</Button
      >
      <Button v-if="!following || activityTarget !== undefined" type="button" variant="ghost" :aria-disabled="busy" @click="!busy && browse([])"
        >回到最新活动</Button
      >
    </nav>
    <RawJobEvents :job-id="jobId" />
  </section>
</template>
<style scoped>
.log-section {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-width: 0;
  min-block-size: 0;
}
.log-heading,
.log-nav {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.log-nav {
  flex: none;
  margin-top: 12px;
}
.activity-result {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 0;
  --scroll-edge-top: 40px;
}
.activity-latest-pill {
  position: absolute;
  inset-block-end: 14px;
  inset-inline-start: 50%;
  transform: translateX(-50%);
  z-index: 6;
  height: 30px;
  min-height: 30px;
  padding-inline: 12px;
  border-radius: 999px;
  border-color: var(--workbench-glass-edge);
  background-color: var(--workbench-glass-popup);
  background-image: var(--workbench-glass-wash);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
  box-shadow: var(--workbench-glass-popup-shadow);
  font-size: 12px;
}
.log-nav button[aria-disabled='true'],
.summary-cell button[aria-disabled='true'] {
  opacity: 0.65;
}
.activity-scroll {
  position: relative;
  flex: 1 1 auto;
  min-height: 220px;
  max-height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-anchor: none;
  scroll-padding-block-start: 42px;
  container-type: inline-size;
}
.activity-table {
  width: 100%;
  min-width: 540px;
  table-layout: fixed;
  border-spacing: 0;
}
.time-col {
  width: 92px;
}
.type-col {
  width: 90px;
}
.result-col {
  width: 114px;
}
.result-cell {
  white-space: normal;
  overflow-wrap: anywhere;
}
.activity-table th,
.activity-table td {
  padding: 5px 10px;
  height: 40px;
  text-align: left;
  font-weight: 400;
  border-bottom: 1px solid var(--yss-colors-border);
}
.activity-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f7f8fa;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.activity-table time,
.mono {
  font-variant-numeric: tabular-nums;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
.summary-cell button {
  display: flex;
  align-items: center;
  width: 100%;
  text-align: left;
  justify-content: flex-start;
  gap: 8px;
  min-width: 0;
  min-height: 32px;
  cursor: pointer;
}
.chevron {
  color: var(--brand-color-text-secondary);
}
.summary-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.activity-table .activity-detail {
  background: #f7f8fa;
  padding: 12px 16px;
  white-space: normal;
}
.activity-detail-content {
  position: sticky;
  inset-inline-start: 16px;
  max-inline-size: min(100%, calc(100cqi - 32px));
}
@media (width < 720px) {
  .summary-cell button {
    min-height: 44px;
  }
}
</style>
