<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, Bot, ChevronRight, MessagesSquare } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import Choice from '../Choice.vue'
import CollaborationPair from '../../../../ui/src/components/workflow/CollaborationPair.vue'
import { actors, runs } from './sample'
import type { Linked } from './useLinked'

const {app}=defineProps<{app:Linked}>()
const {v,visible,records,role,todo,allBot,action,detail,tasks,column,count,pending,received}=app
const groups=['待你处理','进行中','近期结果']
const agents=computed(()=>actors.slice(0,3).map((name,id)=>{
  const rows=visible.value.filter(t=>t.actor===id||(t.id===42&&id===0))
  return {name,id,waiting:count(rows.filter(t=>column(t)===0)),working:rows.filter(t=>column(t)===1).length,
    finished:rows.filter(t=>column(t)===2).length,visible:rows.length}
}).filter(a=>a.visible||a.id===v.bot).sort((a,b)=>b.waiting-a.waiting))
const buckets=computed(()=>groups.map((name,id)=>({name,id,rows:records.value.filter(t=>column(t)===id)})))
const sources=Object.fromEntries(['all',...new Set(runs.map(r=>r.source))].map(s=>[s,s==='all'?'全部来源':s]))
function clear(){Object.assign(v,{project:'all',source:'all',bot:-1})}
</script>
<template>
    <div class="tools flexline">
      <Choice v-model="v.project" label="工程范围" :options="{all:'全部工程',crm:'SCRM',none:'未关联工程'}"/>
      <Choice v-model="v.source" label="记录来源" :options="sources"/>
      <Button v-if="v.bot>=0 || v.source!=='all' || v.project!=='all'" variant="ghost" @click="clear">清除筛选</Button>
      <small role="status">{{role==='reader'?'只读查阅':(role==='cached'?'上次待办 ':'匹配待办 ')+count(records.filter(t=>column(t)===0))+' / 全部 '+allBot}}</small>
      <i class="grow"/>
      <Button variant="outline" data-return="actor-tasks" @click="tasks(v.bot)">{{v.bot<0?'查看任务看板':'看此助手的任务'}}<ArrowUpRight/></Button>
    </div>
    <div class="people" aria-label="按助手筛选">
      <Button variant="ghost" class="person" :aria-pressed="v.bot===-1" @click="v.bot=-1">
        <span class="face"><MessagesSquare/></span><span>全部 Bot<small>当前可见 {{visible.length}} 组</small></span>
      </Button>
      <Button v-for="a in agents" :key="a.id" variant="ghost" class="person" :data-return="'bot'+a.id" :aria-pressed="v.bot===a.id" @click="v.bot=v.bot===a.id?-1:a.id">
        <span :class="['face','a'+a.id]"><Bot/></span>
        <span>{{a.name}}<small><b :class="{purple:a.waiting}">待办 {{a.waiting}}</b>　进行中 {{a.working}}　结果 {{a.finished}}</small></span>
      </Button>
    </div>
    <div v-if="!records.length" class="empty">没有匹配的记录。<Button variant="outline" @click="clear">清除筛选</Button></div>
    <div v-else class="buckets">
      <section v-for="g in buckets" :key="g.id" class="lane">
        <h2><span :class="['dot','tone'+[3,1,4][g.id]]"/>{{g.id===0&&role==='reader'?'等待他人':g.name}}
          <small>{{!g.id&&role!=='reader'?count(g.rows)+' 项 · ':''}}{{g.rows.length}} 组</small>
        </h2>
        <article v-for="t in g.rows" :key="t.id" class="ticket">
          <div class="flexline">
            <CollaborationPair v-if="t.id===42" caller="验收助手" callee="后端助手" :moving="role!=='cached'"/>
            <template v-else><span :class="['face','a'+t.actor]"><Bot/></span><small>{{actors[t.actor]}}</small></template><i class="grow"/><small>{{t.at}}</small></div>
          <Button variant="ghost" class="title-btn" :data-return="'runtime'+t.id" @click="detail(t,true)">{{t.title}}</Button>
          <div :class="['next',{purple:!g.id&&role!=='reader'}]">{{action(t)}}</div>
          <div v-if="t.total" class="meter"><progress :value="t.done" :max="t.total"/>{{t.done}} / {{t.total}}</div>
          <div class="flexline meta"><small>{{t.source}} {{t.id!==90?'· #'+t.id:''}}</small><i class="grow"/>
            <Button v-if="t.id===43&&todo" :data-return="'reply'+t.id" @click="detail(t)">答复问题</Button>
            <Button v-else variant="ghost" :data-return="'open'+t.id" @click="detail(t,true)">{{t.id===42?'协作详情':t.id===43&&!pending&&!received?'核对接收':'本轮详情'}}<ChevronRight/></Button>
          </div>
        </article>
        <div v-if="!g.rows.length" class="empty">暂无匹配记录</div>
      </section>
    </div>
</template>
