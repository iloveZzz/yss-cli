<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { Activity, CircleAlert, Pause, Play, RotateCcw, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { BotTrace, BotTraceStep } from '@/services/workbench-bots'
import { jobStatusLabels } from '@/services/workbench-platform'

const props = defineProps<{ trace?: BotTrace; assistant: string; conversationId: string; jobId: string; error: string }>()
const open = defineModel<boolean>({ required: true })
const emit = defineEmits<{ question: [id: string]; retry: []; closed: [event: Event] }>()
const id = useId()
const heading = useTemplateRef<HTMLElement>('heading')
const search = shallowRef('')
const failedOnly = shallowRef(false)
const expanded = shallowRef('')
const group = shallowRef(true)
const speed = shallowRef('1')
const cursor = shallowRef<number>()
const now = shallowRef(Date.now())
const number = new Intl.NumberFormat('zh-CN')
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 5 })
const labels = { model: '模型调用', tool: '工具调用', wait: '等待', request: 'ACP 请求' }
const outcomes = { completed: '已完成', failed: '失败', stopped: '已停止', unknown: '结果待核对' }
const duration = computed(() => props.trace ? props.trace.terminal ? props.trace.duration
  : Math.max(props.trace.duration, now.value - new Date(props.trace.job.createdAt).valueOf()) : 0)
const at = computed(() => cursor.value ?? duration.value)
const seekSteps = computed(() => Math.max(1, Math.ceil(duration.value / 100)))
const canReplay = computed(() => !!props.trace?.terminal && duration.value > 0 && props.trace.steps.length > 0)
const clock = useIntervalFn(() => { now.value = Date.now() }, 500, { immediate: false })
let lastClock = 0
const playback = useIntervalFn(() => {
  const reached = performance.now()
  cursor.value = Math.min(duration.value, (cursor.value ?? 0) + (reached - lastClock) * Number(speed.value))
  lastClock = reached
  if (cursor.value >= duration.value) playback.pause()
}, 100, { immediate: false })

watch([open, () => props.trace?.terminal], ([visible, terminal]) => {
  if (visible && !terminal) { now.value = Date.now(); clock.resume() }
  else clock.pause()
  if (!visible) {
    playback.pause()
    cursor.value = undefined
    search.value = ''
    expanded.value = ''
    failedOnly.value = false
    group.value = true
  }
}, { immediate: true })

const rows = computed(() => (props.trace?.steps ?? []).filter(step => step.start <= at.value).map(step => {
  const ended = step.end !== null && step.end <= at.value
  const outcome = ended || (cursor.value === undefined && props.trace?.terminal) ? step.outcome : null
  return { step, outcome, error: ended ? step.error : null, end: ended ? step.end! : at.value,
    state: outcome ? outcomes[outcome] : step.kind === 'wait' ? '等待中' : '执行中' }
}))
const matches = computed(() => rows.value.filter(row => (!failedOnly.value || row.outcome === 'failed')
  && [row.step.title, labels[row.step.kind], row.state, row.error].join(' ').toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())))
const repeatedFailures = computed(() => {
  const counts = new Map<string, number>()
  for (const row of matches.value) {
    if (row.step.kind !== 'tool' || row.outcome !== 'failed') continue
    const label = row.step.title + (row.error ? ' · ' + row.error : '')
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].filter(([, count]) => count > 1)
})
const stats = computed(() => {
  const usage = props.trace?.usage
  const known = usage && usage.reportedAt <= at.value ? usage : undefined
  const count = (size: number) => !size && props.trace?.partial ? '未上报' : number.format(size)
  return [
    { key: 'duration', name: props.trace?.partial ? '已记录时长' : '耗时', value: timeLabel(at.value) },
    { key: 'cost', name: '费用', value: typeof known?.costUsd === 'number' ? money.format(known.costUsd) : '未上报' },
    { key: 'tokens', name: 'Token', value: typeof known?.tokens === 'number' ? number.format(known.tokens) : '未上报' },
    { key: 'cache', name: '缓存输入', value: typeof known?.cacheRead === 'number' ? number.format(known.cacheRead) : '未上报' },
    { key: 'models', name: '模型调用', value: count(rows.value.filter(row => row.step.kind === 'model').length) },
    { key: 'tools', name: '工具调用', value: count(rows.value.filter(row => row.step.kind === 'tool').length) },
    { key: 'errors', name: '错误', value: count(rows.value.filter(row => row.outcome === 'failed').length) }
  ]
})

