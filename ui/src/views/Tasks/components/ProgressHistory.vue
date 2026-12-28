<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { ProgressRun } from '@yss/protocol/board-progress'
import { attemptFinished, type Work } from '@/services/acceptance-board'
import { precheckNotes } from '../schemas/acceptance'
import { linkedWork, type ProgressIntent } from '../schemas/delivery'

const props = defineProps<{runs:ProgressRun[]; tasks:Work[]}>()
const emit = defineEmits<{progress:[intent:ProgressIntent]}>()
const expanded = ref(false)
const actions = {start:'接手',resume:'继续',pause:'暂停派发',stop:'撤销委托',legacy:'历史委托',observation:'补充实测',counterexample:'记录反例',followUp:'自动补验'} as const
const events = computed(()=>{
  const rows = new Map<string,{at:string; action:keyof typeof actions; runs:ProgressRun[]}>()
  for (const run of props.runs) {
    const given: {at:string; action:keyof typeof actions; batch:string}[] = run.events?.length ? [...run.events] :
      (run.issued ? [{at:run.issued, action:'legacy', batch:run.batch ?? run.issued}] : [])
    if (run.followUp) given.push({at:run.followUp.at,action:'followUp',batch:run.followUp.source ?? run.id})
    for (const note of precheckNotes(run,linkedWork(run,props.tasks))) {
      if (note.recorded && note.category) given.push({at:note.at,action:note.category,batch:run.id})
    }
    for (const event of given) {
      const key = [event.batch,event.action,event.at].join('/')
      const row = rows.get(key) ?? {at:event.at,action:event.action,runs:[] as ProgressRun[]}
      row.runs.push(run)
      rows.set(key,row)
    }
  }
  return [...rows].sort((a,b)=>b[1].at.localeCompare(a[1].at)).map(([key,row])=>{
    const ids = [...new Set(row.runs.map(r=>r.clause))]
    const tasks = new Set(row.runs.map(r=>r.task).filter(Boolean))
    const single = row.runs.length===1 && ['counterexample','observation','followUp'].includes(row.action) ? row.runs[0] : undefined
    return {key,at:row.at,label:actions[row.action],ids,count:tasks.size,single}
  })
})
const jobs = computed(()=>[...new Map(props.runs.flatMap(r=>r.jobs.filter(j=>j.job).map(j=>[j.job,j.status] as const))).values()])
const trials = computed(()=>{
  const links=props.runs.flatMap(r=>r.evidence.flatMap(e=>e.receipt && e.trial?[[e.receipt,e.trial] as const]:[]))
  const distinct=new Map(links)
  const errors=new Map<string,number>()
  let cases=0
  for (const trial of distinct.values()) {
    cases+=trial.total
    for (const issue of trial.repeatedErrors ?? []) errors.set(issue.code,(errors.get(issue.code) ?? 0)+issue.count)
  }
  return {count:distinct.size,cases,reused:links.filter(([,trial])=>trial.reused).length,
    errors:[...errors].sort((a,b)=>b[1]-a[1])}
})
const unverified=computed(()=>props.runs.flatMap(r=>r.evidence).filter(e=>
  ['Home 验收','修复后复验'].includes(e.stage) && e.result==='unverified' && !e.experience).length)
const rules=computed(()=>new Set(props.runs.flatMap(r=>r.jobs.filter(j=>j.job && j.structured).map(j=>j.job))).size)
const status = computed(()=>{
  const totals = new Map<string,number>()
  for (const job of jobs.value) {
    const name = job==='completed' ? '作业完成' : job==='failed' ? '作业失败' : job==='canceled' ? '已取消' :
      attemptFinished(job) ? '已结束' : '未确认结束'
    totals.set(name,(totals.get(name) ?? 0)+1)
  }
  return [...totals].map(([name,n])=>name+' '+n).join(' · ')
})
const last = computed(()=>[...props.runs.map(r=>r.updated),events.value[0]?.at ?? ''].sort().at(-1))
const stamp = (at:string) => new Date(at).toLocaleString('zh-CN',{hour12:false})
</script>
<template>
  <div class="timeline">
    <header><h3>执行时间线</h3><span v-if="last">执行更新于 {{stamp(last)}}</span></header>
    <ol v-if="events.length">
      <li v-for="item in expanded ? events : events.slice(0,5)" :key="item.key">
        <time :datetime="item.at">{{stamp(item.at)}}</time>
        <button v-if="item.single" class="event-link" @click="emit('progress',{action:'history',runs:[item.single.id]})">
          <b>{{item.label}} · {{item.single.clause}}</b><span>查看依据</span>
        </button>
        <Collapsible v-else>
          <CollapsibleTrigger>
            <b>{{item.label}} {{item.ids.length}} 条</b>
            <span v-if="item.count">{{item.count}} 项任务</span><ChevronDown aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent>{{item.ids.join('、')}}</CollapsibleContent>
        </Collapsible>
      </li>
    </ol>
    <button v-if="events.length>5" class="event-link" :aria-expanded="expanded" @click="expanded=!expanded">
      {{expanded?'收起早期记录':'展开早期 '+(events.length-5)+' 条记录'}}
    </button>
    <footer>
      <span v-if="jobs.length">{{status}}<template v-if="rules"> · 其中规则核对 {{rules}}</template></span>
      <span v-else>暂无关联作业</span>
      <span v-if="unverified">未验证答复 {{unverified}}</span>
      <span v-if="trials.count">{{trials.count}} 份实测回执 · {{trials.cases}} 用例次</span>
      <span v-if="trials.reused">复用实测 {{trials.reused}} 次</span>
    </footer>
    <Collapsible v-if="trials.errors.length" class="repeated">
      <CollapsibleTrigger>重复错误 · {{trials.errors.length}} 种<ChevronDown aria-hidden="true"/></CollapsibleTrigger>
      <CollapsibleContent>
        <p v-for="[code,n] in trials.errors" :key="code">{{code}} · {{n}} 用例次</p>
        <small>按实测回执去重。需先核对共同前提，不能直接推算缺陷数。</small>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>
<style scoped>
.event-link { color:var(--acb-accent); }
.timeline { padding:15px 18px; font-size:13px; color:var(--acb-muted); }
.repeated { margin-top:10px; border-top:1px solid var(--acb-line); overflow-wrap:anywhere; }
header, footer, button { display:flex; align-items:center; flex-wrap:wrap; gap:4px 12px; }
header, footer { justify-content:space-between; font-size:12px; }
h3, b { font-weight:600; color:var(--acb-ink); }
h3 { font-size:15px; }
ol { display:grid; padding:10px 0; }
li { position:relative; display:grid; grid-template-columns:160px 1fr; align-items:start; padding-left:19px; }
li::before { content:''; position:absolute; top:17px; left:0; background:var(--acb-accent); border-radius:50%; width:7px; height:7px; }
li:not(:last-child)::after { content:''; position:absolute; left:3px; top:27px; bottom:-13px; border-left:1px solid var(--acb-line); }
time { font-variant-numeric:tabular-nums; line-height:41px; font-size:12px; }
button { cursor:pointer; min-height:41px; text-align:left; }
button:hover b, button:focus-visible b { color:var(--acb-accent); }
button[aria-expanded=true] svg { transform:rotate(180deg); }
button + div { padding-bottom:8px; }
@container (width < 550px) {
  .timeline { padding:10px 12px; }
  li { grid-template-columns:1fr; padding-top:8px; }
  time { line-height:22px; }
}
@media (width < 720px), (pointer:coarse) { button { min-height:44px; } }
</style>
