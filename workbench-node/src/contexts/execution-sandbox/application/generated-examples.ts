import { declaredChecks, resultChecks } from '../../../protocol/acceptance-criteria.js'
import type { ReaderClause } from '../../../protocol/spec-reader.js'
import { expected, inert, scalar, tidy } from './generated-program.js'
import type { Intent, Pair } from './generated-inputs.js'

const lines=(s:string)=>s.split(/<br\s*\/?>|\n/i).map(tidy).filter(Boolean)
const units='(?:件|个|份|天|张|岁|分|元|年|次|人|条|个字符|字符|位)?'
const integer='(-?(?:0|[1-9][0-9]{0,5}))'
const operators=['大于等于','小于等于','不少于','不低于','不超过','不高于','至少','至多','达到','满','超过','大于','小于','少于','低于','高于','>=','<=','≥','≤','>','<']
type Examples={pairs:Pair[];source?:'边界值'|'规格样例'|'计算规则'}

// Derive values only from an explicit two-way rule in the AC or the
// uniquely referenced requirement. Never inspect the implementation to
// infer the oracle. Keep both sides, the exact threshold, and the interior.
function boundaries(action:string,result:string):Pair[]|undefined {
  const input=/^(?:输入|填写|传入|给定|设置|选择|校验|检查)(?:任意|不同的?|多个|一组)?\s*([\p{Script=Han}A-Za-z]{0,15})(?:（整数）|\(整数\))?$/u.exec(action)
  if (!input || /不含|除了|非负|正数|正整数|负数|且|并|仅|偶数|奇数/.test(input[1])) return
  const rule=/^(?:当|若|如果)?(.+?)(?:时|则)?\s*[,，]?\s*(?:返回|输出|显示|为)\s*(.+?)\s*[,，;；。]\s*(?:否则|其余情况|其他情况)(?:下)?\s*(?:返回|输出|显示|为)?\s*(.+)$/u.exec(result)
  if (!rule || rule[2]===rule[3] || !expected(rule[2]) || !expected(rule[3])) return
  const condition=rule[1].replace(/\s/g,'')
  const variable='([\\p{Script=Han}A-Za-z]{0,15}?)'
  const interval=new RegExp('^'+variable+'(?:在|介于)?'+integer+'(?:到|至|~|～)'+integer+units+
    '(?:之间)?(?:（含两端）|\\(含两端\\)|含两端|（含边界）)$','u').exec(condition)
  const threshold=new RegExp('^'+variable+'('+operators.join('|')+')'+integer+units+'$','u').exec(condition)
  if (!interval && !threshold) return
  const field=(interval??threshold)![1]
  if (/且|或|非|并|不|除|只有|没有|未|仅/.test(field)) return
  const strings=/长度$/.test(field) || /字符数$/.test(field)
  const key=field.replace(/(?:的)?(?:长度|字符数)$/,'')
  if (key && !input[1].includes(key) && !/^(?:输入值|数值|整数|值|输入|数字|字符串)$/.test(key)) return
  if (!strings && /字符串|文本/.test(input[1])) return
  let min=-Infinity,max=Infinity
  const points=new Set<number>()
  function around(n:number) { for (const v of [n-1,n,n+1]) points.add(v) }
  if (interval) {
    min=Number(interval[2]);max=Number(interval[3])
    if (max<min) return
    around(min);around(max)
    points.add(Math.floor((max+min)/2))
  } else {
    const op=threshold![2],n=Number(threshold![3])
    if (['大于等于','不少于','不低于','至少','达到','满','>=','≥'].includes(op)) min=n
    else if (['小于等于','不超过','不高于','至多','<=','≤'].includes(op)) max=n
    else if (['超过','大于','高于','>'].includes(op)) min=n+1
    else max=n-1
    around(n)
  }
  const pairs:Pair[]=[]
  for (const n of [...points].sort((a,b)=>a-b)) {
    if (strings && n<0) continue
    if (strings && n>96) return
    pairs.push({action:strings?'「'+'a'.repeat(n)+'」':String(n),result:n>=min && n<=max ? rule[2] : rule[3]})
  }
  return new Set(pairs.map(r=>r.result)).size===2?pairs:undefined
}

function calculation(action:string,result:string):Pair[]|undefined {
  const match=/^(?:(?:返回|显示|输出)?(?:[\p{Script=Han}\w]{1,12})?\s*(?:等于|为|=|：|:)|返回|显示|输出)\s*([\p{Script=Han}A-Za-z_]{1,14})\s*([×*+÷/-])\s*([\p{Script=Han}A-Za-z_]{1,14})$/u.exec(result)
  if (!match || match[1]===match[3] || /不等于|不为|不是|非|取整|舍入|四舍五入/.test(result)) return
  const values=new Map<string,number>()
  for (const p of action.replace(/^(?:输入|给定|设置|传入)\s*/,'').split(/[，,；;、]/)) {
    const m=/^\s*([\p{Script=Han}A-Za-z_]{1,14}?)\s*(?:为|是|=|：|:)\s*(.+)$/u.exec(p)
    if (!m || values.has(m[1])) return
    const value=scalar(m[2])
    if (typeof value!=='number' || !Number.isSafeInteger(value)) return
    values.set(m[1],value)
  }
  const a=values.get(match[1]),b=values.get(match[3])
  if (values.size!==2 || a===undefined || b===undefined) return
  const op=match[2]
  const v=op==='+'?a+b:op==='-'?a-b:op==='*'||op==='×'?a*b:a/b
  if (Number.isSafeInteger(v) && Math.abs(v)<=1e9) return [{action,result:String(v)}]
}

