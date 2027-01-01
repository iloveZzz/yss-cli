<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { actors, code, edition, items, otherEdition, stages } from './sample'
import type { Linked } from './useLinked'
import Replies from './Replies.vue'

const {app}=defineProps<{app:Linked}>()
const {v,action,todo,detail,go,work,clear,stage,role}=app
const t43=items.find(t=>t.id===43)!
const lanes=computed(()=>stages.map((name,id)=>({name,id,rows:work.value.filter(t=>stage(t)===id)}))
  .filter(g=>v.stage<0||v.stage===g.id))
function showStage(i:number){v.stage=v.stage===i?-1:i}
</script>
<template>
  <section v-if="v.page==='inbox'" class="panel inbox">
    <div class="flexline"><h2>我的事项</h2><small>{{todo}} 个问题 · {{todo?1:0}} 项工作</small></div>
    <template v-if="role!=='reader'">
      <Button variant="ghost" class="title-btn" data-return="inbox43" @click="detail(t43)">#43　{{t43.title}}<ChevronRight/></Button>
      <p class="quiet">{{action(t43)}} · {{edition}} · AC-03</p>
      <Replies :app="app"/>
    </template>
    <p v-else>当前身份没有需要答复的问题。</p>
  </section>
  <template v-else>
    <div class="tools flexline">
      <Button variant="ghost" :aria-pressed="!v.all" @click="v.all=false">{{edition}}</Button>
      <Button variant="ghost" :aria-pressed="v.all" @click="v.all=true;v.scope=''">全部工作</Button>
      <Button v-if="v.scope" variant="outline" @click="v.scope=''">{{v.scope}}<X/></Button>
      <i class="grow"/>
      <label class="searchbox"><Search/><Input v-model="v.query" type="search" aria-label="搜索任务" placeholder="搜索标题、编号或负责人"/></label>
      <Button variant="outline" data-return="go-scope" @click="go('scope')">本版验收<ArrowUpRight/></Button>
    </div>
    <div class="flexline choices">
      <Button variant="ghost" :aria-pressed="v.actor<0" @click="v.actor=-1">全部执行者</Button>
      <Button v-for="(a,i) in actors" :key="a" variant="ghost" :aria-pressed="v.actor===i" @click="v.actor=v.actor===i?-1:i">
        <span :class="['dot','a'+i]"/>{{a}}
      </Button>
      <span class="split"/>
      <Button variant="ghost" :aria-pressed="v.mine" @click="v.mine=!v.mine">我负责的</Button>
      <Button variant="ghost" :aria-pressed="v.onlyMine" @click="v.onlyMine=!v.onlyMine">等我答复 {{todo}}</Button>
      <Button v-if="v.stage>=0" variant="outline" @click="v.stage=-1">{{stages[v.stage]}}<X/></Button>
      <i class="grow"/><small role="status">{{work.length}} 项工作</small>
    </div>
    <div v-if="!work.length" class="empty">此范围没有匹配的工作。<Button variant="outline" @click="clear">清除筛选</Button></div>
    <div v-else :class="['taskgrid',{recordlist:v.page==='list',one:v.stage>=0}]">
      <section v-for="g in lanes" :key="g.id" :class="['lane',{done:g.id===4,opened:v.ended}]">
        <div class="flexline lane-head">
          <Button variant="ghost" :aria-pressed="v.stage===g.id" @click="showStage(g.id)">
            <span :class="['dot','tone'+g.id]"/>{{g.name}}<small>{{g.rows.length}}</small>
          </Button>
          <Button v-if="g.id===4" class="fold" variant="ghost" :aria-expanded="v.ended" @click="v.ended=!v.ended">
            {{v.ended?'收起结果':'展开结果'}}<ChevronUp v-if="v.ended"/><ChevronDown v-else/>
          </Button>
        </div>
        <div class="cards">
          <article v-for="t of g.rows" :key="t.id" class="ticket">
            <div class="flexline"><small>#{{t.id}}</small><small v-if="t.clause">{{code(t.clause)}}</small><i class="grow"/>
              <span v-if="t.result" :class="['tag',t.result==='成功'?'tone4':'tone0']">{{t.result}}</span>
              <Button v-if="t.clause" variant="ghost" class="smalllink" :aria-label="'查看 #'+t.id+' 对应条款'" :data-return="'spec'+t.id" @click="go('spec',{clause:t.clause,fr:0})"><ArrowUpRight/></Button>
            </div>
            <small v-if="v.all">{{t.clause?edition:otherEdition}}</small>
            <Button class="title-btn" variant="ghost" :data-return="'task'+t.id" @click="detail(t)">{{t.title}}</Button>
            <div :class="['next',{purple:t.id===43&&todo}]">{{action(t)}}</div>
            <div v-if="t.total" class="meter"><progress :value="t.done" :max="t.total"/>{{t.done}} / {{t.total}}</div>
            <div class="flexline meta">
              <Button v-if="t.actor!==3&&t.stage!==0" variant="ghost" :data-return="'to-run'+t.id" @click="detail(t,true)"><span :class="['dot','a'+t.actor]"/>{{actors[t.actor]}}<ChevronRight/></Button>
              <small v-else>{{t.stage===0?'拟交'+actors[t.actor]:'本人处理'}}</small><i class="grow"/><small>{{t.owner}}负责</small>
            </div>
          </article>
          <small v-if="!g.rows.length" class="empty">暂无任务</small>
        </div>
      </section>
    </div>
  </template>
</template>
