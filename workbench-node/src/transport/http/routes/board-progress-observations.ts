import type { observeNativeTest } from '../../../contexts/execution-sandbox/index.js'
import { hash, type Execution, type Services, type Session, type State } from './board-progress-model.js'
import { load } from './acceptance-board-source.js'
import { sha256 } from '../../../protocol.js'
import type { TestStart, TrialReadback } from '../../../protocol/board-progress.js'
import { testClauseIds } from '../../../protocol/spec-reader.js'

export type Trial = Awaited<ReturnType<typeof observeNativeTest>> & {readback?:TrialReadback}
const kind='acceptanceObservation'
const recordId=(identity:string,receipt:string)=>hash([kind,identity,receipt])
export const trialReceipt=(key:string,result:Trial)=>hash([key,result])

// Only structured data already validated by the runner. No stdout, source,
// environmental values, prompt, model text or credentials in this collection.
export function archive(e:Execution, key:string, result:Trial, images?:Map<string,Buffer>) {
  const receipt=trialReceipt(key,result)
  const id=recordId(e.identity,receipt)
  for (const {digest} of result.readback?.screenshots ?? []) {
    const png=images?.get(digest)
    if (!png || sha256(png)!==digest) throw new Error('本次截图与实测记录不一致。')
    const imageId=hash([id,digest])
    e.ctx.teamForgeRepo.save('acceptanceScreenshot',imageId,{id:imageId,data:png.toString('base64')})
  }
  e.ctx.teamForgeRepo.save(kind,id,{id,receipt,key,result})
  return receipt
}
// Call only after authorizing the exact run and verifying its original trial.
export function trialImage(ctx:Services, identity:string, receipt:string, digest:string) {
  const row=ctx.teamForgeRepo.find('acceptanceScreenshot',hash([recordId(identity,receipt),digest]))
  if (typeof row?.data==='string' && sha256(Buffer.from(row.data,'base64'))===digest) return row.data
}

export function original(ctx:Services, identity:string, run:State, receipt:string) {
  const entry=run.evidence.find(ev=>ev.receipt===receipt && ev.trial)
  if (!entry?.trial) return
  const row=ctx.teamForgeRepo.find(kind,recordId(identity,receipt))
  if (!row || row.receipt!==receipt || row.key!==entry.trial.key || !row.result ||
      hash([row.key,row.result])!==receipt) return
  return row.result as Trial
}

// Record the latest launch for each requested position. Never join multiple
// receipts to manufacture a successful trial. A tie or an interrupted launch
// also supersedes an older result. Scope and catalog are rechecked by caller.
export function previousSelections(e:Execution, group:string, requested=['all'], scope:'project'|'home'='project') {
  const book=load(e.ctx,e.identity).progress?.find(b=>b.spec===e.spec && b.version===e.version)
  type Start=Pick<TestStart,'key'|'at'|'receipt'|'selection'>
  type Launch={run:State; start:Start; tied?:boolean}
  const latest=new Map<string,Launch>()
  for (const run of book?.runs ?? []) {
    if ((run.homeScope ?? run.binding)!==(e.run.homeScope ?? e.run.binding) ||
        !run.projects.every(p=>e.allowed.has(p))) continue
    // Receipts predating launch counters still have a scope and a runner key.
    const starts:Start[]=run.testStarts ?? []
    const old=!starts.length && run.evidence.findLast(ev=>ev.trial?.key===group && ev.trial.scope===scope && !ev.trial.reused)
    for (const start of old ? [{key:group,at:old.at,receipt:old.receipt} as Start] : starts) {
      if (start.key!==group && start.selection?.group!==group) continue
      const launch={run,start}
      for (const n of requested) {
        if (start.key!==group && !start.selection?.positions.includes(n)) continue
        const prior=latest.get(n)
        if (!prior || prior.start.at<start.at) latest.set(n,launch)
        else if (prior.start.at===start.at) latest.set(n,{...launch,tied:true})
      }
    }
  }
  const checked=new Map<Start,Trial|null>()
  return (positions=requested)=>{
    const sources=new Set(positions.map(n=>latest.get(n)))
    if (sources.size!==1) return null
    const [source]=sources
    if (!source) return
    const {run,start,tied}=source
    if (tied || !start.receipt) return null
    if (!checked.has(start)) {
      const saved=run.evidence.find(ev=>ev.receipt===start.receipt && ev.trial?.key===start.key)
      const result=saved?.trial?.scope===scope && !saved.trial.reused && original(e.ctx,e.identity,run,start.receipt)
      checked.set(start,result && !result.issue && result.code!==null ? result : null)
    }
    const result=checked.get(start)
    return result ? {key:start.key,positions:start.selection?.positions ?? [],result} : null
  }
}

