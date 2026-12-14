import { computed, reactive, ref } from 'vue'
import { Inbox, MessagesSquare, ListChecks, Monitor, Workflow, ListFilter, Fingerprint,
  ReceiptText, PanelsTopLeft, ImagePlus, Laptop, AppWindow } from '@lucide/vue'
import blue from '@mobile/art/felt/blue.webp'
import grape from '@mobile/art/felt/grape.webp'
import mint from '@mobile/art/felt/mint.webp'
import honey from '@mobile/art/felt/honey.webp'
import coral from '@mobile/art/felt/coral.webp'
import lagoon from '@mobile/art/felt/lagoon.webp'

export { blue, grape, mint, honey, coral, lagoon }
export const tabs = [
  ['收件箱', Inbox], ['会话', MessagesSquare], ['任务', ListChecks], ['主机', Monitor],
] as const
export const scenes = [
  ['inbox','今日待办', Inbox, '从收件箱处理不同助手的请求。'],
  ['stop','停止分支', Workflow, '对比停 A、只停 A1 和整会话中止。'],
  ['ask','联动答题', ListFilter, '切换导出范围，核对保留的答案。'],
  ['review','本轮写入', Fingerprint, '核对已知改动与目录，模拟设备核验。'],
  ['receipt','回执待核实', ReceiptText, '断网后只查原请求，核对实际执行结果。'],
  ['desk','桌面续办', PanelsTopLeft, '查看差异和预览，再回到桌面原话题。'],
  ['image','发送截图', ImagePlus, '换到纯文本助手，观察草稿能否保留。'],
  ['window','前台申请', AppWindow, '切换设备授信，比较可办理的动作。'],
  ['legacy','新旧主机', Laptop, '查看旧主机限制，切回办公室继续。'],
] as const
export const hosts = ['全部主机', '办公室 · 7F2A', '家中 · 9C13']
export const jobs = [
  {name:'客户导出', via:'客户工具', icon:blue, host:1, kind:'频道事项'},
  {name:'客户去重', via:'客户工具', icon:mint, host:1, kind:'频道事项'},
  {name:'导出接口改造', via:'客户服务', icon:grape, host:1, kind:'工程交付'},
  {name:'检查报错截图', via:'设计助手', icon:coral, host:1, kind:'单聊任务'},
  {name:'客户导出', via:'客户工具', icon:honey, host:2, kind:'基础会话'},
  {name:'客户工具', via:'报表工程', icon:blue, host:1, kind:'新话题'},
  {name:'核对导出预览', via:'桌面助手', icon:lagoon, host:1, kind:'单聊任务'},
]
export const group = [
  {id:'A', name:'开发助手', task:'导出功能联调', icon:blue},
  {id:'A1', name:'校验助手', task:'校验导出文件', icon:mint},
  {id:'A2', name:'数据助手', task:'抽样复查', icon:grape},
  {id:'B', name:'测试助手', task:'确认导出范围', icon:honey},
  {id:'C', name:'清洗助手', task:'去重规则验证', icon:mint},
  {id:'D', name:'资料助手', task:'家中 · 原轮', icon:honey},
]
export const scroller = ref<HTMLElement>()
export const sheet = ref('')
export const active = ref('inbox')
export const screen = ref<HTMLElement>()
export const dark = ref(matchMedia('(prefers-color-scheme: dark)').matches)
function initial(){
  return {
    tab:0, scope:0, job:-1, last:[0,0,4], view:0, filter:0, dispatch:false,
    answer:'', range:'', extra:'', format:'', invalid:false, problem:'', summary:'',
    approval:'', foreground:'', trusted:true, delivered:0, hostInfo:1, paired:false,
    expanded:false, frozen:false, project:'', created:false, added:false,
    partial:false,oldNotice:false,stopped:[] as string[], selection:[] as string[], target:'', changed:false, logs:[[],[],[]] as string[][],
    photo:'', text:'', agent:0, sent:'', attachment:'', original:'', error:'', legacyText:['',''],history:['',''],
  }
}
export const s = reactive(initial())
export const job = computed(()=>jobs[s.job]!)
export const isOffice = computed(()=>s.scope!==2)
export const pending = computed(()=>isOffice.value ? [!s.answer&&!s.stopped.includes('B'),!s.approval&&!s.stopped.includes('C'),!s.foreground].filter(Boolean).length : 0)
export const formatAnswer = computed(()=>[s.range, s.range==='全部客户'?s.extra.trim():'',s.format].filter(Boolean).join(' · '))
export const crew = computed(()=>group.filter(g=>g.id!=='A2' || s.added))
export const members = computed(()=>crew.value.filter(g=>s.job===4 ? g.id==='D' : s.job===1 ? g.id==='C' : !['C','D'].includes(g.id)))
export const affected = computed(()=>{
  const id = s.target
  return crew.value.filter(g=> (id==='all' ? g.id!=='D' : id==='A' ? g.id.startsWith('A') : g.id===id) && !s.stopped.includes(g.id))
})
export const continuing = computed(()=>crew.value.filter(g=>s.target==='D' ? false : g.id!=='D' && !affected.value.includes(g) && !s.stopped.includes(g.id)))
export function status(i:number) {
  if(i===0) return crew.value.filter(g=>!['C','D'].includes(g.id)).every(g=>s.stopped.includes(g.id)) ? '已中止' : !s.stopped.includes('B')&&!s.answer ? '等你回答' : '进行中'
  if(i===1) return s.stopped.includes('C')?'已中止':!s.approval?'待审批':s.approval==='结果待核实'||s.approval==='已受理' ? s.approval:'进行中'
  if(i===2) return ['待写回','桌面已打开','待签收','已签收'][s.delivered]
  if(i===4) return s.stopped.includes('D')?'已中止':'旧版主机'
  if(i===6) return s.foreground||'待审批'
  return i===5?'新话题':s.sent?'已发送':'待补充'
}
let position=0
let origin:HTMLElement|null
let previous:HTMLElement|null
export const receipts = computed(()=>s.job===4?s.logs[2]:[0,1].includes(s.job)?s.logs[1]:[])
export function show(name:string) {
  if(name==='create')s.project=''
  if(!sheet.value) previous=document.activeElement as HTMLElement
  sheet.value=name
}
export function close(){sheet.value=''}
export function restore(e:Event){
  e.preventDefault()
  const el=previous
  requestAnimationFrame(()=>{if(!sheet.value)(el?.isConnected && !el.matches(':disabled')?el:screen.value)?.focus({preventScroll:true})})
}
function top() {
  requestAnimationFrame(()=>{scroller.value?.scrollTo(0,0); screen.value?.focus({preventScroll:true})})
}
export function tab(i:number) {
  close(); s.job=-1; s.tab=i; top()
}
export function openJob(i:number, view=0){
  if(s.job<0){
    position=scroller.value?.scrollTop||0
    origin=document.activeElement as HTMLElement
  }
  close(); s.job=i; s.view=view; s.last[0]=i; s.last[jobs[i].host]=i; top()
}
export function back(){
  s.job=-1
  requestAnimationFrame(()=>{
    scroller.value?.scrollTo(0,position)
    const el=origin?.isConnected?origin:screen.value
    el?.focus({preventScroll:true})
  })
}
export function stop(id:string){
  s.target=id; s.changed=false
  s.selection=affected.value.map(g=>g.id)
  if(s.selection.length) show('stop')
}
export function stopNow(){
  const ids=affected.value.map(g=>g.id)
  if(!ids.length || ids.join()!==s.selection.join()){
    s.selection=ids; s.changed=true; return
  }
  if(ids.includes('A1'))s.partial=false
  s.stopped.push(...ids)
  if(ids.includes('C')&&s.approval==='已受理') s.approval='已受理 · 已中止，未写入'
  const log=ids.join('、')+' 已停止'+(continuing.value.length?' · '+continuing.value.map(g=>g.id).join('、')+' 继续':'')
  s.logs[s.target==='D'?2:1].unshift(log)
  close(); top()
}
export function partialStop(){
  if(s.target!=='A'||s.changed||s.added||s.stopped.includes('A1')||affected.value.map(g=>g.id).join()!==s.selection.join())return
  s.stopped.push('A')
  s.partial=true
  s.logs[1].unshift('R-41 · A 已停止，A1 停止失败，B 继续')
  close();top()
}
export function finishOffice(){
  s.frozen=true
  for(const g of crew.value){
    if(g.id!=='D'&&!s.stopped.includes(g.id))s.stopped.push(g.id)
  }
  s.logs[1].unshift('旧话题已在桌面办结')
  if(s.approval==='已受理')s.approval='已受理 · 已中止，未写入'
}
export function chooseRange(v:string){
  if(v!==s.range && s.extra) {s.invalid=true; s.extra=''}
  s.range=v; s.problem=''
}
export function preview(){
  s.problem=!s.range?'请选择导出范围':s.range==='全部客户'&&!s.extra.trim()?'请填写筛选范围':!s.format?'请选择文件格式':''
  if(s.problem){
    document.getElementById(!s.range?'range':s.range==='全部客户'&&!s.extra.trim()?'extra':'format')?.focus()
    return
  }
  s.summary=formatAnswer.value; show('answer')
}
export function receipt(decision:string){
  s.approval = s.stopped.includes('C') ? '已受理 · 已中止，未写入' : decision
  close(); top()
}
export function removePhoto(){
  if(s.photo.startsWith('blob:')) URL.revokeObjectURL(s.photo)
  s.photo=''; s.error=''
}
export function attach(file?:File){
  if(!file)return
  if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)){
    s.error='请选择 PNG、JPEG、WebP 或 GIF，原稿已保留';return
  }
  removePhoto(); s.photo=URL.createObjectURL(file)
}
export function send(){
  if(!s.text.trim()&&!s.photo) return
  if(s.agent && s.photo){s.error='资料助手不能看图。已保留图文，请换助手或手动移除图片。';return}
  s.original=s.agent?'资料助手':'设计助手'
  if(s.attachment.startsWith('blob:')) URL.revokeObjectURL(s.attachment)
  s.attachment=s.photo; s.sent=s.text.trim()||'图片'; s.text=''; s.photo=''; s.error=''
}
export function start(name:string){
  close(); removePhoto()
  if(s.attachment.startsWith('blob:')) URL.revokeObjectURL(s.attachment)
  Object.assign(s,initial())
  position=0; origin=null; active.value=name
  if(name!=='invalid' && location.hash.slice(1)!==name){
    try {history.replaceState(null,'','#'+name)} catch { /* file previews may restrict URL changes */ }
  }
  if(name==='ask')openJob(0)
  if(name==='stop'){s.tab=2;openJob(0,1)}
  if(name==='desk'){s.tab=2;openJob(2)}
  if(name==='window')openJob(6)
  if(name==='image'){s.tab=1;openJob(3)}
  if(name==='legacy'){s.scope=2;s.tab=2;openJob(4)}
  if(name==='review'||name==='receipt'){
    if(name==='receipt')s.approval='结果待核实'
    openJob(1)
  }
  top()
}
