<script setup lang="ts">
import { computed,ref } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import type { Model } from './useScenario'
const {model,section,title}=defineProps<{model:Model;section:string;title:string}>()
const {s,count,total,status,issues,readonly,hasDraft,navigate,returned}=model
const route=useRoute(),router=useRouter()
const filters=['全部','探索中','进行中','已完成','进展提醒','需要解除阻塞','来源异常']
const view=computed(()=>route.query.view==='attention'?'进展提醒':String(route.query.view||'全部'))
const match=computed(()=>['全部',status.value].includes(view.value) || (view.value==='进展提醒'&&!!issues.value) || (view.value==='需要解除阻塞'&&(s.value.unknown||returned.value)))
const update=(key:string,v:string|number)=>router.replace({query:{...route.query,[key]:v||undefined}})
const expanded=ref(true)
const found=computed(()=>match.value&&'患者管理 患者服务 docs/spec/patient.md'.includes(String(route.query.q||'').trim()))
const reload=()=>location.reload()
const firstPending=computed(()=>model.effectiveReviews.value.findIndex(r=>['待签收','待复签'].includes(r)))
</script>
<template>
<div class="stack">
  <div class="line">
    <WorkbenchBreadcrumb :title="title"/>
    <template v-if="section==='specs'">
      <span class="push"/>
      <div class="segmented"><Button aria-pressed="true" @click="router.replace('/specs')">Spec 列表</Button>
      <Button @click="navigate('clauses')">FR / AC 索引与统计</Button></div>
    </template>
  </div>
  <template v-if="section==='specs'">
    <section class="panel">
      <div class="entry"><small>视图</small><b>临时查询</b>
        <Button v-if="route.query.project" variant="link" @click="update('project','')">患者服务 ×</Button>
        <span v-else class="muted">全部工程</span><span class="push"/>
        <Button variant="ghost" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起筛选':'展开筛选'}}</Button>
      </div>
      <div v-if="expanded" class="entry">
        <label for="catalog-search">搜索</label>
        <Input id="catalog-search" class="search-input" aria-label="搜索规格" placeholder="搜索标题、工程或来源路径" :model-value="String(route.query.q||'')" @update:model-value="update('q',$event)"/>
        <div class="filters"><Button v-for="item of filters" :key="item" variant="ghost" :aria-pressed="item===view" @click="update('view',item)">{{item}}</Button></div>
      </div>
    </section>
    <div class="line"><b>规格列表</b><small>{{Number(found)}} 项结果 · 本机登记与历史记录</small><span class="push"/><Button variant="ghost" @click="reload">刷新结果</Button></div>
    <section class="panel spec-results">
      <template v-if="found">
        <div class="catalog-grid tablehead"><b>Spec / 工程</b><b>自动进度</b><b>内容与待办</b><b>下一步与阻塞</b><b>最近更新</b></div>
        <div class="catalog-grid">
          <div><Button variant="link" @click="navigate('scope')">患者管理</Button><small>患者服务</small><small>docs/spec/patient.md</small></div>
          <div><Badge :class="s.closed?'green':'blue'">{{status}}</Badge> {{s.version?'V'+s.version:'尚未采用'}}<small>{{s.started?count+' / '+total+' 项':'未开轮'}}</small></div>
          <div class="stack tight">
            <Badge v-if="!readonly && hasDraft" class="purple">有新草稿</Badge>
            <Button v-if="s.risk" variant="link" @click="navigate('content','export-choice')">导出范围待决定</Button>
            <Button v-if="model.pending.value" variant="link" @click="navigate('team','review-'+firstPending)">待签收 {{model.pending.value}} 项</Button>
            <small v-if="!s.risk && !model.pending.value">暂无待办</small>
          </div>
          <div><Button v-if="s.lost" variant="link" @click="navigate('checks','objective-title')">证据待复核</Button>
            <Button v-else-if="s.unknown" variant="link" @click="navigate('delivery','tag-dependencies')">核对标签依赖</Button>
            <Button v-else variant="link" @click="navigate('analysis')">{{s.closed?'查看结案依据':returned?'按退回步骤复验':'下一步与依据'}}</Button>
            <small><Button variant="link" @click="navigate('checks')">生命周期</Button></small></div>
          <div><small class="clip">{{s.log[0][1]}}</small><Button variant="link" @click="navigate('scope')">打开 Spec →</Button></div>
        </div>
      </template>
      <div v-else class="blank">没有匹配的规格<Button variant="outline" @click="router.replace('/specs')">清除筛选</Button></div>
    </section>
  </template>
  <article v-else class="panel">
    <div class="panel-title"><h2>{{section==='projects'?'患者服务':section==='bots'?'Bot 工作区 · 患者管理':title}}</h2><Badge variant="secondary">离线演示</Badge></div>
    <div class="task stack"><p>{{section==='projects'?'当前工程包含患者管理规格。':section==='bots'?'从关联规格查看本轮任务与依赖。':'保留工作台原有栏目位置。本次仅演示患者管理的规格与生命周期流程。'}}</p>
      <div class="line"><Button v-if="section==='bots'" @click="navigate('delivery')">查看 Bot 工程任务</Button>
        <Button as-child variant="outline"><RouterLink to="/specs?project=patient">患者服务 · 规格管理</RouterLink></Button><Button variant="ghost" as-child><RouterLink to="/workbench">返回工作台</RouterLink></Button>
      </div>
    </div>
  </article>
</div>
</template>
