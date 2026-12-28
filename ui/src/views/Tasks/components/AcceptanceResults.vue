<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { CheckCircle2, ChevronDown, CircleAlert, CirclePause, Clock3, FileSearch, Flag, GitCompare, ListChecks, Activity } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import type { Reader } from '@/services/spec-reader'
import RenewalNotice from './RenewalNotice.vue'
import { attentionLabels, canFillGap, canRecord, describe, experienceRole, findingLabel, nextStep, observationSummary, precheckNotes, promotableObservation, recheckHeld, reviewedLabel, statusLabel, supplements, verificationContext, type Row } from '../schemas/acceptance'
import { blockerGroups, runGroups, type ProgressIntent } from '../schemas/delivery'

const props = defineProps<{ reader:Reader; entries:Row[]; labels:Map<string,string>; busy:boolean; canWrite:boolean }>()
const emit = defineEmits<{ showRequirements:[clause?:string]; progress:[intent:ProgressIntent] }>()
const selected = defineModel<string>({required:true})
const open = ref('')
const detail = useTemplateRef<HTMLElement>('detail')
const allRows = ref(false)
const findings = computed(()=>supplements(props.reader,props.entries))
const priority = [...attentionLabels,'待复验','执行中','待派发','等待频道空闲','等待验收环境','确认退出中','已暂停','执行中断','可补验','待核对变更','缺服务证据','缺少证据','待核实','上次通过 · 待核实','已保留','待配置','待验收','人工跟进','本人等待中','已记反馈',reviewedLabel,'验收通过']
const icon = (label:string) => {
  if (label==='执行中') return Activity
  if (label==='已暂停' || label==='执行中断') return CirclePause
  if (label==='待核对变更' || label==='可补验') return GitCompare
  if (label==='验收通过') return CheckCircle2
  if (label.startsWith('缺') || label.endsWith('待核实')) return FileSearch
  if (label==='待决定' || label==='未通过' || label==='待复验') return CircleAlert
  return Clock3
}
const groups = computed(() => {
  const buckets = new Map<string,Row[]>()
  for (const row of props.entries) {
    const key = row.run ? statusLabel(row.run) : props.labels.get(row.c.id) ?? row.outcome
    const list = buckets.get(key) ?? []
    list.push(row)
    buckets.set(key,list)
  }
  const order = (label:string) => priority.includes(label) ? priority.indexOf(label) : priority.length
  return [...buckets].map(([label,rows])=>({
    label, rows,
    decisions: label==='待决定' ? runGroups(rows.flatMap(r=>r.run ? [r.run] : [])).length : 0,
  })).sort((a,b)=>order(a.label)-order(b.label))
})
const group = computed(() => groups.value.find(g=>g.label===selected.value) ?? groups.value[0])
const more=ref(false)
// Keep the inspected status visible even after collapsing the other groups.
const attention=computed(()=>groups.value.filter(g=>attentionLabels.includes(g.label) || g===group.value))
const compactGroups=computed(()=>attention.value.length>0 && groups.value.length>attention.value.length)
watch([()=>props.reader.specId,()=>props.reader.version],()=>{more.value=false})
const independent = computed(()=>!!findings.value.length && (selected.value==='补验发现' || (!selected.value &&
  !groups.value.some(g=>['待决定','待复验','待体验','执行中','未通过','可补验'].includes(g.label)))))
