import { implementation, productionFile, type InventoryProject } from './generated-inventory.js'
import { namedValues } from './generated-inputs.js'
import { identifier, literal, validData, type HttpProgram, type ServiceTarget, type Value } from './generated-program.js'
import { requestPath } from './generated-request.js'
import { safeRoute, type Route } from './generated-symbols.js'
import { readEntry } from './scenario-catalog.js'
import { ServiceProblem } from './service-profile.js'
import type { ScenarioPlan } from './verification-scenario.js'

type Seed={path:string;body:Value;readBack?:boolean}
export type AppBackend={kind:'application';project:string;file:string;target:ServiceTarget
  routes:{method:string;path:string}[];samples:HttpProgram[];seeds:Seed[]}

const noMatch='尚未找到能为这个页面提供数据的本机服务。已保留实测结果。'
const backendKey=(file:string,target:ServiceTarget)=>target.server==='node'?
  JSON.stringify([file,target.member]):JSON.stringify([target.module,target.application])

// Instructions may name concrete example objects, never a base URL, a
// command or a script. Execute only bounded, explicitly requested setup
// operations, on routes independently found in the current implementation.
function prerequisites(text:string) {
  const rows=new Map<string,Seed>()
  for (const [,path,raw] of text.matchAll(/(?:预置|预先创建|准备数据|初始化数据|seed)\s*[：:]?\s*POST\s+(\/[\w/-]{1,119})\s+(\{[^\n]{1,1198}?\})(?=\s*(?:$|[。，；;]|\n))/giu)) {
    const body=literal(raw)
    if (!requestPath(path) || !body || typeof body!=='object' || Array.isArray(body) || rows.size>=32)
      throw new ServiceProblem('当前条件中的样本不能安全写入体验库，已停止准备。')
    rows.set(path+'\0'+JSON.stringify(body),{path,body})
  }
  return [...rows.values()]
}

