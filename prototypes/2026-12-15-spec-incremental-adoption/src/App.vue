<script setup lang="ts">
import { computed, nextTick, onUnmounted, provide, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { CircleCheck, X, Search } from '@lucide/vue'
import ReaderFind from '@/components/ReaderFind.vue'
import WorkbenchTopBar from '@/components/WorkbenchTopBar.vue'
import WorkbenchRail from '@/components/WorkbenchRail.vue'
import WorkbenchProjectRail from '@/components/WorkbenchProjectRail.vue'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import icon from '@/assets/project-icons/diamond.png'
import { useScenario, panels, type Panel } from './useScenario'
import Home from './Home.vue'
import SpecDetail from './SpecDetail.vue'
import Catalog from './Catalog.vue'

const model=useScenario()
const {scene,s,readonly,navigate,notice,storageProblem,stale,conflicted,reset}=model
provide('model',model)
const route=useRoute()
const router=useRouter()
const small=useMediaQuery('(max-width: 719px)')
const mini=ref(true)
const collapsed=computed(()=>small.value || mini.value)
const project={name:'患者服务',id:'patient',rootPath:'患者服务',active:true}
const titles: Record<string,string>={workbench:'工作台',specs:'规格管理',projects:'产品工程',wiki:'知识库','merge-requests':'PR/MR',issues:'Issues',bots:'Bot 工作区',settings:'本机设置'}
const section=computed(()=>route.path.split('/')[1])
const invalid=computed(()=>!Object.hasOwn(titles,section.value)||!['first','change','verify','done'].includes(String(route.query.demo)))
const detail=computed(()=>route.path.startsWith('/specs/'))
const showProjects=computed(()=>!['bots','settings'].includes(section.value))
const crumbs=computed(()=>detail.value?[{label:'规格管理',to:model.backTo('/specs')},{label:project.name,to:'/projects/patient'}]:[])
const title=computed(()=>detail.value?'患者管理':titles[section.value]||'工作台')
const resetDialog=ref(false), searching=ref(false), search=ref('')
const main=ref<HTMLElement>()
const result=computed(()=>Object.entries(panels).filter(([,label])=>('患者管理 '+label).includes(search.value.trim())))
const reload=()=>location.reload()
const openSearch=()=>{search.value='';searching.value=true}
const closeSearch=(key:Panel)=>{searching.value=false;navigate(key)}
function keypress(e:KeyboardEvent) {
  if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!document.querySelector('[role=dialog]')) {e.preventDefault();openSearch()}
}
window.addEventListener('keydown',keypress)
onUnmounted(()=>window.removeEventListener('keydown',keypress))
provide('showReset',()=>{resetDialog.value=true})
provide('role',(role:typeof model.role.value)=>{
  model.role.value=role
  if (readonly.value && route.query.draft) navigate('scope','',true)
  notice.value=model.reviewer.value?'业务验收人 · 仅可签收或退回 AC-11。':readonly.value?'只读成员视角 · 仅展示公开信息，决定和验收由有权成员处理。':'已切换为本轮负责人和验收人。'
})
watch(()=>[route.path,scene.value,route.query.tab,route.query.draft],async(state,prev)=>{
  if(prev && state.every((v,i)=>v===prev[i])) return
  await nextTick()
  main.value?.scrollTo(0,0)
  document.title=title.value+' · YSS 工作台离线演示'
},{immediate:true})
watch(notice,(v,_,cleanup)=>{ if(v){ const timeout=setTimeout(()=>{notice.value=''},4500);cleanup(()=>clearTimeout(timeout)) } })
const projectLink=()=>({path:section.value==='projects'?'/projects/patient':'/'+section.value,query:{project:'patient'}})
</script>
<template>
  <TooltipProvider :delay-duration="350">
    <div class="app-shell" :data-rail-collapsed="collapsed" :data-project-rail-compact="small" :data-project-rail-visible="showProjects">
      <a class="skip-link" href="#main" @click.prevent="main?.focus()">跳到主内容</a>
      <ReaderFind/>
      <WorkbenchTopBar :rail-collapsed="collapsed" :can-toggle-rail="!small" :conversation-workspace="false"
        :current-title="title" :breadcrumbs="crumbs" :current-project-path="detail?'患者服务':undefined" :current-project-name="project.name"
        :show-refresh="true" :refresh-busy="false" :refresh-disabled="false" :is-custom-data-dir="false"
        :refresh-reminders="async()=>{}" :retry-drafts="()=>{}" @toggle-rail="mini=!mini" @refresh="reload" @open-command-palette="openSearch"/>
      <WorkbenchRail :collapsed="collapsed" :can-toggle="!small" :show-refresh="false" :refresh-busy="false"
        :refresh-disabled="false" :terminal-visible="false" @toggle-collapse="mini=!mini" @refresh="reload"/>
      <WorkbenchProjectRail v-if="showProjects" :recent-projects="[project]" :current-project="detail||route.query.project||route.path==='/projects/patient'?project:undefined"
        :icon-for="()=>({src:icon})" :target-for="projectLink" :compact="small" :loading="false" :error="false"/>
      <main id="main" class="main">
        <div v-if="storageProblem" role="alert" class="notice warning">此窗口不能保存到浏览器，刷新后变化可能丢失。</div>
        <div v-if="stale.size" role="alert" class="notice warning">{{conflicted?'另一窗口已更改本场景，暂停写入。':'另一窗口已更新其他场景，重置已暂停。'}}请复制要保留的输入，再刷新查看。</div>
        <div ref="main" class="workbench-view loading-region-scroll" tabindex="-1">
          <div v-if="invalid" class="panel blank" role="alert">未找到这个演示场景或页面。<Button @click="model.choose('change')">打开增量变更</Button></div>
          <Home v-else-if="section==='workbench'" :model="model"/>
          <SpecDetail v-else-if="detail" :model="model" :key="scene"/>
          <Catalog v-else :model="model" :section="section" :title="title" :key="section"/>
        </div>
        <footer v-if="section!=='workbench'" class="page-footer">离线演示 · 患者服务　{{s.version?'采用版 V'+s.version:'尚未采用'}}　{{model.reviewer.value?'业务验收人 · AC-11':readonly?'只读成员':'负责人'}}</footer>
      </main>
      <div v-if="notice && !conflicted" role="status" class="feedback"><CircleCheck/>{{notice}}<Button variant="ghost" size="icon" aria-label="收起操作结果" @click="notice=''"><X/></Button></div>
      <Dialog v-model:open="resetDialog"><DialogContent><DialogHeader><DialogTitle>重置全部演示场景？</DialogTitle><DialogDescription>仅清除本原型的四组模拟数据和个人草稿。不会修改实际工作台。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" @click="resetDialog=false">取消</Button><Button :disabled="!!stale.size" @click="resetDialog=false;reset()">重置全部</Button></DialogFooter></DialogContent></Dialog>
      <Dialog v-model:open="searching"><DialogContent><DialogHeader><DialogTitle>搜索工作台</DialogTitle><DialogDescription>离线演示仅提供患者服务工程和规格详情。</DialogDescription></DialogHeader>
        <Input v-model="search" aria-label="搜索规格与页签" placeholder="搜索规格与页签" @keydown.enter="result.length && closeSearch(result[0][0] as Panel)"/>
        <div class="stack tight"><Button v-if="'患者服务'.includes(search)" variant="ghost" @click="searching=false;router.push('/projects/patient')">产品工程 · 患者服务</Button>
          <Button v-for="[id,label] of result" :key="id" variant="ghost" @click="closeSearch(id as Panel)"><Search/>患者管理 · {{label}}</Button>
          <p v-if="!result.length && !'患者服务'.includes(search)">没有匹配项</p></div>
      </DialogContent></Dialog>
    </div>
  </TooltipProvider>
</template>
