<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { Pause, Play } from '@lucide/vue'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { readBoard, readProgress, submitProgress, type BoardSnapshot } from '@/services/acceptance-board'
import { dshReadOnlyView, dshWorkbenchView, expired, errorMessage } from '@/services/workbench'
import type { ProgressView } from '@yss/protocol/board-progress'
import { controlLabel, controlRequest, currentRuns, editionControl, exitingRun, linkedTasks, verificationCandidates } from './progress-control'

const props = defineProps<{project?:string; channel?:string; conversation?:string; spec?:string; version?:string}>()
const key = computed(()=>expired.value || dshReadOnlyView.value || dshWorkbenchView.value ? '' :
  JSON.stringify([props.project,props.channel,props.conversation,props.spec,props.version]))
type Source = {spec:string; version:string; title:string; project:string}
const snapshot=shallowRef<(Source & {identity:string; view:ProgressView; work:ReturnType<typeof linkedTasks>})>()
const busy=shallowRef(false)
const note=shallowRef('')
let request:AbortController|undefined
const data = computed(()=>{
  const item=snapshot.value
  if (!item) return
  const rows=[...currentRuns(item.view.runs).values()]
  if (props.channel && !rows.some(r=>r.config?.reviewChannel===props.channel)) return
  const control=editionControl(rows)
  const draining=rows.filter(exitingRun)
  if (!control && !draining.length) {
    if (!props.spec) return
    const held = item.view.preparation?.awaitingReceiver?.length
    const {ids:candidates,continuing}=verificationCandidates(item.view,item.work)
    const start=item.view.receiver && candidates.length && (continuing || (!rows.length && !item.view.preparation))
      ? candidates : undefined
    return {item,control,start,label:(continuing?'继续验收 ':'验收 ')+candidates.length+' 条',
      status:held?'已保留 '+held+' 条 · 未派发':'查看验收进度'}
  }
  const relevant=control?.runs ?? draining
  if (props.channel && relevant.some(r=>r.config?.reviewChannel!==props.channel)) return
  const pause=control?.action==='pause'
  const status = draining.length ? (draining.some(r=>r.exitUnknown) ? '退出待核实' : '正在等待作业退出') :
    pause && relevant.every(r=>r.phase==='waiting' && r.config?.automatic) ? '等待频道空闲' :
    pause ? '正在推进' : rows.some(r=>r.phase==='paused') ? '已暂停' : '待核对变更'
  return {item,status,control,start:undefined,label:control ? controlLabel(control) : ''}
})
function source(board:BoardSnapshot) {
  if (board.actor!=='local' || !board.members.some(m=>m.id===board.actor && m.roles.includes('manage'))) return
  if (props.channel && !board.channels.some(c=>c.id===props.channel && !c.sync && c.conversation===props.conversation)) return
  if (props.spec) {
    const doc=board.specs.find(s=>s.id===props.spec && s.project===props.project)
    if (doc && props.version && !props.channel)
      return {spec:doc.id,version:props.version,project:doc.project,title:doc.title}
    return
  }
  const active = new Map<string,Source>()
  for (const task of board.tasks) {
    if (task.hidden || task.unsynced || task.deliveryHistory || !task.scope) continue
    const {spec,version}=task.scope
    const doc=board.specs.find(s=>s.id===spec)
    // A partial delivery keeps the original assignee. Its accessible ACs
    // still belong to this edition, including a three-clause personal task.
    if (!doc || !task.delivery?.some(d=>d.version===version && task.scope!.clauses.includes(d.clause) &&
      ['paused','running','blocked'].includes(d.status) &&
      (!props.channel || d.channel===props.channel) &&
      (!props.project || doc.project===props.project || d.projects?.includes(props.project)))) continue
    active.set(JSON.stringify([spec,version]),{spec,version,project:doc.project,title:doc.title})
  }
  // Never pick a target by recency or send anything when rendering the shortcut.
  if (active.size===1) return [...active.values()][0]
}
const poll=useTimeoutFn(()=>void load(),30000,{immediate:false})
const update=useTimeoutFn(()=>void load(),800,{immediate:false})
async function load() {
  if (!key.value || busy.value || request || document.hidden) return
  const ctrl=request=new AbortController()
  try {
    const board=await readBoard('',ctrl.signal)
    if (ctrl.signal.aborted) return
    const entry=source(board)
    if (!entry) {snapshot.value=undefined; return}
    const view=await readProgress(entry.spec,entry.version,ctrl.signal)
    const work=linkedTasks(board.tasks,entry.spec,entry.version)
    if (!ctrl.signal.aborted) snapshot.value={...entry,identity:board.identity,view,work}
  } catch {
    if (!ctrl.signal.aborted) snapshot.value=undefined
  } finally {
    if (request===ctrl) {request=undefined; poll.start()}
  }
}
async function change() {
  const current=data.value
  if (!key.value || !current || busy.value) return
  const {item:{identity,spec,version},control}=current
  const command=control ? controlRequest(control.action,control.runs) : current.start && spec===props.spec && version===props.version
    ? {action:'auto' as const,scope:{kind:'selected' as const,clauses:current.start},
      revision:current.item.view.preparation?.revision,verificationOnly:true} : undefined
  if (!command) return
  request?.abort()
  const ctrl=request=new AbortController()
  busy.value=true
  note.value=''
  try {
    const view=await submitProgress({identity,spec,version,...command})
    if (!ctrl.signal.aborted) {
      snapshot.value={...current.item,view}
      note.value=view.skipped?.[0] ?? view.notice ?? (current.start ? (view.retained?.length ? '已保留 '+view.retained.length+' 条 · 未派发' :
        view.accepted?.length ? '已登记 '+view.accepted.length+' 条' : '已核对本版进度') :
        control?.action==='pause' ? '已停止新派发' : '已核对原委托')
    }
  } catch (error) {
    if (!ctrl.signal.aborted) { note.value=errorMessage(error); snapshot.value=undefined }
  } finally {
    if (request===ctrl) { request=undefined; busy.value=false; void load() }
  }
}
function reset() {
  request?.abort()
  request=undefined
  note.value=''
  busy.value=false
  snapshot.value=undefined
  poll.stop()
  update.stop()
}
useRealtimeTopic(()=>key.value ? ['bots:overview','queue'] : undefined,()=>{
  if (!update.isPending.value) update.start()
},{includeResync:true})
useEventListener(document,'visibilitychange',()=>void load())
watch(key,()=>{reset();void load()},{immediate:true,flush:'sync'})
onScopeDispose(reset)
</script>
<template>
  <div v-if="data || note" class="flex flex-wrap items-center gap-2 px-2 py-1 text-xs" role="status">
    <template v-if="data">
      <RouterLink class="min-w-0 truncate hover:underline" :to="{path:'/tasks',query:{view:'scope',project:data.item.project},state:{progressSpec:data.item.spec}}">
        {{spec ? data.status : data.item.title+' · '+data.status}}
      </RouterLink>
      <Button v-if="data.control || data.start" type="button" variant="outline" size="sm" :disabled="busy" @click="change">
        <Pause v-if="data.control?.action==='pause'" /><Play v-else />{{data.label}}
      </Button>
    </template>
    <span v-if="note">{{note}}</span>
    <Button v-if="note" variant="ghost" size="xs" type="button" @click="note=''">关闭</Button>
  </div>
</template>
