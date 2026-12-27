<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { ArrowDown, ShieldCheck, Play } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { canRecord, describe, precheckNote, verificationContext } from '../schemas/acceptance'
import { linkedWork, memberName, projectName, type ProgressOperation, type ProgressPanel } from '../schemas/delivery'
import { actualChannel } from '../schemas/collaboration'

const props = defineProps<{
  panel:ProgressPanel; runs:ProgressRun[]; board:BoardSnapshot; view:ProgressView; reader?:Reader; busy:boolean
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
const duplicate = computed(() => previous.value?.recorded && previous.value.text===text.value.trim())
const promote = computed(() => duplicate.value && previous.value?.category==='observation')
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
const evidenceCount = computed(() => props.runs.filter(r=>r.evidence.some(e=>e.receipt && e.trial?.total)).length)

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
        <small>保留原任务和历史记录。{{evidenceCount ? '其中 '+evidenceCount+' 条已有实测用例，可核对原始回执。' : '本次范围内尚无实测用例回执。'}}</small>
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
      <p v-if="clause">{{describe(clause)}}</p>
      <p v-if="clause && verificationContext(clause).boundary" class="boundary">{{verificationContext(clause).boundary}}</p>
      <label :for="inputId">实测现象</label>
      <Textarea :id="inputId" v-model="text" rows="6" maxlength="3000" :disabled="busy"
        :aria-describedby="inputId+'-help'" placeholder="做了什么，实际发生了什么？可附错误码或验证环境。" />
      <small :id="inputId+'-help'" role="status">{{busy ? '正在保存并更新验收范围…' : promote ? '已保存实测。可直接将这条记录记为反例，留待单独复验。' : duplicate ? '已记录相同内容。' : '仅保存记录，不派发或改变结论。反例将从本组接续中单独保留。'}} {{text.length}} / 3000</small>
    </template>
    <div class="actions">
      <Button variant="outline" :disabled="busy" @click="emit('cancel')">返回</Button>
      <Button v-if="panel.mode==='renew'" :disabled="busy || !valid" @click="confirm()">
        <Play aria-hidden="true" />{{busy ? '正在核对…' : '确认并接续 '+runs.length+' 条'}}
      </Button>
      <template v-else>
        <Button variant="outline" :disabled="busy || !valid || !text.trim() || (duplicate && !promote)" @click="confirm('counterexample')">{{promote ? '记为反例' : '保存反例'}}</Button>
        <Button :disabled="busy || !valid || !text.trim() || duplicate" @click="confirm('observation')">{{busy ? '正在保存…' : '保存实测'}}</Button>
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
.actions { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; position:sticky; bottom:0; padding-block:10px; margin-top:auto; background:var(--acb-paper); }
small { color:var(--acb-muted); }
textarea { min-height:130px; font-size:14px; line-height:1.55; }
</style>
