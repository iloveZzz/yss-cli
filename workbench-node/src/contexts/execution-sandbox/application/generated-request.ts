import { expected, identifier, inert, literal, tidy, type HttpProgram, type Value } from './generated-program.js'
import type { Route } from './generated-symbols.js'
import { matchStrength, namedValues, type Intent, type Pair } from './generated-inputs.js'

// Only local routes declared by production code can be bound. A host, port,
// header, authorization value, free command or arbitrary URL is not an input.
export function requestPath(raw:string) {
  const parts=raw.split('?')
  if (raw.length>384 || parts.length>2 || !inert(parts[0]) || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+){0,8}$/.test(parts[0]) ||
      /\/(?:admin|internal|management|actuator|login|logout|auth|credentials|password|secret|token|sessions?|keys?)(?:\/|$)/i.test(parts[0])) return
  const params=new URLSearchParams()
  if (parts.length>1) {
    for (const term of parts[1].split('&')) {
      const kv=term.split('=')
      if (kv.length!==2 || !identifier(kv[0]) || params.has(kv[0]) || params.size>=8 || kv[1].length>72 ||
          !/^[\p{L}\p{N}_.-]*$/u.test(kv[1]) || !inert(kv[1])) return
      params.append(kv[0],kv[1])
    }
  }
  return raw
}
function matchesPath(declared:string,actual:string) {
  const a=declared.split('/'), b=actual.split('?')[0].split('/')
  return a.length===b.length && a.every((term,i)=>term===b[i] || term.startsWith(':') || term.startsWith('{'))
}

export function bindRequest(route:Route,pairs:Pair[],intent:Intent) {
  const examples:HttpProgram['examples']=[]
  let score=6
  const {method,target,file}=route
  for (const pair of pairs) {
    const action=tidy(pair.action).replace(/^请求\s*|^调用\s*/,'').replace(/\x60([^\x60]+)\x60/g,'$1')
    const explicit=/^(GET|POST)\s+(\/[^\s，,；;]+)(?:[\s，,；;]+(?:提交|请求体为|传入|JSON|body)?\s*(\{.*\}))?$/i.exec(action)
    let path=route.path
    let body:Value|undefined
    if (explicit) {
      if (explicit[1].toUpperCase()!==method || !matchesPath(route.path,explicit[2])) return
      path=explicit[2]
      if (explicit[3]) body=literal(explicit[3])
      if (explicit[3] && body===undefined || method==='GET' && explicit[3]) return
    } else {
      score=matchStrength([],route.labels,intent)
      if (!score || route.params.length>8) return
      let inputs=action
      for (const label of route.labels) if (inputs.startsWith(label)) inputs=inputs.slice(label.length)
      inputs=inputs.replace(/^[，,:：\s]*(?:输入|传入|提交|填写|选择)?\s*/,'')
      const keys=route.params
      const ids=route.path.split('/').filter(s=>/^[{:]/.test(s)).map(s=>s.replace(/[{}:]/g,''))
      if (method==='GET') {
        const args=[...ids,...keys]
        if (!args.length) {if (inputs) return}
        else {
          if (new Set(args).size!==args.length || !args.every(identifier)) return
          const values=namedValues(inputs,args)
          if (!values || values.some(v=>!['string','number','boolean'].includes(typeof v) ||
              !/^[\p{L}\p{N}_.-]+$/u.test(String(v)))) return
          path=route.path.split('/').map(s=>/^[{:]/.test(s)?values[ids.indexOf(s.replace(/[{}:]/g,''))]:s).join('/')
          if (keys.length) path+='?'+keys.map((k,i)=>k+'='+values[ids.length+i]).join('&')
        }
      } else {
        if (ids.length) return
        body=literal(inputs)
        if (body===undefined && keys.length && keys.every(identifier)) {
          const fields=namedValues(inputs,keys)
          if (fields) body=Object.fromEntries(keys.map((k,i)=>[k,fields[i]]))
        }
      }
    }
    if (!requestPath(path) || method==='POST' && (!body || typeof body!=='object' || Array.isArray(body))) return
    const status=/^(?:返回\s*)?(?:HTTP\s*|状态码(?:为)?\s*)(2\d\d)(?:\s*[,，;；]\s*|\s+)/i.exec(pair.result)
    const checks=expected(pair.result.slice(status?.[0].length??0))
    if (!checks || checks.some(c=>c.field && /^(?:code|status|success|message|ok|error|timestamp|requestId)$/i.test(c.field.join('.')))) return
    if (checks.every(c=>!c.field && c.expected!==null && typeof c.expected==='object' && !Array.isArray(c.expected) &&
        Object.keys(c.expected).every(k=>/^(?:code|status|success|message|ok|error|timestamp|requestId)$/i.test(k)))) return
    examples.push({method,path,...body!==undefined?{body}:{},...status?{status:Number(status[1])}:{},checks})
  }
  return {score,program:{engine:'http',file,target,examples} satisfies HttpProgram}
}
