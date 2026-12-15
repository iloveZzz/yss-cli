<script setup lang="ts">
import { computed } from 'vue'
import { useRoute,useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import type { Model } from './useScenario'
const {model}=defineProps<{model:Model}>()
const {s,rules,experiences,objective,effectiveReviews,navigate}=model
const route=useRoute(),router=useRouter()
const isAC=computed(()=>route.query.kind==='ac'||String(route.query.focus).startsWith('AC-'))
const required=computed(()=>[
 ...objective.value.map((title,i)=>({
   id:'AC-'+String(i+1).padStart(2,'0'),title,rule:i<3||i===5?'FR-01':i>=8?'FR-06':'FR-03',
   status:!s.value.started?'待开轮':i===7&&s.value.unknown?'待核对':s.value.missing.includes(i)?s.value.lost?'待复核':'待实测':'已通过',
   focus:'AC-'+String(i+1).padStart(2,'0'),kind:'客观实测'
 })),
 ...experiences.value.map((title,i)=>({id:'AC-'+(11+i),title,rule:i?'FR-01':'FR-03',status:s.value.started?effectiveReviews.value[i]:'约定签收',focus:'review-'+i,kind:'体验签收'}))
])
const search=computed(()=>String(route.query.q||'').toLowerCase().trim())
const matches=(...values:string[])=>values.join(' ').toLowerCase().includes(search.value)
const visibleAC=computed(()=>required.value.filter(a=>matches(a.title,a.id,a.rule,a.status)&&(!route.query.missing||!['已通过','已签收'].includes(a.status))))
const visibleFR=computed(()=>rules.value.filter(r=>matches(r.id,r.title,r.body)))
function update(kind:string,q='',missing=false){void router.replace({query:{...route.query,kind,focus:undefined,item:undefined,selected:undefined,q:q||undefined,missing:missing?'1':undefined}})}
const entries=computed(()=>isAC.value?visibleAC.value:visibleFR.value)
const selected=computed(()=>entries.value.find(r=>r.id===(route.query.selected||route.query.focus))??entries.value[0])
const connected=computed(()=>required.value.filter(row=>row.rule===selected.value?.id))
function select(id:string) {
  void router.replace({query:{...route.query,kind:isAC.value?'ac':'fr',selected:id,focus:undefined,item:undefined}})
}
</script>
<template>
  <div class="stack">
    <div class="line">
      <div class="segmented"><Button :aria-pressed="!isAC" @click="update('fr')">FR 规则 {{rules.length}}</Button>
        <Button :aria-pressed="isAC" @click="update('ac')">AC 验收 {{required.length}}</Button></div>
      <Input class="search-input" aria-label="搜索条款" placeholder="搜索编号、标题或摘要" :model-value="String(route.query.q||'')" @update:model-value="update(isAC?'ac':'fr',String($event),!!route.query.missing)"/>
      <Button v-if="isAC && s.started" variant="outline" :aria-pressed="!!route.query.missing" @click="update('ac',search,!route.query.missing)">只看未通过</Button>
      <span class="push"/><small>{{s.version?'采用版 V'+s.version:'拟采用范围'}} · {{isAC?visibleAC.length:visibleFR.length}} 条</small>
    </div>
    <div class="line"><small>患者管理 · {{isAC?'验收要求与本轮结果':'规则及关联验收'}}</small>
      <span class="push"/><Badge class="neutral">来源 · 主规格</Badge></div>
    <div v-if="!selected" class="panel blank">没有匹配条款<Button variant="outline" @click="update(isAC?'ac':'fr')">清除筛选</Button></div>
    <div class="panel clause-browser" v-else>
      <nav class="clause-list" aria-label="条款列表">
        <button v-for="row in entries" :key="row.id" :id="row.id" type="button" :aria-pressed="row.id===selected.id" @click="select(row.id)">
          <span class="line"><b>{{row.id}}</b><strong class="fill">{{row.title}}</strong></span>
          <span class="line" v-if="'status' in row"><small>{{row.rule}} · {{row.kind}}</small><span class="push"/><Badge :class="['已通过','已签收'].includes(row.status)?'green':'amber'">{{row.status}}</Badge></span>
          <small v-else>关联验收 {{required.filter(a=>a.rule===row.id).length}} 项</small>
        </button>
      </nav>
      <section class="clause-detail stack">
        <div class="line"><Badge class="neutral">{{selected.id}}</Badge>
          <Badge v-if="'status' in selected" class="blue">{{selected.status}}</Badge>
          <span class="push"/><Button variant="outline" @click="navigate('scope',selected.id)">定位正文</Button>
        </div>
        <h2>{{selected.title}}</h2>
        <template v-if="'body' in selected">
          <small>规则正文</small><p>{{selected.body}}</p>
          <div class="line"><small>关联的 AC 明细</small><span class="push"/><small>{{connected.length}} 条</small></div>
          <button v-for="a in connected" type="button" :key="a.id" class="line clause-related" @click="update('ac',a.id)">
            <b>{{a.id}}</b><span class="fill">{{a.title}}</span><small>{{a.status}}</small>
          </button>
        </template>
        <template v-else>
          <div class="line"><small>关联规则</small><Button variant="link" @click="update('fr',selected.rule)">{{selected.rule}}</Button></div>
          <div class="line"><small>{{s.started?'第 1 轮':'拟采用'}} · {{selected.kind}}</small><span class="push"/>
            <Button @click="navigate(s.started?'team':'checks',selected.focus)">{{s.started?'定位本轮':'查看明细'}}</Button>
          </div>
          <p>{{selected.kind==='体验签收'?'按约定操作体验，由该项获准验收人签收或退回。':'核对本轮候选、适用环境和实测结果。'}}</p>
        </template>
      </section>
    </div>
  </div>
</template>
