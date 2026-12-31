<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { ArrowUpRight, Bot, ChevronRight, RefreshCw, RotateCcw } from '@lucide/vue'
import CopyReference from '@/components/CopyReference.vue'
import { Button } from '@/components/ui/button'
import type { Reader } from '@/services/spec-reader'
import { useRecheck } from '../hooks/useRecheck'
import MeasurementForm from './MeasurementForm.vue'
import TrialPanel from './TrialPanel.vue'
import { describe, verificationContext } from '../schemas/acceptance'
import { accessBrief, recheckBrief, splitRechecks, type RecheckScope } from '../schemas/recheck'

const props = defineProps<{
  scope: RecheckScope
  reader: Reader
  busy: boolean
  withAssistant: boolean
  inTask?: boolean
  integrated?: boolean
}>()
defineEmits<{ verify: [ids: string[]]; refresh: [ids: string[]]; open: [task: string] }>()
const expanded = ref(false)
const panel = useTemplateRef('panel')
const parts = computed(() => splitRechecks(props.scope))
const remaining = computed(() => parts.value.remaining)
const edition = () => JSON.stringify([props.reader.specId, props.reader.version])
const { manual, active, stale, queue, saving, error, start, save, advance, stop, initialEnvironment } =
  useRecheck(() => remaining.value, edition)
watch(edition, () => { expanded.value = false })
watch(() => queue.value.length, (remaining, previous) => {
  if (!remaining && previous) void nextTick(() => panel.value?.querySelector<HTMLButtonElement>('.recheck-actions button:not(:disabled)')?.focus())
})
function begin(index = 0) {
  expanded.value = false
  start(index)
}
const recovery = computed(() => accessBrief(props.reader, remaining.value))
const brief = computed(() => recheckBrief(props.reader, remaining.value))
const groups = computed(() => [...remaining.value.affected, ...remaining.value.unavailable])
const tasks = computed(() => [...new Map(groups.value.map(g => [g.task.id, g.task])).values()])
const count = computed(() => remaining.value.ids.length)
const waiting = computed(() => !!count.value && tasks.value.every(t => t.stage === '等待中'))
const failed = computed(() => remaining.value.affected.reduce((n,g) => n + g.checks.filter(c => c.failure).length, 0))
const instruction = computed(() => {
  if (waiting.value) return '收到新实测后，点“检查新结果”。检查不会重复派发，也不会解除任务等待。'
  if (canRun.value) return '仅委托复验，保留原记录，不修改业务代码。'
  if (!manual.value.length) return '还没有可运行的用例。系统会在收到本版实测后更新进度。'
  if (manual.value.length === count.value) return '系统已核对受测文件，可直接记录本次实测。'
  return manual.value.length + ' 条可记录实测，其余 ' + (count.value - manual.value.length) + ' 条等待本版实测。'
})
const missing = computed(() => remaining.value.seen.size - count.value)
const canRun = computed(() => props.withAssistant && !parts.value.trials.length && count.value > 0 && count.value <= 1000)
</script>

