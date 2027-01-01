<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, ArrowUpRight, Bot, ChevronRight, Maximize2, Minimize2, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { actors, clauses, code, edition, otherEdition, runs, stages } from './sample'
import type { Linked } from './useLinked'
import Replies from './Replies.vue'
import FlowPlayback from '../../../../ui/src/components/workflow/FlowPlayback.vue'
const handoff = [
  { key:'assign', time:'14:03', label:'发起协作', detail:'验收助手从 #42 发起核对' },
  { key:'take', time:'14:06', label:'后端助手接手', detail:'只读核对联系人与跟进 v1.8 的跨组访问' },
  { key:'check', time:'14:33', label:'已核对 3 / 4', detail:'跨组编辑仍待验证，由验收助手汇总' },
]

const {app}=defineProps<{app:Linked}>()
const {v,detail,go,back,current:t,stage,action,received,answers,role}=app
const peers=computed(()=>runs.filter(x=>x.actor===t.value?.actor&&x.id!==t.value?.id&&(role.value!=='reader'||x.id!==90)))
</script>
<template>
  <Sheet :open="!!t" @update:open="opened=>{if(!opened&&v.id)back()}">
    <SheetContent v-if="t" :class="['ld-panel',{wide:v.expanded}]" @close-auto-focus.prevent>
      <header class="flexline">
        <Button variant="ghost" aria-label="返回上一级" @click="back"><ArrowLeft/></Button>
        <SheetTitle tabindex="-1" data-panel-head>{{v.run?(t.id===42?'协作详情':'本轮详情'):'任务 #'+t.id}}</SheetTitle>
        <i class="grow"/>
        <Button variant="ghost" class="extra" @click="v.expanded=!v.expanded"><Minimize2 v-if="v.expanded"/><Maximize2 v-else/>{{v.expanded?'收起':'展开详情'}}</Button>
      </header>
      <SheetDescription class="sr-only">{{t.title}} · {{action(t)}}</SheetDescription>
      <div class="detail-grid" data-detail>
        <aside>
          <div class="flexline"><span :class="['face','a'+t.actor]"><Bot/></span><b>{{t.stage===0?'拟交给':''}}{{t.actor===3?t.owner:actors[t.actor]}}</b></div>
          <dl class="kv">
            <dt>来源</dt><dd>{{t.source}}</dd>
            <dt>负责人</dt><dd>{{t.owner}}</dd>
            <template v-if="t.id!==90"><dt>范围</dt><dd>{{t.clause?edition:otherEdition}}</dd></template>
            <template v-if="t.id===42"><dt>发起方</dt><dd>验收助手</dd></template>
          </dl>
          <div v-if="v.run" class="note"><div class="flexline"><ShieldCheck/>本轮授权</div>{{t.id===42?'只读核对跨组权限，由验收助手汇总。':t.id===43?'只读核对状态选项，不修改历史数据。':'未附可查的授权明细。'}}</div>
          <template v-if="v.run&&peers.length">
            <h3>同助手其他记录</h3>
            <Button v-for="p in peers" :key="p.id" class="linework" variant="ghost" :data-return="'peer'+p.id" @click="detail(p,true)">{{p.title}}<ChevronRight/></Button>
          </template>
        </aside>
        <section class="middle">
          <span :class="['tag','tone'+stage(t)]">{{t.id===90?'中断':stages[stage(t)]}}{{t.result?' · '+t.result:''}}</span>
          <h2>{{t.title}}</h2>
          <p class="next">{{action(t)}}</p>
          <div v-if="t.total" class="meter"><progress :value="t.done" :max="t.total"/>{{t.done}} / {{t.total}} 场景</div>
          <FlowPlayback v-if="v.run && t.id===42" :events="handoff" title="协作过程" />
          <div class="flexline">
            <Button v-if="v.run&&t.id!==90" variant="outline" :data-return="'from-run'+t.id" @click="detail(t)">原任务 #{{t.id}}<ArrowUpRight/></Button>
            <Button v-if="!v.run&&t.stage!==0&&t.actor<3" variant="outline" :data-return="'from-task'+t.id" @click="detail(t,true)">{{t.id===42?'协作详情':'本轮详情'}}<ArrowUpRight/></Button>
            <Button v-if="t.clause" variant="outline" data-return="detail-spec" @click="go('spec',{clause:t.clause,fr:0})">{{code(t.clause)}} 依据<ArrowUpRight/></Button>
            <Button v-if="t.id===42 && v.page!=='bots'" variant="outline" data-return="detail-delegation" @click="go('bots',{bot:-1,project:'all',source:'多 Bot 协作'})">在运行看板查看</Button>
          </div>
          <Replies v-if="t.id===43" :app="app"/>
          <div v-else-if="t.id===90" class="note">原话题的最后回报为「已汇总 3 条失败样例」。未关联正式任务。请在原话题确认是否续办。</div>
          <div v-else-if="t.clause" class="fact">
            <h3>约定与观察</h3><p>{{clauses[t.clause-1]?.text}}</p>
            <p class="quiet">{{clauses[t.clause-1]?.fact}}</p>
          </div>
          <div v-else class="fact">取消于 13:32，保留原交办记录。</div>
        </section>
        <aside>
          <h3>最近活动</h3>
          <ol class="trail">
            <li v-if="t.id===43&&received">14:47　原端接收，继续核对</li>
            <template v-if="t.id===43"><li v-for="i in [1,0].filter(n=>answers[n])" :key="i">已保存第 {{i+1}} 题答复 · {{answers[i]}}</li></template>
            <li>{{t.at}}　{{t.id===43?'提出两个范围问题':t.next}}</li>
            <template v-if="t.id===42"><li>14:06　后端助手接手</li><li>14:03　验收助手发起委派</li></template>
            <li v-if="t.id===43">14:32　已核对新建候选项</li>
            <li v-if="t.id!==90">13:12　登记任务 #{{t.id}}</li>
          </ol>
        </aside>
      </div>
    </SheetContent>
  </Sheet>
</template>
