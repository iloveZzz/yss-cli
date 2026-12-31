import { compact, expected, identifier, inert, literal, scalar, tidy, type Invocation, type Value } from './generated-program.js'
import type { Callable } from './generated-symbols.js'

export type Pair={action:string;result:string}
export type Intent={title:string;instruction:string;expected:string;signature:string;context:string[][]}

const words:Record<string,string[]>={
  day:['天','日'],week:['周','星期'],hour:['小时'],minute:['分钟'],second:['秒'],month:['个月','月'],
  year:['年'],cent:['分'],yuan:['元'],kg:['公斤','千克'],gram:['克'],
  total:['合计','总额','总数','总价'],amount:['金额','款额'],price:['价格','单价','售价'],
  quantity:['数量'],count:['个数','数量','总数'],tax:['税'],rate:['比率','费率','税率','利率'],
  discount:['折扣','优惠'],fee:['费用','收费'],cost:['成本','费用'],shipping:['配送','运费','物流'],
  date:['日期'],order:['订单'],code:['编码','编号','代码'],id:['标识','编号'],name:['名称','姓名','名字'],
  normalize:['规范','标准化','去除空格','整理'],format:['格式','格式化'],label:['标签','名称','文案'],
  status:['状态'],type:['类型'],method:['方式'],contact:['联系'],value:['值','数值'],
  valid:['有效','合法','校验'],validate:['校验','验证'],length:['长度'],sum:['求和','合计','相加'],
  add:['相加','加法'],multiply:['相乘','乘法'],upper:['大写'],lower:['小写'],trim:['去除空格','去除首尾空格'],
  keyword:['关键词','关键字','搜索词'],search:['搜索','查找'],product:['商品','产品','货品'],
  stock:['库存'],number:['数字','编号'],limit:['上限','限额'],round:['取整','四舍五入'],
  score:['得分','分数'],point:['积分'],weight:['重量'],customer:['客户'],unit:['单位','单价'],
  delivery:['配送','交货'],duration:['时长','周期'],time:['时间'],remaining:['剩余'],balance:['余额'],
  parse:['解析'],percent:['百分比'],string:['字符串'],text:['文字','文本'],email:['邮箱','电子邮件'],
}
const pieces=(s:string)=>s.replace(/([a-z\d])([A-Z])/g,'$1 $2').toLowerCase().split(/[\s_]+/).filter(Boolean)
function meanings(k:string) {
  const hints=words[k]??(k.endsWith('s')?words[k.slice(0,-1)]:undefined)
  return hints??[]
}
function hasName(text:string,name:string) {
  if (!identifier(name)) return false
  return new RegExp('(?:^|[^A-Za-z0-9_])'+name+'(?=$|[^A-Za-z0-9_])','i').test(text)
}

function anchoredByWords(name:string,description:string) {
  const tokens=pieces(name).filter(t=>!['get','set','to','of','in','by','the','for','is','from','calc','calculate','convert','compute'].includes(t))
  if (tokens.length<2 || tokens.length>7) return false
  const values=tokens.map(t=>meanings(t).find(v=>description.includes(v)))
  // Unit conversions must also match direction, e.g. days to weeks.
  if (!values.every(Boolean) || new Set(values).size<2) return false
  if (pieces(name).includes('to')) {
    const start=description.indexOf(values[0]!)
    if (start<0 || start>=description.lastIndexOf(values.at(-1)!)) return false
  }
  return true
}
export function matchStrength(names:string[],aliases:string[],intent:Intent) {
  const refs=[intent.title,intent.instruction]
  const context=intent.context.flat()
  if (names.some(n=>n.length>=2 && n!=='default' && refs.some(t=>hasName(t,n)))) return 5
  if (aliases.some(a=>compact(a).length>=3 && refs.some(t=>compact(t).includes(compact(a))))) return 4
  if (names.some(n=>n.length>=3 && n!=='default' && context.some(t=>hasName(t,n))) ||
      aliases.some(a=>compact(a).length>=4 && context.some(t=>compact(t).includes(compact(a))))) return 3
  if (names.some(n=>anchoredByWords(n,refs.join(' ')+' '+intent.expected))) return 2
  if (names.some(n=>anchoredByWords(n,context.join(' ')+' '+refs.join(' ')+' '+intent.expected))) return 1
  return 0
}