export function previousObservation(e:Execution,key:string,scope:'project'|'home'='project') {
  const latest=previousSelections(e,key,undefined,scope)()
  return latest && latest.result
}
export function previouslyPartial(e:Execution,key:string) {
  const trial=previousObservation(e,key,'home')
  return !!trial && trial.code===0 && !trial.skipped && !!trial.cases.length &&
    trial.cases.every(c=>c.passed && c.partial && !c.service)
}

// No watcher or persisted dispatch permission. Only an already running,
// read-only batch can follow a new signal once for a selected earlier AC.
export function followUp(s:Session, completed:State, runs:State[]) {
  const next=new Map<string,Omit<NonNullable<State['followUp']>,'at'>>()
  const current=completed.checkedInput
  if (!s.batch || !s.binding.home || !s.config.verificationOnly || !current ||
      !s.batch.selected.has(completed.id) || completed.needsDecision ||
      !completed.evidence.some(ev=>ev.combination===current && ev.versions && !ev.trial &&
        (ev.stage==='Home 验收' || ev.stage==='修复后复验'))) return next
  // A first precheck can reuse evidence in the original pass, but a later
  // signal must not quietly enqueue another handoff for that same request.
  const candidates=runs.filter(r=>!r.firstCheck && r.binding===completed.binding && r.config?.verificationOnly && !r.needsDecision &&
    r.id!==completed.id && s.batch!.selected.has(r.id) && !s.batch!.followed?.has(r.id) &&
    (r.phase==='blocked' || r.phase==='failed' && r.counterexamples?.length) &&
    !r.pendingCheck && r.projects.every(p=>s.allowed.has(p)))
  for (const r of candidates) if (r.blocker==='changed' && r.checkedInput!==current)
    next.set(r.id,{reason:'其他条款已核实新版本。'})
  const gaps=candidates.filter(r=>r.blocker==='evidence' && !r.evidence.at(-1)?.experience &&
    r.evidence.at(-1)?.stage!=='核对验收方式' && r.checkedInput===current)
  const failures=candidates.filter(r=>r.phase==='failed' && r.checkedInput && r.checkedInput!==current)
  if ((!gaps.length && !failures.length) || !s.batch.measured?.size) return next
  for (const ev of completed.evidence) {
    if (!ev.trial || ev.trial.reused || ev.combination!==current || !ev.receipt || !s.batch.measured.has(ev.receipt)) continue
    const trial=original(s.ctx,s.identity,completed,ev.receipt)
    if (!trial || trial.issue || trial.code===null) continue
    const {project,plan} = ev.trial
    const unseen = gaps.filter(r=>!r.evidence.some(prior=>prior.receipt===ev.receipt))
    for (const c of trial.cases) {
      if (c.partial || !c.assertions?.length) continue
      const refs=testClauseIds(c.name)
      const key=hash([project,trial.runner,c.path,c.name]).slice(0,16)
      const ids=new Set(c.assertions.map(a=>a.id))
      for (const r of unseen) {
        if (next.has(r.id) || r.gap==='service' && !c.service || refs && !refs.includes(r.clause.toUpperCase())) continue
        // Unnumbered cases can be traced through an earlier, individually
        // checked assertion or a previously unavailable, identical test plan.
        const known = r.evidence.some(old=>old.combination===current && (
          old.check?.project===project && old.check.caseKey===key && ids.has(old.check.assertion) ||
          r.gap==='environment' && plan && old.trial?.project===project && old.trial.plan===plan && !old.trial.total))
        if (refs || known) next.set(r.id,{reason:'新实测与本条的证据缺口匹配。',source:ev.receipt})
      }
      if (!c.passed || trial.code!==0) continue
      for (const r of failures) {
        if (r.gap==='service' && !c.service || refs && !refs.includes(r.clause.toUpperCase())) continue
        if (r.counterexamples?.some(f=>f.project===project && f.path===c.path && f.name===c.name &&
            f.assertion && ids.has(f.assertion)))
          next.set(r.id,{reason:'新版本已通过原失败断言。',source:ev.receipt})
      }
    }
  }
  return next
}

// Only the owner checks permissions on the underlying process. A cancelled
// owner cancels the attempt. Each waiter must independently authorize adoption.
const inflight=new Map<string,Promise<Trial>>()
export async function measureOnce(key:string, start:()=>Promise<Trial>) {
  const active=inflight.get(key)
  if (active) return {result:await active,reused:true}
  const flight=start()
  inflight.set(key,flight)
  try { return {result:await flight,reused:false} }
  finally { if (inflight.get(key)===flight) inflight.delete(key) }
}