function timeLabel(ms: number) {
  if (ms === 0) return '0 秒'
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  if (ms < 60_000) return Number((ms / 1000).toFixed(1)) + ' 秒'
  return Math.floor(ms / 60_000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒'
}
function seek(value?: number) { playback.pause(); cursor.value = value === undefined ? undefined : Math.min(duration.value, value) }
function play() {
  if (!canReplay.value) return
  if (playback.isActive.value) { playback.pause(); return }
  if (cursor.value === undefined || cursor.value >= duration.value) cursor.value = 0
  lastClock = performance.now()
  playback.resume()
}
const scale = computed(() => props.trace?.terminal ? duration.value : Math.max(10_000, Math.ceil(duration.value / 10_000) * 10_000))
function percent(ms: number) { return scale.value ? Math.min(100, ms / scale.value * 100) : 0 }
function bar(step: BotTraceStep, end: number) {
  const start = percent(step.start)
  return { insetInlineStart: Math.min(99.7, start) + '%', inlineSize: Math.max(0.3, percent(end) - start) + '%' }
}
function keyboard(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    const input = document.getElementById(id + '-find')
    if (input instanceof HTMLInputElement) { event.preventDefault(); input.focus(); input.select() }
  }
}
function focusHeading(event: Event) {
  event.preventDefault()
  void nextTick(() => heading.value?.querySelector<HTMLElement>('h2')?.focus())
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="bot-trace-dialog" :show-close-button="false" @open-auto-focus="focusHeading"
      @close-auto-focus="emit('closed', $event)" @keydown="keyboard">
      <header ref="heading" class="bot-trace-head">
        <DialogHeader class="min-w-0"><DialogTitle tabindex="-1" class="flex items-center gap-2"><Activity :size="18" />执行追踪</DialogTitle>
          <DialogDescription class="break-all">{{ assistant }} · {{ conversationId.slice(0, 8) }} · {{ jobId.slice(0, 8) }}
            <span v-if="trace"> · {{ jobStatusLabels[trace.job.status] ?? trace.job.status }}</span>
          </DialogDescription>
        </DialogHeader>
        <div v-if="trace?.steps.length" class="relative bot-trace-search">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2" aria-hidden="true" />
          <Input :id="id + '-find'" v-model="search" type="search" aria-label="搜索步骤" class="pl-8" placeholder="搜索步骤或错误" @update:model-value="group = true" />
        </div>
        <DialogClose as-child><Button type="button" size="sm" variant="ghost">关闭追踪</Button></DialogClose>
      </header>
      <div v-if="error" class="bot-notice" role="status">{{ error }} <Button size="sm" variant="ghost" @click="emit('retry')">重试读取</Button></div>
      <p v-if="!trace" class="p-5 muted" role="status">{{ error ? '等待重新读取本轮记录' : '正在读取本轮追踪…' }}</p>
      <div v-else-if="!trace.steps.length && !trace.contextInjection && !trace.hostCompacted && !trace.readOnlyToolCalls?.length" class="p-5 muted" role="status">{{ trace.terminal ? '暂无追踪记录' : '正在等待宿主记录调用' }}</div>
      <template v-else>
        <div class="bot-trace-stats-wrap">
          <dl v-if="trace.steps.length" class="bot-trace-stats" :aria-label="cursor === undefined ? '本轮统计' : '截至回放位置的统计'">
            <div v-for="metric in stats" :key="metric.key" :data-stat="metric.key">
              <dt>{{ metric.name }}</dt><dd>{{ metric.value }}</dd>
            </div>
          </dl>
          <p v-if="trace.partial" class="bot-trace-partial">已保留部分记录。统计以已收到的记录为准。</p>
          <div v-if="trace.contextInjection || trace.hostCompacted || trace.readOnlyToolCalls?.length" class="mt-2 space-y-1.5 rounded border border-border/70 bg-muted/30 px-3 py-2 text-xs">
            <div v-if="trace.contextInjection" class="flex flex-wrap items-center gap-2">
              <strong>上下文注入：</strong>
              <span>{{ trace.contextInjection.sessionResumed ? '原生续接轮（静态基线已去重）' : '冷启动完整基线注入' }}</span>
              <span v-if="trace.contextInjection.coldRebuildReason" class="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-800 dark:text-amber-200">
                {{ trace.contextInjection.coldRebuildReason }}
              </span>
              <span class="text-muted-foreground">
                常驻记忆 {{ trace.contextInjection.residentMemoryCount }} · 动态召回记忆 {{ trace.contextInjection.dynamicMemoryCount }} ·
                项目事实 {{ trace.contextInjection.residentFactCount }}+{{ trace.contextInjection.dynamicFactCount }} ·
                随仓事实 {{ trace.contextInjection.repoFactCount }} · 近况 {{ trace.contextInjection.recentWorkCount }} ·
                技能索引 {{ trace.contextInjection.skillIndexCount }}
              </span>
            </div>
            <p v-if="trace.contextInjection?.deltaSummary?.length" class="text-muted-foreground">
              Delta 热同步：{{ trace.contextInjection.deltaSummary.join('；') }}
            </p>
            <p v-if="trace.contextInjection?.topicHitReasons?.length" class="text-muted-foreground">
              专题召回命中依据：{{ trace.contextInjection.topicHitReasons.join('；') }}
            </p>
            <p v-if="trace.hostCompacted" class="text-amber-800 dark:text-amber-200">
              本轮检测到宿主发生压缩，下轮将自动冷重建并重注静态基线。
            </p>
            <div v-if="trace.readOnlyToolCalls?.length" class="space-y-0.5 pt-1">
              <strong>受控只读检索工具记录（{{ trace.readOnlyToolCalls.length }} 次）：</strong>
              <ul class="space-y-0.5 text-muted-foreground">
                <li v-for="(call, idx) in trace.readOnlyToolCalls" :key="idx">
                  {{ call.tool }}（{{ call.scope }}）· {{ call.query || call.target || '-' }} ·
                  {{ call.denied ? `已拒访：${call.reason || '403'}` : `命中 ${call.hitCount}` }}
                </li>
              </ul>
            </div>
          </div>
        </div>
        <section v-if="trace.steps.length" class="bot-trace-list" aria-label="执行步骤与时间线">
          <div class="bot-trace-columns bot-trace-axis">
            <div class="flex items-center justify-between gap-2 px-3">
              <span>步骤</span><Button type="button" variant="ghost" size="sm" :aria-pressed="failedOnly" @click="failedOnly = !failedOnly; group = true">
                <CircleAlert :size="14" />只看失败
              </Button>
            </div>
            <div class="bot-trace-ruler" aria-hidden="true"><span v-for="mark in [0, .25, .5, .75, 1]" :key="mark">{{ timeLabel(scale * mark) }}</span></div>
          </div>
          <Button type="button" variant="ghost" class="bot-trace-group" :aria-expanded="group" @click="group = !group">{{ assistant }} · {{ matches.length }} 步</Button>
          <ul v-if="group && repeatedFailures.length" class="grid gap-1 px-3 py-2 text-xs muted" aria-label="重复失败">
            <li v-for="[label, count] in repeatedFailures" :key="label">{{ label }} · {{ count }} 次</li>
          </ul>
          <ol v-if="group && matches.length" class="bot-trace-steps">
            <li v-for="row in matches" :key="row.step.id">
              <Button type="button" variant="ghost" class="bot-trace-columns bot-trace-step"
                :aria-expanded="expanded === row.step.id" @click="expanded = expanded === row.step.id ? '' : row.step.id">
                <span class="bot-trace-step-label">
                  <span><strong>{{ row.step.title }}</strong><small class="block muted">{{ labels[row.step.kind] }} · {{ row.state }}</small></span>
                  <span class="text-right">{{ timeLabel(row.step.start) }}<small class="block muted">{{ row.outcome === 'unknown' ? '耗时未知' : timeLabel(row.end - row.step.start) }}</small></span>
                </span>
                <span class="bot-trace-lane" aria-hidden="true">
                  <span v-if="cursor !== undefined" class="bot-trace-cursor" :style="{ left: percent(at) + '%' }" />
                  <span class="bot-trace-bar" :data-kind="row.step.kind" :data-outcome="row.outcome" :style="bar(row.step,row.end)" />
                </span>
              </Button>
              <div v-if="expanded === row.step.id" class="bot-trace-detail">
                <p>{{ row.error || row.state }}</p>
                <Button v-if="row.step.questionId" type="button" size="sm" variant="outline" @click="emit('question', row.step.questionId)">查看原问题</Button>
              </div>
            </li>
          </ol>
          <p v-else-if="group" class="p-4 muted" role="status">{{ search || failedOnly ? '当前范围没有匹配的步骤。' : '此时点尚无步骤。' }}</p>
        </section>
        <footer v-if="trace.steps.length" class="bot-trace-footer">
          <div v-if="canReplay" class="bot-replay">
            <div class="flex items-center gap-1">
              <Button type="button" variant="outline" size="sm" @click="play"><Pause v-if="playback.isActive.value" /><Play v-else />{{ playback.isActive.value ? '暂停' : '回放' }}</Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="回到起点" @click="seek(0)"><RotateCcw /></Button>
              <Select v-model="speed"><SelectTrigger size="sm" aria-label="回放倍速"><SelectValue /></SelectTrigger>
                <SelectContent side="top"><SelectItem v-for="value in ['1','2','5','10']" :key="value" :value="value">{{ value }}×</SelectItem></SelectContent>
              </Select>
            </div>
            <div class="bot-replay-seek">
              <label class="sr-only" :for="id + '-time'">回放位置</label>
              <input :id="id + '-time'" type="range" min="0" :max="seekSteps" :value="at >= duration ? seekSteps : Math.floor(at / 100)"
                :aria-valuetext="timeLabel(at)" @input="seek(($event.target as HTMLInputElement).valueAsNumber * 100)" />
              <small>{{ timeLabel(at) }} / {{ timeLabel(duration) }}</small>
            </div>
            <Button type="button" size="sm" variant="ghost" :disabled="cursor === undefined" @click="seek()">查看全部</Button>
          </div>
          <p v-else-if="!trace.terminal" class="muted">实时读取 · 任务结束后可回放</p>
          <ul class="bot-trace-legend" aria-label="时间线图例"><li>模型调用</li><li>工具调用</li><li>等待</li><li>失败</li></ul>
        </footer>
      </template>
    </DialogContent>
  </Dialog>
</template>
