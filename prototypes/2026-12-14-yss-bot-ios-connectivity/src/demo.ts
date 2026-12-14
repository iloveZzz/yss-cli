import { reactive, computed, watch } from 'vue'
import { Inbox, MessagesSquare, ListChecks, Monitor } from '@lucide/vue'

export const scenes = [
  ['pair','同网配对','在 Mac 选择当前私网并生成邀请，再用 iPhone 模拟扫码。'],
  ['relay','跨网实测','旧中继暂不兼容。升级后在手机验证中继，再切到蜂窝。'],
  ['receipt','切网与回执','手机提交普通答复时断网。让桌面先处理原卡，再恢复网络。'],
  ['repair','扫码修复','旧地址全部失效，名额已满。从 Mac 为原设备生成修复码。'],
  ['stay','常驻交接','任务执行中。开启常驻后先退托盘，模拟任务完成，再退出桌面。'],
  ['stop','停止服务','先查看影响并取消。再选择正常停止或模拟结果丢失。'],
  ['legacy','高权降级','旧主机可处理普通答复。查看切前台受限原因并定位桌面原卡。'],
] as const
export const tabs = [['收件箱',Inbox],['会话',MessagesSquare],['任务',ListChecks],['主机',Monitor]] as const
type Scene = typeof scenes[number][0]
type Modal = '' | 'network' | 'quit' | 'stop' | 'off' | 'location' | 'auth'
type AffectedTask = { id:string, label:string, status:string }
type StopRecord = {
  time:string
  reason:'quit'|'stop'
  tasks:(AffectedTask & {pending:boolean})[]
  pending:boolean
  verifiedAt:string
}
function initial(id: Scene) {
  const running = id==='stay'||id==='stop'
  return {
    id, tab:id==='receipt'||id==='legacy'?0:3, modal:'' as Modal,
    window:'open' as 'open'|'tray'|'quit', service:'on' as 'on'|'off'|'unknown',
    persistent:id==='stop', login:id==='stop', waiting:false, running, awaiting:id==='stop',
    interrupted:false, newTask:false, recheck:false, loseStop:false, records:[] as StopRecord[], failHandover:false, handoverFailed:false, message:'', lan:id!=='pair', paired:id!=='pair',
    minutes:581, lastSync:id==='repair'?'09:38':'09:41', changedNetwork:false, expiry:0, qr:0, seconds:0, match:false, moved:id==='repair', changed:false, blocked:false,
    relay:id==='relay'?'old':id==='pair'||id==='repair'?'none':'ready',
    tested:id!=='relay' && id!=='pair' && id!=='repair', cell:false, cross:'', crossValid:false,
    connectionLost:false, receipt:'draft' as 'draft'|'unknown'|'received'|'desktop'|'declined',
    lookup:'normal' as 'normal'|'missing'|'declined',draftAfterSend:'', receiptAt:'', desktopHandled:false, modern:false,
    approvedAt:'', expired:false, changeTarget:false, activeCard:false,
  }
}
export const s = reactive(initial('pair'))
export function reset(id=s.id) {Object.assign(s,initial(id))}
export function fromHash(){
  const found = scenes.find(x=>x[0]===location.hash.slice(1))
  reset(found?.[0]??'pair')
}
export const current = computed(()=>scenes.find(x=>x[0]===s.id)!)
export const count=computed(()=>s.paired?(s.id==='repair'?5:1):0)
export const up=computed(()=>s.service==='on')
export const network=computed(()=>s.changedNetwork?'茶水间':'设计室')
export function changeNetwork(){
  clearCode()
  s.changedNetwork=true;s.lan=false
  s.message='网络已改变。原私网授权已暂停，请重新选择。'
}
export const direct=computed(()=>s.lan&&!s.cell)
export const relayOk=computed(()=>s.relay==='ready' && s.tested)
export const online=computed(()=>s.paired && up.value && !s.moved && !s.blocked &&
  !s.connectionLost && (direct.value||relayOk.value))
