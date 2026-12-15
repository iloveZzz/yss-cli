/** In-memory comparisons only. Evidence always uses offsets in the unchanged source. */
export const fold = (s:string) => s.normalize('NFKC').toLowerCase()
const words = new Intl.Segmenter('zh-CN',{granularity:'word'})
export function chineseText(source:string) {
  const tokens = Array.from(words.segment(source), ({index,segment,isWordLike}) =>
    ({start:index,end:index+segment.length,word:fold(segment),isWordLike}))
  return { source, tokens, normalized:tokens.map(t=>t.word).join('') }
}

export type MissingCondition = '会员身份'|'身份'|'版本'|'运行环境'|'时间范围'|'适用条件'
const negative = /(?:并非|不是|不属于|排除|不含|不适用于?|除了?|非|未|没[有]?|无)$/
function excluded(text:string, pos:number, end:number) {
  return negative.test(text.slice(0,pos).trimEnd()) || /^(?:除外|以外|不适用)/.test(text.slice(end).trimStart())
}

/** A trigger must be explicit. A substring inside an excluded object is not a trigger. */
export function matchesTerm(prompt:string, word:string) {
  const text=fold(prompt), term=fold(word.trim())
  if (!term) return false
  for (let i=text.indexOf(term); i>=0; i=text.indexOf(term,i+1)) {
    const end=i+term.length
    if (/[a-z0-9_]$/.test(text.slice(0,i)) && /^[a-z0-9_]/.test(term) ||
        /[a-z0-9_]$/.test(term) && /^[a-z0-9_]/.test(text.slice(end)) ||
        /\d$/.test(term) && /^\.\d/.test(text.slice(end))) continue
    if (!excluded(text,i,end)) return true
  }
  return false
}

