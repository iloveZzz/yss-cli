<script setup lang="ts">
import { computed, ref } from 'vue'
import FlowPlayback from '@/components/workflow/FlowPlayback.vue'
import { localTime } from '@/features/acceptance-board'
import { ChevronDown } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { ProgressRun } from '@yss/protocol/board-progress'
import { attemptFinished, type Work } from '@/services/acceptance-board'
import { precheckNotes } from '../schemas/acceptance'
import { executionStats, launchReason, operatorStats } from '../schemas/executionStats'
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
    return {key,at:row.at,action:row.action,label:actions[row.action],ids,count:tasks.size,single}
  })
})
const replay = computed(() => [...events.value].reverse().map(row => ({
  key: row.key, label: row.label, time: localTime(row.at),
  detail: [row.label, row.ids.length + ' 条验收', row.count ? row.count + ' 项任务' : '', row.ids.join('、')].filter(Boolean).join(' · '),
})))
const jobs = computed(()=>[...new Map(props.runs.flatMap(r=>r.jobs.filter(j=>j.job).map(j=>[j.job,j.status] as const))).values()])
const trials = computed(()=>executionStats(props.runs))
const recorded = computed(() => {
  const counts = operatorStats(props.runs, props.tasks)
  const controls = events.value.filter(row => ['start','resume','pause','stop'].includes(row.action))
  const grants = controls.filter(row => row.action === 'start' || row.action === 'resume').length
  return { ...counts, grants, stops: controls.length - grants }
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
    <FlowPlayback v-if="replay.length>1" :events="replay" title="验收记录" />
    <ol v-if="events.length">
      <li v-for="item in expanded ? events : events.slice(0,5)" :key="item.key">
        <time :datetime="item.at">{{stamp(item.at)}}</time>
        <button v-if="item.single" class="event-link" @click="emit('progress',{action:'history',runs:[item.single.id]})">
          <b>{{item.label}} · {{item.single.clause}}</b><span>查看依据</span>
        </button>
        <Collapsible v-else>
          <CollapsibleTrigger class="event-link">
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
      <span v-if="trials.count">{{trials.count}} 份实测回执 · 用例执行 {{trials.cases}} 次</span>
      <span v-if="trials.reused">复用记录 {{trials.reused}} 条</span>
    </footer>
    <Collapsible v-if="Object.values(recorded).some(Boolean)" class="repeated">
      <CollapsibleTrigger class="event-link">委托操作与人工记录<ChevronDown aria-hidden="true" /></CollapsibleTrigger>
      <CollapsibleContent>
        <p>接手或继续 {{ recorded.grants }} 批 · 暂停或撤销 {{ recorded.stops }} 批</p>
        <p>分支验收答复 {{ recorded.reviews }} 次 · 作业答复 {{ recorded.answers }} 次</p>
        <p>本轮体验反馈 {{ recorded.experiences }} 条 · 其他观察 {{ recorded.observations }} 条 · 反例 {{ recorded.counterexamples }} 条</p>
        <small>同批委托只计一次。仅统计当前可见、能对应到任务和条款的记录。未答复的请求和自动补验不计入人工记录。</small>
      </CollapsibleContent>
    </Collapsible>
    <Collapsible v-if="trials.count || trials.starts.length || trials.checked || trials.unknown || trials.mismatches.length || trials.intercepted" class="repeated">
      <CollapsibleTrigger class="event-link">
        <span v-if="trials.starts.length || !trials.legacy">本版测试启动 {{trials.starts.length}} 次 · 同输入再启动 {{trials.repeats.length}} 次</span>
        <span v-else>历史回执未记录启动次数</span>
        <span v-if="trials.checked || trials.mismatches.length">已确认误派发 {{trials.mismatches.length}} 次</span>
        <span v-else-if="trials.unknown">误派发暂无可靠统计</span>
        <span v-if="trials.intercepted">派发前拦截 {{trials.intercepted}} 个请求</span>
        <ChevronDown aria-hidden="true"/>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p v-if="trials.repeats.length">其中反例复验或新依据补验 {{ trials.rechecks }} 次，其他再次启动 {{ trials.otherRepeats }} 次。</p>
        <small>同版本、范围、测试计划和环境下，首次以后的启动按原因列出。判断能否省去还需核对当时的依据和请求。复用和等待不计入启动。同一条款在同一受测版本和输入下多次引用同一回执，只计一次复用。</small>
        <p v-if="trials.legacy">{{trials.legacy}} 份历史回执未纳入启动统计<span v-if="trials.legacyRepeats">，其中 {{trials.legacyRepeats}} 份为相同输入的额外记录</span>。</p>
        <p v-if="trials.unknown">{{trials.unknown}} 个作业缺少完整派发依据，已排除，无需补录。</p>
        <button v-for="({prior,start},i) in trials.repeats" :key="i" class="event-link"
          @click="emit('progress',{action:'history',runs:[...new Set([prior.run,start.run])]})">
          <b>{{start.runner}} · {{prior.clause}} → {{start.clause}}</b>
          <span>{{stamp(prior.at)}} → {{stamp(start.at)}} · {{launchReason[start.reason]}}</span>
        </button>
        <button v-for="job in trials.mismatches" :key="job.job" class="event-link"
          @click="emit('progress',{action:'history',runs:[job.run]})">
          <b>{{job.clause}} · 派发与委托不符</b><span>查看作业 {{job.job.slice(0,8)}}</span>
        </button>
        <small>只计已启动且可核对的验收助手作业。共用作业只算一次，历史依据不足的单列。</small>
      </CollapsibleContent>
    </Collapsible>
    <Collapsible v-if="trials.errors.length" class="repeated">
      <CollapsibleTrigger class="event-link">同类问题 · {{trials.errors.length}} 组<ChevronDown aria-hidden="true"/></CollapsibleTrigger>
      <CollapsibleContent>
        <button v-for="[key,issue] in trials.errors" :key="key" class="event-link"
          @click="emit('progress',{action:'history',runs:[...issue.runs.keys()]})">
          <b>{{issue.code}} · {{issue.count}} 用例次</b>
          <span>{{issue.stage}} · 版本组合 {{issue.combination.slice(0,8)}} · 环境 {{issue.environment.slice(0,8)}}</span>
          <span>查看 {{issue.receipts.size}} 份回执关联的 {{issue.runs.size}} 条验收</span>
        </button>
        <small>按工程、受测版本、环境和执行器分别归组，回执去重。同一错误码只提示优先核对共同前提。</small>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>
<style scoped>
.event-link { color:var(--acb-accent); }
.timeline { padding:15px 18px; font-size:13px; color:var(--acb-muted); }
.repeated { margin-top:10px; border-top:1px solid var(--acb-line); overflow-wrap:anywhere; }
.repeated button { max-width:100%; padding:6px 0; }
.repeated small { display:block; font-size:12px; }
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
