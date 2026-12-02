<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Activity, BrainCircuit, ChevronDown, CircleAlert, Clock3, Pause, Play, Plug, RotateCcw, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import BotFeltAvatar from './BotFeltAvatar.vue'
import { formatTraceDuration, type TraceKind, type TraceStep } from './executionTrace'
import { statusLabel, type Round } from './model'
import './execution-trace.css'

const props = defineProps<{ open: boolean; round: Round; assistantName?: string; stopping: boolean }>()
const emit = defineEmits<{ close: []; restoreFocus: [event: Event]; showQuestion: [id: string] }>()
const id = useId()
const header = useTemplateRef<HTMLElement>('header')
const searchShortcut = /Mac|iPhone|iPad/u.test(navigator.platform) ? '⌘F' : 'Ctrl+F'
const kinds = {
  model: { name: '模型调用', icon: BrainCircuit },
  tool: { name: '工具调用', icon: Plug },
  wait: { name: '等待', icon: Clock3 },
} satisfies Record<TraceKind, { name: string; icon: typeof Activity }>
const outcomeLabels = { completed: '已完成', failed: '失败', stopped: '已停止', unknown: '结果待核对' }
const number = new Intl.NumberFormat('zh-CN')
const trace = computed(() => props.round.trace)
const now = shallowRef(Date.now())
const playing = shallowRef(false)
const replayAt = shallowRef<number | null>(null)
const speed = shallowRef('1')
const query = shallowRef('')
const errorsOnly = shallowRef(false)
const groupOpen = shallowRef(true)
const expandedStep = shallowRef('')
const running = computed(() => !!trace.value && trace.value.endedAt === undefined)
const duration = computed(() => trace.value ? Math.max(0, (trace.value.endedAt ?? now.value) - trace.value.startedAt) : 0)
const hasSteps = computed(() => !!trace.value?.steps.length)
const cursor = computed(() => replayAt.value ?? duration.value)
const canReplay = computed(() => hasSteps.value && !running.value && duration.value > 0)
const scale = computed(() => running.value ? Math.max(10_000, Math.ceil(duration.value / 10_000) * 10_000) : duration.value)
const ticks = computed(() => scale.value ? [0, 0.25, 0.5, 0.75, 1] : [0])
const sortedSteps = computed(() => [...(trace.value?.steps ?? [])].sort((first, second) => first.start - second.start))
const rows = computed(() => {
  if (!trace.value) return []
  const at = trace.value.startedAt + cursor.value
  return sortedSteps.value.filter(step => step.start <= at).map(step => {
    const finished = step.end !== undefined && step.end <= at
    const outcome = finished ? step.outcome : undefined
    return {
      step, outcome, end: finished ? step.end! : at,
      label: outcome ? outcomeLabels[outcome] : step.kind === 'wait' ? '等待中' : '执行中',
      error: finished ? step.error : undefined,
      summary: finished || step.kind === 'wait' ? step.summary : undefined,
    }
  })
})
const visibleRows = computed(() => {
  const search = query.value.trim().toLocaleLowerCase()
  return rows.value.filter(({ step, label, error, summary, outcome }) => (
    (!errorsOnly.value || outcome === 'failed')
    && [step.title, kinds[step.kind].name, label, error, summary].join(' ').toLocaleLowerCase().includes(search)
  ))
})
const metrics = computed(() => {
  const usage = trace.value?.usage
  const currentUsage = usage && trace.value && usage.reportedAt <= trace.value.startedAt + cursor.value ? usage : undefined
  const cost = currentUsage?.cost
  const count = (value: number) => value || !trace.value?.partial ? number.format(value) : '未上报'
  return [
    { key: 'elapsed', label: trace.value?.partial ? '已记录时长' : '耗时', value: formatTraceDuration(cursor.value) },
    { key: 'cost', label: '费用', value: cost
      ? new Intl.NumberFormat('zh-CN', { style: 'currency', currency: cost.currency, maximumFractionDigits: 4 }).format(cost.amount)
      : '未上报' },
    { key: 'tokens', label: 'Token', value: currentUsage?.tokens === undefined ? '未上报' : number.format(currentUsage.tokens) },
    { key: 'cached', label: '缓存输入', value: currentUsage?.cacheRead === undefined ? '未上报' : number.format(currentUsage.cacheRead) },
    { key: 'models', label: '模型调用', value: count(rows.value.filter(row => row.step.kind === 'model').length) },
    { key: 'tools', label: '工具调用', value: count(rows.value.filter(row => row.step.kind === 'tool').length) },
    { key: 'errors', label: '错误', value: count(rows.value.filter(row => row.outcome === 'failed').length) },
  ]
})

