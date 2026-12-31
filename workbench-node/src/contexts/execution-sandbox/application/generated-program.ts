import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { safeText } from '../worktree/verification-sources.js'

// A saved test is an application-owned program of bounded, typed operations.
// It never contains a command, a host, arbitrary expressions or source code.
// Even a saved program must be rebound to the current production inventory.
export type Value = string | number | boolean | null | Value[] | { [key:string]:Value }
export type Oracle = { field?:string[]; expected:Value }
export type Invocation = {
  engine:'module'|'java'
  file:string; member:string
  java?:{owner:string; types:string[]}
  examples:{args:Value[];checks:Oracle[]}[]
}
export type Operation =
  | {do:'click'|'clear'|'check'|'uncheck'|'enter';label:string}
  | {do:'fill'|'select';label:string;value:string}
export type UiCheck =
  | {read:'visible'|'contains'|'enabled'|'checked';label:string;expected:boolean}
  | {read:'value';label:string;expected:string}
  | {read:'count';label:string;expected:number}
export type PageProgram = {
  engine:'dom';file:string
  examples:{actions:Operation[];checks:UiCheck[]}[]
}
export type ServiceTarget = {server:'node';member:string} | {
  server:'spring';module:string; application:string; postgres:boolean
}
export type HttpProgram = {
  engine:'http';file:string;target:ServiceTarget
  examples:{method:'GET'|'POST';path:string;body?:Value;status?:number;checks:Oracle[]}[]
}
export type Program = Invocation | PageProgram | HttpProgram
export type GeneratedService = {kind:'request';program:HttpProgram;stamp:string}
export type CaseBinding = {program:Program; stamp:string; runtime:string; reused:boolean}

