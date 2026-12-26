<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Bot, CheckCheck, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Clock3, FileText, FlaskConical, History, Inbox, ListChecks, Pause, Play, RotateCcw, Search, ShieldCheck, Square, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../../ui/src/components/ui/collapsible'
import Choice from '../Choice.vue'
import { preserveOutsideFocus } from '@/appearance/focus'
import { clauses, requirements, type Clause } from './sample'
import { cases, examples, usePilot } from './usePilot'
import { useScope } from './useScope'
import { useProgress, progressOnly } from './useProgress'
import Decision from './Decision.vue'

const pilot = usePilot()
const { groups, recordGroup, highlights, breakdown, effects, concluded, total } = useProgress(pilot)
const deferred = ref<string[]>([])

const { scenario, linked, unit, stage, active, offline, offlineRows, paused, passed, count, human, waiting, moving, completed,
  outcome, label, alert, init, start, approve, halt, resume } = pilot
const tabs = [
  { title:'需求与验收', icon:ListChecks }, { title:'执行记录', icon:History }, { title:'需要我决定', icon:Inbox },
]
const tab = ref(0)
const query = ref('')
const current = ref('FR-01')
const mobileList = ref(false)
const { selected, preparing, setupRequest, reserved, available, chosen, relevant, outside,
  hiddenCount, selectionTasks, packet, checked, origin, pending, candidates, filteredOut,
  skipped, already, reasons, assignment, toggle, tick, preview, resetScope } = useScope(pilot, query)
const setupNeeded = computed(()=>scenario.value==='setup'&&!linked.value)
const decisionCount = computed(()=>waiting.value.length+Number(setupRequest.value.length>0))
const demoCount = computed(()=>clauses.filter(c=>stage(c)==='demo').length)
const demoPending = computed(()=>pending.value.filter(progressOnly).length)
const matched = computed(()=>{
  const term=query.value.trim().toLowerCase()
  return requirements.filter(r=>[r.id,r.title,...forFr(r.id).flatMap(c=>[c.id,c.title])].some(field=>field.toLowerCase().includes(term)))
})
const forFr=(fr:string)=>clauses.filter(c=>c.refs.includes(fr))
watch(matched,items=>{
  if(query.value && items.length && !items.some(r=>r.id===current.value)){
    current.value=items[0].id
    pane.value?.scrollTo({top:0})
  }
})
const fr=computed(()=>requirements.find(r=>r.id===current.value)!)
const rows=computed(()=>forFr(current.value))
const tasks=computed(()=>Array.from(new Set(rows.value.flatMap(c=> (unit(c)?.task ?? c.work) ? [unit(c)?.task ?? c.work] : []))))
const remaining=computed(()=>rows.value.filter(available))
const covered=computed(()=>rows.value.filter(reserved))
const matchesHere=computed(()=>remaining.value.filter(relevant))
const partialSearch=computed(()=>query.value.trim() && matchesHere.value.length!==remaining.value.length)
const held=computed(()=>rows.value.filter(offline))
const pausable=computed(()=>rows.value.filter(c=>active(c)||offline(c)))
const progress=computed(()=>highlights(rows.value))
const demoRemaining=computed(()=>remaining.value.filter(progressOnly).length)
const pausedHere=computed(()=>rows.value.filter(c=>stage(c)==='pause'))
const allPaused=computed(()=>clauses.filter(c=>stage(c)==='pause').length)
const allStopped=computed(()=>clauses.filter(c=>stage(c)==='stop').length)
const stopped=computed(()=>rows.value.filter(c=>stage(c)==='stop'))
const wholeSelected=computed(()=>remaining.value.every(c=>selected.value.includes(c.id)))

