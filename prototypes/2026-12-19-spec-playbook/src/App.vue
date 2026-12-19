<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, toRaw } from 'vue'
import { BookOpen, Check, ChevronDown, ChevronRight, FileText, LayoutList, RotateCcw, SlidersHorizontal, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tabs,TabsContent,TabsList,TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuLabel,DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import Reader from './Reader.vue'
import Playback from './Playback.vue'
import RecordSheet from './RecordSheet.vue'
import CopyText from './CopyText.vue'
import Spec from './Spec.vue'
import MaterialSheet from './MaterialSheet.vue'
import { hrefFor, linksFor, resources, type ResourceId } from './resources'
import { modes, origin, type Mode } from './content'
import { modeFromHash, preset, remember, restore, type ReaderState, type Page } from './navigation'
import diamond from './art/diamond.png'

const first=modeFromHash()
const sheetRevision=ref(0)
const recovered=ref(false)
const view=ref(preset(first??'reader')), revision=ref(0)
const invalidMode=ref(!first)
const requested=ref(materialFromHash())
function materialFromHash(){return location.hash.split('/').slice(1).join('/')}
const material=computed(()=>{
  const state=view.value
  return linksFor(state.scenario,state.page==='spec'?'':state.scope).find(id=>id===requested.value)
})
const invalid=computed(()=>invalidMode.value || (!!requested.value && !material.value))
function showMaterial(id:ResourceId,key:string){
  const state=view.value
  if(requested.value||!linksFor(state.scenario,state.page==='spec'?'':state.scope).includes(id))return
  const prior=snapshot(key)
  history.replaceState(prior,'')
  history.pushState({...prior,preview:true},'',hrefFor(state.scenario,id))
  requested.value=id
}
let leaving=false
function closeMaterial(){
  if(history.state?.preview){
    if(!leaving){leaving=true;history.back()}
    return
  }
  // Direct links may have no in-app history entry to return to.
  const previous=snapshot(material.value?'play-'+resources[material.value].kind:undefined)
  history.replaceState(previous,'','#'+view.value.scenario)
  requested.value=''
  nextTick(()=>requestAnimationFrame(()=>restore(previous.scroll,previous.key)))
}
const book=ref<InstanceType<typeof Playback>>(),reader=ref<InstanceType<typeof Reader>>(),sheet=ref<InstanceType<typeof RecordSheet>>()
const pages=[['spec','规格',FileText],['evidence','Playbook',BookOpen],['reader','需求与验收',LayoutList]] as const
function snapshot(key?:string){
  return { demo:1, route:{...toRaw(view.value)},scroll:remember(),key:key??(document.activeElement as HTMLElement)?.dataset.key }
}
function update(fields:Partial<ReaderState>){
  Object.assign(view.value,fields)
}
function go(fields:Partial<ReaderState>,key?:string){
  history.replaceState(snapshot(key),'')
  update({directory:false,single:false,...fields})
  history.pushState({demo:1,route:{...toRaw(view.value)},scroll:[]},'')
}
function page(p:Page){
  if(view.value.page===p)return
  go({page:p,back:'',source:'',question:'',scope:'',record:'',find:''})
}
function pick(id:string,linked=false,from?:string,browse=false){
  if(linked) {
    go({page:'reader',id,q:'',back:view.value.page==='reader'?(from??view.value.id):'正文',source:'',directory:browse})
    nextTick(()=>requestAnimationFrame(()=>{
      if(view.value.page!=='reader')return
      if(browse)reader.value?.openSearch()
      else reader.value?.focusReading()
    }))
  }else{
    update({id,back:'',q:id.slice(0,2)===view.value.id.slice(0,2)?view.value.q:''})
  }
}
function locate(id:string){go({page:'spec',source:id,back:id?'':'需求与验收'})}
function check(id:string,decision=false){
  go({page:'evidence',scope:id,question:decision?'核对约定':'查实测',record:decision?'decision':'',find:'',back:id},decision?'decision':'verify')
  nextTick(()=>requestAnimationFrame(()=>{
    if(view.value.page==='evidence'){
      document.querySelector<HTMLElement>('.deck [aria-pressed="true"]')?.focus({preventScroll:true})
    }
  }))
}
function reset(mode:Mode='reader'){
  invalidMode.value=false
  recovered.value=false
  requested.value=''
  view.value=preset(mode)
  revision.value++
  sheetRevision.value++
  history.replaceState({demo:1,route:{...view.value},scroll:[]},'','#'+mode)
}
function navigate(e:PopStateEvent){
  leaving=false
  const mode=modeFromHash()
  invalidMode.value=!mode
  requested.value=materialFromHash()
  if(!mode)return
  const prior=e.state
  const previewEntry=prior?.preview && prior.route && hrefFor(prior.route.scenario,requested.value)===location.hash
  if(prior?.demo!==1 || (!previewEntry && prior.route?.scenario!==mode)){
    recovered.value=false
    view.value=preset(mode)
    revision.value++
    sheetRevision.value++
    return
  }
  // A portal must not carry an original document into another page or demo scope.
  sheetRevision.value++
  if(prior.route.scenario!==view.value.scenario){
    revision.value++
    recovered.value=false
  }
  view.value={...prior.route}
  if(!requested.value)nextTick(()=>requestAnimationFrame(()=>{
    if(!requested.value)restore(prior.scroll,prior.key)
  }))
}
function shortcut(e:KeyboardEvent){
  if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey||e.target instanceof HTMLInputElement||
     document.querySelector('[role="dialog"],[role="menu"]')) return
  if(view.value.page==='spec')return
  e.preventDefault()
  if(view.value.page==='reader')reader.value?.openSearch()
  else book.value?.openSearch()
}
function back(){history.back()}
onMounted(()=>{window.addEventListener('popstate',navigate);window.addEventListener('keydown',shortcut)})
onBeforeUnmount(()=>{window.removeEventListener('popstate',navigate);window.removeEventListener('keydown',shortcut)})
</script>
<template>
 <main class="workspace">
   <div v-if="invalid" class="blank panel"><TriangleAlert/><h2>未找到这个演示场景</h2><Button @click="reset(invalidMode?'reader':view.scenario)">{{invalidMode?'返回需求与验收':'返回当前场景'}}</Button></div>
   <template v-else>
    <header class="mast">
      <img :src="diamond" alt="" class="project-icon"/>
      <div class="title-group">
        <div class="trail"><span>工作台</span><ChevronRight/><span>规格管理</span><ChevronRight/><strong>医疗 SCRM 一期 MVP 主规格</strong></div>
        <div class="location"><b>pd-spec</b><i/> <code>{{origin}}</code><CopyText :text="origin" label="复制规格路径"/></div>
      </div>
      <div class="tools">
       <span class="mock-label">模拟数据</span>
       <DropdownMenu>
        <DropdownMenuTrigger as-child><Button variant="outline" size="sm" aria-label="切换演示场景" class="scenario-control"><SlidersHorizontal/><span>{{view.scenario==='reader'?'演示场景':modes[view.scenario]}}</span><ChevronDown/></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" :side-offset="5" class="scenarios">
         <DropdownMenuLabel>原型演示 · 模拟数据</DropdownMenuLabel>
         <DropdownMenuItem v-for="(label,key) in modes" :key="key" @select="reset(key)">{{label}}<Check v-if="key===view.scenario"/></DropdownMenuItem>
        </DropdownMenuContent>
       </DropdownMenu>
       <Button variant="ghost" size="icon-sm" title="重置当前演示场景" aria-label="重置当前演示场景" @click="reset(view.scenario)"><RotateCcw/></Button>
      </div>
    </header>
    <!-- Keep controlled tabs in manual mode. Only a completed click (including Enter/Space) activates a tab. -->
    <Tabs :key="revision" class="desk" :model-value="view.page" activation-mode="manual" :unmount-on-hide="false">
      <TabsList class="nav" aria-label="规格内容">
        <TabsTrigger v-for="p in pages" :key="p[0]" :value="p[0]" :data-key="'nav'+p[0]" @click="page(p[0])"><component :is="p[2]"/>{{p[1]}}</TabsTrigger>
      </TabsList>
      <TabsContent value="spec"><Spec :mode="view.scenario" @material="showMaterial" :anchor="view.source" :return-label="view.back" :active="view.page==='spec'" @open="id=>pick(id,true)" @back="back"/></TabsContent>
      <TabsContent value="evidence"><Playback ref="book" @material="showMaterial" :view="view" @set="update" @back="back" @open="(...args)=>sheet?.show(...args)"/></TabsContent>
      <TabsContent value="reader"><Reader ref="reader" :view="view" @directory="directory=>update({directory})" @query="q=>update({q})" @pick="pick" @back="back" @locate="locate" @verify="check" @basis="check('FR-03',true)"/></TabsContent>
    </Tabs>
    <MaterialSheet v-if="material" :key="view.scenario+material" :id="material" :failure="view.scenario==='multi' && material==='contacts' && !recovered" @recovered="recovered=true"
      :from="view.page==='spec'?'规格':view.page==='reader'?'需求与验收':'Playbook'" @close="closeMaterial"/>
    <RecordSheet v-if="view.page==='evidence' && view.scenario!=='summary'" :scope="view.scope" :key="sheetRevision" ref="sheet"/>
   </template>
 </main>
</template>