export const programKey=(program:Program)=>sha256(JSON.stringify(['workbench-case/1',program]))
export const compact=(text:string)=>text.normalize('NFKC').replace(/[\s「」“”"'！!,，。·《》\x60]/gu,'').toLowerCase()
export const tidy=(value:string)=>value.trim().replace(/^[①-⑳]\s*|^\d+[)）、]\s*/,'').replace(/[。；;！]+$/u,'').replace(/\x60([A-Za-z0-9_.-]+)\x60/g,'$1').trim()
export function inert(s:string) {
  return s.length<=120 && !/[\u0000-\u001f\u007f\ufffd\u202a-\u202e\u2066-\u2069]|[\\\x60<>$]|[:/]{2}|[0-9]{10}|(?:secret|token|password|authorization|cookie|bearer|口令|密码|密钥|验证码)/iu.test(s) && safeText(s)
}
export const identifier=(key:string)=>/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(key) &&
  !/^(?:constructor|prototype|__proto__|toString|valueOf)$/i.test(key) && inert(key)
export function validData(value:unknown,depth=0): value is Value {
  if (depth>4) return false
  if (value===null || typeof value==='boolean') return true
  if (typeof value==='number') return Number.isFinite(value) && Math.abs(value)<=1e9 && !Object.is(value,-0)
  if (typeof value==='string') return inert(value)
  if (Array.isArray(value)) return value.length<=32 && value.every(v=>validData(v,depth+1))
  if (typeof value!=='object' || Object.getPrototypeOf(value)!==Object.prototype) return false
  const rows=Object.entries(value)
  return rows.length<=16 && rows.every(([k,v])=>identifier(k) && validData(v,depth+1))
}
export function literal(s:string):Value|undefined {
  const t=s.trim()
  if (/^(?:空字符串|空文本|空白字符串)$/.test(t)) return ''
  if (/^[「“‘']/.test(t)) {
    const m=/^(?:「([^「」]*)」|“([^“”]*)”|‘([^‘’]*)’|'([^']*)')$/.exec(t)
    const v=m?.slice(1).find(x=>x!==undefined)
    return v!==undefined && inert(v) ? v : undefined
  }
  if (!t || t.length>1200 || /[\\\x60<>$]/u.test(t)) return
  try {
    const v:unknown=JSON.parse(t)
    if (!validData(v)) return
    // Reject duplicate keys, exponent rounding, and other non-literal forms.
    if (JSON.stringify(v)!==t.replace(/"[^"]*"|\s+/g,p=>p[0]==='"'?p:'')) return
    return v
  } catch { return }
}

const unit='(?:天|日|周|星期|个月|月|年|分钟|秒|小时|千米|公里|米|厘米|千克|公斤|克|张|分|元|块|件|个|条|人|次|份|本|页|个工作日|%|℃|分贝|积分|元钱|days?|weeks?|hours?|minutes?|kg)'
export function scalar(s:string) {
  const val=literal(s)
  if (val!==undefined) return val
  const m=new RegExp('^(-?\\d+(?:\\.\\d+)?)\\s*'+unit+'$','iu').exec(s.trim())
  return m ? literal(m[1]) : undefined
}

export function expected(text:string):Oracle[]|undefined {
  let s=tidy(text)
  s=s.replace(/^(?:页面|接口|系统|服务|函数|方法)?(?:应当|应该|应|将)?(?:显示|返回|得到|输出|提示|结果|响应|值|说明|合计|总计|总额|金额|数量|总价|等于|为|equals?|returns?|shows?|outputs?)\s*(?:结果|内容|值)?\s*(?:等于|为|是|[:：=])?\s*/i,'')
  const value=scalar(s)
  if (value!==undefined) return [{expected:value}]
  const checks:Oracle[]=[]
  const parts=s.split(/[,，；;]\s*(?=[a-zA-Z]\w*(?:[.\[][^\s,，;；=:：为是]{1,50})?\s*(?:为|等于|是|[:：=]))/)
  for (const part of parts) {
    const m=/^\s*([a-zA-Z]\w*(?:\.[a-zA-Z]\w*|\[(?:0|[1-9]\d?)\]){0,4})\s*(?:为|等于|是|[:：=])\s*(.+)$/u.exec(part)
    const v=m && scalar(m[2])
    if (!m || v===undefined) return
    const field=m[1].replace(/\[(\d+)\]/g,'.$1').split('.')
    if (!field.every(property)) return
    checks.push({field,expected:v})
  }
  if (checks.length && checks.length<=8 && new Set(checks.map(c=>c.field!.join('.'))).size===checks.length) return checks
}

const index=(s:string)=>/^(?:0|[1-9]\d?)$/.test(s)
const property=(s:string)=>index(s) || identifier(s)
export function readField(value:unknown,check:Oracle) {
  let result=value
  for (const field of check.field??[]) {
    if (!property(field) || index(field) && !Array.isArray(result) ||
        !result || typeof result!=='object' || !Object.hasOwn(result,field)) return
    result=(result as Record<string,unknown>)[field]
  }
  return result
}

export function matches(value:unknown,check:Oracle) {
  return isDeepStrictEqual(readField(value,check),check.expected)
}

export const render=(value:Value)=>typeof value==='string'?'「'+value+'」':JSON.stringify(value)
export const fieldName=(path?:string[])=>path?.join('.').replace(/\.(\d+)\b/g,'[$1]')
export const labelCheck=(check:Oracle)=>(check.field?.length ? fieldName(check.field)+' = ':'')+render(check.expected)
const labels={visible:'可见',contains:'包含',enabled:'可用',checked:'选中',value:'输入值',count:'条数'}
export const uiCheck=(check:UiCheck)=>'「'+check.label+'」'+labels[check.read]+' = '+
  (typeof check.expected==='boolean'?(check.expected?'是':'否'):render(check.expected))
export const operation=(o:Operation)=>({click:'点击',enter:'按回车',fill:'填写',select:'选择',clear:'清空',check:'勾选',uncheck:'取消勾选'})[o.do]+
  (o.label?'「'+o.label+'」':'')+('value' in o?' '+render(o.value):'')
export function describeProgram(p:Program) {
  if (p.engine==='dom') return p.examples.map(r=>r.actions.map(operation).join('，')+' → '+r.checks.map(uiCheck).join('，'))
  if (p.engine==='http') return p.examples.map(r=>r.method+' '+r.path+(r.body===undefined?'':' '+render(r.body))+
    ' → '+(r.status?'HTTP '+r.status+'，':'')+r.checks.map(labelCheck).join('，'))
  return p.examples.map(r=>p.member+'('+r.args.map(render).join(', ')+') → '+r.checks.map(labelCheck).join('，'))
}
