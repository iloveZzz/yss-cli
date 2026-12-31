import { sha256 } from '../../../protocol.js'
import { acceptanceChecks, acceptanceMethod, declaredChecks, expectedResult, removed, requirementBody, verificationNeeds } from '../../../protocol/acceptance-criteria.js'
import { type ReaderClause, type SpecReader } from '../../../protocol/spec-reader.js'
import type { VerificationScenario } from '../../../protocol/board-progress.js'
import type { ProjectCatalog } from './scenario-catalog.js'
import type { ScriptCase } from './scenario-script.js'
import { exampleFor } from './scenario-pattern.js'
import { inferJourney, type JourneyService } from './scenario-journey.js'
import type { CaseBinding, GeneratedService, Program } from './generated-program.js'
import type { NativeService } from './scenario-service.js'

const digest=(v:unknown)=>sha256(JSON.stringify(v))
// Ignore presentation differences, never erase a decimal point or a sign.
const plain=(s:string)=>s.normalize('NFKC').replace(/[\s*\x60。!！、:：‘’“”「」]|(?<!\d)[.,，]|[.,，](?!\d)/gu,'')
const point=(s:string)=>plain(s.replace(/^(?:[①-⑳]|[（(]\d+[)）]|\d+[.、)）])\s*/u,''))
const specific=(s:string)=>plain(s).length>=6 && !/^(?:操作)?成功|符合预期|正常显示|按要求|显[示现]正常|系统正常|^通过$/i.test(plain(s))
type Via=VerificationScenario['via']
type Candidate={ name:string;labels:string[];file:string }
type Case<T extends Candidate>={project:ProjectCatalog;entry:T}

// Existing tests keep opaque identifiers. Generated tests retain validated
// operations and assertions only after a complete run. No verdict is inherited.
export type ScenarioRecipe={ signature:string; checkout:string; cases:string[]; program?:Program; reused?:boolean }
// A previous ID is usable only after confirmation in the same Spec and
// only if it has disappeared from the current edition.
type Reusable = ScenarioRecipe & { previousClause?:string }
export type ScenarioPlan={
  view:VerificationScenario
  project?:string; peers?:string[]; scripts?:ScriptCase[]; service?:NativeService | JourneyService | GeneratedService
  generate?:boolean; binding?:CaseBinding
  recipe?:ScenarioRecipe
}

export function scenarioIntent(reader:Pick<SpecReader,'title'|'frs'>,ac:ReaderClause) {
  const requirements=reader.frs.filter(fr=>ac.frRefs?.includes(fr.id))
  const instruction=ac.headers?.flatMap((h,i)=>/操作|场景|前提|步骤|给定|触发|条件|动作|given|when/i.test(h)?
    [ac.cells?.[i]?.trim()??'']:[]).join(' ')??''
  const expected=expectedResult(ac)??''
  const title=ac.title
  const context=requirements.map(fr=>[fr.title,requirementBody(fr)])
  const signature=digest(['scenario/1',context.length?context:reader.title,title,instruction,expected,
    acceptanceChecks(ac),acceptanceMethod(ac),verificationNeeds(ac)])
  return {title,instruction,expected,signature,context}
}

type Intent = ReturnType<typeof scenarioIntent>

function index<T>(items:T[],labels:(item:T)=>string[]) {
  const map=new Map<string,T[]>()
  for (const item of items) for (const id of new Set(labels(item))) {
    const group=map.get(id)
    if (group) group.push(item)
    else map.set(id,[item])
  }
  return map
}

const steps=({instruction,expected}:Intent)=>instruction && expected ? instruction+expected : ''

