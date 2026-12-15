<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Copy, FilePenLine, ArrowRight, ShieldCheck, ChevronRight, Bot, BookOpen } from '@lucide/vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { Tabs,TabsList,TabsTrigger,TabsContent } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { panels, type Model, type Panel } from './useScenario'
import ScopePanel from './ScopePanel.vue'
import ReviewPanel from './ReviewPanel.vue'
import NotesPanel from './NotesPanel.vue'
import Clauses from './Clauses.vue'
import Stages from './Stages.vue'
const {model}=defineProps<{model:Model}>()
const { s,area,hasDraft,readonly,notice,count,total,status,pending,returned,navigate,locate }=model
const route=useRoute(),router=useRouter()
const team=computed(()=>route.path.startsWith('/specs/team/'))
const tabs=computed(()=>team.value?{checks:'团队生命周期',clauses:'规则与验收',analysis:'下一步与依据'}:panels)
const draft=computed(()=>route.query.draft==='1'&&!readonly.value)
const next=computed<{label:string;to:'content'|'checks'|'delivery'|'scope';id?:string}>(()=>{
  const v=s.value
  if(!v.started) return {label:v.version?'等待研发授权':'核对首次采用范围',to:'scope'}
  if(v.lost) return {label:'AC-01 证据待复核',to:'checks',id:'objective-title'}
  if(v.closed) return {label:'查看本轮结案依据',to:'checks',id:'goal-title'}
  if(v.risk) return {label:'核对主管导出范围',to:'content',id:'export-choice'}
  if(v.unknown) return {label:'核对标签依赖',to:'delivery',id:'tag-dependencies'}
  if(v.missing.length) return {label:'补齐 '+v.missing.length+' 项实测',to:'checks',id:'objective-title'}
  if(returned.value) return {label:'按原步骤复验',to:'checks',id:'review-'+v.reviews.indexOf('已退回')}
  if(pending.value) return {label:pending.value+' 项体验待签收',to:'checks',id:'review-'+model.effectiveReviews.value.findIndex(r=>['待签收','待复签'].includes(r))}
  return {label:'核对指定测试环境',to:'checks',id:'goal-title'}
})
const select=(key:Panel)=>{
  if(team.value) void router.replace({path:route.path,query:{return:route.query.return,demo:model.scene.value,round:'1',tab:key==='checks'?'lifecycle':key}})
  else navigate(key,'',true)
}
const copy=async()=>{try{await navigator.clipboard.writeText('docs/spec/patient.md');notice.value='已复制示例相对路径。'}catch{notice.value='可手动复制 docs/spec/patient.md'}}
watch([area,team],async()=>{
  await nextTick()
  document.querySelector('.spec-detail-tabs [aria-selected=true]')?.scrollIntoView({inline:'nearest',block:'nearest'})
},{immediate:true})
watch(()=>[area.value,route.query.focus,route.query.item,route.query.stage,route.path],()=>{
  if(route.query.stage) return
  const item=String(route.query.item||'')
  const target=area.value==='checks' && /^AC-1[12]$/.test(item)?'review-'+(Number(item.slice(3))-11):item
  const focus=String(route.query.focus||target)
  if(focus && !focus.startsWith('FR-')) locate(focus)
},{immediate:true})
</script>
<template>
<div class="detail-page">
  <div class="line detail-heading" id="page-heading" tabindex="-1">
    <WorkbenchBreadcrumb :home="model.backTo('/workbench')" :title="team?'团队规格详情 · 患者管理':'患者管理'" :ancestors="[{label:'规格管理',to:model.backTo('/specs')}]"/>
    <Badge :class="s.closed?'green':s.started?'blue':'purple'">{{status}}</Badge>
    <Badge v-if="s.closed&&s.lost" class="amber">证据待复核</Badge>
    <span class="push"/>
    <Button variant="outline" v-if="team" @click="navigate('checks')">返回规格详情</Button>
    <Button v-else-if="!readonly" variant="outline" @click="draft?navigate('scope'):navigate('draft','idea')">
      <FilePenLine/>{{draft?'返回规格':hasDraft?'有新草稿':'新建草稿'}}</Button>
  </div>
  <div class="line origin"><RouterLink to="/projects/patient">患者服务</RouterLink> · <code>docs/spec/patient.md</code><Button size="xs" variant="ghost" @click="copy"><Copy/>复制路径</Button></div>
  <div class="line summary">
    <span class="status-dot" :class="{done:s.closed&&!s.lost}"/>
    <b>{{s.started?'团队轮次 · 第 1 轮':'个人探索 · 未开轮'}}</b>
    <span>{{s.version?'采用版 V'+s.version:'尚未采用'}}</span>
    <template v-if="s.started"><Progress :model-value="100*count/total" class="meter" aria-label="本轮有效通过率"/><b>必验 {{count}}/{{total}}</b></template>
    <span class="push"/>
    <Button variant="link" @click="navigate(next.to,next.id)">{{next.label}}<ChevronRight/></Button>
  </div>
  <Tabs :model-value="area" activation-mode="manual" @update:model-value="select($event as Panel)">
    <TabsList v-scroll-edges class="tabs spec-detail-tabs scroll-fade-x" aria-label="Spec 内容">
      <TabsTrigger v-for="(label,key) in tabs" :value="key" :key="key">{{label}}
        <Badge v-if="key==='content' && s.risk" class="amber">1</Badge>
        <Badge v-if="key==='checks' && pending" class="blue">待签 {{pending}}</Badge>
      </TabsTrigger>
    </TabsList>
    <TabsContent v-for="(_,key) in tabs" :key="key" :value="key">
      <NotesPanel v-if="key==='scope'&&draft" :model="model" mode="draft"/>
      <ScopePanel v-else-if="['scope','content','delivery'].includes(key)" :model="model"/>
      <NotesPanel v-else-if="key==='history'" :model="model" mode="history"/>
      <Clauses v-else-if="key==='clauses'" :model="model"/>
      <div v-else-if="key==='checks'" class="stack">
        <div v-if="s.started" class="line">
          <ShieldCheck :size="17" class="text-primary"/><h2>第 1 轮 · 逐项验收与签收</h2><small>{{ model.reviewer.value?'业务验收人 · 仅 AC-11':readonly?'只读成员 · 由获准验收人办理':'本轮负责人 · 兼任两项验收人' }}</small>
          <span class="push"/><Button v-if="!team" variant="outline" @click="navigate('team')">打开团队轮次</Button>
          <Button variant="outline" @click="navigate('clauses')">查阅条款</Button>
        </div>
        <div class="panel blank" v-if="s.started && route.query.round!=='1'">找不到该轮次，未更改任何记录。<Button variant="outline" @click="navigate('checks')">回到第 1 轮</Button></div>
        <ReviewPanel v-else :model="model"/>
        <Stages :model="model"/>
      </div>
      <div v-else-if="key==='analysis'" class="stack">
        <article class="panel"><div class="panel-title"><BookOpen :size="16"/><h2>下一步与依据</h2></div>
          <div class="task"><h3>{{next.label}}</h3><p>{{s.log[0][1]}}</p><Button class="pad-top" @click="navigate(next.to,next.id)">查看对应事项<ArrowRight/></Button></div>
        </article>
        <Stages :model="model"/>
      </div>
      <article v-else-if="key==='resources'" class="panel">
        <div class="panel-title"><h2>关联资源</h2><Badge variant="secondary">模拟材料</Badge></div>
        <div class="entry"><div class="fill"><h3>列表与编辑 · 交互说明</h3><p>返回时保留列表筛选，更换标签保留滚动位置。{{s.tag?'清空后焦点回到标签框，提交时仍校验必填。':''}}</p></div><Button variant="outline" @click="navigate('clauses','AC-11')">核对体验验收</Button></div>
        <div class="entry"><div class="fill"><h3>数据导出 · 可见范围</h3><p>{{ s.exportIn ? s.team?'主管可导出同组患者编号和标签。':'仅本人负责的患者编号和标签。':'本次未纳入' }}</p></div>
          <Button v-if="s.risk" @click="navigate('content')">核对影响</Button></div>
      </article>
      <article v-else-if="key==='development'" class="panel">
        <div class="panel-title"><Bot :size="16"/><h2>研发关联</h2></div>
        <div class="entry"><div class="fill"><h3>患者服务</h3><p>{{ s.started?'第 1 轮 · 约定终点为指定测试环境':'尚未开轮，采用范围不会授予研发写入权限。' }}</p></div>
          <Button variant="outline" @click="navigate('delivery')">查看 Bot 工程任务</Button></div>
        <div class="entry muted">本次未关联真实仓库、PR/MR 或远程工单。</div>
      </article>
      <article v-else class="panel"><div class="panel-title"><h2>登记设置 · 只读示例</h2></div><div class="task"><h3>患者管理</h3><p>患者服务 / docs/spec/patient.md</p><p>演示不会写入工作台或实际工程。切换角色与重置数据请使用顶栏演示菜单。</p></div></article>
    </TabsContent>
  </Tabs>
</div>
</template>
