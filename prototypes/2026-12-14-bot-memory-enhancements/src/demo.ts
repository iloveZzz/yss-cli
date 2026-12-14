import { onScopeDispose, ref } from 'vue'
export const entries = {user:'可靠检索',lin:'结论演进',xia:'经验审核',channel:'记忆治理'}
export const projects = [{id:'pay-team',name:'支付服务',rootPath:'~/研发/payment'},{id:'pay-test',name:'支付服务',rootPath:'~/维护/payment'}]
export const bots = [{id:'lin',name:'林'},{id:'xia',name:'夏'}]
export class ApiError extends Error { status = 403 }
export const errorMessage = (e:Error) => e.message
export const dateLabel = (t:string) => new Date(t).toLocaleDateString()
export const chooseBotAvatar = () => ({shape:'crop',color:'teal'})
export const isBotAvatar = () => false
const listeners = new Set<()=>void>()
export function useRealtimeTopic(_:string, fn:()=>void) {
  listeners.add(fn)
  onScopeDispose(()=>listeners.delete(fn))
}
export const withdrawn = ref(false)
const versions:Record<string,number> = {'pay-team':1,'pay-test':1}
const phase:Record<string,string> = {'pay-team':'ready','pay-test':'off'}
export function revoke() {
  withdrawn.value = !withdrawn.value
  versions['pay-team']++
  listeners.forEach(fn=>fn())
}
export async function desktopMemory(id:string,_:unknown,body?:{action:string}) {
  if (body) phase[id] = ['disable','cleanup'].includes(body.action) ? 'cleared' : 'ready'
  return {phase:phase[id],facts:id==='pay-team'?2-Number(withdrawn.value):0,personal:0,updatedAt:'2026-12-14T12:05:00+08:00',
    projectId:id,revision:String(versions[id])+phase[id],catalog:String(versions[id]),rss:phase[id]==='ready'?618659840:0}
}
const version=(pid:string)=>String(versions[pid || 'pay-team'])
export const validateBotSearch=async (id:string,_:string,v:string)=>({valid:[v===version(id)]})
export const memoryFeedback=async()=>({accepted:true})
export async function searchBotRecords(q:string,opt:{projectId:string;type:string;assistantId:string}) {
  const used = phase[opt.projectId]==='ready', csv=/CSV|XLSX|账单/i.test(q)
  const prior={revision:1,updatedAt:'2026-12-01',source:'manual',prior:true}
  const current={revision:2,updatedAt:'2026-12-08',source:'manual',reason:csv?'财务需要多工作表与单元格格式。':undefined}
  const text=csv?'账单统一导出为 XLSX，保留每个账户的明细。':'同一订单的支付请求必须幂等，重试沿用原业务单号。'
  const hit={id:'sample',updatedAt:current.updatedAt,type:'project_fact',title:csv?'项目共享事实 · 账单导出':'项目共享事实 · 支付服务',
    projectId:'pay-team',sourceVersion:csv?'ee407fa2':'da046ccb',original:csv,snippet:text,evidence:text,
    evolution:csv?[current,prior]:[current],memoryMatch:used?(csv?'both':'semantic'):undefined}
  const hits=opt.projectId==='pay-test'||!['all','project_fact'].includes(opt.type)?[]:
    csv?[hit]:!withdrawn.value && /支付|重复|扣款|幂等/.test(q)?[hit]:[]
  return {scopeVersion:version(opt.projectId),feedbackId:opt.projectId?'demo':undefined,query:q,hits,total:hits.length,
    memoryTrace:{state:used?'used':'off',original:csv?hits.length:0,enhanced:used?hits.length:0,semantic:used?hits.length:0,related:0}}
}
export async function memoryReport(id:string,assistant:string) {
  const filled=id==='pay-team'&&!assistant
  const total=filled?{queries:24,hits:21,exact:16,semantic:5,clues:3,successes:20,attempts:22,fallbacks:2,selected:6,candidates:9,replies:4,cited:2,feedback:5,helpful:4}:
    {queries:0,hits:0,exact:0,semantic:0,clues:0,successes:0,attempts:0,fallbacks:0,selected:0,candidates:0,replies:0,cited:0,feedback:0,helpful:0}
  return {total,days:filled?[{day:'2026-12-14',...total}]:[],health:{active:filled?2-Number(withdrawn.value):0,pending:0,conflict:0,
    expired:0,superseded:filled?1:0,duplicates:0,unverified:0}}
}
export const listTidyPlans=async()=>({items:[]})
export const runTidyAnalysis=async()=>({plan:{status:'planPending',operations:[]}})
export const stopTidyPlan=async()=>({})
export const dismissTidyPlan=async()=>({})
export const applyTidyPlan=async()=>({})
export const useWorkbenchWaitMotion = () => ref(false)
