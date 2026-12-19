<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ArrowLeft, ArrowUpRight, BookOpenCheck, CheckSquare2, ChevronRight, FileCheck2, FileText, FolderOpen, Link2, ListFilter, ListTree, LocateFixed, Quote, ScanText, SearchX, TextAlignStart } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { requirements, acceptance, links, origin } from './content'
import type { ReaderState } from './navigation'
import { picture } from './art'
import Find from './Find.vue'
import Opportunity from './Opportunity.vue'

const props=defineProps<{view:ReaderState}>()
const emit=defineEmits<{pick:[id:string,relation?:boolean,from?:string,browse?:boolean]; directory:[value:boolean]; locate:[id:string]; verify:[id:string]; back:[]; query:[term:string]; basis:[]}>()
const compact=useMediaQuery('(max-width: 759px)')
const directory=computed({get:()=>props.view.directory,set:value=>emit('directory',value)})
const search=ref<InstanceType<typeof Find>>()
const pane=ref<HTMLElement>(), list=ref<HTMLElement>()
const fr=computed(()=>props.view.id.startsWith('FR'))
const items=computed(()=>fr.value?requirements:acceptance)
const query=computed({get:()=>props.view.q,set:v=>emit('query',v)})
const matches=computed(()=>{
  const term=query.value.trim().toLowerCase()
  return items.value.filter(c=>[c.id,c.title,c.body,c.given,c.when,c.exception,c.ref].join(' ').toLowerCase().includes(term))
})
const selected=computed(()=>matches.value.find(c=>c.id===props.view.id)??matches.value[0])
const connected=computed(()=>selected.value?links(selected.value):[])
const keepVisible=()=>list.value?.querySelector<HTMLElement>('[aria-current=true]')?.scrollIntoView({block:'nearest'})
function openSearch(){
  directory.value=true
  nextTick(()=>search.value?.focus())
}
function focusReading(){
  pane.value?.scrollTo(0,0)
  pane.value?.focus({preventScroll:true})
}
defineExpose({openSearch,focusReading})
function show(id:string,link=false){
  directory.value=false
  emit('pick',id,link,selected.value?.id)
  nextTick(()=>{pane.value?.scrollTo(0,0);if(compact.value)pane.value?.focus({preventScroll:true})})
}
function toggleView(v:unknown){
  if(v===(fr.value?'FR':'AC'))return
  emit('pick',v==='FR'?'FR-03':'AC-02')
  nextTick(()=>{list.value?.scrollTo(0,0);pane.value?.scrollTo(0,0)})
}
function focusList(){directory.value=true;nextTick(()=>{keepVisible();list.value?.querySelector<HTMLElement>('[aria-current=true]')?.focus({preventScroll:true})})}
function selectRelative(step:number){
  const i=matches.value.findIndex(c=>c.id===selected.value?.id)
  const row=matches.value[i+step]
  if(!row)return
  emit('pick',row.id)
  nextTick(()=>list.value?.querySelector<HTMLElement>('[aria-current=true]')?.focus())
}
watch(()=>selected.value?.id,()=>nextTick(()=>{pane.value?.scrollTo(0,0);keepVisible()}))
function browseAll(){
  emit('pick',fr.value?'AC-02':'FR-03',true,selected.value?.id,true)
}
</script>
<template>
  <div class="panel reader">
    <aside class="directory" v-show="!compact || directory">
      <Tabs class="directory-tabs" :model-value="fr?'FR':'AC'" activation-mode="manual">
        <div class="directory-controls">
          <TabsList class="segments" aria-label="条款类型">
            <TabsTrigger value="FR" aria-label="需求" @click="toggleView('FR')"><ListTree/>需求<span>{{requirements.length}}</span></TabsTrigger>
            <TabsTrigger value="AC" aria-label="验收" @click="toggleView('AC')"><CheckSquare2/>验收<span>{{acceptance.length}}</span></TabsTrigger>
          </TabsList>
          <Find v-model="query" ref="search" :label="fr?'查找需求编号或内容':'查找验收编号或内容'"/>
        </div>
        <div class="clause-list" ref="list" data-scroll="clause-list" @keydown.up.prevent="selectRelative(-1)" @keydown.down.prevent="selectRelative(1)">
          <TabsContent v-for="kind in ['FR','AC']" :key="kind" :value="kind" tabindex="-1">
            <template v-if="kind===(fr?'FR':'AC')">
              <p v-if="query" class="found" role="status">找到 {{matches.length}} 条{{fr?'需求':'验收'}}</p>
              <Button v-for="row in matches" :key="row.id" variant="ghost" class="clause-row"
                :data-key="row.id" :aria-current="row.id===selected?.id"
                @click="show(row.id)">
                <span :class="'tile tone'+(fr?items.indexOf(row)%6:1)"><component :is="row.icon"/></span>
                <span class="row-text"><small>{{row.id}}</small><span>{{row.title}}</span></span>
                <ChevronRight v-if="selected?.id===row.id" class="row-arrow"/>
              </Button>
              <div v-if="!matches.length" class="blank"><SearchX/><span>没有匹配的条款</span>
                <Button size="sm" variant="outline" @click="query='';search?.focus()">清除查找</Button>
              </div>
            </template>
          </TabsContent>
        </div>
      </Tabs>
    </aside>
    <section class="reading" v-show="!compact || !directory" ref="pane" tabindex="-1" aria-label="条款内容" data-scroll="clause-detail">
      <div class="local-back" v-if="compact || view.back">
        <Button variant="ghost" size="sm" v-if="view.back" @click="emit('back')"><ArrowLeft/> 返回 {{view.back}}</Button>
        <Button variant="ghost" size="sm" v-if="compact" @click="focusList"><ListFilter/> 条款目录</Button>
      </div>
      <template v-if="selected">
        <div class="reader-heading">
          <img :src="picture(selected.id==='FR-03'?'archive':fr?'spec':'note')" alt="" class="reader-art"/>
          <div class="heading-title">
            <div class="eyeline"><b :class="{green:!fr}">{{selected.id}}</b>{{fr?'功能需求':'验收条件'}}</div>
            <h1>{{selected.title}}</h1>
          </div>
          <div class="actions">
            <Button variant="outline" size="sm" data-key="locate" @click="emit('locate',selected.id)"><LocateFixed/>定位正文</Button>
            <Button size="sm" data-key="verify" @click="emit('verify',selected.id)"><BookOpenCheck/>查实测</Button>
          </div>
        </div>
        <div class="note-block" v-if="fr">
          <div class="section-head"><TextAlignStart/><h3>{{selected.id==='FR-03'?'业务结果与边界':'需求内容'}}</h3></div>
          <p class="reader-body">{{selected.body}}</p>
        </div>
        <Opportunity v-if="selected.id==='FR-03'"/>
        <section v-else class="steps">
          <div class="section-head"><ScanText/><h3>{{fr?'适用条件':'验收场景'}}</h3></div>
          <dl>
            <template v-if="selected.given"><dt>前提</dt><dd>{{selected.given}}</dd></template>
            <dt>{{fr?'操作条件':'操作'}}</dt><dd>{{selected.when}}</dd>
            <dt>{{fr?'例外与限制':'预期结果'}}</dt><dd>{{fr?selected.exception:selected.body}}</dd>
          </dl>
        </section>
        <div class="linked">
          <section class="relations">
            <div class="section-head"><Link2/><h3>{{fr?'对应验收':'对应需求'}}</h3><span v-if="connected.length" class="value">{{connected.length}}</span></div>
            <div v-if="connected.length" class="relation-map" :class="{many:connected.length>1}">
              <span class="clause-id" :class="{green:!fr}">{{selected.id}}</span>
              <div>
              <Button v-for="item in connected" :key="item.id" :data-key="'related'+item.id" class="relation" variant="ghost" @click="show(item.id,true)">
                <span class="clause-id" :class="{green:fr}">{{item.id}}</span><span>{{item.title}}</span><ChevronRight/>
              </Button>
              </div>
            </div>
            <div v-else class="no-links">
              <img :src="picture('empty')" alt=""/>
              <div><span>原文未明确标注对应关系</span>
                <Button variant="link" size="sm" data-key="all-ac" @click="browseAll">浏览全部{{fr?'验收':'需求'}}<ArrowUpRight/></Button>
              </div>
            </div>
          </section>
          <section class="origin">
            <div class="section-head"><Quote/><h3>条款出处</h3></div>
            <Button class="source-link" variant="ghost" data-key="source" @click="emit('locate',selected.id)">
              <span class="tile tone0"><FileText/></span><span><b>一期 MVP 主规格</b><small>{{origin}}</small></span><ArrowUpRight/>
            </Button>
            <Button v-if="selected.id==='FR-03'" variant="ghost" class="source-link" data-key="decision" @click="emit('basis')">
              <span class="tile tone2"><FileCheck2/></span><span><b>机会状态</b><small>11 月 17 日确认</small></span><ArrowUpRight/>
            </Button>
          </section>
        </div>
      </template>
      <div class="blank" v-else><FolderOpen/><b>没有匹配的{{fr?'需求':'验收'}}</b><p>可更换关键词，或回到规格阅读原文。</p><Button size="sm" variant="outline" data-key="empty-source" @click="emit('locate','')">阅读规格</Button></div>
    </section>
  </div>
</template>