<template>
  <section ref="panel" class="recheck" aria-label="本版复验" :class="{ recording:queue.length, automated:parts.trials.length }">
    <TrialPanel v-for="batch in parts.trials" :key="batch.task.id" :batch="batch" :busy="busy || saving || !!queue.length"
      :in-task="inTask" :integrated="integrated" :with-assistant="withAssistant && parts.trials.length===1 && !remaining.seen.size"
      @open="$emit('open',batch.task.id)" @refresh="$emit('refresh',batch.checks.map(c=>c.ac.id))" @verify="$emit('verify',scope.ids)" />
    <MeasurementForm v-if="active" :key="active.capture.token" :capture="active.capture" :busy="busy || saving"
      :ac="active.ac" :failure="active.failure" :destination="active.destination" :initial-environment="initialEnvironment"
      :saving="saving" :stale="stale" :error="error" :remaining="queue.length" @cancel="stop" @save="save" @skip="advance" />
    <div v-else-if="queue.length" role="status">
      <span v-if="saving">正在检查本次实测…</span>
      <template v-else>
        {{ error || '实测范围已更新，请重新选择需要复验的条件。' }}
        <Button size="sm" variant="outline" type="button" @click="stop">查看当前范围</Button>
      </template>
    </div>
    <template v-else-if="remaining.seen.size">
      <div class="recheck-title">
        <RotateCcw aria-hidden="true" />
        <strong v-if="failed && failed===count">{{ count }} 条复验未通过</strong>
        <strong v-else-if="failed">{{ failed }} 条未通过，另有 {{ count-failed }} 条需要复验</strong>
        <strong v-else-if="count">工程已更新，需复验 {{ count }} 条</strong>
        <strong v-else>{{ missing }} 条暂时无法核实</strong>
        <template v-if="!inTask">
          <button v-for="task in tasks" :key="task.id" type="button" class="task-link" @click="$emit('open',task.id)">
            任务 #{{ task.number }} · {{ task.stage }}<ArrowUpRight aria-hidden="true" />
          </button>
        </template>
      </div>
      <p v-if="count">{{ failed ? '修复后再复验。' : '' }}{{ instruction }}</p>
      <p v-if="missing">{{ count ? '另有 ' + missing + ' 条暂时无法核实。' : '' }}工程暂时无法读取。恢复访问后系统会重新检查。</p>
      <template v-if="!inTask">
        <p v-for="task in tasks.filter(t=>t.stage==='等待中' || t.stage==='待确认')" :key="task.id" class="task-note">{{task.next}}</p>
      </template>
      <div class="recheck-actions">
        <Button v-if="waiting || !count" type="button" size="sm" :disabled="busy" @click="$emit('refresh',[...scope.seen])">
          <RefreshCw aria-hidden="true" />{{ count ? '检查新结果' : '重新检查' }}
        </Button>
        <Button v-if="canRun" size="sm" :disabled="busy" @click="$emit('verify',scope.ids)">
          <Bot aria-hidden="true" />交给助手复验 {{ count }} 条
        </Button>
        <Button v-if="manual.length && !waiting" :variant="canRun ? 'outline' : 'default'" type="button" size="sm" :disabled="busy" @click="begin()">
          {{ canRun ? '我来复验' : '开始复验' }} {{ manual.length }} 条
        </Button>
        <Button v-if="count && !waiting" variant="outline" type="button" size="sm" :disabled="busy" @click="$emit('refresh',[...scope.seen])">
          <RefreshCw aria-hidden="true" />检查新结果
        </Button>
        <button type="button" class="disclose" :aria-expanded="expanded" @click="expanded = !expanded">
          {{ expanded ? '收起' : count ? '复验明细' : '查看原因' }}<ChevronRight aria-hidden="true" />
        </button>
      </div>
      <div v-if="expanded" class="recheck-details">
        <CopyReference v-if="missing" :disabled="busy" label="复制排查信息" :subject="missing+' 条'" :text="recovery" />
        <CopyReference v-if="count" :disabled="busy" label="复制明细" :subject="count+' 条'" :text="brief" />
        <div v-for="entry in groups" :key="entry.task.id+entry.checks[0].ac.id">
          <div v-for="{ ac, capture, failure } in entry.checks" :key="ac.id" class="step">
            <b>{{ ac.title }}</b> <small>{{ ac.id }} · {{ verificationContext(ac).boundary || verificationContext(ac).method }}</small>
            <p v-if="verificationContext(ac).steps">{{ verificationContext(ac).steps }}</p>
            <p>预期　{{ describe(ac) }}</p>
            <p v-if="failure" class="failure">上次实测　{{failure}}</p>
            <Button v-if="capture && manual.length" variant="outline" size="sm" type="button" :disabled="busy"
              :aria-label="'复验 '+ac.id+' '+ac.title" @click="begin(manual.findIndex(step => step.ac.id===ac.id))">从这条开始</Button>
            <small v-else-if="manual.length && !entry.group.unavailable.length">等待本版实测</small>
          </div>
          <details v-if="entry.group.unavailable.length || entry.group.changed.length || entry.requirements.length" :open="!!entry.group.unavailable.length">
            <summary>工程明细<template v-if="entry.group.changed.length || entry.group.unavailable.length"> · {{ entry.group.changed.length + entry.group.unavailable.length }} 个文件</template><template v-if="entry.requirements.length"> · {{ entry.requirements.length }} 项依赖</template></summary>
            <p v-for="source in entry.sources" :key="source">{{ source }}</p>
            <p v-for="path in entry.group.unavailable" :key="path">未能读取　{{ path }}</p>
            <p v-for="path in entry.group.changed" :key="path">内容已变　{{ path }}</p>
            <p v-for="need in entry.requirements" :key="need">{{ need }}</p>
          </details>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.recheck {
  display: grid; gap: 7px; padding: 12px 14px; border-radius: 9px;
  background: color-mix(in srgb, var(--workbench-warning) 6%, var(--acb-paper));
  font-size: 13px; line-height: 1.55; overflow-wrap: anywhere;
}
.recheck.recording {
  background:color-mix(in srgb,var(--acb-accent) 3%,var(--acb-paper));
  border:1px solid var(--acb-line); scroll-margin-block:12px;
}
.recheck.automated { padding:0; min-width:0; background:transparent; }
.recheck-title, .recheck-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 9px; }
.recheck-title { color: var(--workbench-warning); font-size: 14px; }
.recheck-title strong { font-weight: 600; margin-inline-end: auto; }
.task-link, .disclose { display: inline-flex; align-items: center; gap: 3px; min-height: 28px; color: var(--acb-accent); font-size: 13px; }
.task-link:hover, .disclose:hover { text-decoration: underline; }
.recheck svg { width: 15px; height: 15px; flex: none; }
.disclose[aria-expanded=true] svg { transform: rotate(90deg); }
.recheck-actions :deep(button[data-slot=button]) { min-height: 32px; font-size: 13px; white-space: normal; height: auto; }
.recheck-actions :deep(textarea) { flex-basis: 100%; min-width: 0; }
.recheck-details { min-width: 0; }
.step { border-top: 1px solid var(--acb-line); padding-block: 8px; }
.step small, .task-note, details { color: var(--acb-muted); font-size: 12px; }
.task-note { white-space:pre-line; }
.step .failure { color:var(--workbench-warning); }
.step > button[data-slot=button] { margin-block-start:5px; font-size:12px; min-height:32px; white-space:normal; }
summary { cursor: pointer; min-height: 26px; }
@media (width < 720px), (pointer: coarse) {
  .recheck-actions :deep(button[data-slot=button]), .step > button[data-slot=button], .task-link, .disclose, summary { min-height: 44px; }
}
</style>