let liveTimer: ReturnType<typeof setInterval> | undefined
let playbackTimer: ReturnType<typeof setInterval> | undefined

function pause() {
  clearInterval(playbackTimer)
  playbackTimer = undefined
  playing.value = false
}

watch([() => props.open, running], ([open, active]) => {
  clearInterval(liveTimer)
  liveTimer = undefined
  now.value = Date.now()
  if (open && active) liveTimer = setInterval(() => { now.value = Date.now() }, 250)
  if (!open) pause()
}, { immediate: true })

watch(() => props.open, open => {
  if (!open) return
  replayAt.value = null
  query.value = ''
  errorsOnly.value = false
  groupOpen.value = true
  expandedStep.value = ''
  speed.value = '1'
})

onBeforeUnmount(() => {
  clearInterval(liveTimer)
  pause()
})

function togglePlayback() {
  if (!canReplay.value) return
  if (playing.value) {
    pause()
    return
  }
  if (replayAt.value === null || replayAt.value >= duration.value) replayAt.value = 0
  let lastUpdate = performance.now()
  playing.value = true
  playbackTimer = setInterval(() => {
    const current = performance.now()
    replayAt.value = Math.min(duration.value, (replayAt.value ?? 0) + (current - lastUpdate) * Number(speed.value))
    lastUpdate = current
    if (replayAt.value >= duration.value) pause()
  }, 100)
}

function seek(position: number | null) {
  pause()
  replayAt.value = position === null ? null : Math.min(position, duration.value)
}

function position(time: number) {
  return scale.value ? Math.min(100, Math.max(0, time / scale.value * 100)) : 0
}

function offset(at: number) {
  return at - (trace.value?.startedAt ?? at)
}

function barStyle(step: TraceStep, end: number) {
  const left = position(offset(step.start))
  return { '--trace-from': left + '%', '--trace-length': Math.max(0, position(offset(end)) - left) + '%' }
}

function openFocus(event: Event) {
  event.preventDefault()
  header.value?.querySelector<HTMLElement>('[data-slot="dialog-title"]')?.focus()
}

function focusSearch(event: KeyboardEvent) {
  if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
  const input = document.getElementById(id + '-search')
  if (!(input instanceof HTMLInputElement)) return
  event.preventDefault()
  input.focus()
  input.select()
}
</script>