function table(context:string) {
  const records=context.split('\n').map(l=>l.trim().replace(/^\||\|$/g,'').split('|').map(tidy))
  const heads=records.flatMap(([a,b,...other],i)=>!other.length && /^(?:操作|输入|前提与操作|input|when)$/i.test(a) &&
    /^(?:预期|预期结果|输出|返回值|结果|expected|output|then)$/i.test(b)?[i]:[])
  if (heads.length!==1 || !records[heads[0]+1]?.every(v=>/^:?-{2,}:?$/.test(v))) return
  const pairs:Pair[]=[]
  for (const cells of records.slice(heads[0]+2)) {
    if (cells.length===1) break
    const [action,result]=cells
    if (cells.length!==2 || !action || !result || pairs.length>=12) return
    pairs.push({action,result})
  }
  return pairs.length?pairs:undefined
}

function expand(action:string,result:string,intent:Intent):Examples|undefined {
  let rule=result
  if (intent.context.length===1) {
    const body=intent.context[0][1]
    if (/^(?:按|分别|逐条|依次|使用)?(?:本需求|规格|上表|表中|上述|下表|全部|各组|各行)*(?:的)?(?:样例|示例|输入)(?:逐条|逐一|依次)?(?:输入|验证|执行|操作|检查|计算)?$/.test(action) &&
        /^(?:与|按|符合)?(?:表中|本需求|规格|示例|样例|上表|下表|各组|各自)*(?:的)?(?:输出|预期|结果|预期结果)(?:相同|一致|相符|返回|显示)$/.test(result)) {
      const pairs=table(body)
      if (pairs) return {pairs,source:'规格样例'}
    }
    const ref=/^按(?:本需求|规格|上述)?「([^」]{2,32})」(?:规则)?(?:判定|计算|输出|返回|显示)$/.exec(result)
    if (ref && inert(ref[1])) {
      const rules=body.split('\n').flatMap(line=>{
        const m=/^(?:[-*]\s*)?([^：:]{2,35})[：:]\s*(.+)$/u.exec(line.trim())
        return m && m[1].replace(/^「|」$/g,'')===ref[1]?[tidy(m[2])]:[]
      })
      if (rules.length!==1) return
      rule=rules[0]
    }
  }
  const limits=boundaries(action,rule)
  if (limits) return {pairs:limits,source:'边界值'}
  const arithmetic=calculation(action,rule)
  if (arithmetic) return {pairs:arithmetic,source:'计算规则'}
  const list=/^(?:分别|依次)?(?:输入|传入|选择|给定|填写)\s*(.+)$/u.exec(action)
  const outputs=/^(?:结果)?分别(?:显示|输出|得到|返回|是|为)?\s*(.+)$/u.exec(result)
  if (list && outputs) {
    const args=list[1].split(/[、；;]/).map(tidy), results=outputs[1].split(/[、；;]/).map(tidy)
    if (args.length<2 || args.length>12 || args.length!==results.length || args.some(v=>scalar(v)===undefined)) return
    return {pairs:args.map((action,i)=>({action,result:results[i]})),source:'规格样例'}
  }
}

// Preserve repeated expected values. A list of separate actions for one
// outcome stays one interaction. Never drop a required assertion.
export function examplePairs(ac:ReaderClause,intent:Intent):Examples|undefined {
  if (intent.expected.length>8000 || intent.instruction.length>8000) return
  const declared=declaredChecks(ac)
  const operations=lines(intent.instruction)
  const raw=lines(intent.expected)
  let results=raw.length>1?raw:resultChecks(ac).map(tidy).filter(Boolean)
  if (results.length===1 && operations.length>1 && /^分别/.test(results[0])) {
    const parts=results[0].replace(/^分别(?:显示|输出|得到|返回|是|为)?/,'').split(/[、；;]/).map(tidy)
    if (parts.length===operations.length) results=parts
  }
  if (!operations.length || !results.length || operations.length>12 || results.length>12 ||
      declared.length && !declared.every(d=>[...operations,...results].some(v=>v.includes(d)))) return
  if (operations.length===1) {
    const result=results.join('；'),action=operations[0]
    if (!declared.length && results.length===1 && action.length<300 && result.length<400) {
      const examples=expand(action,result,intent)
      if (examples) return examples
    }
    return {pairs:[{action,result}]}
  }
  if (results.length===1) return {pairs:[{action:operations.join('，'),result:results[0]}]}
  if (operations.length===results.length) return {pairs:operations.map((action,i)=>({action,result:results[i]}))}
}
