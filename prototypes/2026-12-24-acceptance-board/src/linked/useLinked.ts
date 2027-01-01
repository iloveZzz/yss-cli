import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { byId, clauses, items, questions, runs, titles, type Item, type Page } from './sample'

function initial(page:Page) {
  return {page, bot:-1, actor:-1, mine:false, onlyMine:false, all:false, ended:false, stage:-1,
    clause:3, fr:0, scope:'', query:'', id:0, run:false, expanded:false, project:'all', source:'all'}
}
function entry() {
  const page = location.hash.slice(1)
  if (page === 'delegations' || page === 'collaborations') return { ...initial('bots'), source: '多 Bot 协作' }
  return initial(Object.hasOwn(titles,page)?page as Page:'bots')
}
type View = ReturnType<typeof initial>
type Frame = { view:View; depth:number; focus:string; top:number; seed:number }
export function useLinked(){
  const v = reactive(entry())
  const seed=Date.now()
  const depth=ref(0)
  const role=ref('normal')
  const answers=ref(questions.map(()=>''))
  const draft=ref(questions.map(()=>''))
  const received=ref(false)
  const pending=computed(()=>answers.value.filter(x=>!x).length)
  const todo=computed(()=>role.value==='reader'?0:pending.value)
  const allBot=computed(()=>role.value==='reader'?0:todo.value+1)
  const current=computed(()=>role.value==='reader'&&v.id===90?undefined:byId(v.id))
  const last=computed(()=>role.value==='cached')
  const canReply=computed(()=>role.value==='normal')
  const action=(t:Item)=>t.id!==43?t.next:pending.value
    ? (role.value==='reader'?'等林舟答复 ':'等我答复 ')+pending.value+' 个问题'
    : received.value?'答复已接收，继续核对':'已答复 2 项，待原端接收'
  const stage=(t:Item)=>t.id===43 && received.value?1:t.stage
  const column=(t:Item)=>t.id===90 || (t.id===43&&pending.value)?0:t.stage===4?2:1
  const count=(rows:Item[])=>rows.reduce((sum,t)=>sum+(t.id===43?todo.value:t.id===90?1:0),0)
  const visible=computed(()=>runs.filter(t=>(role.value!=='reader'||t.id!==90)
    &&(v.project==='all'||(v.project==='none')===(t.id===90))&&(v.source==='all'||v.source===t.source)))
  const records=computed(()=>visible.value.filter(t=>v.bot<0||t.actor===v.bot||(t.id===42&&v.bot===0)).sort((a,b)=>b.at.localeCompare(a.at)))
  const range=computed(()=>clauses.filter(c=>v.fr?c.fr.includes(v.fr):c.id===v.clause))
  const target=computed(()=>items.filter(t=>range.value.some(c=>c.id===t.clause)))
  const work=computed(()=>items.filter(t=>(v.all||!!t.clause)&&(!v.scope||target.value.includes(t))
    &&(!v.mine||t.owner===(role.value==='reader'?'顾言':'林舟'))&&(!v.onlyMine||(t.id===43&&todo.value>0))
    &&(v.actor<0||t.actor===v.actor&&t.stage!==0)
    &&(v.stage<0||stage(t)===v.stage)
    &&('#'+t.id+t.title+t.owner+t.source).includes(v.query.trim())))
  const area=()=>document.querySelector<HTMLElement>('[data-scroll]')
  function snapshot():Frame{
    return {view:{...v},depth:depth.value,top:area()?.scrollTop??0,
      focus:document.activeElement?.getAttribute('data-return')||'',seed}
  }
  function show(frame:Frame){
    Object.assign(v,frame.view)
    depth.value=frame.depth
    nextTick(()=>{
      if(area())area()!.scrollTop=frame.top
      const target=frame.focus?document.querySelector<HTMLElement>('[data-return="'+CSS.escape(frame.focus)+'"]'):null
      const focus=target??document.querySelector<HTMLElement>(v.id?'[data-panel-head]':'[data-heading]')
      focus?.focus({preventScroll:true})
      if(v.id&&focus?.closest('[data-detail]'))focus.closest('[data-detail]')!.scrollTop=0
    })
  }
  function go(page:Page,changes:Partial<View>={}){
    history.replaceState(snapshot(),'')
    const frame={view:{...v,...(['scope','spec'].includes(page)&&v.scope?{scope:''}:{}),page,id:0,run:false,expanded:false,...changes},depth:depth.value+1,focus:'',top:page===v.page?area()?.scrollTop??0:0,seed}
    history.pushState(frame,'','#'+page)
    show(frame)
  }
  function detail(t:Item,run=false){go(v.page,{id:t.id,run,expanded:run})}
  function tasks(actor=-1,scope=''){
    go('board',{all:actor>=0,actor,scope,mine:false,onlyMine:false,stage:-1,query:'',ended:false})
  }
  function clear(){Object.assign(v,{actor:-1,scope:'',mine:false,onlyMine:false,stage:-1,query:''})}
  function back(){
    if(depth.value)history.back()
    else if(v.id)v.id=0
  }
  function restore(e:PopStateEvent){
    if(e.state?.seed===seed)show(e.state)
    else show({view:entry(),depth:0,top:0,focus:'',seed})
  }
  function reset(){
    role.value='normal'
    answers.value=questions.map(()=>'')
    draft.value=questions.map(()=>'')
    received.value=false
    Object.assign(v,initial(v.page))
    depth.value=0
    history.replaceState(snapshot(),'','#'+v.page)
  }
  function answer(i:number){
    if(canReply.value&&draft.value[i]&&!answers.value[i])answers.value[i]=draft.value[i]
  }
  onMounted(()=>{history.replaceState(snapshot(),'');window.addEventListener('popstate',restore)})
  onUnmounted(()=>window.removeEventListener('popstate',restore))
  return {v,role,answers,draft,received,pending,todo,allBot,current,last,canReply,action,stage,column,count,
    visible,records,range,target,work,depth,go,detail,tasks,clear,back,reset,answer}
}
export type Linked = ReturnType<typeof useLinked>
