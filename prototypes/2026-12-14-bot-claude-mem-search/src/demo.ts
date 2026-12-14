export type Phase = 'ready' | 'off' | 'starting' | 'fallback' | 'clearing' | 'retry' | 'cleared' | 'denied'
export const phases: Record<Phase,string> = {
  ready: '已就绪', off: '未启用', starting: '正在准备', fallback: '增强不可用',
  clearing: '已停用 · 清理中', retry: '已停用 · 待清理', cleared: '已停用 · 已清除', denied: '已失去访问权',
}
export const responses: Record<Phase,string> = {
  ready:'按需检索。资料和语义模型留在本机。',
  off:'当前仅使用 YSS 原搜索。可离线启用。',
  starting:'核对有效资料中。原搜索仍可用。',
  fallback:'本机模型暂不可用，当前仅用原搜索。修复后可重试。',
  clearing:'已停止增强读写。正在核对本工程副本和向量。',
  retry:'记录已删除，向量尚未确认清除。可重试清理，原搜索仍可用。',
  cleared:'已核实副本和向量清除完成。YSS 原件及预置模型已保留。',
  denied:'本工程资料已移出可用范围。重新获得权限后须重新核验。',
}
export const scenarios = {ready:'已启用样例',off:'首次启用',fallback:'本机模型不可用',retry:'停用后清理中断',denied:'工程访问权撤销'}
export const entries = {user:'用户手动检索',lin:'林的普通单聊',xia:'夏的普通单聊',channel:'支付协作频道'}
export const owners:Record<string,string> = {all:'全部助手',lin:'林',xia:'夏'}
export const projects: Record<string,string> = {a:'支付服务 · 甲',b:'支付服务 · 乙'}
export const types: Record<string,string> = {all:'全部类型',fact:'项目共享事实',personal:'工程私用记忆',history:'普通问答'}
export interface Row {
  id:string; project:string; title:string; body:string; type:string; owner?:string; channel?:string
  cues:string[]; date:string; time:string; version:string
}
export const records:Row[] = [
  {id:'F',project:'a',title:'支付请求的幂等约束',body:'同一业务单号的支付请求必须幂等。再次提交时返回首次处理结果。',type:'fact',cues:['重复扣款','二次扣费','重复支付','幂等'],date:'2026-12-14',time:'12 月 14 日 10:28',version:'v3'},
  {id:'G',project:'a',title:'支付通知的去重规则',body:'通知重发采用模板去重。此约定只适用于通知发送。',type:'fact',cues:['消息发了两次','通知重复','通知重发'],date:'2026-12-13',time:'12 月 13 日 16:20',version:'v2'},
  {id:'L',project:'a',owner:'lin',title:'先列出验证依据',body:'遇到支付重试，先在答复中列出业务单号和首笔回执的核对方法。',type:'personal',cues:['重复扣款','二次扣费','验证依据'],date:'2026-12-13',time:'12 月 13 日 15:40',version:'v1'},
  {id:'X',project:'a',owner:'xia',title:'用表格说明处理结果',body:'解释支付重试时，用表格分别说明首次提交和再次提交的结果。',type:'personal',cues:['重复扣款','二次扣费','处理结果'],date:'2026-12-12',time:'12 月 12 日 09:45',version:'v1'},
  {id:'H',project:'a',owner:'lin',title:'支付页面检查',body:'已核对支付按钮的禁用状态和恢复时机。',type:'history',cues:[],date:'2026-12-12',time:'12 月 12 日 09:12',version:'原轮次'},
  {id:'C',project:'a',channel:entries.channel,title:'支付协作频道的联调记录',body:'本周联调先核对支付回执格式，再检查通知内容。',type:'history',cues:[],date:'2026-12-12',time:'12 月 12 日 10:20',version:'原轮次'},
  {id:'B',project:'b',title:'收款复核约定',body:'支付异常时由复核岗核对两次交易的流水号。',type:'fact',cues:['重复扣款','二次扣费','收款'],date:'2026-12-11',time:'12 月 11 日 16:18',version:'v2'},
]
export type Hit = Row & {exact:boolean; semantic:boolean; original:boolean; enhanced:boolean}

// 仅用于合成样例。实际接入时，检索词仍由 YSS 的敏感内容检查处理。
export function invalidDemoQuery(query:string) {
  return !query || query.length>64 || /[\r\n]|密码|令牌|凭据|密钥|password|bearer|(?:passwd|(?:api|secret)[_-]?key|(?:(?:access|private|auth)[_-]?)?token)\s*[:=]/i.test(query)
}
export function matchLabel(hit:Hit) {
  return hit.exact ? (hit.semantic ? '精确 + 语义' : '精确') : '语义'
}

export function searchDemo(q:string, rows:Row[], enabled:boolean, owner:string, manual:boolean) {
  const hits:Hit[]=[]
  for(const item of rows) {
    const exact=q.split(/\s+/).every(t=>(item.title+' '+item.body).toLowerCase().includes(t.toLowerCase()))
    const eligible=item.type==='fact'||(item.type==='personal' && item.owner===owner)
    const semantic=enabled&&eligible&&item.cues.some(x=>q.includes(x))
    // 原搜索指定助手后按助手归属筛选，项目共享事实没有助手归属。
    const original=exact && (!manual || owner==='all' || item.owner===owner)
    const enhanced=enabled && eligible && (exact||semantic)
    if(original||enhanced) hits.push({...item,exact,semantic,original,enhanced})
  }
  return hits.sort((a,b)=>Number(b.exact)-Number(a.exact))
}
