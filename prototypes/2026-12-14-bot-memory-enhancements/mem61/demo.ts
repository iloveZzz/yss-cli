import { desktopMemory as stateFor, withdrawn } from '../src/demo'
export * from '../src/demo'

// Simulated withdrawal already invalidates receipts synchronously in revoke().
// A later click must not invalidate a second, freshly verified query.
export async function desktopMemory(...args:Parameters<typeof stateFor>) {
  const status = await stateFor(...args)
  return {...status,revision:status.phase, facts:args[0]==='pay-team'?59-Number(withdrawn.value):0}
}
export const examples = [
  ['同义表达','重复扣款怎么避免'], ['只有线索','恒温泳池的水温'],
  ['已确认旧称','CSV'], ['分组翻页','场地租金'], ['无匹配','海外会议地址'],
]
const other = '同一订单的支付请求必须幂等，重试时沿用原业务单号。'
const hints = '游泳馆下水必须戴泳帽。'
type Row = [string,string,'both'|'semantic'|'related',string]
const pages:Row[] = Array.from({length:54},(_,i)=> i<27
  ? ['场地 '+(i+1),'场地租金按小时结算，每小时 '+(80+i*5)+' 元。','both','精确命中检索词']
  : ['场地 '+(i-26),'场地预订后请在服务台领取出入证。','related','主题相关，缺少金额依据'])
const payment:Row = ['重复支付',other,'semantic','同义表达与原件内容相符']
const pool:Row = ['游泳馆须知',hints,'related','主题相关，缺少温度依据']
const bill:Row = ['账单导出','账单统一导出为 XLSX，按账户保留明细。','both','通过已确认的旧称定位到当前结论']
const mock = new Map<string,Row[]>([
  [examples[0][1],[payment,['重发通知','同一条通知重发时按模板去重。','related','主题相近，未说明支付处理方式']]],
  [examples[1][1],[pool]], ['CSV',[bill]], ['XLSX',[bill]], ['场地租金',pages],
  ['幂等',[[payment[0],other,'both','精确命中检索词']]],
])
const voted = new Set<string>()
export async function memoryFeedback(_pid:string,_assistant:string,id:string) { voted.add(id); return {accepted:true} }
export async function searchBotRecords(q:string,opt:{projectId:string;type:string;queryId:string;group:string;limit:number;offset:number;since:string;until:string}) {
  const pid=opt.projectId || 'pay-team'
  const state=await desktopMemory(pid,undefined)
  const used = !!opt.projectId && state.phase==='ready'
  const current={revision:2,updatedAt:'2026-12-08T10:00:00+08:00',source:'manual'}
  const date = Date.parse(current.updatedAt)
  const inScope=pid==='pay-team' && ['all','project_fact'].includes(opt.type)
    && !(Date.parse(opt.since)>date || Date.parse(opt.until)<date)
  const rows=(inScope ? mock.get(q) ?? [] : []).filter(([name,,kind]) =>
    (used || kind==='both') && !(withdrawn.value && name===payment[0]))
  const matched=rows.map(([name,text,kind,why],i)=>({
    id:'sample'+i,projectId:pid,type:'project_fact',title:'项目共享事实 · '+name,
    snippet:text,evidence:text,updatedAt:current.updatedAt,original:kind==='both',
    relevance:kind==='related'?'related':'primary',matchReasons:[why],
    sourceVersion:'demo-'+(i+1),memoryMatch:used?kind:undefined,
    evolution:name===bill[0]?[{...current,reason:'财务需要多页工作簿。'},{revision:1,updatedAt:'2026-12-01',prior:true}]:[current],
  }))
  const primaryTotal=matched.filter(m=>m.relevance==='primary').length
  const relatedTotal=matched.length-primaryTotal
  const page=matched.filter(m=>m.relevance===opt.group)
  return {scopeVersion:state.catalog,feedbackId:voted.has(opt.queryId)?undefined:opt.queryId,query:q,
    hits:page.slice(opt.offset,opt.offset+opt.limit),total:page.length,primaryTotal,relatedTotal,
    memoryTrace:{state:used?'used':'off',original:matched.filter(m=>m.original).length,
      enhanced:used?primaryTotal:0,semantic:used?primaryTotal:0,related:relatedTotal}}
}
