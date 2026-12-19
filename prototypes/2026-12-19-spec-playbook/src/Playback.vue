<script setup lang="ts">
import { computed, nextTick, ref, watch, onScopeDispose } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ArrowLeft, ArrowUpRight, CalendarDays, ChevronDown, ChevronRight, FileText, FileSearch, FolderOpen, GitCompareArrows, Info, LibraryBig, Link2, ListFilter, LockKeyhole, NotebookText, Paperclip, Quote, RotateCw, UserRound, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible,CollapsibleContent,CollapsibleTrigger } from '@/components/ui/collapsible'
import { records, materials, questions, byId, type Material, type Question, type RecordRow } from './content'
import { illustration, picture } from './art'
import type {ReaderState} from './navigation'
import Find from './Find.vue'
import RecordContext from './RecordContext.vue'
import ResourceLinks from './ResourceLinks.vue'
import { linksFor, resources, contactLinks, type ResourceId } from './resources'
import CopyText from './CopyText.vue'
const p=defineProps<{view:ReaderState}>()
const emit=defineEmits<{set:[value:Partial<ReaderState>];back:[];material:[id:ResourceId,key:string];open:[item:RecordRow,attachment?:number,compare?:boolean]}>()
const narrow=useMediaQuery('(max-width: 759px)')
const list=ref<HTMLElement>(),detail=ref<HTMLElement>(),search=ref<InstanceType<typeof Find>>()
const single=computed({get:()=>p.view.single,set:value=>emit('set',{single:value})})
const busy=ref(false)
const failed=ref(false)
let timer:number
const isSummary=computed(()=>p.view.scenario==='summary')
const query=computed({get:()=>p.view.find,set:v=>emit('set',{find:v,record:'',single:false})})
const linked=computed(()=>linksFor(p.view.scenario,p.view.scope))
const hasLinks=computed(()=>p.view.question==='看原型' && linked.value.length>0)
const prototype=computed(()=>linked.value.find(id=>resources[id].kind==='prototype'))
const registeredOnly=computed(()=>hasLinks.value && !query.value.trim() && !current.value)
const accessible=computed(()=>records.filter(r=>{
  if(p.view.scope && !r.clauses.includes(p.view.scope))return false
  if(['links','guide'].includes(p.view.scenario) && r.group==='原型样例')return false
  if(p.view.scenario==='history')return r.id==='proto'
  if(isSummary.value)return r.id==='rep23'
  if(p.view.scenario==='receipt')return r.id==='receipt'
  return true
}).map(row=>p.view.scenario==='history' ? {...row,replay:false} : row))
const results=computed(()=>accessible.value.filter(r=>[r.title,r.kind,r.summary,r.version,r.actor,r.group,r.day,
  ...(isSummary.value?[]:[r.source,r.text,r.env,...r.clauses,...r.files?.flatMap(f=>[f.name,f.path])??[]])].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const selectedQuestion=computed(()=>questions.find(q=>q.name===p.view.question))
const showing=computed(()=>{
  const categories:readonly Material[]=selectedQuestion.value?.groups ?? materials
  return categories.map(name=>({name,items:results.value.filter(r=>r.group===name)})).filter(g=>g.items.length)
})
const rows=computed(()=>showing.value.flatMap(g=>g.items))
const current=computed(()=>rows.value.find(r=>r.id===p.view.record)??rows.value[0])
const hidden=ref<Material[]>([])
function fold(group:Material,open:boolean){
  hidden.value=open?hidden.value.filter(i=>i!==group):[...hidden.value,group]
}
// A filter or retry button may disappear. Never steal focus from another control.
function recoverFocus(){
  nextTick(()=>{if(document.activeElement===document.body)search.value?.focus()})
}
function choose(question:Question|''){
  single.value=false
  emit('set',{question,record:''})
  nextTick(()=>list.value?.scrollTo(0,0))
  recoverFocus()
}
function pick(item:RecordRow){
  emit('set',{record:item.id})
  single.value=true
  if(narrow.value) nextTick(()=>detail.value?.focus({preventScroll:true}))
}
function openSearch(){ single.value=false;nextTick(()=>search.value?.focus()) }
defineExpose({openSearch})
function retry(){
  clearTimeout(timer)
  busy.value=true
  recoverFocus()
  timer=window.setTimeout(()=>{busy.value=false;failed.value=false},550)
}
function clearScope(){
  emit('set',{scope:'',record:''})
  single.value=false
  recoverFocus()
}
function index(){
  single.value=false
  nextTick(()=>list.value?.querySelector<HTMLElement>('[aria-current=true]')?.focus())
}
function keyboard(row:RecordRow,step:number){
  const expanded=rows.value.filter(i=>!hidden.value.includes(i.group))
  const position=expanded.indexOf(row)+step
  if(expanded[position]){emit('set',{record:expanded[position].id});index()}
}
watch(()=>p.view.scenario,m=>{failed.value=m==='error'},{immediate:true})
watch([()=>p.view.question,()=>p.view.find,()=>p.view.scope,()=>p.view.page],()=>{
  // Keep the overview compact. A specific question or search is an explicit lookup.
  const restored=p.view.record && current.value?.group
  hidden.value=p.view.question || query.value.trim()
    ? []
    : materials.filter(name=>name!==restored)
  // Restart an in-flight read for the latest selection. Leaving this tab cancels it.
  if(p.view.page!=='evidence'){clearTimeout(timer);busy.value=false}
  else if(busy.value)retry()
},{immediate:true})
watch(()=>current.value?.id,()=>nextTick(()=>detail.value?.scrollTo(0,0)))
onScopeDispose(()=>clearTimeout(timer))
</script>
<template>
  <div class="playbook">
    <header class="deck" aria-label="按问题查证" role="group">
      <Button v-for="q in questions" :key="q.name" :data-key="'question-'+q.name" variant="ghost" class="topic"
        :aria-pressed="view.question===q.name" :aria-label="q.name" :title="q.prompt" @click="choose(view.question===q.name?'':q.name)">
        <img :src="picture(q.icon)" alt="" />
        <span class="topic-text">{{q.name}}<small>{{q.prompt}}</small></span>
      </Button>
    </header>
    <div class="panel files">
      <div class="filter-bar">
        <div class="breadcrumbs">
          <Button v-if="view.back" variant="ghost" size="sm" class="go-back" @click="emit('back')"><ArrowLeft/>返回条款</Button>
          <Button v-if="view.scope" variant="secondary" size="sm" class="scope" :aria-label="'清除条款筛选 '+view.scope" :title="byId(view.scope).title+' · 清除筛选'" @click="clearScope"><ListFilter/>{{view.scope}}<X/></Button>
          <Button size="sm" variant="ghost" class="all-items" v-if="view.question" @click="choose('')"><LibraryBig/>全部证据</Button>
          <ChevronRight class="sep" v-if="view.question"/>
          <h2 v-if="view.question">{{view.question}}</h2>
          <h2 v-else><LibraryBig/>全部证据</h2>
          <span v-if="!failed" :aria-label="view.question==='看原型'?rows.length+' 条演示记录':undefined" class="file-total" aria-live="polite">{{rows.length}} 条</span>
        </div>
        <Find ref="search" v-model="query" label="查找证据、出处或条款"/>
      </div>
      <div v-if="hasLinks && !registeredOnly" class="resource-bar">
        <Link2 aria-hidden="true"/>
        <div>
          <b>{{linked.length>2?'本规格的原型与说明':prototype?resources[prototype].label:'交互说明'}}</b>
          <small v-if="linked.length<=2 && prototype">{{resources[prototype].note}}</small>
        </div>
        <ResourceLinks :ids="linked" :mode="view.scenario" place="play" @open="(id,key)=>emit('material',id,key)"/>
      </div>
      <div v-if="busy" role="status" class="blank"><RotateCw class="animate-spin"/>正在读取证据…</div>
      <div v-else-if="failed" class="blank" role="alert">
        <img :src="picture('research')" alt=""/><h2>暂时无法读取证据来源</h2>
        <p>已保留当前筛选，可以重新读取。</p>
        <Button size="sm" variant="outline" @click="retry"><RotateCw/>重新读取</Button>
      </div>
      <div v-else-if="registeredOnly" class="blank available-material">
        <img :src="picture(prototype?'prototype':'spec')" alt=""/>
        <h2>{{prototype?resources[prototype].label:resources[linked[0]].label}}</h2>
        <p>暂无演示记录。{{prototype==='still'?'可查看本规格引用的静态参考图。':prototype?'可直接试用本规格的原型。':'可查阅本规格的交互说明。'}}</p>
        <ResourceLinks :ids="linked" :mode="view.scenario" place="play" @open="(id,key)=>emit('material',id,key)"/>
      </div>
      <div v-else-if="!current" class="blank">
        <img :src="picture('empty')" alt=""/><h2>在当前可查范围内未找到记录</h2>
        <p v-if="view.scope">当前只查 {{view.scope}}。清除条款筛选后可查整份规格。</p>
        <p v-else-if="query && view.question">可保留关键词，查找独立的回执、改动和发布记录。</p>
        <p v-else>{{query ? '可以换个关键词，或清除当前查找。' : '可以切换问题，或返回全部证据。'}}</p>
        <Button v-if="query && view.question" size="sm" variant="outline" @click="choose('')">在全部证据中查找</Button>
        <Button v-else-if="query" size="sm" variant="outline" @click="query='';search?.focus()">清除查找</Button>
        <Button v-else-if="view.question" size="sm" variant="outline" @click="choose('')">查看全部证据</Button>
        <Button v-else-if="view.scope" size="sm" variant="outline" @click="clearScope">清除条款筛选</Button>
      </div>
      <div v-else class="file-split">
        <aside class="file-list" data-scroll="sources" ref="list" aria-label="证据列表" v-show="!narrow||!single">
          <Collapsible v-for="group in showing" :key="group.name" :open="!hidden.includes(group.name)" @update:open="v=>fold(group.name,v)">
            <CollapsibleTrigger as-child>
              <Button variant="ghost" class="group-title"><ChevronDown/>{{group.name}}<small>{{group.items.length}}</small></Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Button variant="ghost" v-for="row in group.items" :key="row.id" class="source-row" :data-key="'row-'+row.id"
              :aria-current="current.id===row.id" @click="pick(row)" @keydown.up.prevent="keyboard(row,-1)" @keydown.down.prevent="keyboard(row,1)">
                <span class="mini-doc" :data-group="row.group"><FileText/></span>
                <span><b>{{row.title}}</b><small>{{row.group==='实测记录'?row.kind:row.version}}<i/>{{row.day.slice(5,10).replace('-',' 月 ')}} 日 <span v-if="row.files && !isSummary"><Paperclip/>{{row.files.length}}</span></small></span>
                <ChevronRight v-if="current.id===row.id"/>
              </Button>
            </CollapsibleContent>
          </Collapsible>
        </aside>
        <article v-show="!narrow||single" class="evidence" data-scroll="record" ref="detail" tabindex="-1">
          <Button variant="ghost" size="sm" v-if="narrow" class="mobile-back" @click="index"><ArrowLeft/>证据列表</Button>
          <div class="evidence-label">
            <span><img :src="illustration(current.group)" alt=""/>{{current.kind}}</span><b>{{current.version}}</b>
          </div>
          <div class="fact-title">
            <h1>{{current.title}}</h1>
            <div class="actions" v-if="!isSummary">
              <Button v-if="current.pair" variant="outline" size="sm" @click="emit('open',current,undefined,true)"><GitCompareArrows/>对照实测</Button>
              <Button data-key="inspect" size="sm" :variant="current.replay?'outline':'default'" @click="emit('open',current)"><FileSearch/>{{current.excerpt?'核对出处':'查看原件'}}</Button>
            </div>
          </div>
          <div class="metadata"><span><UserRound/>{{current.actor}}</span><span><CalendarDays/>{{current.day}}</span><span v-if="current.env"><FolderOpen/>{{current.env}}</span></div>
          <p class="summary-only" v-if="isSummary"><LockKeyhole/>当前仅可查阅摘要</p>
          <div class="excerpt">
            <Quote/><div>
              <span v-if="!isSummary && current.action">{{current.action}}</span>
              <p>{{isSummary || current.raw ? current.summary : current.text}}</p>
            </div>
          </div>
          <p class="limit" v-if="current.note"><Info/>{{current.note}}</p>
          <template v-if="!isSummary">
            <ResourceLinks v-if="!view.question && current.replay" :ids="contactLinks.filter(id=>linked.includes(id))"
              :mode="view.scenario" place="record" @open="(id,key)=>emit('material',id,key)"/>
            <RecordContext :key="current.id" :item="current" :available="accessible" @inspect="item=>emit('open',item)"/>
            <div v-if="current.clauses.length" class="tags">
              <strong>适用条款</strong>
              <span v-for="id in current.clauses" :key="id" :class="['clause-id',{green:id.startsWith('AC')}]">{{id}}</span>
            </div>
            <div class="paper-files" v-if="current.files">
              <div class="section-head"><Paperclip/><h3>报告引用的材料</h3><span class="value">{{current.files.length}}</span></div>
              <Button v-for="(file,i) in current.files" :key="file.path" variant="ghost" class="source-link" @click="emit('open',current,i)">
                <span class="tile" :class="i?'tone2':'tone0'"><NotebookText v-if="i"/><FileText v-else/></span>
                <span><b>{{file.name}}</b><small>{{file.path}}</small></span>
                <ArrowUpRight/>
              </Button>
            </div>
            <div class="exact-source"><span>出处</span><code>{{current.source}}</code><CopyText :text="current.source" label="复制出处"/></div>
          </template>
        </article>
      </div>
    </div>
  </div>
</template>