const rows = computed(() => independent.value ? findings.value : (group.value?.rows ?? []).map(row=>({row,key:row.c.id,fact:undefined})))
const caption = computed(() => {
  if (independent.value) {
    const counts = new Map<string,number>()
    for (const {fact} of findings.value) {
      const source = fact.environment!
      counts.set(source,(counts.get(source) ?? 0) + 1)
    }
    return [...counts].map(([name,n])=>name+' '+n).join(' · ')
  }
  const tasks = new Set(rows.value.map(item=>item.row.run?.task).filter(Boolean))
  return (group.value?.decisions ? '涉及 ' : '')+rows.value.length+' 条'+(tasks.size?' · '+tasks.size+' 项任务':'')
})
const active = computed(()=>independent.value?'补验发现':group.value?.label)
const sharedPass=computed(()=>{
  const run=group.value?.rows.find(row=>row.c.id===open.value)?.run
  const job=run?.jobs.at(-1)?.job
  if (!run || run.testUpdate || !job) return ''
  return props.entries.filter(({run:peer})=>peer?.phase==='passed' && !peer.testUpdate &&
    peer.jobs.at(-1)?.job===job && peer.jobs.at(-1)?.sharedFrom===run.clause).map(row=>row.c.id).join('、')
})
const tones:Record<string,string>={'待复验':'error','未通过':'error','执行中':'active','待决定':'alert','缺服务证据':'gap','缺少证据':'gap','待派发':'active','验收通过':'done'}
const work = (row:Row) => row.work.find(t=>!t.deliveryHistory && t.id===row.run?.task)
const notes = (row:Row) => row.run ? precheckNotes(row.run,work(row)) : []
const note = (row:Row) => notes(row)[0]
const held = computed(() => props.entries.filter(row => row.run?.precheckHold && statusLabel(row.run)==='待复验'))
const gaps = computed(() => {
  if (!['待决定','缺少证据','缺服务证据'].includes(active.value)) return []
  const entries = active.value==='待决定' ? props.entries : group.value?.rows ?? []
  const ready = entries.filter(row=>row.run && !row.run.precheckHold && canFillGap(row.run,work(row)))
  return blockerGroups(ready,row=>row.run?.gapUpdate?.group).map(list=>({
    key:list[0].run!.gapUpdate!.group, ids:list.slice(0,1000).map(row=>row.run!.id),
    summary:list.slice(0,2).map(row=>row.c.id+' '+row.c.title).join('、')+(list.length>2?' 等 '+list.length+' 条':''),
  }))
})
// Surface observations and exceptions first. A repeated explanation needs only one approval.
const compact = computed(() => rows.value.length>5 && (['待派发','等待频道空闲','等待验收环境','待配置','已保留','缺少证据','缺服务证据'].includes(active.value) ||
  (active.value==='待决定' && rows.value.some(({row})=>row.run?.renewal?.token))))
const featured = computed(() => rows.value.filter(({row}) =>
  note(row) || row.outcome==='未通过' || row.run?.evidence.at(-1)?.missingText?.length || (active.value==='待决定' && !row.run?.renewal?.token)))
