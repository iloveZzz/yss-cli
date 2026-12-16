<script setup lang="ts">
import {computed, nextTick, onUnmounted, ref, watch} from 'vue'
import {useDocumentVisibility, useElementVisibility, usePreferredReducedMotion} from '@vueuse/core'
import {Check,Clock3,ShieldQuestion,CircleAlert,Play,Square,Network,List,Orbit,Pause} from '@lucide/vue'
import {Button} from './components/ui/button'
import Face from './Face.vue'
import Tool from './Tool.vue'
import {current, phase, modal, sequence, handoff, runningFor, requestFor, focusStep, pendingStep, memberState, users, openStep, still, listView, scene, tab} from './model'

const stage=ref<HTMLElement>()
const visible=useElementVisibility(stage)
const page=useDocumentVisibility()
const reduced=usePreferredReducedMotion()
const playing=ref(false)
const flash=ref('')
const stageNames=['并行','待批','写回','回执','复验']
const depends=['','','需求规格','需求规格','前端和后端']
const revision=ref(0)
const playback=computed(()=>handoff.value && sequence.some(k=>k===phase.value) && !current.value.taken && !current.value.rechecking)
const moving=computed(()=>visible.value && page.value==='visible' && !still.value && reduced.value!=='reduce')
const wires=[
 {kind:'fork', paths:['M150 0V6Q150 15 141 15H81Q72 15 72 24V33','M150 0V6Q150 15 159 15H219Q228 15 228 24V33']},
 {kind:'join', paths:['M72 0V10Q72 21 83 21H150','M228 0V10Q228 21 217 21H150','M150 21V43']}
]
const seats=[[1],[2,3],[4]]
let timer:number|undefined
function stop(){
 clearInterval(timer)
 playing.value=false
}
function jump(i:number){
 const target=sequence[i]
 if(!target || !playback.value || target===phase.value)return
 const item=current.value
 item.denied=false
 focusStep.value=0
 item.mode=target
}
function play(){
 if(playing.value){stop();return}
 jump(0)
 if(moving.value && !listView.value){flash.value='fork';revision.value++}
 playing.value=true
 let n=0
 timer=window.setInterval(()=>{
   jump(++n)
   if(n===sequence.length-1)stop()
 },2700)
}
function manual(i:number){
 stop()
 jump(i)
}
function state(i:number){
 const mode=phase.value
 if(runningFor(mode,i))return 'active'
 if(requestFor(mode,i))return 'ask'
 if(mode==='blocked' && (i===3 || i===4))return 'blocked'
 if(memberState(i)==='已核实'||memberState(i)==='已通过')return 'done'
 return 'idle'
}
function related(level:number,side:number){
 const i=focusStep.value
 return i>0 && (i===(level===0?1:4) || i===side+2)
}
watch([page,visible,modal,tab],()=>{
 // 同一次确认会关窗并发布接手事件。仅在离开可见进度时撤下反馈。
 if(page.value!=='visible'||!visible.value||modal.value||tab.value!=='progress'){
   stop()
   flash.value=''
 }
})
watch([still,listView,scene,current],()=>{flash.value='';stop()})
// 定位是一条用户指令。重开进度、切换页签时只显示选中项，不再次滚动或抢焦点。
watch([stage,pendingStep],async ([graph,i])=>{
 if(!graph || !i || modal.value)return
 stop()
 flash.value=''
 await nextTick()
 if(pendingStep.value!==i || modal.value || !graph.isConnected)return
 const target=graph.querySelector<HTMLElement>('[data-seat="'+i+'"]')
 pendingStep.value=0
 target?.focus({preventScroll:true})
 target?.scrollIntoView({block:'nearest'})
},{flush:'post'})
watch(phase,(mode,previous)=>{
 flash.value=''
 if(!moving.value || listView.value || modal.value)return
 if(mode==='testing' && previous!=='testing')flash.value='join'
 else if(mode==='handoff' && previous!=='stopped')flash.value='fork'
 else if(mode==='askBack' && previous!=='stopped')flash.value='request'
 else if(mode==='running' && (previous==='askBack'||previous==='approval'))flash.value='resume'
 if(flash.value)revision.value++
})
onUnmounted(stop)
</script>
<template>
 <div class="flowBox" :class="{still:!moving}">
  <div class="row subhead">
   分工与依赖
   <small class="push">{{playback?'模拟回放':'规则已确认'}}</small>
   <Tool :label="still?'开启动效':'减少动效'" :aria-pressed="still" @click="still=!still"><Pause v-if="still"/><Orbit v-else/></Tool>
   <Tool :label="listView?'切换为协作图':'切换为分工列表'" @click="listView=!listView"><Network v-if="listView"/><List v-else/></Tool>
  </div>
  <div v-if="playback" class="flowPlayer row" aria-label="模拟协作事件，切换仅改变样例">
   <Button variant="ghost" class="play" :aria-label="playing?'停止回放':'播放模拟接力'" @click="play"><Square v-if="playing"/><Play v-else/>{{playing?'停止':'播放'}}</Button>
   <Button variant="ghost" v-for="(mode,i) in sequence" :key="mode" :aria-pressed="phase===mode" @click="manual(i)">{{stageNames[i]}}</Button>
  </div>
  <div class="routeMap" :class="{asList:listView}" ref="stage" :data-flash="flash" role="group" aria-label="需求规格分别交给前后端，两端结果汇合后由测试独立复验">
   <template v-for="(row,level) in seats" :key="level">
    <div class="seats">
     <Button v-for="i in row" :key="i" variant="outline" class="seat" :class="{located:focusStep===i}" :data-seat="i" :data-state="state(i)"
       :aria-label="users[i].short+' · '+memberState(i)+(listView&&i>1?'，依赖'+depends[i]:'')+(state(i)==='ask'&&phase!=='stopped'?'，核对授权':'，查看分工与回执')" @click="stop();openStep(i)">
      <span class="orbit" :class="{moving:state(i)==='active'}" :style="{'--delay':i===3?'-1.1s':'0s'}"><Face :i="i" :size="26"/></span>
      <span class="seatText">{{users[i].short}}<small>{{memberState(i)}}</small></span>
      <small v-if="listView && i>1">依赖{{depends[i]}}</small>
      <Check v-if="state(i)==='done'"/><ShieldQuestion v-else-if="state(i)==='ask'"/><CircleAlert v-else-if="state(i)==='blocked'"/><Clock3 v-else-if="state(i)==='idle'"/><span v-else class="liveDot"/>
     </Button>
    </div>
    <svg v-if="!listView && level<2" class="cables" :class="wires[level].kind" :viewBox="level?'0 0 300 43':'0 0 300 33'" preserveAspectRatio="none" fill="none" aria-hidden="true">
     <g v-for="(d,j) in wires[level].paths" :key="j">
      <path :d="d" class="line" :class="{waiting:level===1 && !['testing','signoff','done'].includes(phase) && !(phase==='reviewing'&&j===0),related:j===2?focusStep>=2:related(level,j)}"/>
      <g v-if="flash===wires[level].kind" :key="revision" class="comet" :class="{stem:j===2}">
       <path v-for="layer in ['aura','tail','spark']" :key="layer" :class="layer" :d="d" pathLength="100"/>
      </g>
     </g>
     <circle v-if="level===1" class="joint" cx="150" cy="21" r="3"/>
    </svg>
   </template>
  </div>
 </div>
</template>
