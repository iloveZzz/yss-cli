<script setup lang="ts">
import { computed, ref, useId, onMounted, useTemplateRef } from 'vue'
import { ArrowDown, ChevronDown, ShieldCheck, Play } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Textarea } from '@/components/ui/textarea'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { canRecord, describe, observationSummary, precheckNote, promotableObservation, verificationContext } from '../schemas/acceptance'
import { linkedWork, memberName, projectName, type ProgressOperation, type ProgressPanel } from '../schemas/delivery'
import { actualChannel } from '../schemas/collaboration'

const props = defineProps<{
  panel:ProgressPanel; runs:ProgressRun[]; board:BoardSnapshot; view:ProgressView; reader?:Reader; busy:boolean; uncertain?:boolean
}>()
const emit = defineEmits<{ submit:[operation:ProgressOperation]; record:[text:string,category:'observation'|'counterexample']; cancel:[] }>()
const first = computed(() => props.runs[0])
const change = computed(() => first.value?.renewal)
const task = computed(() => first.value && linkedWork(first.value,props.board.tasks))
const clause = computed(() => props.reader?.acs.find(c => c.id===first.value?.clause))
const job = computed(() => first.value?.jobs.at(-1))
const previous = computed(() => first.value && precheckNote(first.value,task.value,props.panel.mode==='renew' && first.value.precheckHold))
const text = ref(previous.value?.text ?? '')
const inputId = useId()
const input = useTemplateRef<InstanceType<typeof Textarea>>('input')
const duplicate = computed(() => previous.value?.recorded && previous.value.text===text.value.trim())
const promote = computed(() => duplicate.value && first.value && !!promotableObservation(first.value,task.value))
const hint = computed(() => {
  if (props.uncertain) return ''
  if (props.busy) return '正在保存并更新验收范围…'
  if (promote.value) return '实测已保存，可直接记为反例，修复后单独复验。'
  if (duplicate.value) return previous.value && previous.value.at<first.value.updated ? '上轮实测仅供参考，请补充本轮结果。' : '已记录相同内容。'
  return '不派发，不改变正式结论。保存反例后，本条不随整组接续。'
})
const untouched = computed(() => props.runs.length>0 && props.runs.length===props.panel.runs?.length &&
  props.runs.every(r=>r.token && props.panel.tokens?.[r.id]===r.token))
const valid = computed(() => untouched.value && (props.panel.mode==='renew'
  ? props.runs.every(r=>(!r.precheckHold || props.runs.length===1) && r.renewal?.token && r.renewal.group===change.value?.group &&
    r.renewal.token===props.panel.currentTargets?.[r.id])
  : props.runs.length===1 && canRecord(first.value,task.value) && props.panel.taskRevision===task.value?.revision))
const other = computed(() => props.view.runs.filter(r=>!props.panel.runs?.includes(r.id)))
const tasks = computed(() => new Set(props.runs.map(r=>r.task)).size)
const held = computed(() => other.value.filter(r=>r.precheckHold))
const waiting = computed(() => other.value.filter(r=>r.blocker==='evidence' && !r.precheckHold))
const evidenceHint = computed(() => {
  const n = props.runs.filter(r=>r.evidence.some(e=>e.receipt && e.trial?.total)).length
  if (n) return n+' 条有实测用例回执，覆盖范围以逐条依据为准。'
  if (props.runs.length===1) return observationSummary(first.value) || '本条暂无可核验的用例回执。'
  const pending = props.runs.filter(r=>r.evidence.some(e=>e.result==='unverified')).length
  return (pending ? pending+' 条有记录待核实，' : '')+'本组暂无可核验的用例回执。'
})
onMounted(() => {
  if (props.panel.mode!=='finding' || !valid.value || props.busy) return
  input.value?.focus()
  if (text.value) input.value?.select()
})

