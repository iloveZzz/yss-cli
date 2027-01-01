<script setup lang="ts">
import { computed, inject, nextTick, ref, useTemplateRef, watch } from 'vue'
import { ArrowUpRight, Check, CircleAlert, CircleCheck, ListChecks, Play, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { hasPendingRequest, localTime } from '@/features/acceptance-board'
import { reviewedBySelf } from '@yss/protocol/acceptance-board'
import { useExperience } from '../hooks/useExperience'
import { submitTrial, type TrialAction } from '../hooks/useRecheck'
import { describe, trialLabels, verificationContext } from '../schemas/acceptance'
import type { TrialBatch } from '../schemas/recheck'
import TrialDetails from './TrialDetails.vue'
import ExecutionLink from './ExecutionLink.vue'

const props = defineProps<{ batch: TrialBatch; busy: boolean; inTask?: boolean; integrated?: boolean; withAssistant: boolean }>()
defineEmits<{ open: []; refresh: []; verify: [] }>()
const submit = inject(submitTrial)
const task = computed(() => props.batch.task)
const items = computed(() => props.batch.checks.map(({ac,trial}) => ({
  ac, trial, key:{clause:ac.id,token:trial.token}, steps:verificationContext(ac).steps,
})))
const ready = computed(() => items.value.filter(c=>c.trial.state==='ready'))
const queued = computed(() => items.value.filter(c=>c.trial.state==='service'))
const following = computed(() => items.value.filter(c=>c.trial.following))
const assigned = computed(() => queued.value.find(c=>c.trial.serviceStarted))
const queueHead = computed(() => assigned.value ?? queued.value.find(c=>c.trial.localService?.phase==='queued') ?? queued.value[0])
const local = computed(() => queueHead.value?.trial.localService)
const phases = {
  queued:'工作台已安排服务复验', preparing:'正在准备独立测试环境', database:'正在启动临时数据库',
  server:'正在构建并启动本机服务', interaction:'正在核对真实接口返回的结果', cleanup:'正在清理本轮测试环境',
  retry:'服务复验将在稍后重试', paused:'服务复验已暂停', unavailable:'等待可用的实测环境',
}
const canRetry = computed(() => local.value?.phase==='retry' || local.value?.phase==='paused')
const runnable = computed(() => items.value.filter(c=>c.trial.state!=='ready' && c.trial.state!=='service'))
const scheduled = computed(() => runnable.value.filter(c=>c.trial.following &&
  (c.trial.state==='available' || c.trial.state==='reported')))
const manual = computed(() => runnable.value.filter(c=>!scheduled.value.includes(c)))
const problems = computed(() => manual.value.filter(c=>c.trial.state!=='available'))
const finished = computed(() => reviewedBySelf(task.value))
const complete = computed(() => ready.value.length===items.value.length)
const whole = computed(() => task.value.scope?.clauses.every(id=>items.value.some(c=>c.ac.id===id)))
const waiting = computed(() => task.value.stage==='等待中')
const canConfirm = computed(() => complete.value && !waiting.value && !hasPendingRequest(task.value) &&
  (finished.value || whole.value))
const {status:session,view:environment,preparing,label:launchLabel,message:launchMessage,start,stop} =
  useExperience(()=>props.batch,()=>!waiting.value && !hasPendingRequest(task.value) && (finished.value || !!whole.value) &&
    items.value.every(({trial})=>trial.experienceToken && (trial.state==='ready' ||
      trial.following && ['service','available'].includes(trial.state))))
const planned = computed(()=>items.value.filter(c=>c.trial.scenario && c.trial.scenario.kind!=='uncovered'))
const collected = computed(()=>ready.value.filter(c=>c.trial.scenario?.generated?.saved)
  .reduce((n,c)=>n+(c.trial.scenario?.count??0),0))
const reused = computed(()=>ready.value.filter(c=>c.trial.scenario?.via==='library')
  .reduce((n,c)=>n+(c.trial.scenario?.count??0),0))
const experience = computed(()=>[...new Set(planned.value.map(c=>c.trial.scenario?.role).filter(Boolean))])
const title = computed(() => {
  const n=items.value.length
  if (preparing.value) return launchMessage.value || '正在准备体验'
  if (environment.value?.updated) return '工程已更新，请体验新版'
  if (complete.value && environment.value?.phase==='ready') return '体验环境已就绪 · '+(environment.value.title || '业务页面')
  if (complete.value) return n+' 条已验证，待体验'
  if (problems.value.length) return problems.value.length+' 条需要重新验证'
  if (scheduled.value.length) return '正在自动验证 '+scheduled.value.length+' 条'
  if (!runnable.value.length) return local.value ? phases[local.value.phase] : '正在复验真实服务'
  if (planned.value.length) return '已生成 '+runnable.value.length+' 个待验证场景'
  return '工程有更新，'+runnable.value.length+' 条待复验'
})
const readings = computed(() => ready.value.flatMap(c=>c.trial.service ? [{ac:c.ac,service:c.trial.service}] : []))
const intro = computed(() => {
  if (preparing.value) return environment.value?.phase==='stopping'?'本次体验的修改不会影响原工程。':'准备好后将自动打开业务页面。'
  if (environment.value?.updated) return '当前窗口使用启动时的副本。重新体验会清理这份临时数据。'
  if (complete.value) {
    if (waiting.value) return '已保留复验结果。继续处理任务后即可确认。'
    if (!canConfirm.value) return '这里仅显示部分条件。请在任务中查看全部结果并确认。'
    if (session.value) {
      if (session.value.visited) return '请按实际体验确认结果。'
      if (environment.value?.phase==='failed') return '仍可展开下方步骤自行体验，已完成的实测会保留。'
      return '工作台将启动服务、准备测试数据并打开业务页面。'
    }
    if (experience.value.length) return '请按下方步骤体验。确认后记录本次实测，'+experience.value.join('、')+'的体验意见仍需单独记录。'
    return finished.value ? '按下方步骤体验后，确认本次结果即可更新验收进度。' :
      '请按步骤体验。确认后将完成任务并更新验收进度。'
  }
  if (scheduled.value.length) return '工作台正在核对工程并运行用例。离开页面后会继续，结果将自动更新。'
  if (!runnable.value.length) {
    const step=local.value
    if (step?.phase==='retry') return (step.issue ?? '本次实测尚未完成。')+
      (step.retryAt ? ' 下次尝试 '+localTime(step.retryAt) : '')
    if (step?.phase==='paused') return waiting.value ? '继续处理任务后即可复验。' : '本地检查已完成，继续后只复验服务部分。'
    if (step?.phase==='unavailable') return '当前用例无法核实真实服务结果。已保留其他实测，收到新结果后会自动更新。'
    return '完成后工作台会自动更新结果。你可以先离开此页。'
  }
  if (problems.value.length) return '问题已保留。只复验受影响的条件，其他结果仍可用。'
  return finished.value || waiting.value ? '系统会核对当前文件和依赖，合并重复用例。' :
    '系统会核对文件和依赖，合并重复用例。本任务处理期间，工程再变化时会自动复验。'
})
const pending = ref<TrialAction['kind']>()
const error = ref('')
const report = ref(false)
const selected = ref('')
const observation = ref('')
const panel = useTemplateRef('panel')
const current = computed(() => items.value.find(c=>c.trial.token===selected.value))
const active = pending
const busy = computed(() => props.busy || !!active.value)
const status = { follow:'正在开启自动复验…', retry:'正在安排服务复验…', pause:'正在暂停自动复验…', run:'正在核对工程并运行用例…', confirm:'正在确认结果并更新任务…', report:'正在保存体验问题…' }
watch(() => [task.value.id,task.value.scope?.version].join('/'), () => {
  report.value=false
  observation.value=error.value=''
})

function feedback(open:boolean) {
  report.value=open
  error.value=''
  if (open && !current.value) selected.value=(ready.value[0] ?? queued.value[0]).trial.token
  if (!open) observation.value=''
  void nextTick(()=>panel.value?.querySelector<HTMLElement>(open ? 'select' : '.report-button')?.focus())
}

async function act(action: TrialAction) {
  if (!submit || busy.value) return
  pending.value=action.kind
  error.value=''
  try {
    const message=await submit(task.value.id,action)
    if (message) error.value=message
    else if (action.kind==='report') feedback(false)
  } finally {
    pending.value=undefined
    await nextTick()
    if (panel.value && !panel.value.contains(document.activeElement) && document.activeElement===document.body)
      panel.value.focus({preventScroll:true})
  }
}
</script>

<template>
  <section ref="panel" class="trial-panel" :class="{ problem:problems.length, unified:integrated }" aria-label="系统复验" tabindex="-1">
    <div v-if="integrated" class="task-strip">
      <button type="button" class="open-task" @click="$emit('open')">
        任务 #{{task.number}} · {{task.stage}}<ArrowUpRight aria-hidden="true" />
      </button>
      <ExecutionLink :task="task" :started="preparing ? environment?.started : assigned?.trial.serviceStarted" />
    </div>
    <div class="heading">
      <CircleCheck v-if="complete && !preparing && !environment?.updated" aria-hidden="true" />
      <CircleAlert v-else-if="problems.length" aria-hidden="true" />
      <ListChecks v-else aria-hidden="true" />
      <strong role="status">{{ active ? status[active] : title }}</strong>
      <button v-if="!inTask && !integrated" type="button" class="open-task" @click="$emit('open')">
        任务 #{{task.number}} · {{task.stage}}<ArrowUpRight aria-hidden="true" />
      </button>
    </div>
    <p v-if="!active">{{ intro }}</p>
    <div v-if="session && !report" class="launch">
      <div class="actions">
        <Button v-if="!preparing" type="button" size="sm" :variant="session.visited && !environment?.updated ? 'outline' : 'default'"
          :disabled="busy || session.pending || session.opening" @click="start">
          <Play aria-hidden="true" />{{ launchLabel }}
        </Button>
        <Button v-if="environment?.id && environment.phase!=='failed' && environment.phase!=='stopping'"
          type="button" size="sm" variant="ghost" :disabled="busy || session.pending || session.opening" @click="stop">
          {{preparing ? '取消准备' : '结束体验'}}
        </Button>
        <ExecutionLink v-if="!integrated" :elapsed-only="inTask" :task="task" :started="preparing ? environment?.started : assigned?.trial.serviceStarted" />
        <small v-if="!complete && !preparing && !environment?.updated">可以先体验，实测完成后再确认。</small>
      </div>
      <p v-if="!preparing && !environment?.updated && launchMessage" role="status" :class="{issue:environment?.phase==='failed'}">
        {{launchMessage}}
      </p>
      <p v-if="session.error" role="alert" class="issue">{{session.error}}</p>
    </div>
    <ExecutionLink v-else-if="!integrated" :elapsed-only="inTask" :task="task" :started="assigned?.trial.serviceStarted" />
    <p v-if="!preparing && !complete && ready.length" class="muted">{{ ready.length }} 条已完成复验，结果已保留。</p>
    <p v-if="!integrated && !preparing && collected" class="muted">
      <template v-if="collected>reused">已验证并收录 {{collected-reused}} 组用例。</template>
      <template v-if="reused">已复用并重新验证 {{reused}} 组用例。</template>
    </p>
    <p v-for="{ac,service} in (preparing || integrated ? [] : readings.slice(0,2))" :key="ac.id" class="observed">
      <strong v-if="readings.length>1">{{ac.title}}　</strong>{{service.observation}}
    </p>
    <small v-if="!integrated && !preparing && readings.length>2">其余 {{readings.length-2}} 条服务结果可在对应体验步骤下查看。</small>
    <template v-for="{ac,trial} in ready" :key="ac.id">
      <p v-if="trial.previous" class="issue">请重点体验「{{ac.title}}」　上次问题为“{{trial.previous}}”。</p>
    </template>
    <p v-for="{ac,trial} in problems" :key="ac.id" class="issue">
      <b>{{ac.title}}</b> · {{trialLabels[trial.state]}}　{{ trial.detail }}
      <template v-if="trial.scenario?.generated && trial.state==='failed'">本次结果未收录，修复后会重新核对。</template>
    </p>
    <p v-if="session && experience.length && complete" class="muted">{{experience.join('、')}}的体验意见仍需单独记录。</p>
    <details v-if="!integrated" class="guide">
      <summary>体验步骤与结果 · {{items.length}} 条</summary>
      <ol>
        <li v-for="{ac,trial,steps} in items" :key="ac.id">
          <div class="line"><strong>{{ac.title}}</strong><small>{{trialLabels[trial.state]}}</small></div>
          <p v-if="steps">{{steps}}</p>
          <p v-if="describe(ac)" class="muted">预期　{{describe(ac)}}</p>
          <p v-if="trial.previous && trial.previous!==trial.detail" class="issue">上次问题　{{trial.previous}}</p>
          <TrialDetails :trial="trial" :clause="ac.id" />
        </li>
      </ol>
      <div v-if="following.length" class="actions">
        <small>工作台运行时自动复验，离开页面后继续。等待或结束任务时停止。</small>
        <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="act({kind:'pause',checks:following.map(c=>c.key)})">暂停自动复验</Button>
      </div>
      <div v-else-if="!finished && !waiting && !runnable.length && !assigned" class="actions">
        <Button type="button" size="sm" variant="ghost" :disabled="busy"
          @click="act({kind:'follow',checks:items.map(c=>c.key)})">开启自动复验</Button>
      </div>
    </details>
    <p v-if="error" role="alert" class="issue">{{ error }}</p>
    <form v-if="report" @submit.prevent="current && observation.trim().length>=2 && act({kind:'report',check:current.key,observation:observation.trim()})">
      <label>哪一步有问题？
        <select v-model="selected" :disabled="busy">
          <option v-for="{ac,trial} in [...ready,...queued]" :key="ac.id" :value="trial.token">{{ac.title}}</option>
        </select>
      </label>
      <label>你实际看到了什么？
        <Textarea v-model="observation" rows="2" maxlength="600" :disabled="busy" placeholder="只需描述现象，请勿填写个人信息" />
      </label>
      <p v-if="!current" role="alert">本条已更新，请重新选择条件后核对说明。</p>
      <div class="actions">
        <Button type="submit" size="sm" :disabled="busy || !current || observation.trim().length<2">记录问题</Button>
        <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="feedback(false)">取消</Button>
      </div>
    </form>
    <div v-else-if="!preparing" class="actions decisions">
      <Button v-if="manual.length" type="button" size="sm" :disabled="busy"
        @click="act({kind:'run',checks:manual.map(c=>c.key),follow:!waiting && !finished})">
        <RefreshCw aria-hidden="true" />{{problems.length ? '重新验证' : finished || waiting ? '复验' : '启动自动验证'}} {{manual.length}} 条
      </Button>
      <Button v-else-if="canConfirm && !preparing && !environment?.updated" type="button" size="sm"
        :variant="!session || session.visited ? 'default' : 'outline'" :disabled="busy || session?.opening || session?.pending" @click="act({kind:'confirm',checks:ready.map(c=>c.key)})">
        <Check aria-hidden="true" />{{ integrated ? (finished ? '确认结果' : '确认并完成任务') : (finished ? '体验符合，确认结果' : '体验符合，确认并完成任务') }}
      </Button>
      <Button v-else-if="canRetry && queueHead && !waiting" type="button" size="sm" variant="outline" :disabled="busy"
        @click="act({kind:'retry',check:queueHead.key})">{{local?.phase==='retry' ? '现在重试' : '继续复验'}}</Button>
      <Button v-else-if="local?.phase==='unavailable'" type="button" size="sm" variant="outline" :disabled="busy" @click="$emit('refresh')">检查新结果</Button>
      <Button v-if="withAssistant && !ready.length && (problems.length || local?.phase==='unavailable')" type="button" size="sm"
        variant="outline" :disabled="busy" @click="$emit('verify')">交给助手复验</Button>
      <Button v-if="ready.length || queued.length" class="report-button" type="button" size="sm" variant="outline" :disabled="busy" @click="feedback(true)">发现问题</Button>
      <small v-if="!integrated && complete && readings.length===1">实测于 {{localTime(readings[0].service.at)}}</small>
    </div>
  </section>
</template>

<style scoped>
.trial-panel {
  --tone:var(--acb-accent);
  display:grid; grid-template-columns:minmax(0,1fr); gap:7px; padding:13px 15px; border-radius:10px;
  background:color-mix(in srgb,var(--tone) 5%,var(--acb-paper));
  border:1px solid color-mix(in srgb,var(--tone) 18%,var(--acb-paper));
  font-size:13px; line-height:1.55; overflow-wrap:anywhere; scroll-margin-block:12px;
}
.trial-panel.unified { padding:12px 17px 16px; gap:10px; }
.task-strip { display:flex; gap:4px 12px; justify-content:space-between; align-items:center; flex-wrap:wrap; }
.task-strip .open-task { color:var(--acb-muted); }
.task-strip .open-task:hover { color:var(--acb-accent); }
.unified .heading { font-size:16px; }
.unified .heading svg { width:18px; height:18px; }
.unified .launch .actions :deep(button[data-slot=button]:first-child) { flex:1 1 130px; min-height:36px; }
.unified .decisions:not(:empty) { border-top:1px solid var(--acb-line); padding-top:12px; margin-top:3px; }
.unified .decisions :deep(button[data-slot=button]) { flex:1 0 auto; }
.unified .decisions :deep(button[data-slot=button].report-button) { flex-grow:0; }
.unified :deep(.execution-link) { font-size:12px; }
@container acceptance-view (510px <= width < 880px) {
  .trial-panel.unified { grid-template-columns:minmax(0,1fr) auto; align-items:center; }
  .unified > * { grid-column:1 / -1; }
  .unified > .launch:has(> .actions:only-child):has(+ .decisions:not(:empty)) { grid-column:1; }
  .unified > .launch:has(> .actions:only-child) + .decisions:not(:empty) { grid-column:2; border-top:0; margin:0; padding-top:0; }
}
.launch { display:grid;gap:6px;min-width:0; }
.launch p { font-size:13px; }
.trial-panel.problem { --tone:var(--workbench-warning); }
.heading, .open-task, .actions, .line { display:flex; align-items:center; flex-wrap:wrap; gap:6px 9px; }
.heading { font-size:14px; color:var(--tone); }
.heading strong, .line strong { margin-inline-end:auto; font-weight:600; }
.heading svg { width:16px; height:16px; }
.open-task { gap:3px; min-height:28px; color:var(--acb-accent); font-size:13px; }
.open-task:hover, summary:hover { text-decoration:underline; }
small, .muted { font-size:12px; color:var(--acb-muted); }
.issue { color:var(--workbench-warning); }
summary { color:var(--acb-accent); font-weight:500; cursor:pointer; line-height:30px; }
li { display:grid; gap:4px; padding-block:9px; border-block-start:1px solid var(--acb-line); }
.actions :deep(button[data-slot=button]) { min-height:34px; height:auto; font-size:13px; white-space:normal; }
form, label { display:grid; gap:6px; min-width:0; }
form { border-block-start:1px solid var(--acb-line); padding-block-start:8px; gap:10px; }
select { width:100%; min-width:0; min-height:34px; background:var(--acb-paper); border:1px solid var(--acb-line); border-radius:6px; padding-inline:8px; }
@media (width < 720px), (pointer:coarse) {
  .actions :deep(button[data-slot=button]), select, .open-task { min-height:44px; }
  summary { line-height:44px; }
}
</style>