// These are contrast sets, never a dictionary of interchangeable business terms.
const contrasts: [RegExp,string,MissingCondition?][] = [
  [/非会员|会员/g,'身份条件不同','会员身份'],
  [/实习生|正式员工|外包人员|外部协作者|普通用户|管理员|访客|供应商/g,'身份条件不同','身份'],
  [/在职|离职|退休/g,'人员状态不同','身份'],
  [/非工作日|工作日|自然日/g,'工作日与自然日或适用日期不同'],
  [/工作时间|非工作时间/g,'时间范围不同'],
  [/基础版|专业版|企业版|个人版|标准版|免费版|付费版|试用版|正式版|内测版|高级版|旗舰版/g,'适用版本不同','版本'],
  [/测试环境|生产环境|开发环境|预发环境|本地环境/g,'运行环境不同','运行环境'],
  [/导入|导出/g,'操作方向不同'],
  [/上传|下载/g,'操作方向不同'],
  [/入库|出库/g,'操作方向不同'],
  [/借出|归还/g,'操作阶段不同'],
  [/转入|转出/g,'操作方向不同'],
  [/试用账号|正式账号/g,'账号状态不同'],
  [/始发站|终点站/g,'起止方向不同'],
  [/有效|无效/g,'有效状态不同'],
  [/启用|停用/g,'启停状态不同'],
  [/线下|线上/g,'渠道条件不同'],
  [/华东|华中|华南|华北|西南|西北|东北/g,'地区不同'],
  [/国内|境外/g,'地区不同'],
  [/境内|境外/g,'地区不同'],
  [/国内|海外/g,'地区不同'],
  [/(?:北京|上海|广州|深圳|杭州|南京|成都|武汉)(?=仓|店|分部|分公司|区)/g,'地点不同'],
  [/跨部门|部门内/g,'部门范围不同'],
  [/首次|再次|末次/g,'动作次序不同'],
  [/成功|失败|超时/g,'处理状态不同'],
  [/周末|周一至周五|星期一到星期五/g,'时间范围不同'],
  [/邮箱|云盘/g,'业务对象不同'],
  [/请假|加班|外出/g,'申请类型不同'],
  [/普通工单|加急工单|紧急工单/g,'工单级别不同'],
  [/退款|退货|退票|改签/g,'操作对象不同'],
  [/审批|复核/g,'审核职责不同'],
]
const states=/付款|支付|通过审批|审核通过|星标|跟进|分配|签约|认证|激活|绑定|发货|结算|登记|生效|使用|上架|完成|开票|已读|未读/g
const phases=/审批|审核|过期|到期|生效|分配|回访|激活|领取|签约|付款|提交|发货|上线|结案|确认|通过/g
const comparePattern=/分别|对比|比较|区别|各自|有何不同|哪一种更/
export const comparing=(s:string)=>comparePattern.test(s)
function values(text:string,re:RegExp) {
  return new Set(Array.from(text.matchAll(re),m=>m[0].replace('星期一到星期五','周一至周五')))
}
function polarity(text:string) {
  const flags=new Map<string,boolean>()
  for(const m of text.matchAll(states)) {
    const word=m[0], i=m.index
    if (word==='使用' && !/(未|已)$/.test(text.slice(0,i))) continue
    flags.set(word.replace(/^[已未]读$/,'读'),word==='未读'||excluded(text,i,i+word.length))
  }
  return flags
}
function direction(text:string, action:string) {
  const token=text.indexOf(action)
  if (token<0) return
  return text.slice(token+action.length).match(/^(?:完成|通过|结束|成功|开始|之|以|时){0,2}([前后])/)?.[1]
}
export function contrastReason(query:string,body:string) {
  const q=fold(query), s=fold(body)
  const exceptions = [...s.matchAll(/除(?:了)?([^，。；]{1,12}?)(?:以)?外/g)]
  if (exceptions.some(m=>matchesTerm(q,m[1]))) return '当前对象属于例外范围'
  const only=s.match(/(?:仅限|只限)(管理员|会员|员工|主管|访客|普通用户|正式员工|外包人员)/)?.[1]
  if (only && !matchesTerm(q,only) && /管理员|会员|员工|主管|访客|普通用户|正式员工|外包人员/.test(q) && !comparing(q)) return '仅适用于其他身份'
  for (const [pattern,reason] of contrasts) {
    const asked=values(q,pattern)
    if (!asked.size) continue
    const found=values(s,pattern)
    if (found.size && ![...asked].some(v=>found.has(v))) return reason
  }
  const status=polarity(s)
  for(const [key,flag] of polarity(q)) {
    if(status.has(key)&&status.get(key)!==flag) return '对象状态或否定条件不同'
  }
  for(const t of q.match(phases)??[]) {
    const a=direction(q,t), b=direction(s,t)
    if(a && b && a!==b) return '事件前后条件不同'
  }
  for (const term of q.match(/员工|会员|访客|工作日|客户|管理员|工作时间|用户/g)??[]) {
    if (s.includes(term) && matchesTerm(q,term)!==matchesTerm(s,term) && !comparing(q)) return '身份或排除条件不同'
  }
  const version=q.match(/\bv\d+(?:\.\d+)*\b/g)
  if (version && s.match(/\bv\d+(?:\.\d+)*\b/g)?.every(v=>!version.includes(v))) return '当前版本不适用'
}

export function missingScope(query:string,body:string):MissingCondition|undefined {
  if (/^(?:谁|哪些人|什么人)/.test(query)) return
  if (/(?:仅限|只限)管理员/.test(body) && !/管理员|谁|哪些人|什么人/.test(query)) return '身份'
  for (const [pattern,,field] of contrasts) {
    if(!field || values(query,pattern).size || !values(body,pattern).size) continue
    if(field==='身份' && !/会员|在职|离职|正式员工|外包人员|实习生|普通用户|外部协作者/.test(body)) continue
    if (/谁|哪些人|什么人|什么版本|哪个版本|什么环境|哪个环境|适用对象|哪些版本/.test(query)) continue
    if ((body.match(pattern)??[]).some(t=>body.indexOf(t)<6 && !/包含|避免|不含|排除/.test(body.slice(0,body.indexOf(t))))) return field
  }
}

export function topicMatches(text:string,term:string) {
  const q=fold(text), key=fold(term)
  return matchesTerm(q,key) && !contrastReason(q,key)
}