const openQuestion=computed(()=>rows.value.find(c=>stage(c)==='wait'))
const showDecision=computed(()=>openQuestion.value && !deferred.value.includes(openQuestion.value.id))
const mixed=computed(()=>!!(openQuestion.value||covered.value.length||pausable.value.length||pausedHere.value.length||stopped.value.length))
const allDone=computed(()=>rows.value.every(concluded))
const expandedAll=computed(()=>rows.value.every(c=>expand.value.includes(c.id)))
function expandChecks(){
  const ids=rows.value.map(c=>c.id)
  expand.value=expandedAll.value?expand.value.filter(id=>!ids.includes(id)):[...new Set([...expand.value,...ids])]
}
const summary=computed(()=>{
  if (chosen.value.length && !mixed.value && !allDone.value) {
    const n=chosen.value.filter(c=>c.refs.includes(current.value)).length
    return ['已选 '+chosen.value.length+' 条，本需求包含 '+n+' 条','可继续跨需求勾选。在上方核对已选条款，确认前不会启动 Bot。']
  }
  if (setupNeeded.value && covered.value.length) {
    return ['待确认工程与验收方式', '本需求有 '+covered.value.length+' 条已列入准备清单。Bot 尚未启动。'+
      (remaining.value.length?'另有 '+remaining.value.length+' 条可加入。':'确认准备后，Bot 会自动开始验收。')]
  }
  if (setupNeeded.value) return ['目前只关联了规格工程','先查这 '+remaining.value.length+' 条的任务和证据。'+
    (setupRequest.value.length?'本次可合并到已有准备清单，确认前不会启动 Bot。':'缺少工程或验收环境时，工作台会给出准备建议。无需填写文件路径。')]
  if (openQuestion.value) return [openQuestion.value.title+' · 已暂缓决定',
    openQuestion.value.id+' 仍为'+outcome(openQuestion.value)+'。没有授予新的权限，准备好后可继续处理。']
  if (progress.value) return progress.value
  if (demoRemaining.value) {
    const checked=remaining.value.length-demoRemaining.value
    return [checked?'本次核验 '+checked+' 条，另 '+demoRemaining.value+' 条仅演示进度':'本需求仅演示推进过程',
      remaining.value.map(c=>c.id+(progressOnly(c)?' 缺少依据，保留未验证':' 将核对实测依据')).join('。')+'。']
  }
  const prior=[...new Set(remaining.value.flatMap(c=>c.work?['#'+c.work]:[]))]
  const note=prior.length?'沿用任务 '+prior.join('、')+'。':''
  return [linked.value?'Bot 可接手 '+remaining.value.length+' 条验收':'先核对 '+remaining.value.length+' 条验收的范围',
    note+(linked.value?'先查已有依据，只补测缺少的场景。修改代码需另行确认。':'已找到桌面端、移动端和后端。确认后先核查再补测，不修改源代码。')]
})
function assignmentForRow(c:Clause){
  if(reserved(c)) return '待确认准备 · 尚未派发'
  if(unit(c)?.reused) return '复用已有复核依据'
  if(passed(c)) return '独立复核通过'
  if(unit(c)?.written && !passed(c)) return label(c)+' · 本机已写回，待复验'
  return label(c)
}
const expand=ref<string[]>([])
const panel=ref<'start'|'stop'|'scope'|'evidence'|'restart'>('scope')
const opened=ref(false)
const stopSnapshot=ref<string[]>([])
const stopChanged=computed(()=>packet.value.some((c,i)=>stage(c)!==stopSnapshot.value[i]))
const scopeTitle=ref('')
const record=computed(()=>packet.value[0])
const single=computed(()=>record.value && unit(record.value))
const invalid=ref('')
const source=ref<HTMLElement|null>(null)
const pane=ref<HTMLElement|null>(null)
const goTo=ref('')
const focusedClause=(id:string)=>document.querySelector<HTMLElement>('[data-clause="'+id+'"]')
function focusResult(id:string){
  const el=focusedClause(id)
  if(el && el.getClientRects().length) {
    el.focus({preventScroll:true})
    el.scrollIntoView({block:'nearest'})
  } else document.querySelector<HTMLElement>('.page-view h2,.focus-pane h2')?.focus()
}
function toggleGroup(){const add=!wholeSelected.value;remaining.value.forEach(c=>toggle(c,add))}
function choose(id:string){
  if(!matched.value.some(r=>r.id===id)) query.value=''
  const fromList=mobileList.value
  current.value=id;tab.value=0;mobileList.value=false
  nextTick(()=>{
    pane.value?.scrollTo({top:0})
    if(matchMedia('(max-width:719px)').matches){
      window.scrollTo({top:0})
      if(fromList && !opened.value) focusResult('')
    }
  })
}
function searchFocus(){
  nextTick(()=>document.querySelector<HTMLInputElement>('.searchbox input')?.focus())
}
function openList(){
  mobileList.value=true
  searchFocus()
}
function clearQuery(){
  query.value=''
  searchFocus()
}
function clearSelection(){
  selected.value=selected.value.filter(id=>preparing.value.includes(id))
  nextTick(()=>{
    if(mobileList.value || !matched.value.length) searchFocus()
    else focusResult('')
  })
}
function switchTab(i:number){
  tab.value=i
  mobileList.value=false
  if(!opened.value) nextTick(()=>{
    if(document.activeElement===document.body) focusResult('')
  })
}
function reset(key:string){
  invalid.value=Object.hasOwn(cases,key)?'':key
  init(invalid.value?'first':key)
  groups.value=[];deferred.value=[]
  resetScope();opened.value=false;goTo.value='';expand.value=[];query.value='';choose('FR-01')
}
const hashKey=()=>location.hash.slice(1)||'first'
function change(key:string){
  if(!key || !Object.hasOwn(cases,key)) return
  if(key===hashKey()) reset(key)
  else location.hash=key
}
function fromHash(){reset(hashKey())}
onMounted(()=>{fromHash();window.addEventListener('hashchange',fromHash)})
onUnmounted(()=>window.removeEventListener('hashchange',fromHash))
function show(type:typeof panel.value,list:Clause[],name:string){
  goTo.value=''
  source.value=document.activeElement instanceof HTMLElement?document.activeElement:null
  panel.value=type
  if(type!=='start') packet.value=[...new Set(list)]
  stopSnapshot.value=type==='stop'||type==='restart'?list.map(stage):[]
  scopeTitle.value=name;opened.value=true
}
function restore(e:Event){
  if(preserveOutsideFocus(e))return
  e.preventDefault()
  if(goTo.value){
    focusResult(goTo.value)
    goTo.value=''
    return
  }
  const el=source.value
  if(el && el.isConnected && !el.matches(':disabled') && el.getClientRects().length) el.focus({preventScroll:true})
  else document.querySelector<HTMLElement>('.pages [aria-pressed=true]')?.focus({preventScroll:true})
}
function delegate(list:Clause[],name:string,from:typeof origin.value='requirement'){
  if(from==='requirement' && !query.value.trim() && (linked.value || setupNeeded.value) && !setupRequest.value.length) {
    launch(list)
    return
  }
  preview(list,from)
  show('start',list,name)
}
function fromTask(list:Clause[],number:number){
  if(!list.some(available)) return switchTab(2)
  delegate(list,'接续任务 #'+number,'task')
}
function present(list:Clause[]){
  const preferred=list.find(c=>c.refs.includes(current.value) && relevant(c)) ?? list.find(relevant) ?? list[0]
  const target=preferred.refs.includes(current.value) && matched.value.some(r=>r.id===current.value)
    ? current.value : preferred.refs.find(id=>matched.value.some(r=>r.id===id)) ?? preferred.refs[0]
  if(!relevant(preferred)) query.value=''
  choose(target)
  return preferred.id
}
function launch(list:Clause[]){
  const eligible=list.filter(available)
  if(!eligible.length)return
  if(setupNeeded.value){
    preparing.value=[...new Set([...preparing.value,...eligible.map(c=>c.id)])]
    if(opened.value) goTo.value='decision'
    switchTab(2)
    opened.value=false
    return
  }
  start(eligible)
  recordGroup(eligible)
  selected.value=selected.value.filter(id=>!eligible.some(c=>c.id===id))
  const first=present(eligible)
  if(opened.value) goTo.value=first
  else nextTick(()=>focusResult(first))
  opened.value=false
}
function prepare(){
  const list=setupRequest.value
  preparing.value=[]
  linked.value=true
  launch(list)
}
function removePreparation(c:Clause){
  if(preparing.value.length<2) return
  preparing.value=preparing.value.filter(id=>id!==c.id)
  nextTick(()=>document.querySelector<HTMLElement>('.question .range-open')?.focus())
}
function returnToRequest(withdraw=false){
  const list=setupRequest.value
  if(withdraw) preparing.value=[]
  const first=present(list)
  nextTick(()=>focusResult(first))
}
function locate(c:Clause){
  present([c])
  nextTick(()=>focusResult(c.id))
}
function answer(c:Clause,allow=true){
  if(stage(c)!=='wait')return
  deferred.value=deferred.value.filter(id=>id!==c.id)
  if(allow) approve(c)
  else deferred.value.push(c.id)
  locate(c)
}
function reveal(c:Clause){
  deferred.value=deferred.value.filter(id=>id!==c.id)
  present([c])
  nextTick(()=>document.querySelector<HTMLElement>('.decision.embedded h3')?.focus())
}
function restart(){
  if(stopChanged.value || packet.value.some(c=>stage(c)!=='stop'))return
  resume(packet.value)
  opened.value=false
}
function pausedOnly(list:Clause[]){
  resume(list.filter(c=>stage(c)==='pause'))
}
function detail(c:Clause){ show('evidence',[c],c.id+' '+c.title) }
function stopNow(){
  if(stopChanged.value)return
  deferred.value=deferred.value.filter(id=>!packet.value.some(c=>id===c.id))
  halt(packet.value,true)
  opened.value=false
}
const actionTitle=computed(()=>panel.value==='stop'?'停止推进':panel.value==='restart'?'核对恢复范围':panel.value==='start'?'核对本次委托':panel.value==='scope'?'工程与权限':scopeTitle.value)
const projectRoles=['桌面交互与保存','移动交互与保存','校验、持久化与留痕']
</script>
<template>
<div class="pilot">
  <div class="topline">
    <div class="brand"><img src="../images/blue.webp" alt="">pd-spec <ChevronRight/> <b>任务</b></div>
    <div class="sim"><FlaskConical/> 本地模拟</div>
    <Choice :model-value="scenario" :options="cases" label="切换模拟场景" @update:model-value="change"/>
    <Button variant="ghost" @click="reset(scenario)" aria-label="重置当前场景"><RotateCcw/>重置</Button>
  </div>
  <div v-if="invalid" class="invalid" role="alert">找不到该模拟场景。<Button variant="outline" @click="change('first')">返回首次接手</Button></div>
  <template v-else>
  <nav class="pages" aria-label="任务视图">
    <Button v-for="(item,i) in tabs" :key="item.title" variant="ghost" :aria-pressed="tab===i" @click="switchTab(i)">
      <component :is="item.icon"/>{{item.title}}<span v-if="i!==1">{{i===0?requirements.length:decisionCount}}</span>
    </Button>
  </nav>
  <div class="scopebar">
    <div>
      <div class="version"><h1>医疗 SCRM 一期 MVP 主规格</h1><span>本版 · 6375c2c3dfdd</span></div>
      <div class="summaryline" aria-live="polite">
        <b>{{completed.length}} / {{clauses.length}} 条验收通过</b>
        <div class="meter" aria-hidden="true"><i :style="{width:completed.length/clauses.length*100+'%'}"/></div>
        <span>Bot 推进中 {{moving.length}} 条</span>
        <span v-if="offlineRows.length">等待环境 {{offlineRows.length}} 条</span>
        <span v-if="allPaused">已暂停 {{allPaused}} 条</span>
        <span v-if="allStopped">已停止 {{allStopped}} 条</span>
        <span v-if="decisionCount" class="amber">待你决定 {{decisionCount}} 项</span>
        <span v-if="demoCount" class="quiet">另 {{demoCount}} 条仅演示进度，未验证</span>
      </div>
    </div>
    <div class="tools">
      <Button variant="ghost" @click="show('scope',[], '工程与权限')"><ShieldCheck/>工程与权限</Button>
      <Button v-if="tab===0 && clauses.some(available)" variant="outline" @click="delegate(clauses,'本版未完成项','edition')">推进本版未完成项<ChevronRight/></Button>
    </div>
  </div>
  <div class="selection-bar" v-if="tab===0 && chosen.length">
    <div aria-live="polite"><b>已选 {{chosen.length}} 条</b><span v-if="hiddenCount" class="amber">筛选外 {{hiddenCount}} 条</span><span>关联工作 {{selectionTasks}} 项</span></div>
    <div class="tools">
      <Button variant="ghost" @click="clearSelection">清空选择</Button>
      <Button variant="default" @click="delegate(chosen,'所选验收条件','selection')">核对已选 {{chosen.length}} 条<ChevronRight/></Button>
    </div>
  </div>
  <div v-if="tab===0" class="layout" :class="{'show-list':mobileList}">
    <aside class="requirements">
      <div class="searchbox"><Search/><Input v-model="query" aria-label="搜索需求或验收条件" placeholder="搜需求、验收或编号"/>
        <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="clearQuery"><X/></Button>
      </div>
      <div class="list-head"><span>需求 · {{matched.length}} 项</span><span>已通过 / 关联</span></div>
      <div class="fr-list">
        <Button v-for="r in matched" :key="r.id" variant="ghost" :aria-pressed="current===r.id" @click="choose(r.id)">
          <small>{{r.id}}</small><span>{{r.title}}</span>
          <CircleAlert v-if="forFr(r.id).some(c=>stage(c)==='wait'||reserved(c))" class="amber" aria-label="待决定"/>
          <Clock3 v-else-if="forFr(r.id).some(offline)" class="quiet" aria-label="等待环境"/>
          <Pause v-else-if="forFr(r.id).some(paused) && !forFr(r.id).some(active)" class="quiet" aria-label="已暂停或停止"/>
          <Clock3 v-else-if="forFr(r.id).some(active)" class="green" aria-label="推进中"/>
          <CircleCheck v-else-if="forFr(r.id).every(passed)" class="green" aria-label="已通过"/>
          <small class="frac">{{count(forFr(r.id))}}/{{forFr(r.id).length}}</small>
        </Button>
        <p v-if="!matched.length" class="quiet">没有匹配需求。请清空搜索或改用验收编号。</p>
      </div>
    </aside>
    <section v-if="!matched.length" class="empty focus-pane">
      <p>没有匹配的需求，已保留原选择。</p>
      <Button variant="outline" @click="clearQuery">显示全部需求</Button>
    </section>
    <section v-else class="focus-pane" ref="pane">
      <Button variant="ghost" class="mobile-back" @click="openList">查看需求 · {{matched.length}} 项 <ChevronDown/></Button>
      <div class="eyebrow"><FileText/>{{fr.id}} <span v-if="tasks.length">关联任务 {{tasks.map(n=>'#'+n).join('、')}}</span></div>
      <div class="section-title"><h2 tabindex="-1">{{fr.title}}</h2><span>{{count(rows)}} / {{rows.length}} 条已通过</span></div>
      <p class="goal">{{fr.goal}}</p>
      <Decision v-if="openQuestion && showDecision" inline :clause="openQuestion" :task="unit(openQuestion).task" :request="alert"
        @allow="answer(openQuestion)" @defer="answer(openQuestion,false)" @proof="detail(openQuestion)" @stop="show('stop',[openQuestion],openQuestion.title)"/>
      <div v-else class="next-block" :class="{attention:openQuestion||covered.length,standby:held.length||stopped.length||pausedHere.length}">
        <div class="advice">
          <div class="bot-mark"><CircleCheck v-if="rows.every(passed)"/><Clock3 v-else-if="held.length"/><Bot v-else/></div>
          <div aria-live="polite"><b>{{summary[0]}}</b><p>{{summary[1]}}</p></div>
        </div>
        <div v-if="!chosen.length || mixed || allDone" class="inline-actions">
          <Button v-if="covered.length" variant="default" @click="switchTab(2)">查看准备清单<ChevronRight/></Button>
          <Button v-else-if="openQuestion" variant="outline" @click="reveal(openQuestion)">继续决定</Button>
          <template v-else-if="pausable.length">
            <Button variant="outline" @click="halt(pausable)"><Pause/>暂停 {{pausable.length}} 条</Button>
            <Button variant="ghost" @click="show('stop',pausable,fr.title)"><Square/>停止</Button>
          </template>
          <Button v-else-if="allDone" variant="outline" @click="expandChecks"><CheckCheck/>{{expandedAll?'收起验收明细':'展开验收明细'}}</Button>
          <Button v-else-if="!mixed && !chosen.length" variant="default" @click="delegate(rows,fr.id+' '+fr.title)">
            <Bot/>{{query.trim()?'核对本需求范围':setupRequest.length?'加入准备清单':setupNeeded?'先核查并准备验收':'让 Bot 推进并验收'}}<span v-if="remaining.length!==rows.length">余下 {{remaining.length}} 条</span>
          </Button>
          <Button v-if="pausedHere.length" variant="outline" @click="pausedOnly(pausedHere)"><Play/>继续已暂停的 {{pausedHere.length}} 条</Button>
          <Button v-if="stopped.length" variant="outline" @click="show('restart',stopped,fr.title)">核对已停止的 {{stopped.length}} 条</Button>
          <Button v-if="partialSearch && matchesHere.length && !chosen.length" variant="outline" @click="delegate(matchesHere,'搜索命中的验收条件','selection')">仅核对命中 {{matchesHere.length}} 条</Button>
          <Button v-if="!chosen.length" variant="ghost" @click="switchTab(1)">{{total?'查看执行记录':'查看已有工作'}}<ChevronRight/></Button>
        </div>
      </div>
      <div class="other-work" v-if="mixed && !chosen.length && remaining.length">
        <span>另有 {{remaining.length}} 条尚未委托{{demoRemaining?'，其中 '+demoRemaining+' 条仅演示进度':''}}。</span>
        <Button variant="outline" @click="delegate(remaining,fr.id+' 尚未委托的条件','selection')">{{covered.length?'追加':'推进余下'}} {{remaining.length}} 条</Button>
      </div>
      <div class="section-title checks-title"><h3>验收条件 <span>{{rows.length}}</span></h3>
        <Button variant="ghost" v-if="remaining.length" @click="toggleGroup()"> {{wholeSelected?'取消本组选择':'选中本组待接手项'}} </Button>
      </div>
      <div v-for="c in rows" :key="c.id" class="check-line">
        <Checkbox v-if="available(c)" :aria-label="'选择 '+c.id" :model-value="selected.includes(c.id)" @update:model-value="toggle(c,$event===true)"/>
        <Clock3 v-else-if="offline(c)" class="quiet"/><Pause v-else-if="stage(c)==='pause'" class="quiet"/><Square v-else-if="stage(c)==='stop'" class="quiet"/>
        <FileText v-else-if="stage(c)==='demo'" class="quiet"/><CircleAlert v-else-if="reserved(c)" class="amber"/><CircleCheck v-else-if="passed(c)" class="green"/><CircleAlert v-else-if="stage(c)==='wait'" class="amber"/><Clock3 v-else class="green"/>
        <Collapsible :open="expand.includes(c.id)" @update:open="expand=$event?[...expand,c.id]:expand.filter(id=>id!==c.id)">
          <CollapsibleTrigger as-child>
            <Button variant="ghost" class="ac-row" :data-clause="c.id"><small>{{c.id}}</small><b>{{c.title}}</b>
              <span class="result" :class="{green:passed(c),amber:stage(c)==='wait'}">{{outcome(c)}}</span><ChevronDown :class="{turned:expand.includes(c.id)}"/></Button>
          </CollapsibleTrigger>
          <div class="meta"><span v-if="query.trim() && relevant(c)" class="match">命中</span>{{assignmentForRow(c)}}<span v-if="unit(c)||c.work"> · #{{unit(c)?.task??c.work}}</span>
            <span v-if="c.refs.length>1">　与 {{c.refs.filter(x=>x!==current).join('、')}} 共享，仅核查一次</span>
          </div>
          <CollapsibleContent class="points">
            <p v-if="passed(c)" class="observation">{{unit(c).events.at(-1)?.body}}</p>
            <b>核查要点</b>
            <ul><li v-for="point in c.checks" :key="point">{{point}}</li></ul>
            <div class="inline-actions">
              <Button v-if="unit(c)" variant="outline" @click="detail(c)">查看过程与依据</Button>
              <Button v-else-if="available(c)" variant="outline" @click="delegate([c],c.id+' '+c.title,'selection')">只委托这一条</Button>
              <Button v-for="id in c.refs.filter(x=>x!==current)" :key="id" variant="ghost" @click="choose(id)">查看 {{id}}<ChevronRight/></Button>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <p class="footnote">勾选可跨需求合并委托。共享条款在本版只计一次。</p>
    </section>
  </div>
  <section v-else-if="tab===1" class="page-view">
    <div class="section-title"><h2 tabindex="-1">Bot 执行记录</h2><span>本版已启动 {{groups.length}} 次 · {{total}} 条验收</span></div>
    <div v-if="setupRequest.length" class="request-pending">
      <span>已收到 {{setupRequest.length}} 条委托，等待确认准备。Bot 尚未启动。</span>
      <Button variant="outline" @click="switchTab(2)">查看准备清单</Button>
    </div>
    <div v-else-if="!total" class="empty"><Bot/><b>本版还没有 Bot 执行记录</b><p>人工跟进的任务列在下方。交给 Bot 后，可在此查看每条验收的进度与证据。</p>
      <Button variant="outline" @click="switchTab(0)">返回需求与验收</Button>
    </div>
    <article v-for="group in groups" :key="group.number" class="request-group">
      <div class="group-title">
        <span>第 {{group.number}} 次委托</span>
        <h3>{{group.title}}</h3>
        <span>{{group.rows.length}} 条</span>
        <span class="group-status">{{breakdown(group.rows)}}</span>
      </div>
      <p v-if="effects(group.rows)" class="group-effects">{{effects(group.rows)}}。</p>
      <div v-for="c in group.rows" :key="c.id" class="work-line">
        <div>
          <Button class="jump" variant="ghost" :aria-label="'定位 '+c.id+' '+c.title" @click="locate(c)">{{c.title}}<ChevronRight/></Button>
          <p>{{c.id}} · 任务 #{{unit(c).task}} · {{outcome(c)}}</p>
        </div>
        <span :class="stage(c)==='wait'?'amber':paused(c)||offline(c)||stage(c)==='demo'?'quiet':'green'">{{assignmentForRow(c)}}</span>
        <div class="tools">
          <Button v-if="active(c)||offline(c)" variant="ghost" @click="halt([c])">暂停</Button>
          <Button v-if="stage(c)==='pause'" variant="ghost" @click="pausedOnly([c])">继续</Button>
          <Button v-if="stage(c)==='stop'" variant="outline" @click="show('restart',[c],c.title)">核对并恢复</Button>
          <Button v-if="stage(c)==='wait'" variant="outline" @click="reveal(c)">处理</Button>
          <Button v-if="!concluded(c)&&stage(c)!=='stop'" variant="ghost" @click="show('stop',[c],c.title)">停止</Button>
          <Button variant="outline" @click="detail(c)">过程与依据</Button>
        </div>
      </div>
    </article>
    <div class="section-title subhead"><h3>人工跟进</h3><span>{{human.length}} 项任务 · 只列仍由本人处理的条款</span></div>
    <div class="work-line" v-for="t in human" :key="t.number">
      <div><b>#{{t.number}}　{{t.rows[0].title}}{{t.rows.length>1?'等 '+t.rows.length+' 条':''}}</b>
        <p>我 · 人工　{{t.rows.map(c=>c.id).join('、')}}</p></div>
      <Button variant="outline" @click="fromTask(t.rows,t.number)">{{t.rows.some(available)?'让 Bot 接手':'查看待决定事项'}}</Button>
    </div>
    <p v-if="!human.length" class="footnote">没有仍在人工跟进的条款。</p>
  </section>
  <section v-else class="page-view">
    <div class="section-title"><h2 tabindex="-1">需要我决定</h2><span>{{decisionCount}} 项</span></div>
    <article v-if="setupRequest.length" class="question">
      <div class="eyebrow"><ShieldCheck/>{{setupRequest.length}} 条验收 · 共用一次准备</div>
      <h2>确认关联工程并启用隔离验收？</h2>
      <p>已核对本版任务和可见材料，缺少可用实测。原任务不变，Bot 尚未开始。</p>
      <p class="quiet" v-if="setupRequest.some(progressOnly)">其中 {{setupRequest.filter(progressOnly).length}} 条只演示进度，保留为未验证。</p>
      <Collapsible :default-open="setupRequest.length<=4">
        <CollapsibleTrigger as-child><Button variant="ghost" class="range-open">本次准备 · {{setupRequest.length}} 条<ChevronDown/></Button></CollapsibleTrigger>
        <CollapsibleContent class="outline-list">
          <div v-for="c in setupRequest" :key="c.id" class="prepare-item">
            <span><b>{{c.id}}　{{c.title}}</b><small>{{c.refs.join(' · ')}}{{c.work?'　沿用 #'+c.work:''}}</small></span>
            <Button v-if="setupRequest.length>1" variant="ghost" :aria-label="'从准备清单移除 '+c.id" @click="removePreparation(c)">移除</Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
      <div class="outline-list">
        <div><b>关联 3 个已核实的本机副本</b><small>scrm-frontend、scrm-frontend-mobile、scrm-backend，均只读。</small></div>
        <div><b>准备本机协作</b><small>创建私有频道，关联主责 Bot 和独立验收 Bot。关闭团队同步。</small></div>
        <div><b>启用隔离验收</b><small>使用本机受控检查模板及预置虚拟样本，逐条返回实测。无源码写入，不访问生产数据。</small></div>
      </div>
      <p class="quiet">只推进清单内的条款。可稍后决定并继续选取其他条款，撤回会清空本次清单并保留原任务。</p>
      <div class="inline-actions">
        <Button variant="default" @click="prepare">确认准备并继续</Button>
        <Button variant="outline" @click="returnToRequest()">稍后决定</Button>
        <Button variant="ghost" @click="returnToRequest(true)">撤回委托</Button>
      </div>
    </article>
    <div v-if="!decisionCount" class="empty"><Inbox/><b>当前没有需要你决定的事项</b>
      <p>{{!total?'尚未委托 Bot。可从需求开始，先核对已有工作。':offlineRows.length?'隔离环境恢复后 Bot 会自动补验，你无需做决定。':moving.length?'Bot 正在继续处理，可在执行记录查看进展。':allPaused||allStopped?'暂停或停止的条款会保留进度，直到你主动继续。':'可回到需求查看结果和其他未完成项。'}}</p>
      <Button v-if="total" variant="outline" @click="switchTab(1)">查看执行记录</Button>
      <Button variant="outline" @click="switchTab(0)">返回需求与验收</Button></div>
    <Decision v-for="c in waiting" :key="c.id" :clause="c" :task="unit(c).task" :request="alert"
      @allow="answer(c)" @defer="answer(c,false)" @proof="detail(c)" @stop="show('stop',[c],c.title)"/>
  </section>
  </template>