export const affected=computed(()=>{
  const items:AffectedTask[]=[]
  if(s.running)items.push({id:'J17',label:'核对发布差异',status:'执行中'})
  if(s.awaiting)items.push({id:'Q23',label:'发布范围',status:'等待答复'})
  if(s.newTask)items.push({id:'J24',label:'整理发布说明',status:'新增执行中'})
  return items
})
export const busy=computed(()=>affected.value.length>0)
export const time=computed(()=>[Math.floor(s.minutes/60)%24,s.minutes%60].map(v=>String(v).padStart(2,'0')).join(':'))
function advanceTime(by=1){
  s.minutes+=by
  return time.value
}
watch([online,time],([available,now])=>{
  if(available)s.lastSync=now
},{immediate:true})
export const availability=computed(()=>{
  if(s.service==='unknown')return '停服结果待核实，请打开工作台查看'
  if(!up.value)return '手机连接暂停'
  if(!s.paired)return '尚未配对 iPhone'
  if(!online.value)return '此 iPhone 当前未连接'
  return s.running?'差异核对中':'普通协作可用'
})
export const canIssue=computed(()=>up.value && (s.lan||s.relay==='ready') && (!s.paired||s.moved))
export const serviceLabel=computed(()=>s.service==='unknown'?'停止待核实':!up.value?'服务已停止':s.handoverFailed?'常驻未生效':s.waiting?'等待空闲，尚未生效':s.persistent?'常驻已生效':'随桌面运行')
export const connection=computed(()=>s.blocked?'身份异常，已阻断':!s.paired?'未配对':s.moved?'地址已失效':s.connectionLost?'手机无网络':!online.value?'主机暂不可达':s.cell||!s.lan?'中继连接中':s.relay==='old'||s.relay==='down'?'仅私网可用':'私网直连')
export function clearCode(){s.qr=0;s.match=false;s.seconds=0;s.expiry=0}
let serial=0
export function issue(){
  if(!canIssue.value)return
  s.qr=++serial;s.expiry=Date.now()+120000;s.seconds=120;s.match=false
}
export function clockTick(){
  if(!s.qr)return
  s.seconds=Math.max(0, Math.ceil((s.expiry-Date.now())/1000))
  if(!s.seconds)s.match=false
}
export function expireCode(){
  s.expiry=0
  clockTick()
}
export function scan(){
  clockTick()
  if(!s.seconds||!canIssue.value||s.blocked)return
  if(s.paired && s.changed){s.blocked=true;clearCode();return}
  s.match=true
}
export function confirmDevice(){
  clockTick()
  if(!s.match || !s.seconds || !canIssue.value || s.blocked)return
  s.message=s.paired?'原设备路径已更新，授权和名额不变。':'小周的 iPhone 已配对。'
  if(!s.paired)s.tab=3
  s.paired=true;s.moved=false;clearCode()
  if(s.relay==='ready') s.tested=true
}
export function selectNetwork(){
  s.modal='';s.lan=true;s.message='只允许「'+network.value+'」私网接入。'
}
export function restoreRelay(){
  s.relay='ready'
  recoverConnection()
}
// 本演练中 ready 表示中继支持接入。须先从原主机读回状态，才能判为已通。
export function recoverConnection(){
  if(!up.value||!s.paired||s.blocked||s.moved||s.connectionLost)return
  s.tested=s.relay==='ready'
  if(s.tested && s.cell){
    s.cross='今天 '+advanceTime(s.cross?3:1)
    s.crossValid=true
  }
  reconcile()
}
export function carrier(){
  if(!s.paired)return
  s.connectionLost=false;s.cell=!s.cell
  recoverConnection()
}
export function answer(){
  if(!online.value || s.receipt!=='draft')return
  if(s.id==='receipt'){s.receipt='unknown';s.connectionLost=true}
  else {s.receipt='received';s.receiptAt=advanceTime()}
}
export function reconcile(){
  if(!online.value || s.receipt!=='unknown')return
  if(s.desktopHandled)s.receipt='desktop'
  else if(s.lookup==='declined')s.receipt='declined'
  else if(s.lookup==='normal')s.receipt='received'
  if(s.receipt==='received'||s.receipt==='desktop')s.receiptAt=time.value
}
export function manualRetry(){
  if(!online.value || s.receipt!=='declined' || s.desktopHandled)return
  s.receipt='received'
  s.receiptAt=advanceTime()
}
export function enable(){
  if(!up.value || s.persistent)return
  if(busy.value){
    s.waiting=!s.waiting
    if(!s.waiting)s.failHandover=false
    s.message=s.waiting?'当前任务继续。切换成功前请保留桌面。':'已取消等待，当前任务继续。'
    return
  }
  s.waiting=false
  if(s.failHandover){
    s.failHandover=false
    s.handoverFailed=true
    s.message='交接未成功，已核实原服务仍随桌面运行。请先退托盘或重试。'
    return
  }
  s.handoverFailed=false
  s.persistent=true
  s.message='已核实独立服务，退出桌面后可继续普通任务。'
}
export function complete(){
  s.running=false
  if(s.id==='stop'){
    s.awaiting=false
    s.newTask=false
    resetStopOptions()
  }
  if(s.waiting && !busy.value) enable()
}
export function minimize(){
  s.modal=''; s.window='tray'; clearCode()
}