<template>
  <Dialog :open="open" @update:open="!$event && emit('close')">
    <DialogContent class="trace-dialog" :data-empty="!hasSteps" :show-close-button="false"
      @open-auto-focus="openFocus" @close-auto-focus="emit('restoreFocus', $event)" @keydown="focusSearch">
      <header ref="header" class="trace-header">
        <div class="trace-heading">
          <DialogTitle class="trace-title" tabindex="-1">
            <Activity :size="19" aria-hidden="true" />执行追踪
          </DialogTitle>
          <DialogDescription class="trace-description">
            {{ round.channelContext?.name || assistantName || '助手会话' }} · {{ round.id }}
            · {{ stopping ? '停止结果待核对' : statusLabel[round.status] }}
          </DialogDescription>
        </div>
        <div v-if="hasSteps" class="trace-search">
          <Search :size="15" aria-hidden="true" />
          <Input :id="id + '-search'" :model-value="query" type="search" aria-label="搜索步骤"
            placeholder="搜索步骤或错误" @update:model-value="query = String($event); groupOpen = true" />
          <kbd aria-hidden="true">{{ searchShortcut }}</kbd>
        </div>
        <DialogClose as-child>
          <Button type="button" size="icon" variant="ghost" class="trace-close" aria-label="关闭追踪" title="关闭追踪">
            <X :size="18" aria-hidden="true" />
          </Button>
        </DialogClose>
      </header>

      <template v-if="hasSteps">
        <div class="trace-overview">
          <dl class="trace-metrics" :aria-label="replayAt === null ? '本轮统计' : '截至回放位置的统计'">
            <div v-for="metric in metrics" :key="metric.key" :data-metric="metric.key"
              :data-missing="metric.value === '未上报'" :data-emphasis="metric.key === 'errors' && !['0', '未上报'].includes(metric.value)">
              <dt>{{ metric.label }}</dt>
              <dd>{{ metric.value }}</dd>
            </div>
          </dl>
          <div v-if="trace?.partial" class="trace-coverage" role="status">
            <CircleAlert :size="14" aria-hidden="true" />
            已保留部分记录。时长和计数仅覆盖已记录的数据。
          </div>
        </div>

        <section class="trace-track" aria-label="步骤与时间线">
          <div class="trace-axis trace-columns">
            <div class="trace-axis-label">
              <span>步骤</span>
              <Button type="button" size="sm" :variant="errorsOnly ? 'secondary' : 'ghost'"
                :aria-pressed="errorsOnly" @click="errorsOnly = !errorsOnly; groupOpen = true">
                <CircleAlert :size="13" aria-hidden="true" />只看失败
              </Button>
            </div>
            <div class="trace-ruler" aria-hidden="true">
              <span v-for="fraction in ticks" :key="fraction" :style="{ left: (fraction * 100) + '%' }">{{ formatTraceDuration(scale * fraction) }}</span>
            </div>
          </div>
          <Button type="button" variant="ghost" class="trace-group trace-columns" :aria-expanded="groupOpen"
            :aria-controls="id + '-steps'" @click="groupOpen = !groupOpen">
            <span class="trace-group-name">
              <ChevronDown :class="{ 'trace-chevron-closed': !groupOpen }" :size="15" aria-hidden="true" />
              <BotFeltAvatar :profile="round.assistant?.profile" :size="26" />
              <strong>{{ assistantName || '助手' }}</strong>
              <span>{{ visibleRows.length }} 步</span>
            </span>
            <span class="trace-lane trace-root-lane" aria-hidden="true">
              <span v-for="row in rows" :key="row.step.id" class="trace-bar" :data-kind="row.step.kind"
                :data-outcome="row.outcome" :style="barStyle(row.step, row.end)" />
            </span>
          </Button>
          <div :id="id + '-steps'" v-if="groupOpen">
            <ol v-if="visibleRows.length" class="trace-rows">
              <li v-for="row in visibleRows" :key="row.step.id" class="trace-item" :data-outcome="row.outcome">
                <Button type="button" variant="ghost" class="trace-step trace-columns" :aria-expanded="expandedStep === row.step.id"
                  :aria-controls="expandedStep === row.step.id ? id + '-' + row.step.id : undefined"
                  @click="expandedStep = expandedStep === row.step.id ? '' : row.step.id">
                  <span class="trace-step-name">
                    <span class="trace-step-icon" :data-kind="row.step.kind">
                      <component :is="row.outcome === 'failed' ? CircleAlert : kinds[row.step.kind].icon" :size="14" aria-hidden="true" />
                    </span>
                    <span class="trace-step-copy">
                      <strong>{{ row.step.title }}</strong>
                      <span>{{ kinds[row.step.kind].name }} · {{ row.label }}</span>
                    </span>
                    <span class="trace-step-time">
                      {{ formatTraceDuration(offset(row.step.start)) }}
                      <small>{{ row.outcome === 'unknown' ? '耗时未知' : formatTraceDuration(row.end - row.step.start) }}</small>
                    </span>
                    <ChevronDown :size="13" class="trace-disclosure" :class="{ 'trace-chevron-closed': expandedStep !== row.step.id }" aria-hidden="true" />
                  </span>
                  <span class="trace-lane" aria-hidden="true">
                    <span v-if="running || replayAt !== null" class="trace-playhead" :style="{ left: position(cursor) + '%' }" />
                    <span class="trace-bar" :data-kind="row.step.kind" :data-outcome="row.outcome" :style="barStyle(row.step, row.end)" />
                  </span>
                </Button>
                <div v-if="expandedStep === row.step.id" :id="id + '-' + row.step.id" class="trace-step-details">
                  <div class="trace-step-facts">
                    <span>开始 {{ formatTraceDuration(offset(row.step.start)) }}</span>
                    <span v-if="row.outcome && row.outcome !== 'unknown'">结束 {{ formatTraceDuration(offset(row.end)) }}</span>
                    <span>{{ row.label }}</span>
                  </div>
                  <p v-if="row.error" class="trace-step-error">{{ row.error }}</p>
                  <p v-else-if="row.summary">{{ row.summary }}</p>
                  <p v-else-if="row.outcome === 'unknown'">仅保留截止时已记录的步骤，结束时间待核对。</p>
                  <Button v-if="row.step.questionId && round.question?.id === row.step.questionId" type="button" size="sm" variant="outline"
                    @click="emit('showQuestion', row.step.questionId)">查看原问题</Button>
                </div>
              </li>
            </ol>
            <div v-else class="trace-no-matches" role="status">
              <p>{{ query.trim() || errorsOnly ? '当前范围内没有匹配的步骤。' : '此位置尚无步骤。' }}</p>
              <Button v-if="query.trim() || errorsOnly" type="button" size="sm" variant="outline"
                @click="query = ''; errorsOnly = false">清除筛选</Button>
            </div>
          </div>
        </section>

        <footer class="trace-footer">
          <div v-if="canReplay" class="trace-playback">
            <div class="trace-playback-actions">
              <Button type="button" variant="outline" size="sm" @click="togglePlayback">
                <Pause v-if="playing" aria-hidden="true" /><Play v-else aria-hidden="true" />
                {{ playing ? '暂停' : replayAt === null || replayAt >= duration ? '回放' : '继续回放' }}
              </Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label="回到起点" title="回到起点" @click="seek(0)">
                <RotateCcw aria-hidden="true" />
              </Button>
              <Select v-model="speed">
                <SelectTrigger size="sm" aria-label="回放倍速"><SelectValue /></SelectTrigger>
                <SelectContent side="top" align="start">
                  <SelectItem v-for="value in ['1', '2', '5', '10']" :key="value" :value="value">{{ value }}×</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="trace-seek">
              <label :for="id + '-seek'" class="sr-only">回放位置</label>
              <input :id="id + '-seek'" type="range" min="0" :max="Math.ceil(duration / 100)" :value="Math.round(cursor / 100)"
                :aria-valuetext="formatTraceDuration(cursor)" @input="seek(($event.target as HTMLInputElement).valueAsNumber * 100)" />
              <span>{{ formatTraceDuration(cursor) }} / {{ formatTraceDuration(duration) }}</span>
            </div>
            <Button type="button" variant="ghost" size="sm" class="trace-show-all" :disabled="replayAt === null" @click="seek(null)">
              查看全部
            </Button>
          </div>
          <p v-else-if="running" class="trace-live">
            <span aria-hidden="true"></span>{{ stopping ? '等待停止结果' : '实时更新' }} · 任务结束后可回放
          </p>
          <ul class="trace-legend" aria-label="时间线图例">
            <li v-for="(kind, key) in kinds" :key="key"><span :data-kind="key" aria-hidden="true" />{{ kind.name }}</li>
            <li><span data-outcome="failed" aria-hidden="true" />失败</li>
          </ul>
        </footer>
      </template>
      <div v-else class="trace-empty" role="status">
        <Activity :size="23" aria-hidden="true" />
        <h3>暂无追踪记录</h3>
        <p>可返回原会话，查看已经保存的消息和结论。</p>
      </div>
    </DialogContent>
  </Dialog>
</template>