export function namedValues(text:string,keys:string[]) {
  const found=new Map<string,Value>()
  const json=literal(text)
  if (json && typeof json==='object' && !Array.isArray(json) && keys.length===Object.keys(json).length &&
    keys.every(k=>Object.hasOwn(json,k))) return keys.map(k=>json[k])
  const parts=text.split(/[，,、；;]/)
  if (parts.length!==keys.length) return
  for (const raw of parts) {
    const m=/^\s*([A-Za-z_][A-Za-z0-9_]*|[\p{Script=Han}]{1,10})\s*(?:为|是|[:：=])?\s*(.+)$/u.exec(raw)
    if (!m) return
    const name=m[1].replace(/(?:为|是)$/u,'')
    const candidates=keys.filter(k=>k===name || meanings(k.toLowerCase()).includes(name) ||
      anchoredByWords(k,name))
    const value=scalar(m[2])
    if (candidates.length!==1 || found.has(candidates[0]) || value===undefined) return
    found.set(candidates[0],value)
  }
  return keys.map(k=>found.get(k)!)
}

function argumentsFor(fn:Callable,action:string) {
  let raw=tidy(action).replace(/^(?:用户|员工)?(?:输入|填写|录入|选择|设置|指定|提交|使用|传入|给定|调用|执行|计算|给出|input|given|call)\s*(?:参数|数据|样例|值)?\s*(?:为|是|[:：])?\s*/i,'')
  for (const name of [fn.name,fn.member,...fn.aliases]) {
    if (!name || !raw.startsWith(name)) continue
    raw=raw.slice(name.length).replace(/^\s*(?:输入|传入|参数|[:：])?\s*/,'')
    break
  }
  if (/^\(.*\)$/.test(raw)) raw=raw.slice(1,-1)
  const params=fn.args
  const assigned=namedValues(raw,params)
  if (assigned) return assigned
  if (params.length===1) {
    const value=scalar(raw)
    if (value!==undefined) return [value]
    const field=/^([\p{Script=Han}]{1,12})\s*(?:为|是|[:：=])?\s*([「“"'].+|[-+]?\d.*)$/u.exec(raw)
    if (field && !/如果|除了|除外|禁止|不|未|无|再|而|随后|之前|之后/.test(field[1])) {
      const v=scalar(field[2])
      if (v!==undefined) return [v]
    }
    const unit=/^(-?\d+(?:\.\d+)?)\s*([\p{Script=Han}]+?)的([\p{Script=Han}]{2,12})$/u.exec(raw)
    if (unit && scalar(unit[1]+unit[2])!==undefined && !/再|后|不|且|另/.test(unit[3])) return [Number(unit[1])]
    return
  }
  const list=literal('['+raw+']')
  if (Array.isArray(list) && list.length===params.length) return list
  const tuple=literal(raw)
  if (Array.isArray(tuple) && tuple.length===params.length) return tuple
  if (/[“「"'【]/.test(raw) && !/^[“「"']/.test(raw)) return
  const unlabelled=raw.split(/\s*(?:、|，|,|和|及|与)\s*/).map(s=>scalar(s))
  if (unlabelled.length===params.length && unlabelled.every((v):v is Value=>v!==undefined)) return unlabelled
}

function validJava(type:string,value:Value) {
  if (type==='String') return typeof value==='string'
  if (type.toLowerCase()==='boolean') return typeof value==='boolean'
  return typeof value==='number' && (type.toLowerCase()==='double' || Number.isInteger(value))
}

export function bindFunction(fn:Callable,pairs:Pair[]):Invocation|undefined {
  const examples:Invocation['examples']=[]
  for (const pair of pairs) {
    const args=argumentsFor(fn,pair.action)
    const checks=expected(pair.result)
    if (!args || !checks?.length || args.length!==fn.args.length ||
        fn.java && args.some((a,i)=>!validJava(fn.java!.types[i],a))) return
    if (fn.args[0]==='{}' && (!args[0] || typeof args[0]!=='object' || Array.isArray(args[0]))) return
    if (args.some(v=>typeof v==='string' && !inert(v))) return
    examples.push({args,checks})
  }
  return {engine:fn.java?'java':'module',file:fn.file,member:fn.member,...fn.java?{java:fn.java}:{},examples}
}
