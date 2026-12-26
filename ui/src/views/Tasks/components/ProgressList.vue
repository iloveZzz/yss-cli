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
  results?: Map<string,string>
}>()
const emit = defineEmits<{ progress: [action: ProgressIntent]; open: [id: string]; locate: [clause:string] }>()
const checked = shallowRef<string[]>([])
const expanded = reactive(new Set<string>())
const resumable = computed(() => props.runs.filter(canResume))
const resumeIds = computed(() => resumable.value.map(r => r.id))
const configKey = (run:ProgressRun) => JSON.stringify(run.config ?? props.view.config)
const mixed = computed(() => new Set(resumable.value.map(configKey)).size > 1)
const compatibleIds = computed(() => {
  const sample = resumable.value.find(run => checked.value.includes(run.id))
  if (!sample) return resumeIds.value
  const key = configKey(sample)
  return resumable.value.filter(run => configKey(run)===key).map(run => run.id)
})
const activeIds = computed(() => props.runs.filter(r => isActive(r) || r.phase==='waiting').map(r => r.id))
const validSelection = computed(() => compatibleIds.value.filter(id => checked.value.includes(id)))
watch(validSelection, ids => { if (ids.length !== checked.value.length) checked.value = ids })
watch([() => props.reader?.version, () => props.reader?.specId], () => { checked.value = []; expanded.clear() })
function describe(run:ProgressRun) {
  const job = run.jobs.at(-1)
  return {
    run, task: linkedWork(run, props.board.tasks),
    written:run.evidence.some(e=>e.stage==='自动写回' && e.result==='passed' && e.receipt),
    title: props.reader?.acs.find(c => c.id === run.clause)?.title,
    actor: job?.bot ? memberName(props.view, job.bot) : '',
  }
}
const ledger = computed(() => !props.decisions && !props.summary)
const batches = computed(() => {
  const byBatch = new Map<string, ProgressRun[]>()
  for (const run of props.runs) {
    const id = ledger.value ? run.batch ?? '' : ''
    const list = byBatch.get(id) ?? []
    list.push(run)
    byBatch.set(id,list)
  }
  return [...byBatch].map(([id, records]) => {
    const issued = records.find(r => r.issued)?.issued
    const stages = new Map<string, number>()
    for (const run of records) {
      const name = phaseNames[run.phase]
      stages.set(name, (stages.get(name) ?? 0) + 1)
    }
    return {
      id, issued, count:records.length,
      status:[...stages].map(([name,count])=>name + ' ' + count + ' 条').join(' · '),
      groups:(ledger.value ? records.map(r=>[r]) : runGroups(records)).map(items => ({
        key:items[0].id, reason:items[0].reason, ids:items.map(r => r.id), entries:items.map(describe),
      })),
    }
  }).sort((a,b) => (b.issued ?? '').localeCompare(a.issued ?? ''))
})
const batchCount = computed(() => batches.value.filter(batch => batch.id).length)
const heading = computed(() => props.decisions ? '需要核对的验收' : props.summary ? '所选范围执行记录' : 'Bot 执行记录')
function jump(run:ProgressRun) {
  if (ledger.value) emit('locate',run.clause)
  else emit('progress',{action:'history',runs:[run.id]})
}
function toggleGroup(key:string, ids:string[]) {
  if (!expanded.delete(key)) expanded.add(key)
  else checked.value = checked.value.filter(id => !ids.includes(id))
}
function toggle(id: string, value: boolean) {
  if (!compatibleIds.value.includes(id)) return
  checked.value = value ? [...validSelection.value,id] : validSelection.value.filter(i => i !== id)
}
</script>
<template>
  <section class="delivery-list" :aria-label="heading">
    <header>
      <Bot />
      <b>{{ heading }}</b>
      <small><template v-if="batchCount">{{ batchCount }} 次委托 · </template>{{ runs.length }} 条验收</small>
      <div class="grow" />
      <Button v-if="canWrite && activeIds.length>1" variant="outline" :disabled="busy"
        @click="emit('progress',{ action:'pause',runs:activeIds })"><Pause />暂停{{summary ? '范围内' : '本版'}} {{activeIds.length}} 条</Button>
      <template v-if="canWrite && resumeIds.length>1 && (ledger || batches[0]?.groups.length>1 || expanded.size>0)">
        <small v-if="mixed && !validSelection.length">不同设置需分开恢复</small>
        <button v-else class="accent" @click="checked = validSelection.length === compatibleIds.length ? [] : compatibleIds">
          {{ validSelection.length === compatibleIds.length ? '取消全选' : mixed ? '全选相同设置 '+compatibleIds.length+' 条' : '全选可恢复项' }}
        </button>
        <Button v-if="validSelection.length" :disabled="busy" @click="emit('progress',{action:'resume',runs:validSelection})">
          <Play />核对并继续 {{validSelection.length}} 条
        </Button>
      </template>
    </header>
    <template v-for="(batch,index) in batches" :key="batch.id">
      <div v-if="ledger" class="batch-title">
        <b>{{ batch.id ? '第 ' + (batchCount-index) + ' 次委托' : '历史执行记录' }}</b>
        <small v-if="batch.issued">{{ new Date(batch.issued).toLocaleString() }}</small>
        <span class="grow" /><small v-if="batch.count>1">{{batch.status}}</small>
      </div>
      <template v-for="group in batch.groups" :key="group.key">
      <div v-if="group.ids.length>1" class="run-entry shared-issue">
        <span class="acb-badge" data-stage="受阻">{{group.ids.length}} 条受阻</span>
        <div class="run-link">
          {{group.reason}}
          <button class="accent" :aria-expanded="expanded.has(group.key)"
            @click="toggleGroup(group.key,group.ids)">
            {{expanded.has(group.key) ? '收起' : '展开'}} {{group.ids.length}} 条明细
          </button>
        </div>
        <Button v-if="canWrite" :disabled="busy" @click="emit('progress',{action:'resume',runs:group.ids})">
          <Play />核对并继续 {{group.ids.length}} 条
        </Button>
      </div>
      <div v-if="group.ids.length===1 || expanded.has(group.key)">
      <div v-for="{run, task, title, actor, written} in group.entries" :key="run.id" class="run-entry">
      <Checkbox v-if="canWrite && canResume(run) && resumeIds.length>1" :aria-label="'选择恢复 ' + run.clause"
        :disabled="busy || !compatibleIds.includes(run.id)" :title="!compatibleIds.includes(run.id) ? '设置不同，请分开恢复' : undefined"
        :model-value="validSelection.includes(run.id)" @update:model-value="toggle(run.id, $event===true)" />
      <span>
        <span class="acb-badge" :data-stage="phaseNames[run.phase]">{{ phaseNames[run.phase] }}</span>
        <small v-if="results?.has(run.clause) && !['passed','failed'].includes(run.phase)">验收 · {{ results.get(run.clause) }}</small>
      </span>
      <button class="run-link" :data-return-id="'run:'+run.id" @click="jump(run)">
        <b>{{run.clause}}　{{title}} <span v-if="!ledger" class="evidence-link">{{run.phase==='failed'?'失败依据':'过程与依据'}}</span><ChevronRight /></b>
        <small v-if="group.ids.length===1 && run.reason">{{ run.reason }}</small>
      </button>
      <span v-if="actor || run.round || written">
        {{ actor }}<small v-if="run.round">返修 {{ run.round }}/3</small>
        <small v-if="written">本机已写回</small>
      </span>
      <button v-if="task" class="accent" @click="emit('open',task.id)">任务 #{{task.number}}</button>
      <Button v-if="canWrite && (isActive(run) || run.phase==='waiting')" :disabled="busy" variant="outline" :aria-label="'暂停 '+run.clause"
        @click="emit('progress',{action:'pause',runs:[run.id]})">暂停</Button>
      <Button v-else-if="canWrite && canResume(run)" :disabled="busy" variant="outline" :aria-label="'继续 '+run.clause"
        @click="emit('progress',{action:'resume',runs:[run.id]})">
        {{ run.phase === 'failed' ? '核对并复验' : run.phase === 'stopped' ? '核对并恢复' : run.phase==='paused' ? '继续' : '处理' }}
      </Button>
      <Button v-if="canWrite && !['passed','stopped'].includes(run.phase)" variant="ghost" :disabled="busy"
        :aria-label="'停止 '+run.clause" @click="emit('progress',{action:'stop',runs:[run.id]})">停止</Button>
      <button v-if="ledger" class="accent" :aria-label="run.clause+' 过程与依据'" @click="emit('progress',{action:'history',runs:[run.id]})">过程与依据<ChevronRight /></button>
      </div>
      </div>
      </template>
    </template>
  </section>
