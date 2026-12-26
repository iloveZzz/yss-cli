<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { Bot } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { ProgressConfig, ProgressEvidence, ProgressJob, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { jobStatusLabels } from '@/services/workbench-platform'
import { localTime } from '@/features/acceptance-board'
import { progress } from '../schemas/board'
import { canResume, inScope, isActive, latestRuns, linkedWork, memberName, needsDecision, outcomeRows, phaseNames, projectName, recordLabel, runGroups,
  type ProgressIntent, type ProgressPanel } from '../schemas/delivery'
import ProgressSetup from './ProgressSetup.vue'
import ProgressList from './ProgressList.vue'

const props = defineProps<{
  panel: ProgressPanel; view: ProgressView; reader?: Reader; board: BoardSnapshot; busy: boolean; canWrite: boolean
}>()
const emit = defineEmits<{
  progress:[action:ProgressIntent]; submit:[config?:ProgressConfig]; cancel:[]; open:[id:string]
  job:[job:ProgressJob, task:string]; channel:[project:string]; verifier:[project:string]
}>()
const setup = useTemplateRef<InstanceType<typeof ProgressSetup>>('setup')
const consent = shallowRef(false)
function jobState(job: ProgressJob) {
  if (!job.job) return '未取得作业编号'
  if (job.status === 'stopped') return '已停止'
  if (job.status === 'stopping') return '正在停止'
  if (job.status === 'suspended') return '已挂起'
  return jobStatusLabels[job.status] ?? '等待核实'
}
function brief(item: ProgressEvidence) {
  if (item.stage === '自动写回') return projectName(props.view, item.detail.split(' · ')[0]) + ' 已写回本地工程'
  if (item.stage === '独立验收' || item.result === 'unverified') return item.detail
  const checks = item.detail.split('\n').filter(line => /^(通过|失败) · /.test(line))
  const failed = checks.filter(line => line.startsWith('失败 · ')).map(line => line.split(' · ')[1])
  if (failed.length) return '未通过的场景 · ' + failed.join('、')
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
const editing = computed(() => !tracked.value && (props.panel.mode === 'setup' || (props.panel.mode !== 'runs' && !props.view.authorized)))
const needsManual = computed(() => props.panel.mode === 'resume' && runs.value.some(r => r.phase === 'failed'))
const manual = shallowRef(false)
const issue = computed(() => {
  if (props.panel.mode === 'scope' && !valid.value.length) return '该范围没有有效验收条件。'
  if (props.panel.mode === 'resume' && (!runs.value.length || runs.value.length !== props.panel.runs?.length ||
      runs.value.some(r => !canResume(r)))) return '执行状态已变化，请返回重新选择。'
  if (editing.value && (!setup.value || setup.value.issue)) return setup.value?.issue || '正在核对设置…'
  if (editing.value && !consent.value) return '请确认执行和写回范围。'
  if (needsManual.value && !manual.value) return '请先处理失败原因，再复验。'
  return ''
})
const lastRuns = computed(() => latestRuns(props.view.runs))
const submitLabel = computed(() => props.panel.mode === 'setup' ? '保存并授权' :
  props.panel.mode === 'resume' ? needsManual.value ? '继续复验' : '继续推进' :
    editing.value ? '授权并开始推进' : '开始推进')
watch(() => JSON.stringify([setup.value?.normalized,props.view.options,props.panel.scope,props.view.authorized]), () => {
  consent.value = false
})
function snapshot(): ProgressPanel {
  const draft = setup.value?.config
  return {...props.panel, draft:draft ? JSON.parse(JSON.stringify(draft)) : undefined}
}
defineExpose({ snapshot })
</script>
<template>
  <div class="acb-scroll delivery-detail" tabindex="-1">
    <div>
      <strong>{{sourceTitle}}</strong>
      <small>本机 · {{ (reader?.version ?? panel.origin?.version)?.slice(0,12) }}</small>
    </div>
    <template v-if="panel.mode === 'runs'">
      <p v-if="!runs.length" role="status">原执行记录不可见，请刷新核对。</p>
      <section v-for="run in runs" :key="run.id" class="run-detail">
        <h3>{{ run.clause }}　{{ reader?.acs.find(c=>c.id===run.clause)?.title || linkedWork(run,board.tasks)?.title }}</h3>
        <div class="acb-line">
          <span class="acb-badge" :data-stage="phaseNames[run.phase]">{{ phaseNames[run.phase] }}</span>
          <small>写后返修 {{run.round}}/3 · {{localTime(run.updated)}}</small>
          <button v-if="linkedWork(run,board.tasks)" class="accent" @click="emit('open',run.task)">
            任务 #{{linkedWork(run,board.tasks)?.number}}
          </button>
        </div>
        <small>涉及工程 · {{run.projects.map(p=>projectName(view,p)).join('、') || '待确认'}}</small>
        <p v-if="run.reason">{{run.reason}}</p>
        <small v-if="run.phase==='failed'">请核对失败场景并手动处理，再沿用原任务复验。不会增加自动返修轮次。</small>
        <small v-else-if="run.phase==='blocked'">请先解决上述问题，再继续此条。其他独立条款可继续执行。</small>
        <div v-if="canWrite && lastRuns.get(run.clause)?.id === run.id" class="acb-line">
          <Button v-if="isActive(run)" variant="outline" :disabled="busy" @click="emit('progress',{action:'pause',runs:[run.id]})">暂停</Button>
          <Button v-else-if="canResume(run)" :disabled="busy" @click="emit('progress',{action:'resume',runs:[run.id]})">
            {{run.phase === 'failed' ? '处理后复验' : view.authorized ? '继续推进' : '重新授权并继续' }}
          </Button>
          <Button v-if="!['stopped','passed'].includes(run.phase)" variant="outline" :disabled="busy"
            @click="emit('progress',{action:'stop',runs:[run.id]})">停止推进</Button>
          <button class="accent" @click="emit('progress',{action:'configure',scope:panel.scope})">执行设置</button>
        </div>
        <b>验收依据与写回回执 · {{run.evidence.length}}</b>
        <small v-if="!run.evidence.length">暂无可查证据。Bot 回复和任务结束不计为验收通过。</small>
        <div v-for="(item,index) in [...run.evidence].reverse()" :key="index" class="acb-box">
          <div class="acb-line">
            <b>{{item.stage}} · {{results[item.result]}}</b>
            <small>{{localTime(item.at)}}</small>
          </div>
          <p>{{brief(item)}}</p>
          <details>
            <summary class="accent cursor-pointer">查看明细与回执</summary>
            <p v-if="brief(item)!==item.detail">{{item.detail}}</p>
            <small>受测组合 · {{item.combination || '未提供'}}</small>
            <small v-if="item.receipt">回执 · {{item.receipt}}</small>
          </details>
        </div>
        <b>Bot 作业 · {{run.jobs.length}}</b>
        <div v-for="(job,index) in [...run.jobs].reverse()" :key="index">
          <p>{{projectName(view,job.project)}} · {{memberName(view,job.bot)}}</p>
          <small>{{job.stage}} · {{jobState(job)}}</small>
          <button v-if="job.conversation && job.job" class="accent" @click="emit('job',job,run.task)">查看原作业 {{job.job.slice(0,12)}}</button>
        </div>
      </section>
    </template>
    <template v-else-if="tracked">
      <b>{{scopeName}} · 已通过 {{records.filter(r=>r.phase==='passed').length}} / {{records.length}} 条</b>
      <small v-if="panel.outside?.length">含筛选外 {{panel.outside.length}} 条 · {{panel.outside.join('、')}}</small>
      <p v-if="panel.runs && runs.length!==panel.runs.length" role="status">部分原执行记录已不可见，请返回刷新。</p>
      <ProgressList v-else summary :view="view" :board="board" :runs="records" :reader="reader"
        :can-write="canWrite" :busy="busy" @progress="emit('progress',$event)" @open="emit('open',$event)" />
    </template>
    <template v-else>
      <template v-if="panel.mode==='scope'">
        <div>
          <b>{{ scopeName }} · 有效 {{ valid.length }} 条 · 已通过 {{valid.filter(r=>r.outcome==='已通过').length}} 条</b>
          <small>先核查已有实现和证据，接续可复用的任务。跨需求的同一条款只处理一次。</small>
          <small v-if="panel.outside?.length">含筛选外 {{panel.outside.length}} 条 · {{panel.outside.join('、')}}</small>
        </div>
        <div class="scope-list" tabindex="0" aria-label="本次验收范围">
          <div v-for="row in rows" :key="row.c.id">
            <span>{{row.c.id}}　{{row.c.title}}</span>
            <small>{{ row.c.frRefs?.join(' · ') }} · {{ row.outcome }}
              <template v-if="row.work.length"> · {{row.work.map(w=>'#'+w.number).join('、')}}</template>
              <template v-if="!row.valid"> · 不执行 · {{ row.reason || row.step }}</template>
            </small>
          </div>
        </div>
      </template>
      <template v-else-if="panel.mode==='resume'">
        <b>原任务续办 · {{runs.length}} 条</b>
        <p v-for="group in runGroups(runs)" :key="group[0].id">
          {{phaseNames[group[0].phase]}} · {{group[0].reason}}
          <small>{{group.map(r=>r.clause).join('、')}}</small>
        </p>
        <label v-if="needsManual" class="acb-line"><Checkbox v-model="manual" />我已处理失败原因，仅复验，不重置返修轮次</label>
      </template>
      <template v-if="editing">
        <small v-if="panel.mode!=='setup'">{{view.config ? '请重新核对并授权本次范围。' : '尚未启动。请先补齐本机协作设置。'}}</small>
        <ProgressSetup ref="setup" :options="view.options" :initial="panel.draft ?? view.config"
          @channel="emit('channel',$event)" @verifier="emit('verifier',$event)" />
      </template>
      <div v-else-if="view.config" class="acb-box">
        <b>已授权的执行范围</b>
        <div v-for="target in view.config.targets" :key="target.project">{{ projectName(view,target.project) }} · {{memberName(view,target.member)}}
          <small>{{target.files.join('、')}}</small>
        </div>
        <small>独立验收 · {{ memberName(view,view.config.reviewer) }}</small>
        <small>联合验证通过后自动写回并复验，写后失败最多返修 3 轮。</small>
      </div>
    </template>
  </div>
  <footer v-if="panel.mode!=='runs' && !tracked" class="intake-footer">
    <label v-if="editing" class="acb-line">
      <Checkbox v-model="consent" :disabled="busy || !!setup?.issue" />
      <span>授权本版在上述范围内执行、写回并复验
        <small>仅限本机，写后最多返修 3 轮。不提交、不推送、不部署。</small>
      </span>
    </label>
    <small v-if="issue" role="status">{{ issue }}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="emit('cancel')">取消</Button>
      <span class="grow" />
      <Button :disabled="busy || !!issue" @click="emit('submit',editing ? setup?.normalized : undefined)"><Bot />{{ submitLabel }}</Button>
    </div>
  </footer>
</template>
<style scoped>
.delivery-detail .scope-list { max-height:32dvh; overflow:auto; border-block:1px solid var(--acb-line); }
.scope-list > div { padding-block:7px; }
.scope-list > div + div, .run-detail + .run-detail { border-top:1px solid var(--acb-line); }
.run-detail { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; padding-block:6px; }
.run-detail h3 { font-size:16px }
.run-detail .acb-box { padding:10px; }
.run-detail p { white-space:pre-wrap }
.intake-footer label { align-items:start; flex-wrap:nowrap; font-size:13px; cursor:pointer; }
.intake-footer label > span { min-width:0; }
.intake-footer label [data-slot=checkbox] { min-height:0; margin-top:2px; flex-shrink:0; }
</style>
