import { ref, computed, reactive, watch, nextTick } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { Clock3, CircleCheck, LoaderCircle, ShieldQuestion, CircleAlert, PauseCircle, RefreshCcw } from '@lucide/vue'

export const users = [
  { name:'频道协调员', short:'协调员', image:'blue', project:'pd-spec', role:'分工、跟进依赖、核对回执与统一汇报' },
  { name:'Spec 需求与规格助手', short:'需求规格', image:'mint', project:'pd-spec', role:'确认业务规则与验收条件' },
  { name:'前端开发助手', short:'前端开发', image:'lagoon', project:'pd-frontend', role:'页面交互与前端验证' },
  { name:'Java 后端研发助手', short:'Java 后端', image:'honey', project:'pd-backend', role:'接口契约与后端验证' },
  { name:'测试验收助手', short:'测试验收', image:'grape', project:'pd-spec', role:'跨工程独立复验与缺陷交接' }
]
export const goal = '请先确认业务规则再安排前后端开发，最后由测试验收。仅使用本次合成样例：空列表时前端 empty.txt 改为 []，后端 result.txt 改为 total=0，各一行保留末尾换行。Spec 先列规则等待我确认。研发先定位各自文件并通过 report_channel_matter 分别申请单文件权限，批准后各自在受管工作树修改。测试核对两端证据，未实际验证不能报通过。主持对每份回执都用工具逐项核对，汇总不代替验收。每人简短答复。'
export const cases = ['handoff','approval','running','blocked','signoff'] as const
export const sequence = ['handoff','askBack','running','reviewing','testing'] as const
export const modes = {
  handoff: { label:'并行执行', icon:LoaderCircle, tone:'blue', step:1, action:'查看执行进度', info:'前端正在修改，后端只读定位', count:0, written:0 },
  askBack: { label:'待授权', icon:ShieldQuestion, tone:'amber', step:1, action:'核对并授权', info:'后端申请修改 1 个文件，前端继续执行', count:0, written:0 },
  reviewing: { label:'核对回执', icon:Clock3, tone:'amber', step:1, action:'查看后端回执', info:'后端已写回，回执待核对', count:0, written:2 },
  testing: { label:'复验中', icon:LoaderCircle, tone:'blue', step:2, action:'查看复验进度', info:'两端回执已核实，测试已接手', count:0, written:2 },
  approval: { label:'待授权', icon:ShieldQuestion, tone:'amber', step:1, action:'核对并授权', info:'前端申请修改 1 个文件', count:0, written:0 },
  running: { label:'执行中', icon:LoaderCircle, tone:'blue', step:1, action:'查看执行进度', info:'前端已写回，后端处理中', count:0, written:1 },
  blocked: { label:'受阻', icon:CircleAlert, tone:'red', step:2, action:'重新核对来源', info:'后端凭据不可读，2 项待核对', count:1, written:2 },
  signoff: { label:'待签收', icon:Clock3, tone:'amber', step:3, action:'核对并签收', info:'等待人工核对', count:3, written:2 },
  done: { label:'已办结', icon:CircleCheck, tone:'green', step:4, action:'查看交付结果', info:'已人工签收', count:3, written:2 },
  stopped: { label:'已临时停写', icon:PauseCircle, tone:'amber', step:1, action:'核对恢复范围', info:'前端已写回，仅后端暂停', count:0, written:1 },
  recheck: { label:'待复验', icon:RefreshCcw, tone:'blue', step:2, action:'查看复验进度', info:'原写回保留，等待独立复验', count:1, written:2 }
}
export type Mode = keyof typeof modes
const makeSample = (mode:Mode) => ({
  id:'2aa04ba6', title:'空列表前后端验收', goal, mode, host:0, draft:'', to:[] as number[], notes:[] as string[],
  sent:[] as {body:string; to:string}[], taken:false, denied:false, result:mode, custom:false,
  quote:'', pausedFrom:'running' as Mode, rechecking:false
})
export const samples = ref([makeSample('signoff')])
export const index = ref(0), current = computed(()=>samples.value[index.value])
export const phase = computed(()=>current.value.mode)
export const workPhase = computed(()=>phase.value==='stopped'?current.value.pausedFrom:phase.value)
export const state = computed(()=>{
  const s=modes[phase.value]
  if(phase.value==='stopped' && workPhase.value!=='running'){
    return {...s, written:0, info:workPhase.value==='askBack'?'前端已停写，后端申请未获许可':'前端已停写，后端仍在只读定位'}
  }
  if(phase.value==='testing' && current.value.rechecking)return {...s, count:1, info:'保留 1 项有效检查，测试正在复验其余两项'}
  return s
})
export const tab = ref('progress'), modal = ref(''), selected = ref(0), scene = ref(''), notice = ref('')
export const handoff = computed(()=>scene.value==='handoff' && !current.value.custom)
export const focusStep = ref(0)
export const pendingStep = ref(0)
export const resetVersion = ref(0)
export const listView = ref(false)
export const still = ref(false)
export function locateStep(i:number){
  focusStep.value=pendingStep.value=i
  showPanel()
}
export function openStep(i:number) {
  focusStep.value=selected.value=i
  modal.value=(phase.value==='approval' && i===2) || (phase.value==='askBack' && i===3) ? 'approval' : 'receipt'
}
export const wide = useMediaQuery('(min-width: 1360px)'), desk = useMediaQuery('(min-width: 960px)')
export const ui = reactive({left:true,right:true,nav:false,drawer:false,answer:1,lead:0,query:'',model:'Magpie',request:'',context:true})
export const pinned = computed(()=>ui.right && (wide.value || (desk.value && !ui.left && windowWidth.value>=1120)))
const windowWidth = ref(window.innerWidth)
window.addEventListener('resize',()=>{windowWidth.value=window.innerWidth})
watch(desk,()=>{ui.nav=false})
watch(pinned,on=>{if(on)ui.drawer=false})
let timer:number
export function toast(t:string){
  clearTimeout(timer); notice.value=t; timer=window.setTimeout(()=>notice.value='',2800)
}
export function focusPanel(t:string){
  const panel=document.querySelector<HTMLElement>('.panel')
  if(!panel || modal.value || pendingStep.value || tab.value!==t)return
  const target=panel.querySelector<HTMLElement>(t==='progress'?'.heading':'[data-slot="tabs-trigger"][data-state="active"]')
  target?.focus({preventScroll:true})
  target?.scrollIntoView({block:'nearest'})
}
export function hidePanel(){
  ui.right=false
  nextTick(()=>document.querySelector<HTMLElement>('[data-open-panel]')?.focus({preventScroll:true}))
}
export function showPanel(t='progress'){
  nav.active=5
  tab.value=t
  if(wide.value || (desk.value && !ui.left && windowWidth.value>=1120)) ui.right=true
  else ui.drawer=true
  if(!pendingStep.value && (pinned.value || t!=='progress'))nextTick(()=>focusPanel(t))
}
export function inspect(i:number){selected.value=i;modal.value='member'}
export function switchTo(i:number){
  focusStep.value=pendingStep.value=0
  nav.onlyUnread=false;nav.active=5;index.value=i;tab.value='progress';modal.value='';ui.nav=false;ui.query=''
}
export function reset(){
  const key = location.hash.slice(1) || 'signoff'
  scene.value=key
  if(!cases.some(k=>key===k))return
  Object.assign(nav,sidebarDefaults())
  samples.value=[makeSample(key as Mode)]
  resetVersion.value++
  listView.value=still.value=false
  selected.value=0
  clearTimeout(timer)
  if(key==='handoff')nav.compact=true
  Object.assign(ui,{left:true,right:true,nav:false,drawer:false,answer:1,lead:0,query:'',model:'Magpie',request:'',context:true})
  notice.value='';switchTo(0)
  if(key==='handoff'&&!pinned.value)ui.drawer=true
}
export function changeScene(k:string){
  if(location.hash==='#'+k)reset()
  else location.hash=k
}

