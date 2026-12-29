<script setup lang="ts">
import { computed, ref, useId, onMounted, useTemplateRef } from 'vue'
import { ArrowDown, ChevronDown, ShieldCheck, Play } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import DrawerTitle from './DrawerTitle.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Textarea } from '@/components/ui/textarea'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import { recordedFinding } from '@yss/protocol/acceptance-board'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { canReview, canRecord, describe, experienceRole, observationSummary, precheckNote, precheckNotes, verificationContext } from '../schemas/acceptance'
import { linkedWork, memberName, projectName, type ProgressIntent, type ProgressOperation, type ProgressPanel } from '../schemas/delivery'
import { actualChannel } from '../schemas/collaboration'

const props = defineProps<{
  panel:ProgressPanel; runs:ProgressRun[]; board:BoardSnapshot; view:ProgressView; reader?:Reader; busy:boolean; uncertain?:boolean
}>()
const emit = defineEmits<{ progress:[intent:ProgressIntent]; submit:[operation:ProgressOperation]; record:[text:string,category:'observation'|'counterexample']; cancel:[] }>()
const first = computed(() => props.runs[0])
const role = computed(() => first.value && experienceRole(first.value))
const change = computed(() => first.value?.renewal)
const task = computed(() => first.value && linkedWork(first.value,props.board.tasks))
const clause = computed(() => props.reader?.acs.find(c => c.id===first.value?.clause))
const experienceGoal = computed(() => clause.value ? describe(clause.value) : '')
const job = computed(() => first.value?.jobs.at(-1))
const previous = computed(() => first.value && precheckNote(first.value,task.value,props.panel.mode==='renew' && first.value.precheckHold))
const text = ref('')
const inputId = useId()
const input = useTemplateRef<InstanceType<typeof Textarea>>('input')
const duplicate = computed(() => {
  const work = task.value
  const run = first.value
  if (!work || !run) return
  const row = work.delivery?.find(d=>d.run===run.id && d.clause===run.clause && d.version===work.scope?.version)
  return row && recordedFinding(work,row,text.value.trim())
})
const promote = computed(() => duplicate.value==='observation' && !first.value?.precheckHold)
const hint = computed(() => {
  if (props.uncertain) return ''
  if (props.busy) return '正在保存并更新验收范围…'
  if (promote.value) return '实测已保存，可直接记为反例，修复后单独复验。'
  if (duplicate.value) return '本轮已记录相同内容。'
  if (role.value && !text.value.trim()) return '只记录本人反馈，无需重跑。'
  return '不派发，不改变正式结论。保存反例后，本条不随整组接续。'
})
const untouched = computed(() => props.runs.length>0 && props.runs.length===props.panel.runs?.length &&
  props.runs.every(r=>r.token && props.panel.tokens?.[r.id]===r.token))
const gapRows = computed(() => props.panel.mode==='gap' ? props.runs.map(run => {
  const work = linkedWork(run,props.board.tasks)
  const clause = props.reader?.acs.find(c=>c.id===run.clause)
  return {run,work,title:clause?.title || work?.title,notes:precheckNotes(run,work).filter(n=>n.recorded),
    missing:run.evidence.at(-1)?.missingText?.join('、') || (clause && verificationContext(clause).boundary)}
}) : [])
const review = computed(() => {
  const mode = props.panel.mode
  if ((mode==='renew' || mode==='gap') && props.runs.length===props.panel.runs?.length && canReview(mode,props.runs,props.board.tasks))
    return { action:mode, runs:props.runs.map(run=>run.id) } as const
  return undefined
})
const valid = computed(() => untouched.value && (props.panel.mode==='finding'
  ? props.runs.length===1 && canRecord(first.value,task.value) && props.panel.taskRevision===task.value?.revision
  : !!review.value && props.runs.every(r=>(props.panel.mode==='gap' ? r.currentTarget : r.renewal?.token)===props.panel.currentTargets?.[r.id])))