const displayRows = computed(() => compact.value && !allRows.value ? featured.value : rows.value)
const promotion = computed(() => {
  if (!props.canWrite || independent.value) return undefined
  const row = displayRows.value.find(item=>item.key===open.value)?.row
  return row?.run && promotableObservation(row.run,work(row))
})
watch([active,()=>props.reader.specId,()=>props.reader.version],()=>{
  allRows.value=false
  const first=independent.value || rows.value.length===1 || active.value==='待复验' ? rows.value[0] : compact.value && featured.value[0]
  open.value=first ? first.key : ''
},{immediate:true})
function currentTask(row:Row) {
  const task = work(row)
  return task ? (note(row)?.recorded ? note(row)?.label+' · ' : note(row) ? '有说明 · ' : '')+'任务 #'+task.number : ''
}
// Follow an explicit save only. Background updates must not change the operator's selection.
async function showFinding(id:string) {
  const entry = props.entries.find(r=>r.run?.id===id)
  if (!entry?.run?.precheckHold || statusLabel(entry.run)!=='待复验') return
  selected.value='待复验'
  await nextTick()
  if (active.value!=='待复验' || !rows.value.some(item=>item.row.run?.id===id)) return
  open.value=entry.c.id
  await nextTick()
  return Array.from(detail.value?.querySelectorAll<HTMLElement>('[data-result-id]') ?? [])
    .find(el=>el.dataset.resultId===entry.c.id)
}
async function showHeld() {
  const target = held.value[0]?.run
  if (target) (await showFinding(target.id))?.focus()
}
defineExpose({showFinding, currentClause: () => displayRows.value.find(item=>item.key===open.value)?.row.c.id})
</script>
<template>
  <div class="results-frame">
    <section class="results" aria-label="验收结果">
      <aside aria-label="按原因查看">
        <h3>本版验收<span>{{ entries.length }} 条</span></h3>
        <div v-if="groups.length>1" class="distribution" aria-hidden="true">
          <i v-for="item in groups" :key="item.label" :data-tone="tones[item.label]" :style="{flex:item.rows.length}" />
        </div>
        <div class="groups">
          <button v-for="item in compactGroups && !more ? attention : groups" :key="item.label" :data-tone="tones[item.label]" :aria-pressed="active===item.label" @click="selected=item.label">
            <component :is="icon(item.label)" aria-hidden="true" />{{item.label}}<span>{{ item.decisions ? item.decisions+' 组' : item.rows.length+' 条' }}</span>
          </button>
          <button v-if="compactGroups" :aria-expanded="more" @click="more=!more">
            <ChevronDown aria-hidden="true" />{{more?'收起进度':'其他进度'}}
          </button>
          <div v-if="findings.length && (!compactGroups || more || independent)" class="independent">
            <h3>独立补验</h3>
            <button :aria-pressed="independent" @click="selected='补验发现'"><Flag aria-hidden="true"/>补验发现<span>{{findings.length}}</span></button>
            <p>与上方条件重合，未计入正式结果。</p>
          </div>
        </div>
        <button class="browse" @click="emit('showRequirements')"><ListChecks aria-hidden="true" />按需求查看</button>
      </aside>
      <section ref="detail" class="detail" aria-label="验收明细">
        <header aria-live="polite">
          <h2>{{ independent ? '待复核的补验发现' : group?.label }}</h2><small>{{caption}}</small>
        </header>
        <RenewalNotice v-if="!independent" :runs="rows.flatMap(r=>r.row.run ? [r.row.run] : [])" :can-write="canWrite" :busy="busy"
          @progress="emit('progress',$event)" />
        <div v-if="!gaps.length && (active==='缺少证据' || active==='缺服务证据')" class="follow">
          <FileSearch aria-hidden="true" />缺口已保留在原任务，等待新证据，无需重复交办。
        </div>
        <div v-if="active==='等待频道空闲' || active==='待配置' || active==='已保留'" class="follow" data-tone="active">
          <Clock3 aria-hidden="true" />
          <div v-if="active==='等待频道空闲'">无需重复交办。10 分钟内原频道空闲会自动复核权限并继续，超时暂停。</div>
          <div v-else-if="active==='待配置'">暂无可运行验收测试的频道成员，已保留原范围，未派发。</div>
          <div v-else>已保留原范围。确认继续验收后才派发。</div>
        </div>
        <div v-if="active==='待决定' && held.length" class="follow" data-tone="error">
          <CircleAlert aria-hidden="true" />
          <div><b>反例待复验 · {{held.length}} 条</b>
            <small>{{held[0].c.id}} {{held[0].c.title}}{{held.length>1 ? ' 等' : ''}} · 不随整组接续</small>
          </div>
          <Button variant="outline" size="sm" @click="showHeld">查看反例</Button>
        </div>
        <div v-for="gap in gaps" :key="gap.key" class="follow" data-tone="active">
          <FileSearch aria-hidden="true" />
          <div><b>可补验 · 工程有变化</b><small>{{gap.summary}}</small></div>
          <Button v-if="canWrite" variant="outline" size="sm" :disabled="busy"
            @click="emit('progress',{action:'gap',runs:gap.ids})">核对补验 · {{gap.ids.length}} 条</Button>
        </div>
        <p v-if="independent" class="mobile-note">独立补验，未计入正式结果。</p>
        <Collapsible v-for="{key,row,fact} in displayRows" :key="key" class="result-line" :open="open===key" @update:open="open=$event?key:''">
          <CollapsibleTrigger class="result-title" :data-result-id="row.c.id">
            <code>{{ row.c.id }}</code>
            <b>{{ fact?.title || fact?.scenario || row.c.title }}</b>
            <span v-if="fact || currentTask(row)" :class="{source:fact,preview:fact?.environment?.includes('预览')}">{{fact?.environment || currentTask(row)}}</span>
            <ChevronDown aria-hidden="true"/>
          </CollapsibleTrigger>
          <CollapsibleContent class="answer">
            <dl>
              <template v-if="describe(row.c)"><dt>预期</dt><dd>{{describe(row.c)}}</dd></template>
              <template v-if="verificationContext(row.c).boundary"><dt>验证范围</dt><dd>{{verificationContext(row.c).boundary}}</dd></template>
              <template v-for="entry in notes(row)" :key="entry.label"><dt>{{entry.label}}</dt><dd class="note-text">{{entry.text}}</dd></template>
              <template v-if="fact">
                <dt>观察</dt><dd>{{fact.observation}}</dd>
                <template v-if="fact.limits"><dt>待核</dt><dd>{{fact.limits}}</dd></template>
                <dt>来源</dt><dd>{{fact.source}}</dd>
              </template>
              <template v-else>
                <template v-if="row.run && observationSummary(row.run)">
                  <dt>实测</dt><dd>{{observationSummary(row.run)}}<span v-if="sharedPass"> · 同次实测已通过 {{sharedPass}}</span></dd>
                </template>
                <template v-if="row.run?.followUp"><dt>自动补验</dt><dd>{{row.run.followUp.reason}}</dd></template>
                <template v-if="row.run?.priorReason && !row.run.renewal && !row.run.priorPass"><dt>上次原因</dt><dd>{{row.run.priorReason}}</dd></template>
                <template v-if="row.run?.reason && !experienceRole(row.run) && !row.run.renewal && !row.run.priorPass && row.run.phase!=='passed'">
                  <dt>{{statusLabel(row.run)==='执行中'?'进展':'原记录'}}</dt>
                  <dd v-if="row.run.reason.length>110 && (row.run.blocker==='evidence' || note(row)?.recorded)">
                    <Collapsible>
                      <CollapsibleTrigger class="history-toggle">查看上次验收说明 <ChevronDown aria-hidden="true" /></CollapsibleTrigger>
                      <CollapsibleContent>{{row.run.reason}}</CollapsibleContent>
                    </Collapsible>
                  </dd>
                  <dd v-else>{{row.run.reason}}</dd>
                </template>
                <template v-if="row.run?.evidence.at(-1)?.missingText?.length">
                  <dt>待核</dt>
                  <dd>{{row.run.evidence.at(-1)?.missingText?.join('、')}}</dd>
                </template>
                <template v-if="nextStep(row.run)"><dt>下一步</dt><dd>{{nextStep(row.run)}}</dd></template>
                <template v-if="(row.c.frRefs?.length??0)>1"><dt>共享</dt><dd>{{row.c.frRefs?.join('、')}} 共用一次验收</dd></template>
                <template v-if="row.outcome==='未通过' && row.run?.phase!=='failed'"><dt>反例</dt><dd>存在未通过记录，查看依据核对原始观察。</dd></template>
                <template v-for="related in findings.filter(item=>item.row.c.id===row.c.id)" :key="related.key">
                  <dt>补验</dt><dd>{{related.fact.scenario}} · 待复核</dd>
                </template>
              </template>
            </dl>
            <div class="links">
              <Button v-if="promotion && row.run && open===key" variant="outline" size="sm" :disabled="busy"
                @click="emit('progress',{action:'finding',runs:[row.run.id],promote:promotion})">将这条实测记为反例并单列</Button>
              <button v-if="row.run && canWrite && canRecord(row.run,work(row))" :disabled="busy"
                @click="emit('progress',{action:'finding',runs:[row.run.id]})">{{findingLabel(row.run)}}</button>
              <button v-if="row.run?.renewal?.token && canWrite" :disabled="busy"
                @click="emit('progress',{action:'renew',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只核对本条'}}</button>
              <button v-else-if="row.run && canFillGap(row.run,work(row)) && canWrite && (row.run.precheckHold || gaps.some(g=>g.ids.length>1 && g.ids.includes(row.run!.id)))"
                :disabled="busy" @click="emit('progress',{action:'gap',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只补验本条'}}</button>
              <button v-else-if="row.run && recheckHeld(row.run) && canWrite" :disabled="busy"
                @click="emit('progress',{action:'resume',runs:[row.run.id]})">{{row.run.currentTarget ? '按当前 Home 验收' : '修复后复验'}}</button>
              <button @click="emit('showRequirements',row.c.id)">查看需求</button>
              <button v-if="row.run" @click="emit('progress',{action:'history',runs:[row.run.id]})">{{fact ? '原任务记录' : '执行依据'}}</button>
            </div>
          </CollapsibleContent>
        </Collapsible>
        <button v-if="compact && rows.length>featured.length" class="expand-all" :aria-expanded="allRows" @click="allRows=!allRows">
          <ChevronDown aria-hidden="true" />
          {{allRows ? '收起同组明细' : featured.length ? '展开其余 '+(rows.length-featured.length)+' 条' : '展开 '+rows.length+' 条明细'}}
        </button>
      </section>
    </section>
  </div>