// 只移除由本事项插入且未被编辑的引用，手写的 Markdown 属于正文。
export function draftBody(item=current.value){
  return item.quote && item.draft.startsWith(item.quote) ? item.draft.slice(item.quote.length) : item.draft
}
export function moveDraft(target:ReturnType<typeof makeSample>){
  const source=current.value
  target.draft=draftBody(source)
  target.to=[...source.to]
  source.draft=source.quote=''
  source.to=[]
}
export function create(title:string, text:string, bring=false){
  const item=makeSample('approval')
  Object.assign(item,{title,goal:text,id:'a62c1f4'+samples.value.length,host:ui.lead,custom:true})
  if(bring)moveDraft(item)
  samples.value.push(item);switchTo(samples.value.length-1);toast('已创建独立演示事项，未派发任务')
}
export function transition(mode:Mode, note:string){
  const s=current.value
  if(mode==='stopped')s.pausedFrom=s.mode
  if(mode==='testing')s.rechecking=s.mode==='recheck'
  s.mode=mode;s.notes.unshift(note);modal.value='';tab.value='progress'
  toast(note)
}
export const accepted = computed(()=>['signoff','done'].includes(phase.value))
export const evidence = ['实现范围与文件变化','空列表返回结果','本工程示例内容']
export const files=[
  ['前端','empty.txt','[]','8859147d','ee6e36fa','04c7d2eb9d'],
  ['后端','result.txt','total=0','9db7567a','c51ec43a','05ed2ccf67']
]
// The sample has one live matter. Opening another draft must not inherit or erase its activity.
export const activeHere = computed(()=>samples.value[0]?.mode)
export function runningFor(mode:Mode,i:number){
  if(mode==='stopped')return samples.value[0].pausedFrom==='handoff' && i===3
  return (mode==='handoff' && (i===2 || i===3)) || (mode==='askBack' && i===2)
    || (mode==='running' && i===3) || (mode==='testing' && i===4)
}
export function requestFor(mode:Mode,i:number){
  if(mode==='stopped')return samples.value[0].pausedFrom==='askBack' && i===3
  return (mode==='approval'&&i===2) || (mode==='askBack'&&i===3)
}
export const busyCount=computed(()=>users.filter((_,i)=>runningFor(activeHere.value,i)).length)
export const waitingCount=computed(()=>samples.value[0].denied?0:users.filter((_,i)=>requestFor(activeHere.value,i)).length)
export const channelSummary=computed(()=>{
 const count=busyCount.value
 const wait=waitingCount.value
 return [count?count+' 人执行':'',wait?wait+' 项待批':''].filter(Boolean).join(' · ')
})
export function activityLabel(i:number){
 if(i===5)return channelSummary.value
 if(requestFor(activeHere.value,i))return samples.value[0].denied?'已暂缓':'待授权'
 if(runningFor(activeHere.value,i))return i===4?'复验中':'执行中'
 if(activeHere.value==='blocked'&&i===4)return '受阻'
 return ''
}
export function memberState(i:number){
  if(current.value.custom)return '未派发'
  if(i===0)return current.value.taken?'已接管':phase.value==='done'?'已办结':'主持'
  if(i===1)return '已核实'
  if(phase.value==='stopped' && workPhase.value!=='running'){
    if(i===2)return '已停写'
    if(i===3)return workPhase.value==='handoff'?'只读定位':current.value.denied?'暂缓':'待授权'
    return '等前后端'
  }
  if(phase.value==='handoff')return i===2?'执行中':i===3?'只读定位':'等前后端'
  if(phase.value==='askBack')return i===2?'执行中':i===3?(current.value.denied?'暂缓':'待授权'):'等前后端'
  if(phase.value==='reviewing')return i===2?'已核实':i===3?'待核对':'等后端'
  if(phase.value==='testing')return i===4?'复验中':'已核实'
  if(phase.value==='approval')return i===2?(current.value.denied?'暂缓':'待授权'):i===3?'已授权':'等待中'
  if(i===2)return '已写回'
  if(i===3)return state.value.written===2?'已写回':phase.value==='stopped'?'已停写':'执行中'
  return accepted.value?'已通过':phase.value==='blocked'?'受阻':phase.value==='recheck'?'待复验':'等待中'
}
export const timeline=computed(()=>{
  const c=current.value
  if(c.custom)return ['已创建演示事项，等待确认范围']
  const log=['Spec 已核对空列表规则','前端已定位 empty.txt']
  if(workPhase.value!=='handoff')log.push('后端已定位 result.txt')
  if(state.value.written)log.push('前端已写回 empty.txt')
  if(state.value.written===2)log.push('后端已写回 result.txt')
  if(phase.value==='reviewing')log.push('前端回执已核实，后端回执待核对')
  if(phase.value==='testing'||accepted.value)log.push('两端回执核实，测试已接手')
  if(phase.value==='blocked')log.push('测试核对缺少后端凭据')
  if(accepted.value)log.push('测试独立复验通过')
  return log.reverse()
})
export function display(item:ReturnType<typeof makeSample>){
  return samples.value.some(v=>v.id!==item.id && v.title===item.title)?item.title+' · #'+item.id:item.title
}
export const route=computed(()=>{
  const c=current.value
  if(c.to.length===1)return '直达 '+users[c.to[0]].short
  const host=c.taken?'我':users[c.host].short
  return c.to.length?host+' 分工 · '+c.to.length+' 人':host+'主持'
})

