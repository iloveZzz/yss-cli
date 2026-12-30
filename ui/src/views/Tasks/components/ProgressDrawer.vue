<script setup lang="ts">
import { computed, reactive, useTemplateRef } from 'vue'
import { ArrowUpRight, Bot, ChevronRight, CircleCheck, CircleDashed, CircleX, FolderGit2, History, Pause, Play, Settings2, Square } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import PrecheckPanel from './PrecheckPanel.vue'
import { trialSource } from '../schemas/executionStats'
import { canFillGap, canRecord, findingLabel, observationSummary, precheckNotes, progressLabel, recheckHeld, trialSummary } from '../schemas/acceptance'
import { Button } from '@/components/ui/button'
import type { ProgressEvidence, ProgressJob, ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { jobStatusLabels } from '@/services/workbench-platform'
import { localTime } from '@/features/acceptance-board'
import { progress } from '../schemas/board'
import { actualChannel } from '../schemas/collaboration'
import { canResume, inScope, isActive, latestRuns, linkedWork, memberName, needsDecision, outcomeRows, projectName, recordLabel, type ProgressOperation,
  type ProgressIntent, type ProgressPanel } from '../schemas/delivery'
import TrialCases from './TrialCases.vue'
import ProgressPlan from './ProgressPlan.vue'
import ProgressList from './ProgressList.vue'

const props = defineProps<{
  panel: ProgressPanel; view: ProgressView; reader?: Reader; board: BoardSnapshot; busy: boolean; canWrite: boolean; uncertain?: boolean
}>()
const emit = defineEmits<{
  progress:[action:ProgressIntent]; record:[text:string,category:'observation'|'counterexample']; projects:[]; submit:[operation:ProgressOperation]; cancel:[]; open:[id:string]
  job:[job:ProgressJob, task:string]; channel:[project:string]; verifier:[project:string, acceptance:boolean]
}>()
const plan = useTemplateRef<InstanceType<typeof ProgressPlan>>('plan')
function activity(run:ProgressRun) {
  const byProject = new Map<string, ProgressJob[]>()
  for (const job of run.jobs.slice().reverse()) {
    if (!job.job) continue
    const group = byProject.get(job.project) ?? []
    group.push(job)
    byProject.set(job.project,group)
  }
  return [...byProject].map(([id,jobs]) => ({id, jobs, latest:jobs[0]}))
}
function jobState(job: ProgressJob) {
  if (job.structured && job.status==='completed') return '规则核对 · 未启动助手'
  if (job.status === 'stopped') return '已停止'
  if (job.status === 'stopping') return '正在停止'
  if (job.status === 'suspended') return '已挂起'
  return jobStatusLabels[job.status] ?? '等待核实'
}
function brief(item: ProgressEvidence) {
  if (item.check) return item.check.expected
  if (item.stage === '自动写回' && item.result === 'passed') return projectName(props.view, item.detail.split(' · ')[0]) + ' 已写回本地工程'
  if (item.stage === '独立验收' || item.result === 'unverified') return item.detail
  const checks = item.detail.split('\n').filter(line => /^(通过|失败) · /.test(line))
  const failed = checks.filter(line => line.startsWith('失败 · ')).map(line => line.split(' · ')[1])
  if (failed.length) return failed.join('、')
  return checks.length ? checks.map(line => line.split(' · ')[1]).join('、') : item.detail
}
const results = { passed:'通过', failed:'未通过', unverified:'未验证' }
// A single-case receipt already returns every assertion. Show its citations
// together and open that original once. Keep direct lookups for larger reports.
function proofs(run:ProgressRun) {
  const sources=new Map<string,ProgressEvidence[]>()
  const rows: { key: string; item: ProgressEvidence; checks: ProgressEvidence[] }[] = []
  for (const item of run.evidence) {
    const group=item.check?.caseKey && sources.get(item.check.source+item.combination)
    if (group) { group.push(item); continue }
    const checks:ProgressEvidence[]=[]
    if (item.trial?.total===1 && item.receipt) sources.set(item.receipt+item.combination,checks)
    const key = JSON.stringify([run.id, item.receipt, item.stage, item.at, item.combination, item.check?.assertion])
    rows.push({key,item,checks})
  }
  return rows.reverse()
}
const runs = computed(() => props.view.runs.filter(run => props.panel.runs?.includes(run.id)))
const rows = computed(() => props.reader ? outcomeRows(progress([...props.board.tasks,...(props.board.related ?? [])],props.reader),
  props.view.runs,props.view.inspection).filter(row => inScope(row,props.panel.scope)) : [])
const sourceTitle = computed(() => props.reader?.title || props.board.specs.find(s => s.id===props.panel.origin?.spec)?.title || '原任务规格')
const valid = computed(() => rows.value.filter(row => row.valid))
const tracked = computed(() => props.panel.mode === 'scope' && !!(props.panel.origin || recordLabel(valid.value)))
const records = computed(() => {
  const list = props.panel.origin ? runs.value : valid.value.flatMap(row => row.run ? [row.run] : [])
  return list.slice().sort((a,b) => Number(needsDecision(b)) - Number(needsDecision(a)))
})
const scopeName = computed(() => props.panel.scope.kind === 'all' ? '整版' :
  props.panel.scope.kind === 'requirement' ? props.panel.scope.requirement + ' 全部关联条款' : '所选条款')
const lastRuns = computed(() => latestRuns(props.view.runs))
// Keep disclosure state in the same in-memory frame as the scroll position.
const expanded = reactive<Record<string, boolean>>({ ...props.panel.expanded })
defineExpose({ plan, snapshot: () => plan.value?.snapshot() ??
  (props.panel.mode === 'runs' ? { ...props.panel, expanded: { ...expanded } } : props.panel) })
</script>
<template>
  <PrecheckPanel v-if="panel.mode==='renew' || panel.mode==='gap' || panel.mode==='finding'" :panel="panel" :runs="runs" :view="view" :reader="reader"
    :board="board" :busy="busy" :uncertain="uncertain" @progress="emit('progress',$event)" @record="(text,category)=>emit('record',text,category)" @submit="emit('submit',$event)" @cancel="emit('cancel')" />
  <ProgressPlan v-else-if="panel.mode!=='runs' && !tracked" ref="plan" :panel="panel" :view="view" :reader="reader" :board="board" :busy="busy"
    @submit="emit('submit',$event)" @cancel="emit('cancel')" @open="emit('open',$event)" @progress="emit('progress',$event)"
    @channel="emit('channel',$event)" @projects="emit('projects')" @verifier="(project,acceptance)=>emit('verifier',project,acceptance)" />
  <div v-else class="acb-scroll delivery-detail" tabindex="-1">
    <div class="acb-line source-line">
      <span>{{sourceTitle}}</span>
      <small>本机 · {{ (reader?.version ?? panel.origin?.version)?.slice(0,12) || '版本待核对' }}</small>
    </div>
    <template v-if="panel.mode === 'runs'">
      <p v-if="!runs.length" role="status">原执行记录不可见，请刷新核对。</p>
      <section v-for="run in runs" :key="run.id" class="run-detail">
        <div class="acb-line run-title">
          <h3>{{ run.clause }}　{{ reader?.acs.find(c=>c.id===run.clause)?.title || linkedWork(run,board.tasks)?.title }}</h3>
          <span class="acb-badge" :data-stage="progressLabel(run)">{{ progressLabel(run) }}</span>
        </div>
        <div class="acb-line run-meta">
          <small v-if="run.config?.automatic">{{memberName(view,run.config.reviewer)}} · {{ run.config.verificationOnly ? '仅验收' : '研发与验收' }}</small>
          <small>更新于 {{localTime(run.updated)}}</small>
          <small v-if="run.round || run.config?.targets.length">返修 {{run.round}}/{{run.config?.automatic ? 2 : 3}}</small>
          <button v-if="linkedWork(run,board.tasks)" class="accent" @click="emit('open',run.task)">
            任务 #{{linkedWork(run,board.tasks)?.number}}
          </button>
        </div>
        <Collapsible v-if="run.reason.length>110" v-model:open="expanded['reason:'+run.id]" class="run-reason" :class="{attention:needsDecision(run)}">
          <CollapsibleTrigger class="reason-toggle">查看完整原因<ChevronRight class="disclosure" /></CollapsibleTrigger>
          <p class="excerpt">{{run.reason}}</p>
          <CollapsibleContent><p>{{run.reason}}</p></CollapsibleContent>
        </Collapsible>
        <p v-else-if="run.reason" class="run-reason" :class="{attention:needsDecision(run)}">{{run.reason}}</p>
        <p v-for="note in precheckNotes(run,linkedWork(run,board.tasks))" :key="note.label">{{note.label}} · {{note.text}}</p>
        <small v-if="!run.config?.automatic && run.round && canResume(run)">继续复验保留原返修次数。</small>
        <div v-if="canWrite && lastRuns.get(run.clause)?.id === run.id" class="acb-line">
          <Button v-if="run.renewal?.token" :disabled="busy" @click="emit('progress',{action:'renew',runs:[run.id]})">{{run.precheckHold ? '修复后复验' : '核对本条委托'}}</Button>
          <Button v-else-if="canFillGap(run,linkedWork(run,board.tasks))" :disabled="busy" @click="emit('progress',{action:'gap',runs:[run.id]})">{{run.precheckHold ? '修复后复验' : '核对补验范围'}}</Button>
          <Button v-else-if="recheckHeld(run)" :disabled="busy" @click="emit('progress',{action:'resume',runs:[run.id]})">
            {{run.currentTarget ? '按当前 Home 验收' : '修复后复验'}}
          </Button>
          <Button v-else-if="run.testUpdate==='unknown' && canResume(run)" variant="outline" :disabled="busy"
            @click="emit('progress',{action:'resume',runs:[run.id]})">单独复验本条</Button>
          <Button v-if="canRecord(run,linkedWork(run,board.tasks))" variant="outline" :disabled="busy"
            @click="emit('progress',{action:'finding',runs:[run.id]})">{{findingLabel(run)}}</Button>
          <Button v-if="!run.config?.automatic && (isActive(run) || run.phase==='waiting')" variant="outline" :disabled="busy" @click="emit('progress',{action:'pause',runs:[run.id]})"><Pause />暂停</Button>
          <Button v-else-if="!run.config?.automatic && canResume(run)" :disabled="busy" @click="emit('progress',{action:'resume',runs:[run.id]})">
            <Play />{{run.phase==='failed' ? '核对反例并复验' : view.authorizedClauses?.includes(run.clause) ? '继续推进' : '重新授权并继续'}}
          </Button>
          <Button v-if="!['stopped','passed'].includes(run.phase)" variant="outline" :disabled="busy"
            @click="emit('progress',{action:'stop',runs:[run.id]})"><Square />撤销此项委托</Button>
        </div>
        <div class="run-context">
          <Collapsible v-if="run.followUp || (run.priorReason && !run.priorPass && run.priorReason!==run.reason)"
            v-model:open="expanded['history:'+run.id]">
            <CollapsibleTrigger class="reason-toggle"><History />补验与历史<ChevronRight class="disclosure" /></CollapsibleTrigger>
            <CollapsibleContent>
              <p v-if="run.followUp">自动补验 · {{localTime(run.followUp.at)}} · {{run.followUp.reason}}</p>
              <p v-if="run.priorReason && !run.priorPass && run.priorReason!==run.reason">上次记录 · {{run.priorReason}}</p>
            </CollapsibleContent>
          </Collapsible>
          <Collapsible v-model:open="expanded['source:'+run.id]" class="source-detail">
            <CollapsibleTrigger class="reason-toggle"><FolderGit2 />工程与分工 · {{ run.projects.length }}<ChevronRight class="disclosure" /></CollapsibleTrigger>
            <CollapsibleContent>
              <small>{{run.projects.map(p=>projectName(view,p)).join('、') || '工程待核对'}}</small>
              <small v-if="!run.config?.automatic && run.config && !run.config.targets.length">只读验收 · {{run.config.inputs?.some(i=>i.files?.length) ? '含本次确认的本机快照' : '仅已提交版本，已排除人工改动'}}</small>
              <div v-for="input in run.config?.inputs" :key="input.project" class="tested">
                <b>{{projectName(view,input.project)}}</b>
                <small> · {{run.config?.automatic ? '关联工程' : input.files?.length ? '选入本机改动' : '只读受测'}}{{input.head ? ' · '+input.head.slice(0,12) : ''}}</small>
                <small v-for="file in input.files" :key="file.path">{{file.path}} · {{ file.digest.slice(0,12) }}</small>
              </div>
              <button v-if="canWrite && !run.config?.automatic && lastRuns.get(run.clause)?.id===run.id" class="accent" @click="emit('progress',{action:'configure',scope:panel.scope})"><Settings2 /> 验收偏好</button>
            </CollapsibleContent>
          </Collapsible>
          <Collapsible v-if="run.jobs.some(j=>j.job)" v-model:open="expanded['jobs:'+run.id]" class="job-list">
            <CollapsibleTrigger class="reason-toggle">
              <Bot />执行作业 · {{run.jobs.filter(j=>j.job && !j.sharedFrom).length}}<template v-if="run.jobs.some(j=>j.sharedFrom)"> · 共用 {{run.jobs.filter(j=>j.sharedFrom).length}} 次</template>
              <ChevronRight class="disclosure" />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Collapsible v-for="{id,jobs,latest} in activity(run)" :key="id" v-model:open="expanded['job:'+run.id+':'+id]">
                <CollapsibleTrigger class="detail-toggle">
                  <b>{{ projectName(view,id) }} · {{latest.stage}}</b>
                  <small>{{jobState(latest)}}</small>
                  <ChevronRight class="disclosure" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div v-for="(job,index) in jobs" :key="job.job || index" class="acb-line">
                    <div class="grow">
                      <b>{{actualChannel(board,view,job)}} · {{memberName(view,job.bot)}}</b>
                      <small>{{job.stage}} · {{jobState(job)}}<template v-if="job.sharedFrom"> · 引用 {{job.sharedFrom}} 原作业</template></small>
                    </div>
                    <button v-if="job.conversation && job.job" class="accent" :title="job.job"
                      @click="emit('job',job,run.task)">原作业 {{job.job.slice(0,8)}} <ArrowUpRight /></button>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </CollapsibleContent>
          </Collapsible>
        </div>
        <div v-if="run.evidence.length" class="proof-heading">
          <h4>验收依据与回执</h4>
          <small>{{observationSummary(run)}}</small>
        </div>
        <small v-else><CircleDashed /> 暂无验收依据</small>
        <div v-if="run.evidence.length" class="proof-list">
          <Collapsible v-for="{key,item,checks} in proofs(run)" :key="key" v-model:open="expanded[key]" class="proof">
            <CollapsibleTrigger class="detail-toggle">
              <span class="acb-line">
                <b :data-result="item.result">
                  <CircleCheck v-if="item.result==='passed'" /><CircleX v-else-if="item.result==='failed'" /><CircleDashed v-else />
                  {{item.stage}} · {{item.trial && item.result==='unverified' ? '原始回执' : results[item.result]}}
                </b>
                <time :datetime="item.at">{{localTime(item.at)}}</time>
              </span>
              <ChevronRight class="disclosure" />
              <span v-if="item.detail!==run.reason" class="proof-preview">{{item.trial ? trialSummary(item.trial) : brief(item)}}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
            <p v-if="item.check">预期 {{item.check.index}} · {{item.check.expected}}</p>
            <p v-if="item.detail!==run.reason">{{item.detail}}</p>
            <div v-for="entry in checks" :key="entry.receipt">
              <b :data-result="entry.result">{{results[entry.result]}} · 第 {{entry.check?.line}} 行</b>
              <span> {{entry.check?.expected}}</span>
              <details class="provenance">
                <summary>核对说明与编号</summary>
                <p>{{entry.detail}}</p>
                <small>断言 {{entry.check?.assertion}} · 回执 {{entry.receipt}}</small>
              </details>
            </div>
            <TrialCases v-if="item.check?.caseKey && item.receipt && reader?.version" :spec="reader.specId" :version="reader.version"
              :run="run.id" :receipt="item.check.source" :check="item.receipt" />
            <small v-if="item.missing?.length">未覆盖的检查项 {{item.missing.join('、')}}</small>
            <p v-for="(text,index) in item.missingText" :key="index">预期 {{item.missing?.[index]}} · {{text}}</p>
            <small v-if="item.trial">{{item.trial.scope==='project'?'工程独立观察':'按整个 Home 核对'}} · {{item.trial.via ? trialSource[item.trial.via] : item.trial.reused?'复用已有实测':'历史实测'}}</small>
            <small v-for="issue in item.trial?.repeatedErrors" :key="issue.code">{{issue.count}} 个用例返回相同错误 · {{issue.code}}，先核对共同前提。</small>
            <TrialCases v-if="item.trial && item.receipt && reader?.version" :spec="reader.specId" :version="reader.version" :run="run.id" :receipt="item.receipt" />
            <div v-for="repair in item.repairs" :key="repair.project" class="repair">
              <b>建议修复 · {{projectName(view,repair.project)}}</b>
              <code v-for="file in repair.files" :key="file">{{file}}</code>
            </div>
            <details v-if="item.combination || item.receipt || item.versions?.length" class="provenance">
              <summary>版本与回执编号</summary>
              <small v-if="item.check">第 {{item.check.line}} 行 · 断言 {{item.check.assertion}} · 来源 {{item.check.source}}</small>
              <small v-if="item.trial?.plan">检查 {{item.trial.plan}} · 环境 {{item.trial.environment}}</small>
              <small v-for="version in item.versions" :key="version.project">
                {{projectName(view,version.project)}} · 提交 {{version.head}} · 快照 {{version.snapshot}}
              </small>
              <small v-if="item.combination">受测组合 · {{item.combination}}</small>
              <small v-if="item.receipt">回执 · {{item.receipt}}</small>
            </details>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </section>
    </template>
    <template v-else-if="tracked">
      <b>{{scopeName}} · 已通过 {{records.filter(r=>r.phase==='passed').length}} / {{records.length}} 条</b>
      <details v-if="panel.outside?.length">
        <summary>含筛选外 {{panel.outside.length}} 条</summary>
        <small>{{panel.outside.join('、')}}</small>
      </details>
      <p v-if="panel.runs && runs.length!==panel.runs.length" role="status">部分原执行记录已不可见，请返回刷新。</p>
      <ProgressList v-else summary :view="view" :board="board" :runs="records" :reader="reader"
        :can-write="canWrite" :busy="busy" @progress="emit('progress',$event)" @open="emit('open',$event)" />
    </template>
  </div>
</template>
<style scoped>
.run-detail + .run-detail { border-top:1px solid var(--acb-line); }
.run-detail { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; padding-block:6px; }
.acb-sheet .delivery-detail { gap:8px; padding-block:16px; }
.run-title h3 { font-size:17px; }
.run-title .acb-badge { flex:none; }
.run-title [data-stage="待决定"], .run-reason.attention, .proof [data-result=failed] { color:var(--ap-wait); }
.run-meta { font-size:12px; gap:3px 12px; }
.source-line { justify-content:space-between; gap:3px 10px; font-size:12px; color:var(--acb-muted); }
.source-line small, .proof time { font-variant-numeric:tabular-nums; }
.run-context { border-block:1px solid var(--acb-line); padding-block:3px; margin-top:3px; }
.run-context > [data-slot="collapsible"] > [data-slot="collapsible-content"] { margin-inline-start:21px; padding-bottom:6px; }
.run-context p { color:var(--acb-muted); }
.run-context p + p { margin-top:6px; }
.proof-heading { display:grid; gap:3px; padding-block-start:4px; }
.proof-heading small:empty { display:none; }
.proof-heading h4 { font-size:14px; font-weight:650; }
.proof time { font-size:12px; color:var(--acb-muted); }
.run-detail p { white-space:pre-wrap; font-size:13px; line-height:1.6 }
.run-reason { background:var(--acb-tint); padding:7px 10px; border-radius:7px }
.run-reason.attention { background:color-mix(in srgb,currentColor 7%,var(--acb-paper)); }
.proof-list { border:1px solid var(--acb-line); border-radius:9px; padding-inline:11px }
.proof + .proof, .job-list .acb-line { border-top:1px solid var(--acb-line) }
.run-detail .detail-toggle { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:6px; align-items:center; border:none; padding-block:9px }

.run-detail .detail-toggle b { min-width:0; display:flex; align-items:center; gap:5px; font-size:13px }
.run-detail .detail-toggle .acb-line { gap:2px 10px; justify-content:space-between }
.run-detail .disclosure { color:var(--acb-muted) }
.run-detail button[aria-expanded=true] .disclosure { transform:rotate(90deg) }
.proof [data-result=passed] { color:var(--acb-accent) }
.proof-preview { min-width:0; margin-inline-start:20px; font-size:12px; color:var(--acb-muted); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.proof[data-state=open] .proof-preview { display:none }
.proof[data-state=open] { padding-bottom:10px }
.proof p, .repair { margin-bottom:6px }
.proof small, .repair code { display:block; overflow-wrap:anywhere; user-select:text }
.provenance summary { cursor:pointer; color:var(--acb-accent); font-size:12px; line-height:32px }
@media (pointer:coarse) { .provenance summary { line-height:44px } }
.repair { background:var(--acb-tint); border-radius:5px; padding:6px 9px; font-size:12px }
.job-list .detail-toggle { grid-template-columns:minmax(0,1fr) auto auto }
.tested small { user-select:text; }
.tested small + small { display:block }
.job-list .acb-line { padding-block:7px; font-size:13px }
.job-list .grow { min-width:0 }
button { cursor:pointer; }
.reason-toggle, .detail-toggle { width:100%; text-align:left; overflow-wrap:anywhere; }
.reason-toggle { display:flex; align-items:center; gap:6px; font-size:13px; min-height:34px; }
.reason-toggle .disclosure { margin-left:auto; }
.reason-toggle[aria-expanded=true] + .excerpt { display:none; }
.excerpt { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }

.source-detail small { display:block; }
@media (width < 430px) {
  .proof time { flex-basis:100%; padding-inline-start:20px; }
}
@media (width < 720px), (pointer:coarse) { .run-detail button { min-height:44px; } }
</style>