</template>
<style scoped>
.delivery-list { container-type:inline-size; border:1px solid var(--acb-line); border-radius:10px; overflow:hidden; background:var(--acb-paper); margin-bottom:6px; flex-shrink:0; }
.shared-issue .run-link { flex-basis:190px; }
.shared-issue .run-link button { display:block; font-size:12px; margin-top:3px; }
.batch-title, header, .run-entry { display:flex; align-items:center; flex-wrap:wrap; gap:7px 12px; padding:8px 13px; overflow-wrap:anywhere; }
header { min-height:48px; }
header b { font-size:15px; }
.batch-title { background:var(--acb-tint); border-top:1px solid var(--acb-line); }
.run-link:hover b { color:var(--acb-accent); }
.run-link svg { color:var(--acb-muted); }
.evidence-link { color:var(--acb-accent); font-size:12px; font-weight:400; }
.run-entry { border-top:1px solid var(--acb-line) }
.run-entry:hover { background:var(--acb-tint) }
small { font-size:12px; color:var(--acb-muted); display:block; }
svg { width:15px; height:15px; display:inline-block; vertical-align:middle; }
.run-link { flex:1 1 150px; text-align:left; min-width:0; }
.run-link b { font-weight:550; }
.run-link small { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
@media (width < 720px) {
  .batch-title,.run-entry,header { gap:4px 7px; padding:7px 9px; }
  .run-entry .run-link { flex-basis:55%; }
  button:not([data-slot=checkbox]) { min-height:40px }
}
@container (width < 420px) {
  header, .batch-title, .run-entry { gap:4px 7px; padding:8px; }
  .run-entry > button[data-slot=button] { padding-inline:7px; }
  .run-entry .run-link { flex-basis:100%; order:-1; }
  .batch-title small { font-size:11px; }
  .run-entry > button.accent:last-child { margin-left:auto; }
}
</style>