// 演示用的本地导航状态，快捷入口仅引用原会话。
function sidebarDefaults(){
  return {
    folders:['协作频道','后端 BOT','前端 BOT','产品与验收'], group:[0,3,2,1,3,0],
    pinned:[5,1,4], unread:[2,4], compact:false, onlyUnread:false,
    collapsed:[] as number[], active:5, folder:0,
    drafts:users.map(()=>''), history:users.map(()=>[] as string[])
  }
}
export const nav=reactive(sidebarDefaults())
export const names=[...users.map(u=>u.name),'五人协作验收']
export const shortNames=['协调员','Spec 需求','前端开发','Java 后端','测试验收','五人协作']
export const clocks=['13:20','13:02','13:12','13:15','13:18','13:20']
export function snippet(i:number){
 if(i===5){
   const c=current.value
   if(c.sent.length)return c.sent.at(-1)!.body
   if(c.custom)return '暂无新消息'
   return ({handoff:'两端已接手，先各自核对范围。',approval:'前端修改还需要授权。',running:'前端已写回，后端处理中。',blocked:'暂时无法核对后端凭据。',signoff:'三项检查已全部通过。'} as Record<string,string>)[c.result]||state.value.info
 }
 if(nav.history[i].length)return nav.history[i].at(-1)!
 return ['我来核对各端回执与依赖。','空列表规则已确认。','已定位前端空状态文件。','已定位返回总数的文件。','我会按三个工程逐项核对。'][i]
}
export function launch(i:number){
 nav.active=i;nav.unread=nav.unread.filter(n=>n!==i);ui.nav=false;modal.value=''
}
export function pin(i:number){
 nav.pinned=nav.pinned.includes(i)?nav.pinned.filter(n=>n!==i):[...nav.pinned,i]
}

window.addEventListener('hashchange', reset)
reset()
