<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight } from '@lucide/vue'
import TaskProcessEntry from '../../../ui/src/components/workflow/TaskProcessEntry.vue'
import TaskProcessDialog from '../../../ui/src/components/workflow/TaskProcessDialog.vue'
import { clearedFor, visibleRuns, taskRecords } from './trail'
import { finish, type Task } from './model'
import type { FlowEvent } from '../../../ui/src/components/workflow/FlowPlayback.vue'
import type { Pilot } from './pilot'

const props = defineProps<{ task: Task; p: Pilot }>()
const emit = defineEmits<{ record: [ref: string] }>()
const open = ref(false)
function show() {
  open.value = true
}
const attempts = computed(() => visibleRuns(props.task, props.p))
const records = computed(() => taskRecords(props.task, props.p))
// Keep the failed original attempts visible after a successful retest.
function lastStepState(ref: string): FlowEvent['state'] {
  if (['R53-1', 'R21-1', 'R21-2'].includes(ref)) return 'failed'
  if (ref === 'R53-2') return 'done'
  if (ref !== attempts.value.at(-1)?.ref) return
  if (finish(props.task)) return 'done'
  if (props.task.blocked || props.task.stage === 2) return 'waiting'
  if (props.task.stage === 1) return 'running'
}
const events = computed(() => {
  // Old and unlinked rounds remain available without being counted in this edition.
  if (props.task.bot?.scope !== '本版明确' || props.task.id === 32) return
  const steps = attempts.value.flatMap(r => r.detail.filter(Boolean).map((line, i) => ({
    key: r.ref + '-' + i, label: line, detail: r.who + ' · ' + line, run: r,
    state: i === r.detail.length - 1 ? lastStepState(r.ref) : undefined,
  })))
  return steps.length ? steps : undefined
})
const available = computed(() => records.value.length || attempts.value.length || clearedFor(props.p, props.task))
function round(ref: string) {
  open.value = false
  emit('record', ref)
}
</script>

<template>
  <slot v-if="available" name="trigger" :show="show">
    <TaskProcessEntry :number="task.id" :attempts="attempts.length" :entries="records.length" @click="show" />
  </slot>
  <TaskProcessDialog v-if="available && open" :number="task.id" :description="task.title"
    :events="events" :records="records" @close="open=false">
    <ol aria-label="执行时间线" class="process-trail">
      <li v-for="(event, i) in events" :key="event.key" :data-state="event.state">
        <small v-if="events?.[i-1]?.run !== event.run">{{ event.run.who }} · {{ event.run.title }}</small>
        <span v-if="event.state === 'failed'" class="failure">{{ task.id === 53 ? '首测失败' : '执行失败' }} · </span>
        {{ event.label }}
      </li>
    </ol>
    <template #records>
      <div class="record-sheet">
        <small v-if="clearedFor(p, task)">原会话已清空，仅显示仍可见的任务记录。</small>
        <slot />
        <div v-for="(r, i) in attempts" :key="r.ref" class="attempt">
          <b>第 {{ i + 1 }} 次 · {{ r.who }}</b>
          <span>{{ r.title }} · {{ r.result }}</span>
          <button type="button" @click="round(r.ref)">定位原轮次 · {{ r.ref }}<ArrowUpRight /></button>
        </div>
        <ol v-if="records.length" aria-label="工作记录" class="process-trail">
          <li v-for="entry in records" :key="entry.key" :data-state="entry.state">{{ entry.detail }}</li>
        </ol>
      </div>
    </template>
  </TaskProcessDialog>
</template>

<style scoped>
.record-sheet, .attempt { display:grid; gap:10px; color:var(--foreground); font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
.attempt { background:var(--muted); border-radius:8px; gap:4px; padding:12px; }
.attempt button { display:flex; align-items:center; gap:4px; width:fit-content; min-height:32px; color:var(--primary); }
.attempt svg { width:14px; height:14px; }
.process-trail { margin:0; padding:0; list-style:none; font-size:14px; }
.process-trail li { position:relative; padding-inline-start:20px; overflow-wrap:anywhere; }
.process-trail li + li { margin-block-start:14px; }
.process-trail li:not(:last-child)::before { content:''; position:absolute; left:4px; inset-block:9px -22px; border-inline-start:1px solid var(--border); }
.process-trail li::after { content:''; position:absolute; top:6px; left:0; width:9px; height:9px; border-radius:50%; border:2px solid var(--muted-foreground); background:var(--background); }
.process-trail li:is([data-state=done],[data-state=running])::after { border-color:var(--primary); }
.process-trail li[data-state=waiting]::after { border-color:var(--workbench-warning); }
.process-trail li[data-state=failed]::after { border-color:var(--workbench-danger, var(--ap-bad, #a42a30)); }
.failure { color:var(--workbench-danger, var(--ap-bad, #a42a30)); }
small { display:block; font-size:12px; color:var(--muted-foreground); }
</style>