const other = computed(() => props.view.runs.filter(r=>!props.panel.runs?.includes(r.id)))
const tasks = computed(() => new Set(props.runs.map(r=>r.task)).size)
const stopped = computed(() => other.value.filter(r=>r.phase==='stopped'))
const held = computed(() => other.value.filter(r=>r.phase!=='stopped' && r.precheckHold))
const waiting = computed(() => other.value.filter(r=>r.phase!=='stopped' && r.blocker==='evidence' && !experienceRole(r) && !r.precheckHold))
const remaining = computed(() => other.value.length-waiting.value.length-held.value.length-stopped.value.length)
const evidenceHint = computed(() => {
  const n = props.runs.filter(r=>r.evidence.some(e=>e.receipt && e.trial?.total)).length
  if (n) return '其中 '+n+' 条有历史用例回执。'
  if (props.runs.length===1) return observationSummary(first.value) || '本条暂无可核验的用例回执。'
  const pending = props.runs.filter(r=>r.evidence.some(e=>e.result==='unverified')).length
  return (pending ? pending+' 条有记录待核实，' : '')+'本组暂无可核验的用例回执。'
})
onMounted(() => {
  if (props.panel.mode!=='finding' || !valid.value || props.busy) return
  input.value?.focus()
})

function confirm(category?:'observation'|'counterexample') {
  if (props.busy || !valid.value) return
  if (props.panel.mode==='renew' || props.panel.mode==='gap') {
    const {runs,tokens,currentTargets} = props.panel
    emit('submit',{action:'resume',runs,tokens,currentTargets})
  } else if (category && text.value.trim() && (!duplicate.value || (promote.value && category==='counterexample'))) {
    emit('record',text.value.trim(),category)
  }
}
</script>
<template>
  <div class="acb-scroll precheck" tabindex="-1">
    <p v-if="!busy && !valid" role="alert">{{review ? '记录有更新，请核对最新范围。' : '原任务或委托已变化，请返回并重新核对。'}}未提交本次操作。</p>
    <template v-if="panel.mode==='gap' && first?.gapUpdate">
      <h3>仅补验 {{runs.length}} 条 · {{tasks}} 项原任务</h3>
      <p v-if="job">{{actualChannel(board,view,job)}} · {{memberName(view,job.bot)}}</p>
      <p class="safe"><ShieldCheck aria-hidden="true" />按当前 Home 重新验收，不写回代码。原任务和历史证据保留。</p>
      <small v-if="first.gapUpdate.model">当前模型 · {{first.gapUpdate.model}}</small>
      <small>上次验收后有变化的工程 · {{first.gapUpdate.projects.map(p=>projectName(view,p)).join('、')}}</small>
      <Collapsible>
        <CollapsibleTrigger class="criteria-toggle">当前工程与分支 <ChevronDown aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <p v-for="id in first.projects" :key="id">{{projectName(view,id)}} · {{view.options.find(o=>o.project===id)?.checkout || '提交待核对'}}</p>
        </CollapsibleContent>
      </Collapsible>
      <section v-for="{run,work,title,notes,missing} in gapRows" :key="run.id">
        <h4>{{run.clause}}　{{title}} <small>任务 #{{work?.number}}{{notes.length ? ' · 已记实测' : ''}}</small></h4>
        <p v-if="missing">核对范围 · {{missing}}</p>
        <p v-if="run.precheckHold" class="boundary">本条保留了反例，确认已修复后再复验。</p>
      </section>
      <section v-if="other.length">
        <h4>其余 {{other.length}} 条保持原状</h4>
        <p v-if="stopped.length">{{stopped.map(r=>r.clause).join('、')}} 已撤销，不会恢复。</p>
        <p v-if="held.length">{{held.map(r=>r.clause).join('、')}} 的反例仍保留，等待修复后单独复验。</p>
      </section>
      <template v-for="{run,notes} in gapRows" :key="run.id">
        <section v-for="note in notes" :key="note.label">
          <h4>{{run.clause}} · {{note.label}}</h4>
          <p class="boundary">{{note.text}}</p>
        </section>
      </template>
    </template>
    <template v-else-if="panel.mode==='renew' && change && first">
      <h3>{{change.currentHome ? '按当前工程重新验收' : change.branch ? '核对当前验收配置' : '验收助手更换了模型'}}</h3>
      <p v-if="job">{{actualChannel(board,view,job)}} · {{memberName(view,job.bot)}}</p>
      <p v-else-if="first.config">{{board.channels.find(c=>c.id===first.config?.reviewChannel)?.name}} · {{memberName(view,first.config.reviewer)}}</p>
      <template v-if="change.currentHome">
        <small>{{change.current}}</small>
        <p class="safe"><ShieldCheck aria-hidden="true" />原委托已失效。确认后按以下工程的当前内容运行测试，不写回代码。</p>
        <dl class="checkouts">
          <template v-for="id in first.projects" :key="id">
            <dt>{{projectName(view,id)}}</dt>
            <dd>{{view.options.find(o=>o.project===id)?.checkout || '提交待核对'}}</dd>
          </template>
        </dl>
      </template>
      <p v-else-if="change.branch">{{change.previous}}，仅按以下配置接续未完成项。<br><strong>{{change.current}} · {{change.branch}}</strong></p>
      <div v-else class="model-diff">
        <small>原模型</small><span>{{change.previous}}</span>
        <ArrowDown aria-hidden="true" />
        <small>当前模型</small><strong>{{change.current}}</strong>
      </div>
      <template v-if="!change.currentHome">
        <p class="safe"><ShieldCheck aria-hidden="true" />仅验收，沿用原成员、工程范围和分支，不写回代码。</p>
        <small>{{first.projects.map(p=>projectName(view,p)).join('、')}}</small>
      </template>
      <section>
        <h3>{{change.currentHome ? '本次复验' : '本次接续'}} {{runs.length}} 条 · {{tasks}} 项任务</h3>
        <template v-if="first.precheckHold">
          <p v-for="entry in precheckNotes(first,task)" :key="entry.label" class="boundary">{{entry.label}} · {{entry.text}}</p>
        </template>
        <p class="clauses"><span v-for="r in runs" :key="r.id">{{r.clause}}</span></p>
        <small>保留原任务和历史记录。{{evidenceHint}}</small>
      </section>
      <section v-if="other.length">
        <h3>保持原状 {{other.length}} 条</h3>
        <p v-if="waiting.length">{{waiting.map(r=>r.clause).join('、')}} 缺少证据，暂不重复执行。</p>
        <p v-if="held.length">{{held.map(r=>r.clause).join('、')}} 已登记反例，留待修复后单独复验。</p>
        <p v-if="stopped.length">{{stopped.map(r=>r.clause).join('、')}} 已撤销，不会恢复。</p>
        <p v-if="remaining">其余 {{remaining}} 条不在本次范围内。</p>
      </section>
    </template>
    <template v-else-if="panel.mode==='finding' && task && first">
      <DrawerTitle :title="first.clause + '　' + (clause?.title || task.title)" />
      <small>任务 #{{task.number}} · {{task.scope?.version.slice(0,12)}} · 仅记录在本机</small>
      <Collapsible v-if="clause" :default-open="!!role">
        <CollapsibleTrigger class="criteria-toggle">验收预期与范围 <ChevronDown aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <p v-if="verificationContext(clause).steps">{{verificationContext(clause).steps}}</p>
          <p>{{experienceGoal}}</p>
          <small>{{verificationContext(clause).boundary}}</small>
        </CollapsibleContent>
      </Collapsible>
      <p v-if="role" class="safe"><ShieldCheck aria-hidden="true" />{{role==='体验人' ? '请先核对体验人，再由本人反馈。' : '请由'+role+'本人体验后反馈。'}}记录体验不会自动签收。</p>
      <Collapsible v-if="previous">
        <CollapsibleTrigger class="criteria-toggle">查看此前记录 · 原文保留 <ChevronDown aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <p v-for="note in precheckNotes(first,task)" :key="note.label" class="boundary"><b>{{note.label}}</b>　{{note.text}}</p>
        </CollapsibleContent>
      </Collapsible>
      <label :for="inputId">{{role ? '实际体验与预期是否一致？' : previous ? '追加本次实测' : '实测现象'}}</label>
      <Textarea ref="input" :id="inputId" v-model="text" :rows="role ? 2 : 6" maxlength="3000" :disabled="busy"
        :aria-describedby="inputId+'-help'" :placeholder="role ? '请写明实际结果，以及与预期的差异。' : '做了什么，实际发生了什么？可附错误码或验证环境。'" />
      <small :id="inputId+'-help'"><span role="status">{{hint}}</span> {{text.length}} / 3000</small>
    </template>
  </div>
  <div class="actions">
    <Button variant="outline" :disabled="busy" @click="emit('cancel')">返回</Button>
    <Button v-if="review && !valid && !busy" @click="emit('progress',review)">核对最新范围</Button>
    <Button v-else-if="panel.mode==='gap'" :disabled="busy || !valid" @click="confirm()">
      <Play aria-hidden="true" />{{busy ? '正在核对…' : '确认补验 '+runs.length+' 条'}}
    </Button>
    <Button v-else-if="panel.mode==='renew'" :disabled="busy || !valid" @click="confirm()">
      <Play aria-hidden="true" />{{busy ? '正在核对…' : (change?.currentHome ? '确认派发复验 ' : '确认并接续 ')+runs.length+' 条'}}
    </Button>
    <template v-else>
      <Button v-if="!role || text.trim()" variant="outline" :disabled="busy || !valid || !text.trim() || (!!duplicate && !promote)" @click="confirm('counterexample')">{{promote ? '记为反例' : '保存反例'}}</Button>
      <Button v-if="role && experienceGoal && !first?.experienceRecorded && !text.trim()" :disabled="busy || !valid"
        @click="text='本人已按本条预期体验，实际结果与预期一致。'; confirm('observation')">本人已体验，与预期一致</Button>
      <Button v-else :disabled="busy || !valid || !text.trim() || !!duplicate" @click="confirm('observation')">{{role ? '保存反馈' : '保存实测'}}</Button>
    </template>
  </div>
