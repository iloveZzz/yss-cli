import { isDeepStrictEqual } from 'node:util'
import type { ReaderClause, SpecReader } from '../../../protocol/spec-reader.js'
import { verificationNeeds } from '../../../protocol/acceptance-criteria.js'
import { safeText } from '../worktree/verification-sources.js'
import { buildScenarios, scenarioIntent, type ScenarioPlan, type ScenarioRecipe } from './verification-scenario.js'
import { implementation, type BoundInventory, type InventoryProject } from './generated-inventory.js'
import { bindFunction, matchStrength, type Intent, type Pair } from './generated-inputs.js'
import { examplePairs } from './generated-examples.js'
import { bindPage } from './generated-page.js'
import { bindRequest } from './generated-request.js'
import { describeProgram, programKey, type Program } from './generated-program.js'

type Recipe=ScenarioRecipe & {previousClause?:string}
type Choice={score:number;program:Program;project:BoundInventory['project']}

function candidates(ac:ReaderClause,intent:Intent,all:BoundInventory[],pairs:Pair[]) {
  if (!pairs.length || pairs.some(p=>!p.action || !p.result || p.action.length>1000 || p.result.length>1000 ||
      !safeText(p.action) || !safeText(p.result))) return []
  const result:Choice[]=[]
  const needs=verificationNeeds(ac)
  const interactive=pairs.some(p=>/点击|单击|点[「“"]|勾选|按钮|输入框|文本框|回车|下拉框|填写|清空|选择|输入/.test(p.action))
  const uiOnly=pairs.some(p=>/点击|单击|点[「“"]|勾选|按钮|输入框|文本框|回车|下拉框|清空|页面|界面|表单|浏览器|屏幕|控件/.test(p.action) ||
    /页面|界面|表单|屏幕|浏览器|按钮|输入框|下拉框|文本框|复选框|控件|可见|不可见|复选|勾选|高亮|置灰/.test(p.result))
  const serviceOnly=pairs.some(p=>/^(?:请求|接口|服务器|服务端|服务返回|HTTP\s)/i.test(p.action) ||
    /^(?:接口|服务器|服务端|服务返回|HTTP\s)/i.test(p.result))
  const http=pairs.some(p=>/\b(?:GET|POST)\s+\//i.test(p.action))
  for (const {project,bindings} of all) {
    if (needs.service || (http || serviceOnly) && !needs.declared) {
      if (uiOnly) continue
      for (const route of bindings.routes) {
        const bound=bindRequest(route,pairs,intent)
        if (bound) result.push({...bound,project})
      }
      continue
    }
    if (http || serviceOnly) continue
    if (interactive || uiOnly) for (const page of bindings.pages) {
      const program=bindPage(page,pairs)
      if (program) result.push({program,project,score:6+(page.labels.some(s=>s.length>=3 &&
        [intent.title,...intent.context.flat()].some(t=>t.includes(s)))?1:0)})
    }
    if (uiOnly) continue
    for (const fn of bindings.functions) {
      const score=matchStrength([fn.member,fn.name],fn.aliases,intent)
      if (!score) continue
      const program=bindFunction(fn,pairs)
      if (program) result.push({score,program,project})
    }
  }
  if (!result.length) return []
  const best=Math.max(...result.map(c=>c.score))
  return result.filter(c=>c.score===best)
}

export async function planScenarios(reader:SpecReader,projects:InventoryProject[],recipes:Recipe[]) {
  const scenarios=buildScenarios(reader,projects,recipes)
  const missing=reader.acs.filter(c=>scenarios.get(c.id)?.generate)
  if (!missing.length) return scenarios
  // A missed import must not turn an ambiguous binding into a unique one.
  const loaded=await Promise.all(projects.map(implementation))
  const all=loaded.filter((i):i is BoundInventory=>!!i)
  for (const ac of missing) {
    const plan=scenarios.get(ac.id)!
    if (all.length!==projects.length) {plan.view.note='暂未读全业务入口，工作台会在工程恢复后重新核对。';continue}
    const intent=scenarioIntent(reader,ac)
    const expanded=examplePairs(ac,intent)
    if (!expanded) continue
    const options=candidates(ac,intent,all,expanded.pairs)
    if (options.length!==1) {
      if (options.length) plan.view.note='找到了多个可能的业务入口，尚未自动执行。'
      continue
    }
    const {project,program:fresh}=options[0]
    const stamp=programKey(fresh)
    const examples=describeProgram(fresh)
    if (!examples.length || examples.some(text=>text.length>320 || !safeText(text)) ||
        JSON.stringify(fresh).length>8192) continue
    // Reconstruct the whole program independently before selecting an
    // archived test. Neither a stored command nor a previous result is run.
    const prior=recipes.find(r=>r.program && r.signature===intent.signature && r.checkout===project.key &&
      r.cases.length===1 && r.cases[0]===stamp && isDeepStrictEqual(r.program,fresh))
    const program=prior?.program??fresh
    const service=program.engine==='http'
    const generated:ScenarioPlan={
      project:project.project, binding:{program,stamp,runtime:project.runtime,reused:!!prior},
      recipe:{signature:intent.signature,checkout:project.key,cases:[stamp]},
      view:{kind:service?'service':'local',via:prior?'library':'generated',role:plan.view.role,count:examples.length,entries:1,examples,
        generated:{source:expanded.source,target:service?'接口':program.engine==='dom'?'页面':'函数',
          assertions:program.examples.reduce((n,r)=>n+r.checks.length,0)}},
    }
    if (program.engine==='http') generated.service={kind:'request',program,stamp}
    scenarios.set(ac.id,generated)
  }
  return scenarios
}
