import type { observeNativeTest } from '../../../contexts/execution-sandbox/index.js'
import { hash, type Execution, type Services, type Session, type State } from './board-progress-model.js'
import { load } from './acceptance-board-source.js'

export type Trial = Awaited<ReturnType<typeof observeNativeTest>>
const kind='acceptanceObservation'
const recordId=(identity:string,receipt:string)=>hash([kind,identity,receipt])
export const trialReceipt=(key:string,result:Trial)=>hash([key,result])

// Only structured data already validated by the runner. No stdout, source,
// environmental values, prompt, model text or credentials in this collection.
export function archive(e:Execution, key:string, result:Trial) {
  const receipt=trialReceipt(key,result)
  const id=recordId(e.identity,receipt)
  e.ctx.teamForgeRepo.save(kind,id,{id,receipt,key,result})
  return receipt
}

export function original(ctx:Services, identity:string, run:State, receipt:string) {
  const entry=run.evidence.find(ev=>ev.receipt===receipt && ev.trial)
  if (!entry?.trial) return
  const row=ctx.teamForgeRepo.find(kind,recordId(identity,receipt))
  if (!row || row.receipt!==receipt || row.key!==entry.trial.key || !row.result ||
      hash([row.key,row.result])!==receipt) return
  return row.result as Trial
}

export function previousObservation(e:Execution,key:string) {
  const book=load(e.ctx,e.identity).progress?.find(b=>b.spec===e.spec && b.version===e.version)
  for (const run of book?.runs ?? []) {
    if ((run.homeScope ?? run.binding)!==(e.run.homeScope ?? e.run.binding) ||
        !run.projects.every(p=>e.allowed.has(p))) continue
    const entry=run.evidence.findLast(ev=>ev.trial?.key===key && ev.trial.scope==='project')
    if (!entry?.receipt) continue
    const result=original(e.ctx,e.identity,run,entry.receipt)
    if (result && !result.issue && result.code!==null) return result
  }
}

// No watcher or persisted dispatch permission. Only an already running,
// read-only batch can follow a new signal once for a selected earlier AC.
export function followUp(s:Session, completed:State, runs:State[]) {
  const next=new Map<string,string>()
  const current=completed.checkedInput
  if (!s.batch || !s.binding.home || !s.config.verificationOnly || !current ||
      !s.batch.selected.has(completed.id) || completed.needsDecision ||
      !completed.evidence.some(ev=>ev.combination===current && ev.versions && !ev.trial &&
        (ev.stage==='Home 验收' || ev.stage==='修复后复验'))) return next
  const candidates=runs.filter(r=>r.binding===completed.binding && r.config?.verificationOnly && !r.needsDecision &&
    r.id!==completed.id && s.batch!.selected.has(r.id) && !s.batch!.followed?.has(r.id) &&
    r.phase==='blocked' && !r.pendingCheck && r.projects.every(p=>s.allowed.has(p)))
  for (const r of candidates) if (r.blocker==='changed' && r.checkedInput!==current)
    next.set(r.id,'其他条款已核实新版本，正在补验。')
  const gaps=candidates.filter(r=>r.blocker==='evidence' && r.checkedInput===current)
  if (!gaps.length) return next
  for (const ev of completed.evidence) {
    if (!ev.trial || ev.trial.reused || ev.combination!==current || !ev.receipt) continue
    const trial=original(s.ctx,s.identity,completed,ev.receipt)
    if (!trial || trial.issue || trial.code===null) continue
    for (const c of trial.cases) {
      if (c.partial || !c.assertions?.length) continue
      const refs=c.name.toUpperCase().match(/\bAC-[A-Z0-9]+(?:-[A-Z0-9]+)*/g)
      if (!refs) continue
      for (const r of gaps) {
        if (!refs.includes(r.clause.toUpperCase()) || r.gap==='service' && !c.service ||
            r.evidence.some(prior=>prior.receipt===ev.receipt)) continue
        next.set(r.id,'已有新的相关实测，正在核对缺口。')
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
