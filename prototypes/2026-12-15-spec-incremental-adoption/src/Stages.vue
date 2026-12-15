<script setup lang="ts">
import {computed, nextTick, watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import { Button } from '@/components/ui/button'
import { Collapsible,CollapsibleTrigger,CollapsibleContent } from '@/components/ui/collapsible'
import { ChevronDown,Layers } from '@lucide/vue'
import type {Model,Area} from './useScenario'
const {model}=defineProps<{model:Model}>()
const {s,navigate,total,count}=model
const route=useRoute(),router=useRouter()
watch(()=>route.query.stage,async(stage)=>{
  if(!stage) return
  await nextTick()
  requestAnimationFrame(()=>document.getElementById('stage-detail')?.scrollIntoView({block:'nearest'}))
},{immediate:true})
const set=(stage?:string)=>router.replace({query:{...route.query,stage,focus:undefined,item:undefined}})
const rows=computed<[string,string,string,Area][]>(()=>[
 ['调研','已查事实','示例现场记录显示，用户从患者详情返回列表时需要保留原筛选和页码。','scope'],
 ['分析','已划分范围','列表与编辑可独立推进。导出需另行核对角色、对象与允许字段。','resources'],
 ['规格',s.value.version?'已采用':'拟采用',s.value.version?'采用版 V'+s.value.version+'，共 '+total.value+' 项验收。':'列表、编辑和对应体验已对齐，等待有权人采用。','scope'],
 ['原型','已核对','示例假定本轮适用的列表、编辑原型已由负责人核对。交互依据见关联资源。','resources'],
 ['交接',s.value.started?'已交接':'未启动',s.value.started?'第 1 轮已取得执行授权，任务按采用范围分配。':'采用范围和执行授权分别核对。','development'],
 ['实施',s.value.closed?'已完成':s.value.started?s.value.unknown?'部分暂停':'进行中':'未启动',s.value.started?s.value.unknown?'标签共用依赖不明，暂停相关写入。':'按任务核对原材料、依赖和授权。':'尚未派发 Bot 任务。','delivery'],
 ['验证',s.value.lost?'待复核':s.value.closed?'已通过':s.value.started?'核对中':'未开轮',s.value.started?'当前有效通过 '+count.value+'/'+total.value+'，原证据与退回记录按验收项核对。':'可以预览，不可签收。','clauses'],
 ['交付',s.value.closed?'已结案':s.value.started?'未结案':'未启动',s.value.target?'本轮候选的指定测试环境验证结果已收到。':'未取得当前候选的测试环境结果，不能推定已交付。','history']
])
const selected=computed(()=>rows.value.find(r=>r[0]===route.query.stage)??rows.value[2])
</script>
<template>
  <Collapsible class="panel" :open="!!route.query.stage" @update:open="set($event?'规格':undefined)">
    <CollapsibleTrigger as-child><Button variant="ghost" id="stage-title" class="stage-trigger"><Layers/>全流程 8 阶段 · 查看依据<span class="push"/><ChevronDown/></Button></CollapsibleTrigger>
    <CollapsibleContent class="task">
      <div class="stage-list"><Button variant="outline" v-for="[label,state] in rows" :key="label" :aria-pressed="label===selected[0]" @click="set(label)">{{label}}<small>{{state}}</small></Button></div>
      <div class="entry soft" id="stage-detail"><div class="fill"><h3>{{selected[0]}} · {{selected[1]}}</h3><p>{{selected[2]}}</p></div><Button variant="link" @click="navigate(selected[3])">查看关联内容</Button></div>
    </CollapsibleContent>
  </Collapsible>
</template>
