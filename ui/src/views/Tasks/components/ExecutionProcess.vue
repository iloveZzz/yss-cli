<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ArrowUpRight, CircleCheck, CircleDashed, CircleAlert, CircleSmall, LoaderCircle } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { readExecution, type Work } from '@/services/acceptance-board'
import type { ExecutionRun, ExecutionView } from '@yss/protocol/acceptance-execution'
import { elapsed } from '../hooks/taskExecution'

const props=defineProps<{task:Work;identity:string}>()
const emit=defineEmits<{close:[];bot:[job:NonNullable<ExecutionRun['bot']>]}>()
const view=shallowRef<ExecutionView>()
const error=ref('')
const now=ref(Date.now())
const clock=setInterval(()=>{now.value=Date.now()},1000)
const controller=new AbortController()
let timer:ReturnType<typeof setTimeout>|undefined
onScopeDispose(()=>{controller.abort();clearInterval(clock);clearTimeout(timer)})
const {task,identity}=props
const {spec,version}=task.scope!
async function refresh() {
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
const localOnly=computed(()=>view.value?.runs.some(r=>['本机体验','本机验证','服务复验'].includes(r.source)) &&
  !view.value.runs.some(r=>r.bot))
const day=(d:Date)=>d.getFullYear()+'年'+(d.getMonth()+1)+'月'+d.getDate()+'日'
</script>

<template>
  <Dialog :open="true" @update:open="!$event && emit('close')">
    <DialogContent class="process-dialog sm:max-w-[540px] gap-0 overflow-hidden p-0" @escape-key-down.stop>
      <DialogHeader class="process-title">
        <DialogTitle>执行过程 · #{{task.number}}</DialogTitle>
        <DialogDescription>{{localOnly?'由工作台在本机执行，无需派发 Bot。':task.title}}</DialogDescription>
      </DialogHeader>
      <p v-if="error || !view || !events.length" class="empty" role="status">
        {{error || (view?'还没有可查看的执行记录。':'正在读取执行过程…')}}
      </p>
      <ol v-else aria-label="执行时间线" tabindex="0">
        <li v-for="(entry,index) in events" :key="entry.key">
          <div v-if="!index || day(entry.time)!==day(events[index-1].time)" class="day">{{day(entry.time)}}</div>
          <div class="event" :data-state="entry.state">
            <time :datetime="entry.at">{{format.format(entry.time)}}</time>
            <component :is="icons[entry.state]" :class="{spinning:entry.state==='running'}" aria-hidden="true" />
            <div class="description">
              <div class="context">
                <span>{{entry.run.source}}</span>
                <template v-if="entry.state==='running'">进行中 · {{elapsed(entry.at,now)}}</template>
                <template v-else-if="entry.run.bot || entry.state==='stopped' || entry.state==='failed'">{{labels[entry.run.status]}}</template>
                <template v-else-if="entry.until && entry.until-entry.time.getTime()>=1000 && entry.run.source!=='任务'">
                  {{elapsed(entry.at,entry.until)}}
                </template>
              </div>
              <strong>{{entry.label}}</strong>
              <p v-if="entry.note">{{entry.note}}</p>
              <Button v-if="entry.run.bot" variant="link" type="button" size="sm" @click="emit('bot',entry.run.bot)">
                查看 Bot 执行<ArrowUpRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        </li>
        <li v-if="view.limited" class="day">仅保留最近 80 次本机执行。</li>
      </ol>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.process-title { padding:20px 44px 16px 22px; border-bottom:1px solid var(--border); text-align:start; }
.empty, ol { padding:14px 22px 22px; }
ol { max-height:min(62dvh,580px); overflow:auto; overscroll-behavior:contain; }
.day,time,.context,.description p,.empty { color:var(--muted-foreground); font-size:12px; }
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
.description button { padding:0; height:26px; }
@media(prefers-reduced-motion:no-preference) { .spinning { animation:turn 1s linear infinite; } }
@keyframes turn { to { transform:rotate(360deg); } }
</style>
