import { safeText } from '../worktree/verification-sources.js'
import type { Assertion } from './home-assertions.js'

export type Scalar = string | number | boolean
export type DataRow = Scalar[] | Record<string, Scalar>
export type Table = {
  file:string; suite:string[]; name:string; offset:number; end?:number; digest:string
  assertions:Assertion[]
  keys?:string[]; columns:('number'|'string'|'boolean')[]
}
export type Example = Pick<Table,'offset'|'digest'> & { data:DataRow }

function valueOf(text:string,type:Table['columns'][number]):Scalar|undefined {
  // Only unambiguous, bounded examples. Paths, URLs, free text, IDs and
  // format strings are not valid input to a generated test.
  const quoted=[...text.matchAll(/「([^」]*)」|“([^”]*)”|"([^"]*)"/gu)]
  if (type==='string') {
    if (quoted.length!==1) return
    const value=quoted[0].slice(1).find(v=>v!==undefined)
    if (value===undefined || !/^[\p{L}\p{N} ￥¥.,，+_-]{0,48}$/u.test(value) ||
        /\d{10}|^[-.]{1,2}$/.test(value) || !safeText(value)) return
    return value
  }
  const literals=type==='number' ? text.match(/[-+]?\d+(?:\.\d+)?/g) : text.match(/\b(?:true|false)\b/g)
  if (literals?.length!==1) return
  if (type==='boolean') return literals[0]==='true'
  const value=Number(literals[0])
  if (Number.isSafeInteger(value) && Math.abs(value)<=1_000_000 && String(value)===literals[0]) return value
}

const compact=(s:string)=>s.normalize('NFKC').replace(/[\s「」“”"。，,！]/gu,'')
const syntax=/%[sdi]|\$[a-zA-Z]\w*/g

// Bind the complete operation and observable outcome to the project's own
// parameterized title. An ID, a word overlap or a similar number is never a
// reason to substitute an example. No regular expressions come from the spec.
export function exampleFor(table:Table,action:string,expected:string) {
  if (!action || !expected || action.length>500 || expected.length>500) return
  const a=valueOf(action,table.columns[0]), b=valueOf(expected,table.columns[1])
  if (a===undefined || b===undefined) return
  const args=[a,b]
  let next=0
  const name=table.name.replace(syntax,()=>String(args[next++]))
  if (!['','时','后','，','则','应','得到','为','=>','→'].some(mid=>
      compact(action+mid+expected)===compact(name)) || !safeText(name)) return
  const {file,offset,digest,keys,suite,assertions}=table
  const data=keys ? Object.fromEntries(keys.map((key,i)=>[key,args[i]])) : args
  return {file,name,suite,labels:[],assertions,example:{offset,digest,data}}
}

export function tableShape(name:string,raw:DataRow[]) {
  const fields=name.match(syntax)
  if (!fields || fields.length!==2 || compact(name.replace(syntax,'')).length<6 || name.length>160 ||
      /[\r\n]| # |__proto__|constructor|prototype/i.test(name) || !safeText(name)) return
  const named=fields.every(s=>s.startsWith('$'))
  const keys=named?fields.map(s=>s.slice(1)):undefined
  if (keys && keys[0]===keys[1]) return
  const columns:Table['columns']=[]
  for (const row of raw) {
    if (Object.keys(row).length!==2 || (keys ? Array.isArray(row) || !keys.every(k=>Object.hasOwn(row,k)) : !Array.isArray(row))) return
    for (let i=0;i<2;i++) {
      const type=typeof (Array.isArray(row)?row[i]:row[keys![i]])
      if ((type!=='number' && type!=='boolean' && type!=='string') || (columns[i] && columns[i]!==type) ||
          (!keys && !['%s',...(type==='number'?['%i','%d']:[])].includes(fields[i]))) return
      columns[i]=type
    }
  }
  return {keys,columns}
}
