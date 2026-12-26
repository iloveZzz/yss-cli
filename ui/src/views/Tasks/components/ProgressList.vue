<script setup lang="ts">
import { computed, reactive, shallowRef, watch } from 'vue'
import { Bot, ChevronRight, Pause, Play } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import type { Reader } from '@/services/spec-reader'
import type { BoardSnapshot } from '@/services/acceptance-board'
import { canResume, isActive, linkedWork, memberName, phaseNames, runGroups, type ProgressIntent } from '../schemas/delivery'

const props = defineProps<{
  view: ProgressView; reader?: Reader; board: BoardSnapshot; runs: ProgressRun[]; busy: boolean; canWrite: boolean; decisions?: boolean
  summary?: boolean
}>()
const emit = defineEmits<{ progress: [action: ProgressIntent]; open: [id: string] }>()
const checked = shallowRef<string[]>([])
const expanded = reactive(new Set<string>())
const resumeIds = computed(() => props.runs.filter(canResume).map(r => r.id))
const activeIds = computed(() => props.runs.filter(isActive).map(r => r.id))
const validSelection = computed(() => resumeIds.value.filter(id => checked.value.includes(id)))
watch(() => props.reader?.version, () => { checked.value = []; expanded.clear() })
function describe(run:ProgressRun) {
  const job = run.jobs.at(-1)
  return {
    run, task: linkedWork(run, props.board.tasks),
    title: props.reader?.acs.find(c => c.id === run.clause)?.title,
    actor: job?.bot ? memberName(props.view, job.bot) : '',
  }
}
const groups = computed(() => runGroups(props.runs).map(items => ({
  key:items[0].id, reason:items[0].reason, ids:items.map(r => r.id), entries:items.map(describe),
})))
const heading = computed(() => props.decisions ? '待处理异常' : props.summary ? '所选范围执行记录' : '本版执行记录')
function toggle(id: string, value: boolean) {
  checked.value = value ? [...validSelection.value,id] : validSelection.value.filter(i => i !== id)
}
</script>
<template>
  <section class="delivery-list" :aria-label="heading">
    <header>
      <Bot />
      <b>{{ heading }} · {{ runs.length }} 条</b>
      <small v-if="!summary">{{reader?.title}}</small>
      <div class="grow" />
      <Button v-if="canWrite && activeIds.length" variant="outline" :disabled="busy"
        @click="emit('progress',{ action:'pause',runs:activeIds })"><Pause />暂停{{summary ? '范围内' : '本版'}} {{activeIds.length}} 条</Button>
      <template v-if="canWrite && resumeIds.length>1 && (groups.length>1 || expanded.size>0)">
        <button class="accent" @click="checked = validSelection.length === resumeIds.length ? [] : resumeIds">
          {{ validSelection.length === resumeIds.length ? '取消全选' : '全选可恢复项' }}
        </button>
        <Button :disabled="busy || !validSelection.length" @click="emit('progress',{action:'resume',runs:validSelection})">
          <Play />{{ view.authorized ? '继续所选' : '续权并继续' }} {{validSelection.length}} 条
        </Button>
      </template>
    </header>
    <template v-for="group in groups" :key="group.key">
      <div v-if="group.ids.length>1" class="run-entry shared-issue">
        <span class="acb-badge" data-stage="受阻">{{group.ids.length}} 条受阻</span>
        <div class="run-link">
          {{group.reason}}
          <button class="accent" :aria-expanded="expanded.has(group.key)"
            @click="expanded.has(group.key) ? expanded.delete(group.key) : expanded.add(group.key)">
            {{expanded.has(group.key) ? '收起' : '展开'}} {{group.ids.length}} 条明细
          </button>
        </div>
        <Button v-if="canWrite" :disabled="busy" @click="emit('progress',{action:'resume',runs:group.ids})">
          <Play />{{view.authorized ? '处理后恢复' : '重新授权并恢复'}} {{group.ids.length}} 条
        </Button>
      </div>
      <div v-if="group.ids.length===1 || expanded.has(group.key)">
      <div v-for="{run, task, title, actor} in group.entries" :key="run.id" class="run-entry">
      <Checkbox v-if="canWrite && canResume(run) && resumeIds.length>1" :aria-label="'选择恢复 ' + run.clause"
        :model-value="validSelection.includes(run.id)" @update:model-value="toggle(run.id, $event===true)" />
      <span class="acb-badge" :data-stage="phaseNames[run.phase]">{{ phaseNames[run.phase] }}</span>
      <button class="run-link" :data-return-id="'run:'+run.id" @click="emit('progress',{action:'history',runs:[run.id]})">
        <b>{{run.clause}}　{{title}}</b>
        <small v-if="group.ids.length===1">{{ run.reason || (run.phase === 'queued' ? '等待执行回执' : '查看执行与验收依据') }}</small>
      </button>
      <span>{{ actor }}<small v-if="run.round">返修 {{ run.round }}/3</small></span>
      <button v-if="task" class="accent" @click="emit('open',task.id)">任务 #{{task.number}}</button>
      <Button v-if="canWrite && isActive(run)" :disabled="busy" variant="outline" :aria-label="'暂停 '+run.clause"
        @click="emit('progress',{action:'pause',runs:[run.id]})">暂停</Button>
      <Button v-else-if="canWrite && canResume(run)" :disabled="busy" variant="outline" :aria-label="'继续 '+run.clause"
        @click="emit('progress',{action:'resume',runs:[run.id]})">
        {{ run.phase === 'failed' ? '处理后复验' : view.authorized ? '继续' : '重新授权' }}
      </Button>
      <button class="accent" @click="emit('progress',{action:'history',runs:[run.id]})">详情<ChevronRight /></button>
      </div>
      </div>
    </template>
  </section>
</template>
<style scoped>
.delivery-list { border:1px solid var(--acb-line); border-radius:10px; overflow:hidden; background:var(--acb-paper); margin-bottom:6px; flex-shrink:0; }
.shared-issue .run-link { flex-basis:190px; }
.shared-issue .run-link button { display:block; font-size:12px; margin-top:3px; }
header, .run-entry { display:flex; align-items:center; flex-wrap:wrap; gap:7px 12px; padding:8px 13px; overflow-wrap:anywhere; }
header { background:var(--acb-tint) }
.run-entry { border-top:1px solid var(--acb-line) }
.run-entry:hover { background:var(--acb-tint) }
small { font-size:12px; color:var(--acb-muted); display:block; }
svg { width:15px; height:15px; display:inline-block; vertical-align:middle; }
.run-link { flex:1 1 150px; text-align:left; min-width:0; }
.run-link b { font-weight:550; }
.run-link small { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
@media (width < 720px) {
  .run-entry,header { gap:4px 7px; padding:7px 9px; }
  .run-entry .run-link { flex-basis:55%; }
  button:not([data-slot=checkbox]) { min-height:40px }
}
</style>
