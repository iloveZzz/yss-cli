<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { ArrowUpRight, Bot, ChevronRight, CircleCheck, CircleDashed, CircleX, FolderGit2, Pause, Play, Settings2, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { ProgressEvidence, ProgressJob, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { jobStatusLabels } from '@/services/workbench-platform'
import { localTime } from '@/features/acceptance-board'
import { progress } from '../schemas/board'
import { canResume, inScope, isActive, latestRuns, linkedWork, memberName, needsDecision, outcomeRows, phaseNames, projectName, recordLabel, type ProgressOperation,
  type ProgressIntent, type ProgressPanel } from '../schemas/delivery'
import ProgressPlan from './ProgressPlan.vue'
import ProgressList from './ProgressList.vue'

const props = defineProps<{
  panel: ProgressPanel; view: ProgressView; reader?: Reader; board: BoardSnapshot; busy: boolean; canWrite: boolean
}>()
const emit = defineEmits<{
  progress:[action:ProgressIntent]; projects:[]; submit:[operation:ProgressOperation]; cancel:[]; open:[id:string]
  job:[job:ProgressJob, task:string]; channel:[project:string]; verifier:[project:string, acceptance:boolean]
}>()
const plan = useTemplateRef<InstanceType<typeof ProgressPlan>>('plan')
function jobState(job: ProgressJob) {
  if (!job.job) return '待核对作业编号'
  if (job.status === 'stopped') return '已停止'
  if (job.status === 'stopping') return '正在停止'
  if (job.status === 'suspended') return '已挂起'
  return jobStatusLabels[job.status] ?? '等待核实'
}
function brief(item: ProgressEvidence) {
  if (item.stage === '自动写回' && item.result === 'passed') return projectName(props.view, item.detail.split(' · ')[0]) + ' 已写回本地工程'
  if (item.stage === '独立验收' || item.result === 'unverified') return item.detail
  const checks = item.detail.split('\n').filter(line => /^(通过|失败) · /.test(line))
  const failed = checks.filter(line => line.startsWith('失败 · ')).map(line => line.split(' · ')[1])
  if (failed.length) return failed.join('、')
  return checks.length ? checks.map(line => line.split(' · ')[1]).join('、') : item.detail
}
const results = { passed:'通过', failed:'未通过', unverified:'未验证' }
const runs = computed(() => props.view.runs.filter(run => props.panel.runs?.includes(run.id)))
const rows = computed(() => props.reader ? outcomeRows(progress([...props.board.tasks,...(props.board.related ?? [])],props.reader),
  props.view.runs).filter(row => inScope(row,props.panel.scope)) : [])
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
defineExpose({ snapshot: () => plan.value?.snapshot() ?? props.panel })
</script>
<template>
  <ProgressPlan v-if="panel.mode!=='runs' && !tracked" ref="plan" :panel="panel" :view="view" :reader="reader" :board="board" :busy="busy"
    @submit="emit('submit',$event)" @cancel="emit('cancel')" @open="emit('open',$event)" @progress="emit('progress',$event)"
    @channel="emit('channel',$event)" @projects="emit('projects')" @verifier="(project,acceptance)=>emit('verifier',project,acceptance)" />
  <div v-else class="acb-scroll delivery-detail" tabindex="-1">
    <div class="acb-line source-line">
      <strong>{{sourceTitle}}</strong>
      <small>本机 · {{ (reader?.version ?? panel.origin?.version)?.slice(0,12) || '版本待核对' }}</small>
    </div>
    <template v-if="panel.mode === 'runs'">
      <p v-if="!runs.length" role="status">原执行记录不可见，请刷新核对。</p>
      <section v-for="run in runs" :key="run.id" class="run-detail">
        <h3>{{ run.clause }}　{{ reader?.acs.find(c=>c.id===run.clause)?.title || linkedWork(run,board.tasks)?.title }}</h3>
        <div class="acb-line">
          <span class="acb-badge" :data-stage="phaseNames[run.phase]">{{ phaseNames[run.phase] }}</span>
          <small>{{localTime(run.updated)}}</small>
          <small v-if="run.round || run.config?.targets.length">写后返修 {{run.round}}/3</small>
          <button v-if="linkedWork(run,board.tasks)" class="accent" @click="emit('open',run.task)">
            任务 #{{linkedWork(run,board.tasks)?.number}}
          </button>
        </div>
        <small><FolderGit2 aria-hidden="true" /> {{run.projects.map(p=>projectName(view,p)).join('、') || '工程待核对'}}</small>
        <p v-if="run.reason" class="run-reason" :class="{attention:needsDecision(run)}">{{run.reason}}</p>
        <small v-if="run.round && canResume(run)">继续复验保留原返修次数。</small>
        <div v-if="canWrite && lastRuns.get(run.clause)?.id === run.id" class="acb-line">
          <Button v-if="isActive(run) || run.phase==='waiting'" variant="outline" :disabled="busy" @click="emit('progress',{action:'pause',runs:[run.id]})"><Pause />暂停</Button>
          <Button v-else-if="canResume(run)" :disabled="busy" @click="emit('progress',{action:'resume',runs:[run.id]})">
            <Play />{{run.phase === 'failed' ? '核对反例并复验' : run.phase === 'stopped' ? '核对并恢复' : view.authorizedClauses?.includes(run.clause) ? '继续推进' : '重新授权并继续' }}
          </Button>
          <Button v-if="!['stopped','passed'].includes(run.phase)" variant="outline" :disabled="busy"
            @click="emit('progress',{action:'stop',runs:[run.id]})"><Square />停止推进</Button>
          <button class="accent" @click="emit('progress',{action:'configure',scope:panel.scope})"><Settings2 /> 执行设置</button>
        </div>
        <b v-if="run.evidence.length">验收依据与回执 · {{run.evidence.length}}</b>
        <small v-else><CircleDashed /> 暂无验收依据</small>
        <div v-if="run.evidence.length" class="proof-list">
          <details v-for="(item,index) in [...run.evidence].reverse()" :key="item.receipt || item.stage+item.at"
            :open="index===0 && run.phase!=='passed' && item.result!=='passed'" class="proof">
            <summary>
              <span class="acb-line">
                <b :data-result="item.result">
                  <CircleCheck v-if="item.result==='passed'" /><CircleX v-else-if="item.result==='failed'" /><CircleDashed v-else />
                  {{item.stage}} · {{results[item.result]}}
                </b>
                <small>{{localTime(item.at)}}</small>
              </span>
              <ChevronRight class="disclosure" />
              <span class="preview">{{brief(item)}}</span>
            </summary>
            <p>{{item.detail}}</p>
            <div v-for="repair in item.repairs" :key="repair.project" class="repair">
              <b>建议修复 · {{projectName(view,repair.project)}}</b>
              <code v-for="file in repair.files" :key="file">{{file}}</code>
            </div>
            <small>受测组合 · {{item.combination || '未提供'}}</small>
            <small v-if="item.receipt">回执 · {{item.receipt}}</small>
          </details>
        </div>
        <details v-if="run.jobs.length" class="job-list">
          <summary>
            <b><Bot />Bot 作业 · {{run.jobs.length}}</b>
            <small>{{jobState(run.jobs[run.jobs.length-1])}}</small>
            <ChevronRight class="disclosure" />
          </summary>
          <div v-for="(job,index) in [...run.jobs].reverse()" :key="job.job || index" class="acb-line">
            <div class="grow">
              <b>{{memberName(view,job.bot)}} · {{projectName(view,job.project)}}</b>
              <small>{{job.stage}} · {{jobState(job)}}</small>
            </div>
            <button v-if="job.conversation && job.job" class="accent" :title="job.job"
              @click="emit('job',job,run.task)">原作业 {{job.job.slice(0,8)}} <ArrowUpRight /></button>
          </div>
        </details>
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
.run-detail h3 { font-size:16px }
.source-line { justify-content:space-between; gap:3px 10px }
.run-detail p { white-space:pre-wrap; font-size:13px; line-height:1.6 }
.run-reason { background:var(--acb-tint); padding:7px 10px; border-radius:7px }
.run-reason.attention, .proof [data-result=failed] { color:light-dark(#924800,#ffbc79) }
.proof-list { border:1px solid var(--acb-line); border-radius:9px; padding-inline:11px }
.proof + .proof, .job-list .acb-line { border-top:1px solid var(--acb-line) }
.run-detail summary { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:6px; align-items:center; border:none; padding-block:9px }
.run-detail summary::-webkit-details-marker { display:none }
.run-detail summary b { display:flex; align-items:center; gap:5px; font-size:13px }
.run-detail summary .acb-line { gap:2px 10px; justify-content:space-between }
.run-detail .disclosure { color:var(--acb-muted) }
.run-detail details[open] > summary .disclosure { transform:rotate(90deg) }
.proof [data-result=passed] { color:var(--acb-accent) }
.proof .preview { margin-inline-start:20px; font-size:12px; color:var(--acb-muted); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.proof[open] .preview { display:none }
.proof[open] { padding-bottom:10px }
.proof p, .repair { margin-bottom:6px }
.proof small, .repair code { display:block; overflow-wrap:anywhere; user-select:text }
.repair { background:var(--acb-tint); border-radius:5px; padding:6px 9px; font-size:12px }
.job-list summary { grid-template-columns:minmax(0,1fr) auto auto }
.job-list .acb-line { padding-block:7px; font-size:13px }
.job-list .grow { min-width:0 }
@media (pointer:coarse) { .run-detail summary { min-height:44px } }
</style>
