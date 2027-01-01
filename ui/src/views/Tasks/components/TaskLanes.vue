<script setup lang="ts">
import { computed, watch } from 'vue'
import TaskColumns from '@/components/workflow/TaskColumns.vue'
import { Bot, ChevronRight, FileCheck2, LockKeyhole, MessagesSquare, UserRound } from '@lucide/vue'
import BotPortrait from '@/components/bot-portrait/BotPortrait.vue'
import { botAvatarStyle } from '@/features/appearance'
import { decisionKey, localTime, workNext } from '@/features/acceptance-board'
import { workStatus, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import { executor, hierarchy, person, stages } from '../schemas/board'
import ExecutionLink from './ExecutionLink.vue'

const props = defineProps<{
  board: BoardSnapshot
  tasks: Work[]
  visible: Work[]
  status: string
  cross: boolean
  focus?: string
  now: number
  actor: string
}>()
const emit = defineEmits<{
  open: [id: string, target?: string]
  status: [value: string]
  record: [task: Work, job: string]
}>()
const folded=defineModel<string[]>('folded',{required:true})
const reveal=defineModel<boolean>('reveal',{required:true})
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
function stamp(at: string) {
  const value = new Date(at)
  if (!Number.isFinite(value.getTime())) return ''
  return value.toDateString() === new Date().toDateString() ? clock.format(value) : date.format(value)
}
const lanes=computed(()=>{
  const tree=hierarchy(props.tasks,props.visible,new Set(),false)
  const names=new Map(props.board.specs.map(spec=>[spec.id,spec.title]))
  const numbers=new Map(props.tasks.map(t=>[t.id,t.number]))
  const team = new Map(props.board.channels.map(c => [c.id, new Map(c.members.map(m => [m.id, m]))]))
  return stages.filter(s=>!props.status || s===props.status).map(stage=>{
    const items=tree.filter(({t})=>t.stage===stage).map(row=>{
      const t=row.t
      const human = props.actor === 'human'
      const attempt = human ? undefined : props.actor
        ? t.attempts.findLast(a=>a.bot===props.actor) : t.attempts.at(-1)
      const linked=attempt?.job && attempt.conversation && !attempt.cleared && !t.remoteOrigin && !t.unsynced && !t.originLink
      const member = team.get(t.channel)?.get(attempt?.bot || props.actor || t.executor)
      const name = human ? '人工' : props.actor && member ? member.name : executor(t, props.board)
      const source=t.scope ? (names.get(t.scope.spec)??'原规格')+' · '+t.scope.version.slice(0,8) : '无规格'
      return {...row,id:t.id,source, at:t.log.at(-1)?.at || t.created, parent:numbers.get(t.parent), next:workNext(t,props.board,props.now),
        avatar: member?.avatar, bot: linked ? attempt : undefined,
        actor: attempt?.actor || (!human && !attempt && t.stage==='待开始' && t.executor && t.executor!=='human' ? '拟交给 '+name : name) }
    })
    return {stage,items}
  })
})
watch([()=>props.focus,()=>props.visible.find(t=>t.id===props.focus)?.stage],([id,stage])=>{
  if (!id || !stage) return
  if (stage==='已结束') reveal.value=true
  folded.value=folded.value.filter(s=>s!==stage)
},{ immediate:true })
</script>

<template>
  <TaskColumns v-model:folded="folded" v-model:reveal="reveal" :lanes="lanes" :status="status"
    @status="emit('status',$event)"
    v-slot="{ item: { t,direct,success,next,source,at,parent,actor:label,bot,avatar }, stage }">
    <article class="work-card"
      :data-flow-id="t.id" :data-flow-stage="stage">
      <div class="card-line">
        <small>#{{t.number}}</small>
        <time v-if="at" :datetime="at" :title="localTime(at)">{{stamp(at)}}</time>
        <small v-if="t.personal" title="仅自己可见"><LockKeyhole/>个人</small>
        <small v-if="parent">上级 #{{parent}}</small>
        <small v-if="t.unsynced">未同步</small>
        <b v-if="t.stage==='已结束'" class="outcome" :data-stage="workStatus(t)">{{workStatus(t)}}</b>
      </div>
      <button class="work-name" data-flow-action="open" :data-work="t.id" :title="t.title" @click="emit('open',t.id)"><span>{{t.title}}</span></button>
      <small v-if="cross" class="card-source" :title="source">{{source}}</small>
      <button v-if="next.request" class="next-request" data-flow-action="request" :title="next.request.question"
        @click="emit('open',t.id,decisionKey(next.request))"><MessagesSquare/>{{next.text}}<ChevronRight/></button>
      <p v-else-if="next.text" :class="{ blocked:t.blocked }" :title="next.text">{{next.text}}</p>
      <div v-if="direct.length" class="card-line">
        <progress :value="success" :max="direct.length" aria-label="成功的直接子任务"/><small>{{success}}/{{direct.length}} 子任务</small>
      </div>
      <div class="card-line relationships">
        <button v-if="t.scope" class="scope-link" data-flow-action="scope" :title="t.scope.clauses.join('、')" @click="emit('open',t.id,'clauses')">
          <FileCheck2/>{{t.scope.clauses.length>1?t.scope.clauses.length+' 条验收':t.scope.clauses[0] || t.scope.primary || '规格依据'}}
        </button>
        <ExecutionLink :task="t" compact data-flow-action="process" />
      </div>
      <footer class="card-line">
        <small><UserRound/>{{person(t.owner)}}负责</small>
        <button v-if="bot" class="actor-link" data-flow-action="record" :aria-label="label+' · 查看任务 #'+t.number+' 的工作记录'"
          @click="emit('record',t,bot.job)">
          <BotPortrait v-if="avatar" :avatar="avatar" :variant="botAvatarStyle" /><Bot v-else/>
          {{label}}<ChevronRight/>
        </button>
        <small v-else><BotPortrait v-if="avatar" :avatar="avatar" :variant="botAvatarStyle" />{{label}}</small>
      </footer>
    </article>
  </TaskColumns>
</template>

<style scoped src="../../../components/workflow/task-card.css"></style>
