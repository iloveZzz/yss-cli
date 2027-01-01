<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ArrowUpRight, CircleCheck, CircleDashed, CircleAlert, CircleSmall, LoaderCircle } from '@lucide/vue'
import TaskProcessDialog from '@/components/workflow/TaskProcessDialog.vue'
import { Button } from '@/components/ui/button'
import { botPermissionLabels, botPermissions } from '@/services/workbench-bots'
import WorkLogEntry from './WorkLogEntry.vue'
import { jobStatusLabels } from '@/services/workbench-platform'
import { workSteps } from '../schemas/replay'
import { isPrivatePlan, readExecution, type Attempt, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { ExecutionRun, ExecutionView } from '@yss/protocol/acceptance-execution'
import type { FlowEvent } from '@/components/workflow/FlowPlayback.vue'
import { localTime } from '@/features/acceptance-board'
import { canTraceCollaboration, elapsed, hasWorkRecords } from '../hooks/taskExecution'

const props = withDefaults(defineProps<{
  task: Work
  board: BoardSnapshot
  timeline?: boolean
  busy?: boolean
}>(), { timeline: true })
const emit = defineEmits<{
  close: []
  bot: [job: NonNullable<ExecutionRun['bot']>]
  attempt: [attempt: Attempt, mode: 'record' | 'collaboration']
}>()
const records = computed(() => hasWorkRecords(props.task) ? workSteps(props.task, props.board) : undefined)
function permissionLabel(permission: string) {
  const key = botPermissions.find(item => item === permission)
  return key === 'readOnly' ? '仅工作区（只读）' : key ? botPermissionLabels[key] : permission
}

const view=shallowRef<ExecutionView>()
const error=ref('')
const now=ref(Date.now())
const clock=props.timeline ? setInterval(()=>{now.value=Date.now()},1000) : undefined
const controller=new AbortController()
let timer:ReturnType<typeof setTimeout>|undefined
onScopeDispose(()=>{controller.abort();clearInterval(clock);clearTimeout(timer)})
async function refresh() {
  const { task, board: { identity } } = props
  if (!props.timeline || !task.scope) return
  const {spec,version}=task.scope
  try {
    const result=await readExecution({identity,spec,version,task:task.id},controller.signal)
    if (controller.signal.aborted) return
    view.value=result
    error.value=''
  } catch {
    if (controller.signal.aborted) return
    view.value=undefined
    error.value='未能读取执行过程，正在重新核对。'
  }
  timer=setTimeout(refresh,view.value?.runs.some(r=>r.status==='running')?1800:4500)
}
void refresh()

const format=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
const labels={running:'进行中',done:'完成',ready:'已就绪',failed:'未完成',stopped:'已停止',retry:'等待重试',waiting:'等待中',updated:'有更新'}
const icons={running:LoaderCircle,done:CircleCheck,ready:CircleCheck,failed:CircleAlert,stopped:CircleDashed,
  retry:CircleAlert,waiting:CircleDashed,updated:CircleAlert,previous:CircleSmall}
const events=computed(()=>{
  const list=(view.value?.runs??[]).flatMap(run=>run.steps.map((step,i)=>{
    const next=run.steps[i+1]
    const state=next?'previous' as const:run.status
    return {...step,run,key:run.id+'-'+i,state,time:new Date(step.at),
      until:next?Date.parse(next.at):undefined}
  }).reverse())
  return list.sort((a,b)=>Number(b.state==='running')-Number(a.state==='running') || b.time.getTime()-a.time.getTime())
})
const replay = computed((): FlowEvent[] => (view.value?.runs ?? []).flatMap(run =>
  run.steps.map((step, i): FlowEvent & { at: number } => ({
    key: run.id + '-' + i, label: step.label, at: Date.parse(step.at), time: localTime(step.at),
    detail: [run.source, step.label, step.note].filter(Boolean).join(' · '),
    state: i < run.steps.length - 1 ? undefined : run.status === 'failed' ? 'failed' :
      run.status === 'waiting' || run.status === 'retry' ? 'waiting' : run.status === 'running' ? 'running' : undefined,
  }))
).sort((a,b) => a.at - b.at))
const localOnly=computed(()=>view.value?.runs.some(r=>['本机体验','本机验证','服务复验'].includes(r.source)) &&
  !view.value.runs.some(r=>r.bot))
const day=(d:Date)=>d.getFullYear()+'年'+(d.getMonth()+1)+'月'+d.getDate()+'日'
</script>

<template>
  <TaskProcessDialog :number="task.number" :description="localOnly && !records ? '由工作台在本机执行，无需派发 Bot。' : task.title"
    :events="timeline ? replay : undefined" :pending="timeline && !error && !view" :error="error"
    :records="records" @close="emit('close')">
    <p v-if="localOnly && records" class="day">由工作台在本机执行，无需派发 Bot。</p>
    <ol aria-label="执行时间线">
      <li v-for="(entry,index) in events" :key="entry.key">
        <div v-if="!index || day(entry.time)!==day(events[index-1].time)" class="day">{{day(entry.time)}}</div>
        <div class="event" :data-state="entry.state">
          <time :datetime="entry.at">{{format.format(entry.time)}}</time>
          <component :is="icons[entry.state]" :class="{spinning:entry.state==='running'}" aria-hidden="true" />
          <div class="description">
            <div class="context">
              <span>{{entry.run.source}}</span>
              <template v-if="entry.state==='running'">进行中 · {{elapsed(entry.at,now)}}</template>
              <template v-else-if="(entry.state!=='previous' && entry.run.bot) || entry.state==='stopped' || entry.state==='failed'">{{labels[entry.run.status]}}</template>
              <template v-else-if="entry.until && entry.until-entry.time.getTime()>=1000 && entry.run.source!=='任务'">
                {{elapsed(entry.at,entry.until)}}
              </template>
            </div>
            <strong>{{entry.label}}</strong>
            <p v-if="entry.note">{{entry.note}}</p>
            <Button v-if="entry.state!=='previous' && entry.run.bot" variant="link" type="button" size="sm" @click="emit('bot',entry.run.bot)">
              {{ entry.run.source === '规则核对' ? '查看作业追踪' : '查看 Bot 执行' }}<ArrowUpRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      </li>
      <li v-if="view?.limited" class="day">仅保留最近 80 次本机执行。</li>
    </ol>
    <template #records>
      <div class="work-log acb-scroll">
        <div v-for="(a, index) in task.attempts" :key="a.job" class="acb-box">
          <b>第 {{ index + 1 }} 次 · {{ a.actor }} · {{ jobStatusLabels[a.status] ?? a.status }}</b>
          <small>{{ localTime(a.at) }} · {{ permissionLabel(a.permission) }}</small>
          <details v-if="a.skills.length">
            <summary>技能信息 · {{ a.skills.length }} 项</summary>
            <small v-for="s in a.skills" :key="s">{{ s }}</small>
            <small>是否执行以原始回执为准</small>
          </details>
          <small v-if="a.candidate">隔离候选 · 返修 {{ a.candidate.rounds }} 轮 · {{ a.candidate.written ? '有写回回执' : a.candidate.passed ? '检查通过，待核对' : '检查待核实' }}</small>
          <button v-if="a.conversation && !a.cleared && !task.hidden && !task.remoteOrigin && !task.originLink && !task.unsynced" type="button" class="accent" :disabled="busy" @click="emit('attempt', a, 'record')">
            定位原轮次 · {{ a.job.slice(0, 10) }}
          </button>
          <span v-else>{{ a.cleared ? '原会话已清空或不可读' : '原件受限' }}</span>
          <button v-if="canTraceCollaboration(task) && a.conversation && !a.cleared && a !== task.attempts.at(-1)" type="button" class="accent"
            :disabled="busy" @click="emit('attempt', a, 'collaboration')">查本轮协作</button>
        </div>
        <p v-if="task.delivered && (task.stage !== '已结束' || task.result !== '成功')">{{ isPrivatePlan(task) ? '上次计划完成' : '上轮工程交付' }} · {{ localTime(task.delivered) }}</p>
        <ol v-if="task.log.length" aria-label="工作记录">
          <WorkLogEntry v-for="(log, i) in task.log" :key="log.at + ':' + i" :entry="log" :task="task" :board="board" />
        </ol>
      </div>
    </template>
  </TaskProcessDialog>
</template>

<style scoped>
.day,time,.context,.description p { color:var(--muted-foreground); font-size:12px; }
.day { font-weight:500; margin:3px 0 10px; }
.event { display:grid; grid-template-columns:62px 16px minmax(0,1fr); gap:10px; line-height:1.5; }
time { font-variant-numeric:tabular-nums; }
.event > svg { margin-top:1px; width:16px; height:16px; color:var(--muted-foreground); }
.event:is([data-state=done],[data-state=ready],[data-state=running]) > svg,
.event[data-state=running] strong { color:var(--primary); }
.event:is([data-state=failed],[data-state=retry],[data-state=updated]) > svg { color:var(--workbench-warning); }
.description { padding-bottom:14px; position:relative; overflow-wrap:anywhere; font-size:14px; }
li:not(:last-child) .description::before { content:''; position:absolute; left:-19px; top:20px; bottom:2px; border-left:1px solid var(--border); }
.description strong { font-weight:500; }
.description p { margin-top:2px; }
.context { display:flex; gap:9px; align-items:baseline; }
.description button { display:flex; margin-top:3px; padding:0; min-height:28px; }
.work-log.acb-scroll { padding:0; overflow:visible; }
.work-log > .acb-box { gap:5px; border-radius:8px; }
.work-log button.accent { min-height:30px; color:var(--acb-accent); align-self:start; }
.work-log ol { padding: 8px 3px 4px; }
@media (width < 720px), (pointer:coarse) { .description button, .work-log button.accent { min-height:44px; } }
@media(prefers-reduced-motion:no-preference) { :root:not([data-reduced]) .spinning { animation:turn 1s linear infinite; } }
@keyframes turn { to { transform:rotate(360deg); } }
</style>