type Requests={paths:Set<string>;forms:Map<string,string[][]>}
function formFields(source:string,{paths,forms}:Requests) {
  for (const [,attrs,body] of source.matchAll(/<form\b([^>]{0,800})>([\s\S]{1,8000}?)<\/form>/gi)) {
    if (!/\smethod=["']post["']/i.test(attrs)) continue
    const route=/\saction=["'](\/[\w/-]+)["']/i.exec(attrs)?.[1]
    if (!route || !requestPath(route)) continue
    const keys=Array.from(body.matchAll(/<(?:input|select|textarea)\b[^>]*?\sname=["']([\w-]+)["']/gi),m=>m[1])
    if (!keys.length || keys.length>16 || !keys.every(identifier) || new Set(keys).size!==keys.length) continue
    paths.add(route)
    forms.set(route,[...forms.get(route)??[],keys])
  }
}

// A natural-language precondition can supply values, never a write
// destination. Require an unambiguous collection read and create pair,
// exact field names from that service or form, and a subsequent readback.
function examples(instructions:string[],routes:Route[],{paths,forms}:Requests) {
  const seeds=new Map<string,Seed>()
  const targets=routes.filter(r=>r.method==='POST' && paths.has(r.path) &&
    routes.some(t=>t.method==='GET' && t.path===r.path))
  for (const instruction of instructions) {
    for (const part of instruction.split(/[。；;\n]/u)) {
      const m=/^\s*(?:给定|已有|预置|预先创建|准备数据|初始化数据)\s*(?:[\p{Script=Han}]{1,14}[，,:：])?\s*[:：]?\s*(.{1,1200})$/u.exec(part)
      if (!m || /^POST\b/i.test(m[1]) || !/^[{]|[为是:=：]\s*(?:[「“"']|-?\d|true|false)/.test(m[1])) continue
      const matches=new Map<string,Seed>()
      for (const r of targets) {
        const sets=r.params.length && r.target.server==='node'?[r.params]:forms.get(r.path)??[]
        for (const keys of sets) {
          const values=namedValues(m[1],keys)
          if (!values) continue
          const body=Object.fromEntries(keys.map((k,i)=>[k,values[i]]).sort(([a],[b])=>String(a).localeCompare(String(b))))
          if (validData(body)) matches.set(r.path+'\0'+JSON.stringify(body),{path:r.path,body,readBack:true})
        }
      }
      if (matches.size!==1 || seeds.size>=32) throw new ServiceProblem('无法从本版条件和业务表单唯一确定测试数据，未写入样本。')
      for (const [key,seed] of matches) seeds.set(key,seed)
    }
  }
  return [...seeds.values()]
}

async function pageRequests(web:InventoryProject) {
  const paths=new Set<string>()
  const forms=new Map<string,string[][]>()
  const files=[...web.files].filter(f=>productionFile(f) && !f.endsWith('.java'))
  let limit=32*1024*1024
  for (let n=0;n<files.length && limit>0;n+=16) {
    const part=await Promise.all(files.slice(n,n+16).map(f=>readEntry(web.root,f)))
    for (const source of part) if (source) {
      limit-=Buffer.byteLength(source)
      if (source.includes('<form')) formFields(source,{paths,forms})
      for (const [,path] of source.matchAll(/(?:\bfetch\s*\(\s*|\baxios\.(?:get|post)\s*\(\s*|\burl\s*:\s*)['"\x60](\/[\w/-]{1,120})/g))
        if (requestPath(path)) paths.add(path)
      for (const [,path] of source.matchAll(/['"\x60](\/api\/[\w/-]{1,100})/g)) if (requestPath(path)) paths.add(path)
    }
  }
  return {paths,forms}
}
function matches(route:Route,path:string) {
  const words=path.split('?')[0].split('/')
  const parts=route.path.split('/')
  return words.length===parts.length && parts.every((part,i)=>part===words[i] || /^[:{]/.test(part))
}

export async function discoverExperienceApi(projects:InventoryProject[],web:InventoryProject,items:{scenario?:ScenarioPlan}[],
  instructions:string[]):Promise<AppBackend|undefined> {
  const requests=await pageRequests(web)
  const calls=requests.paths
  const text=instructions.join('\n')
  const seeds=prerequisites(text)
  const programs=items.flatMap(({scenario})=>{
    const program=scenario?.service?.kind==='request'?scenario.service.program:scenario?.binding?.program
    return program?.engine==='http'?[{program,project:scenario?.project}]:[]
  })
  if (!calls.size && !programs.length && !seeds.length) {
    if (items.some(i=>i.scenario?.service) || /(?:GET|POST)\s+\/api\//.test(text)) throw new ServiceProblem(noMatch)
    return
  }
  const matchesByService:{app:AppBackend;routes:Route[]}[]=[]
  for (const project of projects) {
    if (programs.some(s=>s.project && s.project!==project.project)) continue
    const inventory=await implementation(project)
    const groups=new Map<string,Route[]>()
    for (const route of inventory?.bindings.routes??[]) {
      if (!safeRoute(route.path)) continue
      const key=backendKey(route.file,route.target)
      groups.set(key,[...groups.get(key)??[],route])
    }
    for (const [key,routes] of groups) {
      if (programs.some(({program:p})=>backendKey(p.file,p.target)!==key ||
          p.examples.some(e=>!routes.some(r=>r.method===e.method && matches(r,e.path)))) ||
          seeds.some(s=>!routes.some(r=>r.method==='POST' && r.path===s.path)) ||
          calls.size && !routes.some(r=>[...calls].some(path=>matches(r,path)))) continue
      const {file,target}=routes[0]
      const samples=Array.from(new Map(programs.map(s=>[JSON.stringify(s.program),s.program])).values())
      matchesByService.push({routes,app:{kind:'application',project:project.project,file,target,
        routes:routes.map(({method,path})=>({method,path})),samples,seeds}})
    }
  }
  if (matchesByService.length!==1) throw new ServiceProblem(matchesByService.length?
    '多个工程都能响应此页面，暂时无法确定对应的服务。':noMatch)
  const {app,routes}=matchesByService[0]
  if (!seeds.length && !programs.some(p=>p.program.examples.some(e=>e.method==='POST')))
    app.seeds=examples(instructions,routes,requests)
  return app
}