</template>
<style scoped>
.precheck { display:flex; flex-direction:column; gap:10px; font-size:13px; overflow-wrap:anywhere; line-height:1.65; }
.precheck > * { flex-shrink:0; }
h4, label { font-size:14px; font-weight:600; }
h4 { display:flex; align-items:baseline; flex-wrap:wrap; gap:2px 8px; margin-bottom:4px; }
h4 small { font-weight:400; }
.boundary { white-space:pre-line; }
section { padding-top:12px; border-top:1px solid var(--acb-line); }
.model-diff, .boundary { padding:12px; border-radius:8px; background:var(--acb-tint); }
.checkouts { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); gap:5px 12px; }
.checkouts dd { color:var(--acb-muted); font-variant-numeric:tabular-nums; }
.clauses { display:flex; flex-wrap:wrap; gap:4px 12px; margin:6px 0; font-variant-numeric:tabular-nums; }
.clauses span { white-space:nowrap; }
.model-diff { display:grid; grid-template-columns:56px 1fr; align-items:center; gap:5px 8px; }
.model-diff svg { grid-column:2; color:var(--acb-muted); }
.model-diff strong, .safe { color:var(--acb-accent); }
.safe { display:flex; align-items:flex-start; gap:6px; }
.safe svg { margin-top:3px; flex:none; }
.criteria-toggle { display:inline-flex; align-items:center; gap:5px; min-height:32px; color:var(--acb-accent); cursor:pointer; }
.criteria-toggle svg { width:14px; height:14px; }
.criteria-toggle[aria-expanded=true] svg { transform:rotate(180deg); }
@media (width < 720px), (pointer:coarse) { .criteria-toggle { min-height:44px; } }
.actions { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; flex:none; padding:12px 20px; border-top:1px solid var(--acb-line); background:var(--acb-paper); }
@media (width < 480px) { .actions { padding:10px 14px max(10px,env(safe-area-inset-bottom)); } }
small { color:var(--acb-muted); }
textarea { min-height:130px; font-size:14px; line-height:1.55; }
</style>