// Build the lookup once per view. A common title in unrelated requirements,
// an ambiguous checkout, or one missing required check cannot select a test.
function matcher<T extends Candidate>(items:Case<T>[],clauses:ReaderClause[],intents:Map<ReaderClause,Intent>,
  recipes:Reusable[]) {
  const current=new Set(clauses.map(c=>c.id.toUpperCase()))
  const tagged=index(items,c=>c.entry.labels)
  const named=index(items,c=>c.entry.labels.length?[]:[plain(c.entry.name)])
  const points=index(clauses,c=>acceptanceChecks(c).map(point))
  const owners=index(clauses,c=>{
    const intent=intents.get(c)!
    return [intent.title,intent.expected,steps(intent)].map(plain).filter(Boolean)
  })
  const memorized=index(recipes.filter(r=>!r.program),r=>[r.signature])
  let known:Map<string,Case<T>[]>|undefined

  return (ac:ReaderClause)=>{
    const intent=intents.get(ac)!
    const id=ac.id.toUpperCase()
    const linked=tagged.get(id)??[]
    const recipe=memorized.get(intent.signature)?.[0]
    if (recipe?.cases.length) {
      known??=index(items,({entry,project})=>[project.key+':'+digest([entry.file,entry.name])])
      const prior=recipe.previousClause?.toUpperCase()
      const keys=recipe.cases.map(c=>known!.get(recipe.checkout+':'+c))
      const found=keys.flatMap(rows=>rows?.length===1?rows:[])
      // Reuse only a complete mapping. A newly linked test must be included.
      if (found.length===keys.length && new Set(found).size===found.length &&
          found.every(c=>!c.entry.labels.length || c.entry.labels.includes(id) ||
            prior && !current.has(prior) && c.entry.labels.length===1 && c.entry.labels[0]===prior) &&
          linked.every(item=>found.includes(item))) return {via:'reused' as Via,rows:found}
    }
    const required=acceptanceChecks(ac).map(point)
    if (required.length>1 || declaredChecks(ac).length) {
      const rows=new Set(linked)
      for (const p of required) {
        if (p && linked.some(c=>plain(c.entry.name).includes(p))) continue
        const candidates=named.get(p)
        if (!specific(p) || candidates?.length!==1 || points.get(p)?.length!==1) return
        rows.add(candidates[0])
      }
      if (rows.size) return {via:rows.size===linked.length?'label' as Via:'checklist' as Via,rows:[...rows]}
    }
    if (linked.length) return {via:'label' as Via,rows:linked}
    const match=(text:string,via:Via)=>{
      const value=plain(text),rows=named.get(value)
      if (specific(value) && rows?.length===1 && owners.get(value)?.length===1) return {rows,via}
    }
    return match(steps(intent),'steps') ?? match(intent.expected,'outcome') ?? match(intent.title,'title')
  }
}

function summarize<T extends Candidate>(items:Case<T>[],via:Via,kind:'service'|'local',
  signature:string,role?:string) {
  const project=items[0].project.project
  const files=new Set(items.map(c=>c.entry.file))
  const view:VerificationScenario={kind,via,role,count:items.length,entries:files.size,
    examples:items.slice(0,4).map(c=>c.entry.name)}
  const recipe={signature,checkout:items[0].project.key,cases:items.map(c=>digest([c.entry.file,c.entry.name]))}
  return {project,view,recipe}
}

function coverage<T extends Candidate>(items:Case<T>[],ac:ReaderClause) {
  if (new Set(items.map(c=>c.project.project)).size!==1) return '多个工程有同名用例，暂不把其中一个当作完整结果。'
  if (new Set(items.map(c=>c.entry.file)).size>12 || items.length>200) return '关联用例过多，暂不自动运行。'
  const points=acceptanceChecks(ac)
  if ((points.length>1 || declaredChecks(ac).length) && !points.every(p=>
    items.some(({entry})=>plain(entry.name).includes(point(p)))))
    return '现有用例只覆盖部分必验项，已保留完整体验步骤。'
}

function extendTable(intent:ReturnType<typeof scenarioIntent>,projects:ProjectCatalog[],ac:ReaderClause) {
  if (declaredChecks(ac).length || acceptanceChecks(ac).length!==1) return
  const rows=projects.flatMap(project=>(project.catalog.tables??[]).flatMap(table=>{
    const entry=exampleFor(table,intent.instruction,intent.expected)
    if (!entry) return []
    const original=project.catalog.scripts.find(c=>c.file===entry.file && c.name===entry.name)
    if (original?.labels.length) return []
    return [{entry:original??entry,project}]
  }))
  if (rows.length===1) return {rows,via:(rows[0].entry.example?'table':'steps') as Via}
}

