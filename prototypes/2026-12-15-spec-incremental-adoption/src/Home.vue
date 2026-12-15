<script setup lang="ts">
import {ref, computed} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ListTodo, ListChecks, ArrowRight, Clock, RefreshCw, CheckCheck, Bot } from '@lucide/vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import type {Model, Area} from './useScenario'
const {model}=defineProps<{model:Model}>()
const {s,status,readonly,hasDraft,count,total,issues,pending,returned,navigate,effectiveReviews}=model
const route=useRoute(),router=useRouter()
const todos=computed(()=>{
  const rows:{category:string;title:string;action:string;go:Area;focus:string}[]=[]
  if(model.reviewer.value) return model.assigned.value ? [{category:'待签收',title:'AC-11 · 标签体验需要你签收',action:'逐项签收',go:'team' as const,focus:'review-0'}] : rows
  if(s.value.risk) rows.push({category:'待你决定',title:'主管导出全组患者的影响需要确认',action:'查看影响',go:'content',focus:'export-choice'})
  if(pending.value) rows.push({category:'待签收',title:pending.value+' 项体验需要验收人签收',action:'逐项签收',go:'team',focus:'review-'+effectiveReviews.value.findIndex(r=>['待签收','待复签'].includes(r))})
  if(s.value.unknown) rows.push({category:'需要复查',title:'标签共用依赖缺少核对依据',action:'核对依赖',go:'delivery',focus:'tag-dependencies'})
  if(returned.value) rows.push({category:'需要复查',title:'退回项需要按原步骤补验',action:'查看退回',go:'team',focus:'review-'+s.value.reviews.indexOf('已退回')})
  if(s.value.lost) rows.push({category:'需要复查',title:'原验收证据与受测候选不匹配',action:'复核凭证',go:'checks',focus:'objective-title'})
  return rows
})
const categories=['待你决定','待签收','待补充','需要复查','待回写','可确认']
const category=computed(()=>String(route.query.category||todos.value[0]?.category||categories[0]))
const current=computed(()=>todos.value.filter(t=>t.category===category.value))
const group=computed(()=>s.value.closed?'已完成':s.value.unknown||returned.value?'需要解除阻塞':status.value)
const groups=computed(()=>['进展提醒','需要解除阻塞','进行中','来源异常','探索中','已完成'].map(label=>({label,active:label==='进展提醒'?!!issues.value:label===group.value})))
const filter=computed({get:()=>String(route.query.group||(issues.value?'进展提醒':group.value)),set:group=>{void router.replace({query:{...route.query,group}})}})
const recent=ref(s.value.started&&!s.value.closed?'正在运行':'最近更新')
const refresh=()=>location.reload()
</script>
<template>
<div class="workbench-home stack">
  <header class="line home-heading">
    <WorkbenchRailIcon name="workbench" class="brand-mark"/><WorkbenchBreadcrumb title="工作台" :home="false"/>
    <b>{{route.query.project?'患者服务':'全部工程'}}</b><RouterLink v-if="route.query.project" to="/workbench" class="text-link">切回总览</RouterLink>
    <small>本机登记与历史记录 · 模拟数据</small><span class="push"/>
    <Button variant="outline" @click="refresh"><RefreshCw/>刷新</Button>
    <Button as-child variant="ghost"><RouterLink to="/projects">工程管理</RouterLink></Button>
    <Button as-child><RouterLink to="/specs">全部 Spec<ArrowRight/></RouterLink></Button>
  </header>
  <section class="panel" v-if="!issues"><div class="entry"><CheckCheck class="okay"/><h2>需要你处理</h2><span class="muted">暂无需要处理的事项</span></div></section>
  <Tabs v-else default-value="spec" class="panel inbox" activation-mode="manual">
    <div class="panel-title"><span class="symbol"><ListTodo/></span><h2>{{model.role.value==='reader'?'协作动态':'需要你处理'}}</h2>
      <TabsList aria-label="待办领域切换"><TabsTrigger value="ai">AI 审批与协同　0</TabsTrigger><TabsTrigger value="spec">Spec 内容待办　{{issues}}</TabsTrigger></TabsList>
      <span class="push"/><Button variant="link" as-child><RouterLink to="/specs?view=attention">查看筛选列表<ArrowRight/></RouterLink></Button>
    </div>
    <TabsContent value="ai"><div class="blank">当前没有 AI 审批与协同待办</div></TabsContent>
    <TabsContent value="spec">
      <div class="filters"><Button v-for="c in categories" :key="c" variant="ghost" :aria-pressed="category===c" @click="router.replace({query:{...route.query,category:c}})">{{readonly&&c==='待你决定'?'待负责人决定':c}} <small>{{todos.filter(t=>t.category===c).length}} 项</small></Button></div>
      <div class="task-grid tablehead"><b>Spec / 工程</b><b>待处理事项</b><b>操作</b></div>
      <div class="inbox-body">
        <div v-for="t in current" :key="t.title" class="task-grid">
          <div><b>患者管理</b><small>患者服务</small></div><div>{{t.title}}</div><Button variant="link" @click="navigate(t.go,t.focus)">{{model.role.value==='reader'?'查看':t.action}}<ArrowRight/></Button>
        </div>
        <div v-if="!current.length" class="blank">此分类没有待办</div>
      </div>
      <div class="entry foot"><small>同一原因只提醒一次，个人草稿不催办</small><span class="push"/><small>共 {{current.length?1:0}} 个 Spec</small></div>
    </TabsContent>
  </Tabs>
  <div class="home-split">
    <article class="panel">
      <div class="panel-title"><span class="symbol"><ListChecks/></span><h2>Spec 推进</h2><span class="push"/><Button variant="link" @click="navigate('clauses')">FR/AC 条款</Button><Button variant="link" @click="navigate('analysis')">下一步与依据</Button><Button variant="link" as-child><RouterLink :to="{path:'/specs',query:{view:filter}}">查看筛选列表<ArrowRight/></RouterLink></Button></div>
      <div class="filters"><Button v-for="g of groups" :key="g.label" variant="ghost" :aria-pressed="filter===g.label" @click="filter=g.label">{{g.label}}　{{Number(g.active)}}</Button></div>
      <div v-if="groups.find(g=>g.label===filter)?.active" class="entry">
        <div class="fill"><b>患者管理</b><p>患者服务 · {{s.version?'采用版 V'+s.version:'尚未采用'}}</p></div>
        <Badge :class="s.closed?'green':'blue'">{{status}}</Badge><Badge v-if="hasDraft&&!readonly" class="purple">有新草稿</Badge>
        <Badge v-if="s.lost" class="amber">证据待复核</Badge><span>{{s.started?count+' / '+total+' 项':'未开轮'}}</span>
        <Button variant="link" @click="navigate('scope')">打开规格<ArrowRight/></Button>
      </div>
      <div v-else class="blank">此分类没有规格</div>
    </article>
    <section class="panel">
      <div class="panel-title"><span class="symbol"><Clock/></span>
        <div class="segmented"><Button v-for="n in ['正在运行','最近更新']" :key="n" :aria-pressed="n===recent" @click="recent=n">{{n}}</Button></div>
      </div>
      <div v-if="recent==='最近更新'" class="task"><Button variant="link" @click="navigate('history')">患者管理</Button><p>{{ s.log[0][1] }}</p></div>
      <div v-else-if="s.started && !s.closed" class="task"><Button variant="link" @click="navigate('delivery')"><Bot/>患者管理 · Bot 工程任务</Button><p>{{s.unknown?'标签依赖待核对':s.missing.includes(7)?'标签任务待补验':'标签任务可继续'}}{{s.exportIn?s.risk?' · 导出等待决定':s.missing.includes(8)?' · 导出待补验':' · 导出已核实':''}}</p></div>
      <div v-else class="blank">暂无运行任务</div>
    </section>
  </div>
</div>
</template>