</template>
<style scoped>
.results-frame { container-type:inline-size; min-width:0; font-size:13px; line-height:1.55; font-variant-numeric:tabular-nums; }
.results { display:grid; grid-template-columns:202px minmax(0,1fr); border:1px solid var(--acb-line); border-radius:9px; background:var(--acb-paper); overflow-wrap:anywhere; }
aside { background:color-mix(in srgb,var(--acb-tint) 44%,var(--acb-paper)); border-right:1px solid var(--acb-line); border-radius:9px 0 0 9px; padding:15px 10px 18px; }
button { cursor:pointer; text-align:left; border-radius:6px; }
button:focus-visible { outline:2px solid var(--acb-accent); outline-offset:-2px; }
button:hover { background:var(--acb-tint); }
svg { width:16px; height:16px; flex:none; }
h3, small, code, dt, .result-title span, .mobile-note { color:var(--acb-muted); font-size:12px; }
h3,aside button { display:flex; align-items:center; padding:5px 10px; gap:8px; }
h3 span,aside button span { margin-left:auto; }
.distribution { display:flex; gap:3px; margin:2px 10px 11px; height:5px; }
.distribution i { min-width:3px; border-radius:3px; background:var(--tone,var(--acb-muted)); }
[data-tone=active] { --tone:var(--workbench-action,#316eaa); }
[data-tone=done] { --tone:var(--acb-accent); }
[data-tone=gap] { --tone:var(--acb-muted); }
[data-tone=alert] { --tone:var(--workbench-warning,#a1640e); }
[data-tone=error] { --tone:var(--workbench-danger,#b64637); }
aside button[data-tone] svg { color:var(--tone); }
.groups { display:grid; gap:3px; }
aside button { width:100%; min-height:40px; }
aside button[aria-pressed=true] { background:color-mix(in srgb,var(--acb-accent) 8%,var(--acb-paper)); color:var(--acb-accent); font-weight:600; }
.independent { margin-top:12px; padding-top:12px; border-top:1px solid var(--acb-line); }
.independent p { color:var(--acb-muted); font-size:12px; padding:8px 10px; }
.browse { margin-top:14px; color:var(--acb-muted); }
.detail { padding:17px 23px 11px; min-width:0; }
header { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 10px; padding-bottom:10px; }
h2 { font-size:15px; font-weight:600; }
.expand-all { display:flex; width:100%; min-height:40px; align-items:center; justify-content:center; gap:6px; color:var(--acb-accent); border-top:1px solid var(--acb-line); margin-top:4px; }
.expand-all[aria-expanded=true] svg { transform:rotate(180deg); }
.result-line { border-top:1px solid var(--acb-line); }
.result-title { display:grid; grid-template-columns:80px minmax(0,1fr) auto 16px; gap:12px; align-items:center; width:100%; padding:13px 6px; min-height:48px; }
.result-title b { font-weight:500; }
.result-title svg { grid-column:4; color:var(--acb-muted); }
.result-title[aria-expanded=true] svg { transform:rotate(180deg); }
.result-title .source { color:light-dark(#8b5108,#f6b565); }
.result-title .preview { color:light-dark(#325f93,#9ec8f7); }
.answer { margin:0 6px 12px 98px; background:color-mix(in srgb,var(--acb-tint) 60%,var(--acb-paper)); border-radius:7px; padding:12px 15px 6px; }
dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:7px 14px; line-height:1.65; }
dt { padding-top:1px; }
.note-text { white-space:pre-line; color:light-dark(#8b5108,#f6b565); }
.history-toggle { display:inline-flex; align-items:center; gap:4px; color:var(--acb-accent); }
.history-toggle[aria-expanded=true] svg { transform:rotate(180deg); }
.follow { border-top:1px solid var(--acb-line); padding:11px 7px; display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; }
.follow svg { color:var(--tone); }
.follow div { flex:1 1 215px; }
.follow small { display:block; margin-top:2px; }
.follow button { margin-left:auto; }
.links { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:6px; margin-top:5px; }
.links button { color:var(--acb-accent); padding:3px 8px; min-height:28px; font-size:12px; }
.mobile-note { display:none; }
@container (width < 780px) {
  .results { grid-template-columns:175px minmax(0,1fr); }
  .detail { padding-inline:16px; }
  .answer { margin-left:0; }
  .result-title { gap:7px; }
}
@container (width < 640px) {
  .results { grid-template-columns:minmax(0,1fr); }
  aside { border-right:none; border-bottom:1px solid var(--acb-line); padding:9px; border-radius:9px 9px 0 0; }
  aside,.groups { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:3px; }
  .independent,.groups { display:contents; }
  aside h3,.independent p,.distribution { display:none; }
  aside button { font-size:12px; padding:7px; gap:5px; }
  .browse { margin:0; }
  .mobile-note { display:block; margin-bottom:9px; }
  .detail { padding:14px 13px 8px; }
  .result-title { grid-template-columns:75px minmax(0,1fr) 14px; gap:2px 7px; }
  .result-title span { grid-area:2 / 2; }
  .result-title svg { grid-area:1 / 3 / 3 / 4; }
  .answer { margin-right:0; padding:10px; }
  dl { gap:6px 10px; }
}
@container (width < 480px) {
  .follow { display:grid; grid-template-columns:minmax(0,1fr) auto; padding:8px 0; gap:8px; }
  .follow svg { display:none; }
  .detail { padding:10px 12px 6px; }
  header { padding-bottom:4px; }
}
@container (width < 420px) { aside button svg { display:none; } }
@media (width < 720px), (pointer:coarse) { .results button { min-height:44px; } }
</style>