function resetStopOptions(){
  s.recheck=false
  s.loseStop=false
}
function stopService(reason:StopRecord['reason'], reviewed:boolean){
  if(!up.value)return
  if(s.recheck && busy.value && !s.newTask){
    s.newTask=true
    s.recheck=false
    return
  }
  if(s.newTask && !reviewed)return
  const lost=reason==='stop' && busy.value && s.loseStop
  s.records.unshift({
    time:advanceTime(), reason,
    tasks:affected.value.map(t=>({...t, pending:lost && t.id!=='J17'})),
    verifiedAt:'', pending:lost,
  })
  s.interrupted ||= s.running
  s.service=lost?'unknown':'off'
  s.running=false;s.awaiting=false;s.newTask=false
  s.waiting=false;s.handoverFailed=false;s.failHandover=false
  s.crossValid=false;s.tested=false
  s.modal='';s.message=''
  resetStopOptions()
  clearCode()
  if(reason==='quit') s.window='quit'
}
export function quit(reviewed:boolean){
  if(!s.persistent && up.value) return stopService('quit',reviewed)
  s.modal='';s.window='quit';clearCode()
}
export function stop(reviewed:boolean){
  if(s.persistent)stopService('stop',reviewed)
}
export function startService(){
  if(s.service==='unknown'){
    const record=s.records[0]
    if(!record?.pending)return
    record.pending=false
    record.tasks.forEach(t=>{t.pending=false})
    record.verifiedAt=advanceTime()
    s.service='off'
    return
  }
  if(up.value)return
  s.service='on'
  recoverConnection()
  s.message='同一主机已恢复，未重派中断任务。'
}
export function loginAgain(){
  if(busy.value||s.service==='unknown')return
  clearCode()
  s.window='quit';s.crossValid=false;s.tested=false
  s.handoverFailed=false;s.failHandover=false
  s.service=s.login && s.persistent?'on':'off'
  if(up.value)recoverConnection()
  s.message=up.value?'本人已登录，服务自动恢复。':'本人已登录，请手动启动服务。'
}
export function turnOff(){
  s.modal='';s.persistent=false;s.login=false
  resetStopOptions()
  s.message=up.value?'已关闭常驻及自启，服务随桌面运行。':'已关闭常驻及自启，本次服务保持停止。'
}
export function approve(){
  if(!online.value||!s.modern||s.window==='quit'||s.approvedAt||s.expired)return
  if(s.changeTarget){
    s.expired=true
    s.changeTarget=false
  }else{
    s.approvedAt=advanceTime()
  }
  s.modal=''
}
