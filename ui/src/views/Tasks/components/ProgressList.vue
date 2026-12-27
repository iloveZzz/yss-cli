<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import type { Reader } from '@/services/spec-reader'
import type { BoardSnapshot } from '@/services/acceptance-board'
import { linkedWork, memberName, runGroups, type ProgressIntent } from '../schemas/delivery'
import { controlAction, progressLabel } from '../schemas/acceptance'
import RenewalNotice from './RenewalNotice.vue'
import ProgressHistory from './ProgressHistory.vue'
import ProgressAction from './ProgressAction.vue'

const props = defineProps<{
  view: ProgressView; reader?: Reader; board: BoardSnapshot; runs: ProgressRun[]; busy: boolean; canWrite: boolean
  decisions?: boolean; summary?: boolean; results?: Map<string,string>
}>()
const emit = defineEmits<{ progress:[action:ProgressIntent]; open:[id:string]; locate:[clause:string] }>()
const ledger = computed(() => !props.decisions && !props.summary)
const action = computed(() => props.canWrite && props.summary && controlAction(props.runs,false))
const heading = computed(() => props.decisions ? '需要核对的验收' : props.summary ? '所选执行记录' : '逐条依据')
const titles = computed(() => new Map(props.reader?.acs.map(c => [c.id,c.title])))
function entry(run: ProgressRun) {
  const job = run.jobs.findLast(j=>j.job)
  const task = linkedWork(run, props.board.tasks)
  return {
    run, task, title:titles.value.get(run.clause) || task?.title,
    actor:job?.bot ? memberName(props.view,job.bot) : '',
    written:run.evidence.some(e=>e.stage==='自动写回' && e.result==='passed' && e.receipt),
    counterexample:run.phase!=='failed' && props.results?.get(run.clause)==='未通过',
  }
}
const batches = computed(() => {
  const byBatch = new Map<string, ProgressRun[]>()
  for (const run of props.runs) {
    const id = ledger.value ? run.batch ?? '' : ''
    const list = byBatch.get(id) ?? []
    list.push(run)
    byBatch.set(id,list)
  }
  return [...byBatch].map(([id, records]) => ({
    id, issued:records.find(r => r.issued)?.issued, count:records.length,
    groups:(ledger.value ? records.map(r=>[r]) : runGroups(records)).map(items => ({
      key:items[0].id, reason:items[0].reason, entries:items.map(entry),
    })),
  })).sort((a,b) => (b.issued ?? '').localeCompare(a.issued ?? ''))
})
</script>
<template>
  <section class="delivery-list" :aria-label="heading">
    <ProgressHistory v-if="ledger" :runs="runs" :tasks="board.tasks" @progress="emit('progress',$event)" />
    <header>
      <h3>{{ heading }} <small>{{ runs.length }} 条</small></h3>
      <ProgressAction v-if="action" :action="action" :busy="busy" @progress="emit('progress',$event)" />
    </header>
    <RenewalNotice v-if="!ledger" :runs="runs" :can-write="canWrite" :busy="busy" @progress="emit('progress',$event)" />
    <section v-for="batch in batches" :key="batch.id">
      <div v-if="ledger && batches.length>1" class="batch-title">
        <small>{{ batch.issued ? new Date(batch.issued).toLocaleString() : '历史委托' }} · {{ batch.count }} 条</small>
      </div>
      <Collapsible v-for="group in batch.groups" :key="group.key+':'+group.entries.length" :default-open="group.entries.length===1">
        <CollapsibleTrigger v-if="group.entries.length>1" class="group-trigger">
          <b>{{ group.entries.length }} 条{{group.entries[0].run.renewal ? '委托明细' : '同一原因'}}</b>
          <span v-if="!group.entries[0].run.renewal">{{ group.reason }}</span><ChevronDown />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div v-for="{run, task, title, actor, written, counterexample} in group.entries" :key="run.id" class="run-entry">
            <button class="run-link" :data-return-id="'run:'+run.id"
              :aria-label="run.clause+' '+(title || '')+' '+progressLabel(run)+'，查看执行依据'"
              @click="emit('progress',{action:'history',runs:[run.id]})">
              <small>{{run.clause}}</small><b>{{ title || '执行依据' }}</b>
              <span class="stage" :data-phase="run.phase">{{progressLabel(run)}}</span><ChevronRight />
            </button>
            <div class="meta">
              <small v-if="actor">{{actor}}</small>
              <small v-if="written">本机已写回</small>
              <small v-if="counterexample">有未通过记录</small>
              <button v-if="task" @click="emit('open',task.id)">任务 #{{task.number}}</button>
              <button v-if="ledger" :aria-label="'定位 '+run.clause+' 所属需求'" @click="emit('locate',run.clause)">查看需求</button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  </section>
</template>
<style scoped>
.delivery-list { container-type:inline-size; min-width:0; border:1px solid var(--acb-line); border-radius:10px; background:var(--acb-paper); flex-shrink:0; overflow-wrap:anywhere; }
.delivery-list :deep(svg) { width:15px; height:15px; flex:none; }
header, .meta, .run-entry { display:flex; align-items:center; flex-wrap:wrap; gap:4px 12px; }
header { border-top:1px solid var(--acb-line); justify-content:space-between; padding:9px 14px; }
h3 { font-size:15px; font-weight:600; }
small, .meta { font-size:12px; color:var(--acb-muted); font-weight:400; }
.meta { padding-right:12px; }
.meta:empty { display:none; }
.meta button { color:var(--acb-accent); cursor:pointer; min-height:28px; }
.meta button:hover { text-decoration:underline; }
.batch-title, .run-entry, .group-trigger { border-top:1px solid var(--acb-line); }
.batch-title { background:var(--acb-tint); padding:4px 14px; }
.run-entry { padding-left:4px; gap:0 14px; }
.run-link, .group-trigger { display:grid; align-items:center; grid-template-columns:max-content minmax(0,1fr) max-content 16px; gap:9px; text-align:left; font-size:13px; min-height:44px; padding:8px 10px; cursor:pointer; }
.run-link { flex:1 1 310px; min-width:0; border-radius:7px; }
.run-link b { font-weight:500; }
.stage { color:var(--acb-muted); font-size:12px; }
.stage[data-phase=passed] { color:var(--acb-accent); }
.stage:is([data-phase=failed],[data-phase=blocked]) { color:light-dark(#854800,#ffbd7c); }
.group-trigger { width:100%; grid-template-columns:minmax(0,1fr) 16px; }
.group-trigger span { grid-area:2 / 1; color:var(--acb-muted); }
.group-trigger[aria-expanded=true] svg { transform:rotate(180deg); }
.run-link:hover, .group-trigger:hover { background:var(--acb-tint); }
button:focus-visible { outline:2px solid var(--acb-accent); outline-offset:-2px; }
@container (width < 680px) {
  .run-link { flex-basis:100%; padding-bottom:5px; }
  .meta { flex-basis:100%; padding:0 10px 5px; }
}
@container (width < 370px) {
  .run-link { grid-template-columns:1fr max-content 16px; gap:3px; }
  .run-link b { grid-area:2 / 1 / 3 / 3; }
}
@media (width < 720px), (pointer:coarse) { .meta button { min-height:44px; } }
</style>