function confirm(category?:'observation'|'counterexample') {
  if (props.busy || !valid.value) return
  if (props.panel.mode==='renew') {
    const {runs,tokens,currentTargets} = props.panel
    emit('submit',{action:'resume',runs,tokens,currentTargets})
  } else if (category && text.value.trim() && (!duplicate.value || (promote.value && category==='counterexample'))) {
    emit('record',text.value.trim(),category)
  }
}
</script>
<template>
  <div class="acb-scroll precheck" tabindex="-1">
    <p v-if="!busy && !valid" role="alert">原任务或委托已变化，请返回并重新核对。未提交本次操作。</p>
    <template v-if="panel.mode==='renew' && change && first">
      <h3>验收助手更换了模型</h3>
      <p v-if="job">{{actualChannel(board,view,job)}} · {{memberName(view,job.bot)}}</p>
      <div class="model-diff">
        <small>原模型</small><span>{{change.previous}}</span>
        <ArrowDown aria-hidden="true" />
        <small>当前模型</small><strong>{{change.current}}</strong>
      </div>
      <p class="safe"><ShieldCheck aria-hidden="true" />仅验收，沿用原成员、工程范围和分支，不写回代码。</p>
      <small>{{first.projects.map(p=>projectName(view,p)).join('、')}}</small>
      <section>
        <h3>本次接续 {{runs.length}} 条 · {{tasks}} 项任务</h3>
        <p v-if="first.precheckHold && previous" class="boundary">此前记录的反例 · {{previous.text}}</p>
        <p class="clauses"><span v-for="r in runs" :key="r.id">{{r.clause}}</span></p>
        <small>保留原任务和历史记录。{{evidenceHint}}</small>
      </section>
      <section v-if="other.length">
        <h3>保持原状 {{other.length}} 条</h3>
        <p v-if="waiting.length">{{waiting.map(r=>r.clause).join('、')}} 缺少证据，暂不重复执行。</p>
        <p v-if="held.length">{{held.map(r=>r.clause).join('、')}} 已登记反例，留待修复后单独复验。</p>
        <p v-if="other.length>waiting.length+held.length">其余 {{other.length-waiting.length-held.length}} 条不在本次范围内。</p>
      </section>
    </template>
    <template v-else-if="panel.mode==='finding' && task && first">
      <h3>{{first.clause}}　{{clause?.title || task.title}}</h3>
      <small>任务 #{{task.number}} · {{task.scope?.version.slice(0,12)}} · 仅记录在本机</small>
      <Collapsible v-if="clause">
        <CollapsibleTrigger class="criteria-toggle">验收预期与范围 <ChevronDown aria-hidden="true" /></CollapsibleTrigger>
        <CollapsibleContent>
          <p>{{describe(clause)}}</p>
          <small>{{verificationContext(clause).boundary}}</small>
        </CollapsibleContent>
      </Collapsible>
      <label :for="inputId">实测现象</label>
      <small v-if="previous">已带入{{previous.label}}，输入新内容会另存一条，原记录保留。</small>
      <Textarea ref="input" :id="inputId" v-model="text" rows="6" maxlength="3000" :disabled="busy"
        :aria-describedby="inputId+'-help'" placeholder="做了什么，实际发生了什么？可附错误码或验证环境。" />
      <small :id="inputId+'-help'"><span role="status">{{hint}}</span> {{text.length}} / 3000</small>
    </template>
    <div class="actions">
      <Button variant="outline" :disabled="busy" @click="emit('cancel')">返回</Button>
      <Button v-if="panel.mode==='renew'" :disabled="busy || !valid" @click="confirm()">
        <Play aria-hidden="true" />{{busy ? '正在核对…' : '确认并接续 '+runs.length+' 条'}}
      </Button>
      <template v-else>
        <Button variant="outline" :disabled="busy || !valid || !text.trim() || (duplicate && !promote)" @click="confirm('counterexample')">{{promote ? '记为反例' : '保存反例'}}</Button>
        <Button :disabled="busy || !valid || !text.trim() || duplicate" @click="confirm('observation')">保存实测</Button>
      </template>
    </div>
  </div>
</template>
<style scoped>
.precheck { display:flex; flex-direction:column; gap:10px; font-size:13px; overflow-wrap:anywhere; line-height:1.65; }
.precheck > * { flex-shrink:0; }
h3, label { font-size:14px; font-weight:600; }
section { padding-top:12px; border-top:1px solid var(--acb-line); }
.model-diff, .boundary { padding:12px; border-radius:8px; background:var(--acb-tint); }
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
.actions { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; position:sticky; bottom:0; padding-block:10px; margin-top:auto; background:var(--acb-paper); }
small { color:var(--acb-muted); }
textarea { min-height:130px; font-size:14px; line-height:1.55; }
</style>
