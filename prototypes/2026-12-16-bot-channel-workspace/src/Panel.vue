<script setup lang="ts">
import { X, Pencil, ChevronRight, Check, CircleCheck, Files, FileCheck2, ShieldCheck, Gauge, History, Ellipsis, Network, SlidersHorizontal, Pause, Hand, ArrowUpRight, RotateCcw, CircleAlert, Clock3 } from '@lucide/vue'
import {Button} from './components/ui/button'
import {Tabs,TabsList,TabsTrigger,TabsContent} from './components/ui/tabs'
import Face from './Face.vue'
import Tool from './Tool.vue'
import Fold from './Fold.vue'
import Proof from './Proof.vue'
import HandoffGraph from './HandoffGraph.vue'
import {handoff,openStep,sequence,workPhase} from './model'
import {current as c,users,state as s,phase,modal,tab,hidePanel,showPanel,timeline} from './model'
defineProps<{sheet?:boolean}>()
function primary(){
 if(phase.value==='done')showPanel('proof')
 else if(phase.value==='reviewing')openStep(3)
 else if(phase.value==='askBack')openStep(3)
 else if(phase.value==='running'||phase.value==='recheck'||phase.value==='testing'||phase.value==='handoff')modal.value='activity'
 else modal.value=phase.value
}
</script>
<template>
<section class="panel" :class="{demoFlow:handoff}">
 <div class="row heading" tabindex="-1" role="group" :aria-label="'协作进度 · '+c.title">协作进度<small class="push">#{{c.id}}</small><Tool label="事项管理" @click="modal='manage'"><Ellipsis/></Tool><Tool v-if="!sheet" label="收起事项详情" @click="hidePanel"><X/></Tool></div>
 <div class="panelScroll">
 <div class="summary">
  <div class="row"><h2>{{c.title}}</h2><Tool label="编辑显示标题" @click="modal='edit'"><Pencil/></Tool>
  <span class="status push" :class="c.custom?'amber':s.tone"><component :is="c.custom?Clock3:s.icon"/>{{c.custom?'待确认':s.label}}</span></div>
  <div class="row under"><Face :i="c.host" :size="19"/>{{c.taken?'我已接管':users[c.host].name+'主持'}}<Button variant="link" class="push" @click="modal='goal'">需求原文<ArrowUpRight/></Button></div>
  <template v-if="!c.custom">
  <div class="steps">
   <div v-for="(name,i) in ['确认范围','分工协作','复验','报结']" :key="name" :class="{past:i<s.step,now:i===s.step}">
    <span><Check v-if="i<s.step"/><template v-else>{{i+1}}</template></span>{{name}}
   </div>
  </div>
  <div class="stats">
   <Button variant="ghost" @click="showPanel('proof')"><FileCheck2 :class="s.count===3?'green':'muted'"/>检查通过 <b>{{s.count}}/3</b></Button>
   <Button variant="ghost" @click="showPanel('proof')"><Files :class="s.written===2?'green':'muted'"/>已写回 <b>{{s.written}}/2</b></Button>
  </div>
  <p class="hint row" v-if="!['signoff','done'].includes(phase)" :class="s.tone" aria-live="polite"><CircleAlert/>{{c.denied&&phase!=='stopped'?'已暂缓'+(phase==='askBack'?'后端':'前端')+'授权，未执行该项修改':s.info}}</p>
  <div class="actions row">
   <Button class="primary" @click="primary"><ShieldCheck v-if="phase==='signoff'"/>{{s.action}}</Button>
   <Button variant="outline" v-if="phase==='signoff'" @click="modal='return'">退回复验</Button>
   <Button variant="outline" v-if="['running','handoff','askBack'].includes(phase)" class="danger" @click="modal='stop'"><Pause/>停止写入</Button>
   <Button variant="outline" v-if="phase==='blocked'" @click="showPanel('proof')">查看缺口</Button>
  </div>
  <div class="row controls" v-if="phase!=='done'&&(!handoff||!sequence.some(k=>k===phase))">
    <Button variant="ghost" @click="modal='take'"><Hand/>{{c.taken?'交还主持':'接管'}}</Button>
    <Button v-if="phase==='signoff'" variant="ghost" @click="modal='verify'"><RotateCcw/>重新核对来源</Button>
    <Button v-else variant="ghost" @click="modal='manage'">管理事项<ChevronRight/></Button>
  </div>
  </template>
  <p v-else class="hint">独立草稿，尚未确认范围或授权。可继续补充消息。</p>
 </div>
 <Tabs v-if="!c.custom" v-model="tab" class="panelTabs">
  <TabsList><TabsTrigger v-for="(v,k) in {progress:'进度',proof:'证据',log:'记录'}" :value="k" :key="k">{{v}}</TabsTrigger></TabsList>
  <TabsContent value="progress">
   <HandoffGraph/>
   <Fold title="协作范围" value="3 个工程"><template #icon><Network/></template>
    <p>pd-spec · 只读</p>
    <p>pd-frontend · empty.txt · {{phase==='approval'?'未授权':phase==='stopped'&&workPhase!=='running'?'临时停写':'限定修改'}}</p>
    <p>pd-backend · result.txt · {{workPhase==='handoff'||workPhase==='askBack'?'只读':phase==='stopped'?'临时停写':'限定修改'}}</p>
   </Fold>
   <Fold title="执行回执" :value="timeline.length+' 条'"><template #icon><History/></template>
     <p v-for="event in timeline" :key="event">{{event}}</p><Button variant="link" @click="showPanel('log')">查看记录</Button>
   </Fold>
   <Fold title="自动预算" :value="(s.count===3?16:s.step*4+3)+' / 18 轮'"><template #icon><Gauge/></template>
     <progress :value="s.count===3?16:s.step*4+3" max="18" aria-label="自动轮次"/><p>活跃 {{s.count===3?'8.28':'4.12'}} / 30 分钟</p>
   </Fold>
   <Fold title="高级设置" value="人工签收"><template #icon><SlidersHorizontal/></template>签收方式为人工签收。演示中固定使用此方式。</Fold>
  </TabsContent>
  <TabsContent value="proof"><Proof/></TabsContent>
  <TabsContent value="log"><div class="subhead">本事项记录 · 最新在前</div>
   <ol class="history"><li v-for="(event,i) in [...c.notes,...timeline]" :key="i">{{event}}</li></ol>
  </TabsContent>
 </Tabs>
 </div>
</section>
</template>
