import type { ProgressJob, ProgressRun, ProgressTrial, TestStart } from '@yss/protocol/board-progress'

export const launchReason:Record<TestStart['reason'],string> = {
  counterexample:'原反例复验', followUp:'新依据补验', browser:'浏览器现场复验',
  prepare:'自动采证', request:'指定用例检查',
}
export const trialSource:Record<NonNullable<ProgressTrial['via']>,string> = {
  started:'本次启动', batch:'复用本批实测', project:'复用独立工程实测',
  waiting:'等待并共用在途实测', shared:'共用其他条款实测', suite:'完整实测已覆盖所选测试类', unavailable:'环境未就绪，未启动',
}
type Problem = {
  code:string; stage:string; combination:string; environment:string; count:number
  receipts:Set<string>; runs:Map<string,string>
}

// A receipt can be cited by several ACs. Launches, original jobs and error
// occurrences each have their own identity, independent of the task number.
export function executionStats(runs:ProgressRun[]) {
  const jobs=new Map<string,{run:string; clause:string; dispatch:ProgressJob['dispatch']; job:string}>()
  const receipts=new Set<string>(), legacy=new Map<string,string>()
  const groups=new Map<string,Problem>()
  const starts=runs.flatMap(run=>(run.testStarts ?? []).map(s=>({...s,run:run.id,clause:run.clause})))
    .sort((a,b)=>a.at.localeCompare(b.at))
  const first=new Map<string,typeof starts[number]>()
  const repeats=starts.flatMap(start=>{
    const prior=first.get(start.key)
    if (prior) return [{prior,start}]
    first.set(start.key,start)
    return []
  })
  let reused=0,cases=0,intercepted=0
  for (const run of runs) {
    for (const job of run.jobs) {
      if (job.intercepted && !job.sharedFrom) intercepted++
      if (job.job && !job.sharedFrom && job.stage==='Home 验收' && !job.structured)
        jobs.set(job.job,{run:run.id,clause:run.clause,dispatch:job.dispatch,job:job.job})
    }
    for (const {trial,receipt,combination,stage} of run.evidence) {
      if (!trial || !receipt) continue
      if (trial.reused) reused++
      if (!trial.via && !trial.reused) legacy.set(receipt,trial.key)
      if (!receipts.has(receipt)) cases+=trial.total
      receipts.add(receipt)
      const singles=trial.singleErrors?.map(code=>({code,count:1})) ?? []
      for (const {code,count} of [...trial.repeatedErrors ?? [],...singles]) {
        const key=JSON.stringify([trial.project,combination,trial.environment,trial.runner,stage,code])
        const group=groups.get(key) ?? {code,stage,combination,environment:trial.environment,count:0,
          receipts:new Set<string>(),runs:new Map<string,string>()}
        if (!group.receipts.has(receipt)) group.count+=count
        group.receipts.add(receipt)
        group.runs.set(run.id,run.clause)
        groups.set(key,group)
      }
    }
  }
  const reviews=[...jobs.values()].filter(j=>j.dispatch!=='noModel')
  return {count:receipts.size,cases,reused,legacy:legacy.size,starts,repeats,intercepted,
    legacyRepeats:legacy.size-new Set(legacy.values()).size,
    mismatches:reviews.filter(j=>j.dispatch==='mismatch'),
    unknown:reviews.filter(j=>!j.dispatch).length,
    checked:reviews.filter(j=>j.dispatch==='checked').length,
    errors:[...groups].filter(([,issue])=>issue.count>1)
      .sort((a,b)=>b[1].count-a[1].count || b[1].runs.size-a[1].runs.size)}
}