function composeJourney(intent:ReturnType<typeof scenarioIntent>,projects:ProjectCatalog[],siblings:string[],
  role?:string):ScenarioPlan|undefined {
  const input=inferJourney(intent)
  if (!input) return
  const candidates=projects.flatMap(project=>project.catalog.harnesses.map(item=>({project,item})))
  const web=candidates.flatMap(({project,item})=>{
    if (item.side!=='page' || item.feature!==input.feature) return []
    const cases=project.catalog.scripts.filter(c=>c.file===item.file && c.assertions.length &&
      c.labels.some(id=>siblings.includes(id)))
    return cases.length?[{project,page:item,cases}]:[]
  })
  const back=candidates.flatMap(({project,item})=>item.side==='server' && item.features.includes(input.feature)?[{project,api:item}]:[])
  if (web.length!==1 || back.length!==1 || web[0].project.project===back[0].project.project) return
  const {page,cases,project}=web[0],{api}=back[0]
  // A revised interaction must not inherit an incomplete run's backoff.
  const stamp=sha256(JSON.stringify([input.feature==='focus'?'journey/2':'journey/1',intent.signature,page,api,input]))
  const examples=input.feature==='retry'?['核对重试前后的通知与提醒','核对恢复后的可操作范围']:
    ['按「'+input.word+'」打开预览','比较完整列表与预览结果']
  return {project:project.project,peers:[back[0].project.project],scripts:[],
    view:{kind:'service',via:'composed',role,entries:2,count:1,examples},
    recipe:{signature:intent.signature,checkout:project.key,cases:[sha256(JSON.stringify([page.file,api.file,cases.map(c=>c.name)]))]},
    service:{kind:'journey',stamp,page,api,input}}
}

export function buildScenarios(reader:SpecReader,projects:ProjectCatalog[],recipes:Reusable[]) {
  const result=new Map<string,ScenarioPlan>()
  const scripts=projects.flatMap(project=>project.catalog.scripts.map(entry=>({project,entry})))
  const services=projects.flatMap(project=>project.catalog.services.map(entry=>({project,entry})))
  const clauses=reader.acs.filter(ac=>!removed(ac))
  const intents=new Map(clauses.map(c=>[c,scenarioIntent(reader,c)]))
  const scriptFor=matcher(scripts,clauses,intents,recipes)
  const serviceFor=matcher(services,clauses,intents,recipes)
  const complete=projects.length && projects.every(p=>p.catalog.complete)
  for (const ac of clauses) {
    const method=acceptanceMethod(ac)
    const role='role' in method?method.role:undefined
    const gap=(note:string,generate=false)=>result.set(ac.id,{generate,view:{kind:'uncovered',count:0,entries:0,note,role}})
    if (method.kind==='human') {
      result.set(ac.id,{view:{kind:'experience',role,count:0,entries:0}})
      continue
    }
    const needs=verificationNeeds(ac)
    if (needs.browser || needs.invalid || needs.environment || method.kind==='unresolved' || !expectedResult(ac)) {
      gap(needs.browser || needs.environment?'这条需要指定环境或跨端联调，本机用例不能代替。':'规格中的验收方式或预期结果还不明确。')
      continue
    }
    if (!complete) {gap('暂未读全本机工程，恢复后将重新匹配。');continue}
    const intent=intents.get(ac)!
    const local=scriptFor(ac) ?? extendTable(intent,projects,ac)
    if (needs.service || needs.declared==='真实服务') {
      const selected=serviceFor(ac)
      if (!selected) {
        const siblings=clauses.filter(c=>ac.frRefs?.some(fr=>c.frRefs?.includes(fr))).map(c=>c.id.toUpperCase())
        const journey=acceptanceChecks(ac).length===1 && !declaredChecks(ac).length &&
          composeJourney(intent,projects,siblings,role)
        if (journey) {result.set(ac.id,journey);continue}
        gap('尚未定位可在隔离环境运行并读回业务结果的服务入口。',true)
        continue
      }
      const {rows,via}=selected
      const issue=coverage(rows,ac)
      if (issue || rows.length>8) {gap(issue??'真实服务用例过多，本次暂不自动运行。');continue}
      const cases=rows.map(c=>c.entry)
      const service:NativeService={kind:'native',cases,stamp:digest(['http/1',intent.signature,cases])}
      result.set(ac.id,{...summarize(rows,via,'service',intent.signature,role),scripts:[],service})
      continue
    }
    if (!local) {gap('没有找到唯一的业务入口或可独立核对的预期。',true);continue}
    const {rows,via}=local
    const issue=coverage(rows,ac)
    if (issue || rows.some(c=>!c.entry.assertions.length)) {gap(issue??'现有用例没有可核实的独立断言。',!issue);continue}
    result.set(ac.id,{...summarize(rows,via,'local',intent.signature,role),scripts:rows.map(c=>c.entry)})
  }
  return result
}
