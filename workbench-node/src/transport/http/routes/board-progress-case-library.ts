import { programKey, type ScenarioPlan, type ScenarioRecipe } from '../../../contexts/execution-sandbox/index.js'
import { hash, type Board } from './board-progress-model.js'
import type { TrialRecord } from './board-progress-review-model.js'

const entry=(recipe:ScenarioRecipe)=>hash([recipe.checkout,recipe.cases])
type Source={spec:string;version:string}
const history=(row:Source & {clause:string})=>JSON.stringify([row.spec,row.version,row.clause])

// The private board saves its receipt and the reusable case atomically.
// A failed attempt, a queue entry or an external callback cannot add a case.
// Repeated runs retain individual readings but share one immutable program.
export function collectCase(board:Board,row:TrialRecord,plan?:ScenarioPlan) {
  const bound=plan?.binding
  if (!bound || row.state!=='ready' || !row.receipt || !row.recipe ||
      row.recipe.cases.length!==1 || row.recipe.cases[0]!==bound.stamp ||
      bound.program.engine==='http' && row.service?.result!=='passed') return
  const library=board.verifiedCases??={}
  library[entry(row.recipe)]=bound.program
}

export function hasCase(board:Board,recipe:ScenarioRecipe) {
  const stored=board.verifiedCases?.[entry(recipe)]
  return !!stored && recipe.cases.length===1 && programKey(stored)===recipe.cases[0]
}

// Prefer the latest decision for this AC and the latest execution of the
// same test. Never revive a prior success over a failure or a withdrawal.
// A new run revalidates both its binding and every expectation before use.
export function reusableCases(board:Board,source:Source) {
  const decisions=new Map(board.reviews?.map(r=>[history(r),r]))
  const rows=board.localTrials??[]
  const seen=new Set<string>()
  const visited=new Set<string>()
  const recipes:(ScenarioRecipe & {previousClause?:string})[]=[]
  for(let i=rows.length-1;i>=0;i--) {
    const row=rows[i],key=history(row)
    if (row.recipe?.reused && (row.state==='available' || row.state==='service')) continue
    if (seen.has(key)) continue
    seen.add(key)
    const {recipe}=row
    if (!recipe) continue
    const generated=recipe.reused!==undefined
    if (!generated && row.version===source.version && row.spec===source.spec) continue
    if (generated) {
      const group=hash([recipe.signature,entry(recipe)])
      if (visited.has(group)) continue
      visited.add(group)
    }
    const decision=decisions.get(key)
    if (row.state!=='ready' || !row.receipt || decision && (decision.decision!=='use' || decision.fact!==row.id)) continue
    const program=generated ? board.verifiedCases?.[entry(recipe)] : undefined
    if (generated && (!program || !hasCase(board,recipe))) continue
    recipes.push({...recipe,program,previousClause:decision && row.spec===source.spec ? row.clause : undefined})
  }
  return recipes
}