</div>
<Sheet v-model:open="opened">
  <SheetContent class="pilot-drawer" @close-auto-focus="restore">
    <div class="drawer-heading">
      <SheetTitle>{{actionTitle}}</SheetTitle>
      <SheetDescription>医疗 SCRM 一期 MVP · 6375c2c3dfdd<span>本地模拟</span></SheetDescription>
    </div>
    <div class="drawer-scroll">
      <template v-if="panel==='evidence' && record && single">
        <div class="section-title"><b>任务 #{{single.task}} · {{assignmentForRow(record)}}</b><span>{{outcome(record)}}</span></div>
        <div class="proof">
          <div v-for="(e,i) in single.events" :key="i"><b>{{e.title}}</b><p>{{e.body}}</p></div>
        </div>
        <h3>本条核查范围</h3>
        <ul><li v-for="text in record.checks" :key="text">{{text}}</li></ul>
        <p v-if="progressOnly(record)" class="quiet">这条只演示批量进度，未提供逐项实测或独立验收凭证。</p>
        <p v-else-if="passed(record)" class="quiet">受测组合 · {{scenario==='changed' && record.id==='AC-02'?'新副本 contact-next':single.written?'写回后副本':'原始副本'}} · 仅展示模拟结论，不构成真实凭证或业务签收。</p>
        <p v-else-if="outcome(record)==='未通过'" class="amber">已发现反例。保留未通过结论，直到修复并完成独立复验。</p>
        <p v-else class="quiet">实测或复核尚未完成，本条不计入通过。</p>
        <p v-if="record.work" class="quiet">原任务 #{{record.work}} 的负责人仍为本人。验收进度不自动关闭旧任务。</p>
      </template>
      <template v-else>
        <template v-if="panel==='start'||panel==='stop'||panel==='restart'">
          <h3>{{scopeTitle}}</h3>
          <p v-if="panel!=='start' && stopChanged" role="alert" class="amber">执行状态已变化，请返回查看最新结果。本次操作未生效。</p>
          <template v-if="panel==='start'">
            <p v-if="origin==='task'">原负责人仍是你。只接手本次勾选的条款，其他条款维持原分工。</p>
            <p v-if="origin==='task' && chosen.length" class="quiet">已带入本任务中勾选的 {{candidates.filter(c=>selected.includes(c.id)).length}} 条。其他任务的选择保留。</p>
            <p v-if="origin==='edition'" class="quiet">按本版全部条款核对，不限当前搜索或勾选。共享条款只计一次。</p>
            <div class="scope-count" aria-live="polite">
              <b>共 {{packet.length}} 条 · 本次{{setupNeeded?'核查':'接手'}} {{pending.length}} 条</b>
              <span v-if="skipped">未选 {{skipped}} 条</span>
              <span v-if="already">{{already}}</span>
            </div>
            <p v-if="demoPending" class="quiet">其中 {{demoPending}} 条只演示批量进度，仍为未验证。</p>
            <p class="amber" v-for="reason in reasons" :key="reason">{{reason}}</p>
            <p v-if="!pending.length" class="amber" role="status">请至少选一条可接手的验收条件。</p>
            <p v-if="preparing.length && pending.length" class="quiet">将加入已有的 {{preparing.length}} 条准备清单，合并后再确认。此步不会启动 Bot。</p>
            <div v-if="candidates.some(outside)" class="scope-filter">
              <span class="amber" aria-live="polite">含筛选外 {{filteredOut.length}} 条</span>
              <Button v-if="candidates.some(relevant)" variant="outline" :disabled="!filteredOut.length" @click="checked=checked.filter(id=>!filteredOut.some(c=>c.id===id))">仅保留筛选内已选项</Button>
              <span v-else class="quiet">全部候选均在搜索范围外，可逐条调整或取消。</span>
            </div>
          </template>
          <template v-else-if="!stopChanged">
            <p v-if="panel==='restart'">只恢复以下已停止的条款。将核对原任务和已有许可，缺少授权时重新等待决定。不会恢复其他条款。</p>
            <p v-else-if="packet.some(c=>stage(c)==='wait')">停止后撤下这条待办，保留当前验收结果和依据。本次不会执行申请中的操作。如需继续，恢复后会再次征求你的意见。</p>
            <p v-else>只停止下列条款，保留已有成果、已写回文件和历史记录。确认前原作业仍可继续。</p>
            <p v-if="effects(packet)" class="amber">{{effects(packet)}}。</p>
          </template>
          <Collapsible :key="scopeTitle" :default-open="panel!=='start'||packet.length<=4||origin==='task'||origin==='selection'||!!filteredOut.length">
            <CollapsibleTrigger as-child><Button variant="ghost" class="range-open">{{panel==='start'?'调整范围':'范围明细'}} · {{packet.length}} 条<ChevronDown/></Button></CollapsibleTrigger>
            <CollapsibleContent class="outline-list">
              <div v-for="c in packet" :key="c.id" class="scope-choice">
                <Checkbox v-if="panel==='start' && available(c)" :id="'scope-'+c.id" :aria-label="'本次纳入 '+c.id+' '+c.title"
                  :model-value="checked.includes(c.id)" @update:model-value="tick(c,$event===true)"/>
                <label :for="panel==='start'&&available(c)?'scope-'+c.id:undefined">
                  <b>{{c.id}}　{{c.title}}</b>
                  <small>{{c.refs.join(' · ')}}　{{assignment(c)}}<span v-if="panel==='start'&&query.trim()" :class="outside(c)?'amber':'green'">　{{outside(c)?'筛选外':'命中'}}</span></small>
                </label>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </template>
        <template v-if="panel==='scope'">
          <h3>{{linked?'已关联工程':'推荐关联的工程'}} · 3 个</h3>
          <p>pd-spec 只提供规格。主责 Bot 按验收条件核对相关工程。</p>
          <div class="outline-list">
            <div v-for="([name,repo],i) in examples" :key="repo">
              <b>{{name}}　{{repo}}</b><small>{{projectRoles[i]}}</small>
            </div>
          </div>
          <h3>执行与权限</h3>
          <p>主责 Bot 先查现有实现，独立验收 Bot 复核实测结果。隔离检查仅使用已许可的预置虚拟样本。额外新增测试记录或修改源码需单独确认。</p>
          <p class="quiet">仅限本机。本次不会提交、推送或部署。关联工程不会授予写入权限。</p>
          <p class="quiet">本地模拟。{{setupNeeded?'尚需准备角色和隔离检查。':'假定工程身份匹配，角色及检查可用。'}}切换场景会重置演示。</p>
        </template>
        <template v-else-if="panel==='start'">
          <div class="permit-note">
            <ShieldCheck/>
            <div>
              <b>{{setupNeeded?'先查可见的任务和依据':linked?'在已关联的本机工程中验收':'只读关联 3 个本机工程'}}</b>
              <p>{{setupNeeded?'需要新增关联或启用检查时，确认准备后才会启动 Bot。':'桌面端、移动端和后端使用隔离样本，由独立验收 Bot 复核。新增测试记录或修改代码需另外确认。'}}</p>
              <Collapsible :default-open="!linked && !setupNeeded">
                <CollapsibleTrigger as-child><Button variant="ghost" class="range-open">工程明细<ChevronDown/></Button></CollapsibleTrigger>
                <CollapsibleContent class="project-names">
                  <span v-for="([name,repo]) in examples" :key="repo">{{name}}　{{repo}}</span>
                </CollapsibleContent>
              </Collapsible>
            </div>
          </div>
        </template>
      </template>
    </div>
    <div class="drawer-actions">
      <div class="confirm-scope" v-if="panel==='start'" aria-live="polite">
        <b>{{pending.length}} 条</b><span v-if="filteredOut.length" class="amber"> · 含筛选外 {{filteredOut.length}} 条</span>
        <span>{{setupNeeded?' · 仅核查，不派发':' · 本机隔离检查，不改源码'}}</span>
      </div>
      <Button variant="outline" @click="opened=false">{{panel==='evidence'||panel==='scope'?'返回':'取消'}}</Button>
      <Button v-if="panel==='start'" variant="default" :disabled="!pending.length" @click="launch(pending)">{{setupNeeded?(preparing.length?'加入准备清单':'先核查并准备验收'):linked?'确认接手 '+pending.length+' 条':'确认关联并接手 '+pending.length+' 条'}}</Button>
      <Button v-else-if="panel==='restart'" :disabled="stopChanged" @click="restart">确认恢复 {{packet.length}} 条</Button>
      <Button v-else-if="panel==='stop'" variant="destructive" :disabled="stopChanged" @click="stopNow">确认停止</Button>
    </div>
  </SheetContent>
</Sheet>
</template>
