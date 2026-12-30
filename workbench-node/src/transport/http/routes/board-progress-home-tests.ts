import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import { nativeTestCatalog, nativeEnvironment, observeNativeTest, selectTestFiles, assertionContext, verificationSources, type NativePlan, type TestObservation } from '../../../contexts/execution-sandbox/index.js'
import { hash, type Execution, type Session, type TestCommand, type PreviewFacts } from './board-progress-model.js'
import { archive, measureOnce, previousObservation, previousSelections, previouslyPartial, trialReceipt, type Trial } from './board-progress-observations.js'
import { now } from './acceptance-board-source.js'
import { requiredChecks } from './board-progress-verification.js'
import { reviewSchema } from '../../../protocol/board-review.js'
import type { ProgressTrial, TestStart, TrialReadback } from '../../../protocol/board-progress.js'
import { testClauseIds } from '../../../protocol/spec-reader.js'

export type Observation = TestObservation & {
  id:string; caseKey:string; receipt:string; project:string; runner:string; output:string; argv:string[]; code:number
}

export async function homeVersion(s:Session, preview?:PreviewFacts) {
  const home = s.binding.home!
  const live = await (preview?.home() ?? s.ctx.specGovernance.channelHomeBindings(s.source))
  if ((live?.id ?? s.source)!==home.id || (live?.revision ?? s.source)!==home.revision ||
      (live && hash(live.projects.map(p=>[p.projectId,p.entryId,p.role,!p.readOnly])) !==
        hash(home.members.map(m=>[m.project,m.entry,m.role,m.writable])))) conflict('Home 绑定或权限已变更。')
  const roots = new Map<string,{root:string; files:string[]}>()
  const named = new Map<string,string[]>()
  const versions = await Promise.all(home.members.map(async ({project})=>{
    await s.access(project,'read')
    const c = await (preview?.checkout(project) ?? s.ctx.botsAdmin.checkout(project))
    if (s.binding.checkouts[project]!==c.managedIdentity) conflict('原工程、提交或分支已变化，需要重新核验。')
    const tree = await verificationSources.currentTree(c.path,c.head)
    if (home.members.length===1 && s.config.verificationOnly) {
      for (const [path,stamp] of tree.tests) {
        if (!verificationSources.safePath(path)) continue
        for (const id of testClauseIds(path.split('/').pop()!) ?? []) {
          const list = named.get(id) ?? []
          list.push(hash([path,stamp]))
          named.set(id,list)
        }
      }
    }
    roots.set(project,{root:c.path,files:tree.files})
    return {project,head:c.head,snapshot:tree.snapshot}
  }))
  const testHint = (id:string) => {
    const list=named.get(id.toUpperCase())
    return list ? hash(list.sort()) : ''
  }
  return {digest:hash([s.version,versions]),versions,roots,testHint}
}

type Version = Awaited<ReturnType<typeof homeVersion>>
const batchResults = new WeakMap<NonNullable<Session['batch']>,Map<string,Trial>>()
type Catalog = Awaited<ReturnType<typeof nativeTestCatalog>>
// Discovery is permitted only by the live channel callback. A batch may
// reuse neutral hints, never a test command, a seat grant or an AC verdict.
type CatalogEntry = { value?:Catalog; ready:Promise<Catalog> }
const catalogs = new WeakMap<NonNullable<Session['batch']>,Map<string,CatalogEntry>>()
function catalogSlot(e:Execution, baseline:Version, project:string) {
  const {run,batch,binding} = e
  if (!batch?.selected.has(run.id) || !run.homeScope || !e.config.verificationOnly || !binding.home?.command) return
  const root = baseline.roots.get(project)?.root
  if (!root || !binding.home.members.some(m=>m.project===project && m.writable)) return
  const key = hash([run.homeScope,run.binding,baseline.digest,project,root])
  const entries = catalogs.get(batch) ?? new Map<string,CatalogEntry>()
  catalogs.set(batch,entries)
  return {
    get:()=>entries.get(key)?.value,
    read:async (discover:()=>Promise<Catalog>,verify:()=>Promise<void>)=>{
      const other=entries.get(key)
      if (other) {
        const value=await other.ready
        await verify()
        return value
      }
      const entry:CatalogEntry={ready:discover().then(async value=>{await verify(); return value})}
      entries.set(key,entry)
      try { return entry.value=await entry.ready }
      catch (err) { entries.delete(key); throw err }
    },
  }
}
function page<T>(items:T[],offset:number) {
  if (!Number.isInteger(offset) || offset<0 || (offset && offset>=items.length)) inaccessible()
  let end=offset, size=0
  while (end<items.length) {
    const n=JSON.stringify(JSON.stringify(items[end])).length+1
    if (end>offset && size+n>4400) break
    size+=n
    end++
  }
  return {entries:items.slice(offset,end),next:end<items.length?String(end):undefined}
}

// Resolve only explicitly declared scalar checks such as owner.plans=3.
// No mapping from prose, test titles, comments or screenshot names.
export function checkReadback(expected:string[], sample:Observation, states:TrialReadback, source:string) {
  if (!expected.length || expected.length!==sample.assertions?.length || expected.length>16 ||
      sample.runner!=='node' || !sample.passed || sample.partial || sample.code!==0 ||
      !/^\d+ import assert from ['"]node:assert\/strict['"];?$/m.test(source) ||
      /\b(?:if|for|while|switch|catch|return|skip|todo|only|try)\b|\/\*|\x60/.test(source)) return
  // A literal fixture is not a readback. Only compare the same direct
  // property reads around an operation, written together by this test.
  const lines=source.split('\n')
  const snapshots=lines.flatMap((s,i)=>{
    const match=/^\d+ const (before|after)\s*=\s*(\{.+\});?$/.exec(s)
    return match ? [{i,name:match[1],fields:match[2].replace(/\s/g,'')}] : []
  })
  const [before,after]=snapshots
  if (snapshots.length!==2 || before.name!=='before' || after.name!=='after' || before.fields!==after.fields ||
      !lines.slice(before.i+1,after.i).some(s=>/^\d+ (?:await )?[\w$.]+\(/.test(s)) ||
      !lines.slice(after.i+1).some(s=>/^\d+ (?:await )?(?:writeFile(?:Sync)?\(.+JSON\.stringify\(\{before,\s*after\}\)\)|globalThis\.yssEvidence\??\.record\(\{before,\s*after\}\));?$/.test(s))) return
  // Match the whole role/field structure. A read for a different role
  // with the same field name cannot stand in for a hard-coded value.
  const shape=JSON.stringify(states.after,(_,v)=>typeof v==='object' ? v : '?').replaceAll('"','')
  const reads=after.fields.replace(/:(?:!!)?[A-Za-z_$][\w$]*(?:\.[\w$]+)+(?=[,}])/g,':?')
  if (reads!==shape || Object.values(states.after).reduce((n,row)=>n+Object.keys(row).length,0)!==expected.length) return
  const checks:[number,number,string][]=[]
  for (const {line} of sample.assertions) {
    const code=lines.find((s,i)=>i>after.i && s.startsWith(line+' '))
    const parts=code?.match(/^\d+ assert\.(?:strictEqual|equal)\(after\.([\p{L}_][\p{L}\p{N}_]*)\.([\p{L}_][\p{L}\p{N}_]*),\s*(\d+|true|false)\);?$/u)
    if (!parts) return
    const [,role,key,value]=parts
    const index=expected.indexOf(role+'.'+key+'='+value)+1
    if (!index || !Object.hasOwn(states.after,role) || !Object.hasOwn(states.after[role],key) ||
        String(states.after[role][key])!==value || checks.some(c=>c[0]===index)) return
    checks.push([index,line,role+' 的 '+key+' 为 '+states.before[role][key]+' → '+value+'，与断言一致。'])
  }
  return checks
}

export function measurements(e:Execution, baseline:Version, invite?:(sample:Observation, ids:string[])=>{clause:string}[]|undefined,
  serviceRequired=false) {
  const {run,binding} = e
  const observed = new Map<string,Observation>()
  const plans = new Map<string,NativePlan[]>()
  // Only a single-project inventory can rule out a match across the entire Home.
  const shared = binding.home?.members.length===1 ? catalogSlot(e,baseline,binding.home.members[0].project) : undefined
  const catalog = shared?.get()
  const noMatch = catalog?.numbered && catalog.forClause(run.clause).every(p=>p.recommended===false)
  let automatic:string|undefined
  let prepared:string[]|undefined
  // An explicit counterexample needs a fresh observation, even with unchanged
  // sources. A targeted follow-up can still consume its own new measurement.
  const fresh=e.batch?.recheck===run.id || !!run.counterexamples?.length && !run.followUp?.source
  const together=()=>!fresh && !run.followUp ? e.batch?.together?.(run.binding) : undefined
  const cache = !fresh && e.batch && batchResults.get(e.batch) || new Map<string,Trial>()
  if (e.batch && !fresh) batchResults.set(e.batch,cache)
  let cost = 0
  // Share one serial test lane. Parallel tool calls wait for the preceding
  // result and recheck the source. Never pass a busy reply off as a test.
  let tail = Promise.resolve()
  const pages = new Map<string,{project:string, mode:string, get:(offset:number)=>string}>()
  let active = true
  const check = async () => {
    await e.check()
    if (!active || run.phase !== 'checking' && run.phase !== 'retesting') inaccessible()
  }
  const same = async () => {
    await check()
    if ((await homeVersion(e)).digest!==baseline.digest) conflict('测试期间工程内容有变化，本轮观察已失效。')
    await check()
  }
  const command:TestCommand = async ({project,root,argv,signal,sandboxMode='off',prepare,verifyScope})=>{
    const member = binding.home?.members.find(m=>m.project===project)
    const source = baseline.roots.get(project)
    if (!member?.writable || !binding.home?.command || !source || source.root!==root) inaccessible()
    const slot = verifyScope ? shared ?? catalogSlot(e,baseline,project) : undefined
    const cohort = prepare && slot ? together() : undefined
    await check()
    await e.access(project,'write')
    await verifyScope?.()
    const target = prepare && !argv.length && run.followUp?.source && e.batch?.measured?.get(run.followUp.source)
    if (target && project!==target.project) return ''
    let available = plans.get(project)
    if (!available) {
      const discover=()=>nativeTestCatalog(root,source.files,e.reader().acs)
      const verify=async()=>{ await check(); await verifyScope?.() }
      const catalog = slot ? await slot.read(discover,verify) : await discover()
      if (!slot) await verify()
      available = catalog.forClause(run.clause,cohort)
      plans.set(project,available)
    } else if (cohort && !argv.length) {
      // Recompute file hints if a peer stopped after discovery.
      available = slot?.get()?.forClause(run.clause,cohort) ?? available
    }
    // One short, immutable handle per discovered plan. A model never has to
    // transcribe a 60-class Maven selector or invent a command line.
    const selector = (p:NativePlan) => ['test',hash([project,baseline.digest,p.browser?.digest ?? p.argv]).slice(0,20)]
    if (argv[0]==='discover' && (argv.length===1 || (argv.length===2 && /^[1-9][0-9]{0,5}$/.test(argv[1])))) {
      const entries=available.map(p=>{
        const classes=p.runner==='maven' || p.runner==='postgresql'
        return {runner:p.runner,argv:selector(p),count:p.files.length,recommended:p.recommended,
          tests:p.files.slice(0,classes?60:12).map((f,i)=> (classes?(i+1)+' ':'')+f.split('/').pop()!.slice(0,classes?50:90))}
      })
      const {entries:plans,next}=page(entries,Number(argv[1] ?? 0))
      await check()
      return JSON.stringify({plans,total:entries.length,nextArgv:next?['discover',next]:undefined})
    }
    // Paging is read-only, scoped to this round, project and exact receipt.
    // The handle is never forwarded to a shell and never re-executes a plan.
    if (argv[0]==='cases' && argv.length===3 && /^(?:0|[1-9][0-9]{0,3})$/.test(argv[2])) {
      const page=pages.get(argv[1])
      if (!page || page.project!==project || page.mode!==sandboxMode) inaccessible()
      await same()
      signal.throwIfAborted()
      return page.get(Number(argv[2]))
    }
    if (argv[0]==='assertions' && argv.length===3 && /^(?:0|[1-9][0-9]{0,2})$/.test(argv[2])) {
      const item=observed.get(argv[1])
      if (!item?.assertions?.length || item.project!==project || pages.get(item.receipt)?.mode!==sandboxMode) inaccessible()
      await same()
      const {entries,next}=page(item.assertions,Number(argv[2]))
      return JSON.stringify({case:item.id,assertions:entries,nextArgv:next?['assertions',item.id,next]:undefined})
    }
    // The channel calls this only after checking the live seat and folder
    // restrictions. No model-supplied shell, endpoint or path is accepted.
    const native=available.filter(p=>!p.browser && (!p.postgres || sandboxMode==='off'))
    const broad=e.batch && e.batch.selected.size>1
    // A matching unit test is useful alongside a shared service trial; it
    // must not hide the latter from a differently named requirement.
    if (prepare && !argv.length) {
      // Recheck only the plan that supplied the receipt, including whole-plan
      // selectors. Re-enter the normal permission, snapshot and cache checks.
      const eligible = (p:NativePlan) => prepare==='all' ||
        (prepare==='scripts')===(p.runner==='node' || p.runner==='vitest')
      if (target) {
        if (!native.some(p=>eligible(p) && selector(p)[1]===target.argv[1])) return ''
        const raw=await command({project,root,signal,sandboxMode,verifyScope,prepare,argv:target.argv})
        return raw ? JSON.stringify([JSON.parse(raw)]) : ''
      }
      const failed=run.counterexamples
      const affected=(p:NativePlan)=>p.files.flatMap((path,i)=>
        failed?.some(f=>f.project===project && f.path===path) ? [String(i+1)] : [])
      // Repair the original case first. For a new clause prefer its matching
      // test classes. The full plan stays discoverable for required checks.
      const picks=failed?.length ? native.filter(p=>affected(p).length) : new Set([
        broad ? native.find(p=>p.postgres && p.recommended) ?? native.find(p=>p.postgres) : undefined,
        native.find(p=>p.recommended) ?? (broad && native.length===1 && native[0].recommended!==false ? native[0] : undefined)])
      const summaries=[]
      for (const selected of picks) if (selected && eligible(selected)) {
        const subset=selected.runner==='maven' || selected.runner==='postgresql' ||
          selected.runner==='vitest' && !selected.localServer && !selected.expectsCapture
        const positions=subset && failed?.length ? affected(selected) : selected.relatedFiles ?? []
        const argv=[...selector(selected),...positions]
        const raw=await command({project,root,signal,sandboxMode,verifyScope,prepare,argv})
        if (raw) summaries.push(JSON.parse(raw))
      }
      // Include the small directory once, after authorization. Uncertain
      // matches retain their exact selector, and the full list stays paged.
      if (shared && !failed?.length && prepare!=='build' && !summaries.length && ![...picks].some(p=>p && !eligible(p))) {
        const entries = available.slice(0,8).map(p=>({
          runner:p.runner, path:p.files[0]?.slice(0,160), files:p.files.length,
          labels:p.labels?.slice(0,8), recommended:p.recommended, argv:selector(p)
        }))
        summaries.push({directory:entries, totalPlans:available.length, empty:shared.get()?.empty,
          more:available.length>entries.length ? ['discover'] : undefined})
        const index=shared.get()
        if (verifyScope && noPrior && (index?.empty || index?.numbered && available.every(p=>p.recommended===false)))
          automatic=JSON.stringify({clause:run.clause,result:'unverified',checks:[],
            reason:index.empty?'当前目录没有可运行的受支持测试。':'现有用例仅标注其他条款，等待本条实测依据。'})
      }
      return summaries.length ? JSON.stringify(summaries) : ''
    }
    const group = (prepare ? native : available).find(p=>hash(selector(p))===hash(argv.slice(0,2)))
    const requested = group && selectTestFiles(group,argv.slice(2),!!prepare)
    if (prepare && !requested) return ''
    if (!requested) conflict('仅允许执行该仓发现的测试命令。')
    let plan=requested
    const combined = AbortSignal.any([signal,e.signal])
    const previous=tail
    let release!:()=>void
    tail=new Promise<void>(resolve=>{release=resolve})
    try {
      await previous
      combined.throwIfAborted()
      const authorize = async ()=>{
        combined.throwIfAborted()
        await check()
        await e.access(project,'write')
        await verifyScope?.()
        const c = await e.ctx.botsAdmin.checkout(project)
        if (c.path!==root || c.managedIdentity!==binding.checkouts[project]) inaccessible()
        if (cohort && group?.relatedFiles && hash(cohort)!==hash(together()))
          conflict('本批验收范围已变化，已停止本次合并测试。')
      }
      await authorize()
      const peers=[...baseline.roots.values()].map(v=>v.root).filter(p=>p!==root)
      const environment=await nativeEnvironment(root,plan,combined,authorize,sandboxMode,peers)
      const independent=!!environment.excludeRoots && !plan.localServer
      const dependency=(v:Version)=>independent ? v.versions.find(row=>row.project===project)?.snapshot : v.digest
      const current=async()=>{
        await authorize()
        if (dependency(await homeVersion(e))!==dependency(baseline)) conflict('测试期间受测工程发生变化，本轮观察已失效。')
        await authorize()
      }
      await current()
      // A measurement belongs to this identity, assignment and exact runner.
      // Only an OS-enforced single-project scope can outlive an unrelated edit.
      const schema=plan.postgres || plan.runner==='maven' ? 'trial-java-v7' : 'trial-script-v7'
      const identify=(candidate:NativePlan)=>{
        const planKey=hash([candidate.runner,candidate.browser?.digest ?? candidate.argv,candidate.files])
        const key=hash([schema,e.identity,e.spec,e.version,run.homeScope ?? run.binding,!!e.config.verificationOnly,
          project,dependency(baseline),planKey,environment.stamp])
        return {key,planKey,candidate}
      }
      const family=group && group.runner==='vitest' && group.files.length>1 && !group.localServer && !group.expectsCapture
        ? identify(group) : undefined
      let positions=family?.candidate.files.flatMap((f,i)=>plan.files.includes(f)?[String(i+1)]:[]) ?? []
      const recent=family && independent && !fresh && !run.followUp
        ? previousSelections(e,family.key,positions) : undefined
      const complete=(trial:Trial, files:string[])=>!trial.issue && trial.code===0 && !trial.skipped &&
        trial.cases.every(c=>c.passed && !c.partial) &&
        files.every(path=>trial.cases.some(c=>c.path===path && c.assertions?.length && (!serviceRequired || c.service)))
      let history=recent?.(positions)
      // Overlapping batches A+B, then B+C: keep B's original receipt and
      // launch only C. A clause spanning files keeps its entire plan.
      const own=family?.candidate.ownPosition
      if (family && recent && history===null && prepare && cohort && !serviceRequired &&
          own && positions.includes(own) && positions.length>1) {
        const covered=positions.filter(n=>{
          const past=recent([n])
          const wider=past && selectTestFiles(family.candidate,past.positions,true)
          const file=family.candidate.files[Number(n)-1]
          return past && wider && wider.files.includes(file) && identify(wider).key===past.key && complete(past.result,[file])
        })
        if (covered.length) {
          positions=covered.includes(own) ? [own] : positions.filter(n=>!covered.includes(n))
          const partial=selectTestFiles(family.candidate,positions,true)
          if (!partial) conflict('本次测试目录已变化，请刷新后核对。')
          plan=partial
          argv=[...selector(family.candidate),...positions]
          history=recent(positions)
        }
      }
      const lookup=(candidate:NativePlan)=>{
        const info=identify(candidate)
        const cached=cache.get(info.key)
        const recorded=history!==undefined ? (history?.key===info.key ? history.result : null) :
          independent && !fresh ? previousObservation(e,info.key) : undefined
        const prior=recorded===undefined ? cached : recorded || undefined
        return {...info, cached:prior && cached && trialReceipt(info.key,cached)===trialReceipt(info.key,prior), prior}
      }
      const exact=lookup(plan)
      // Never manufacture a subset receipt. Keep the actual command, all cases
      // and the suite's original receipt, only for automatic preparation.
      const wider=history && family ? selectTestFiles(family.candidate,history.positions,true) : group
      const suite=prepare && !exact.prior && !fresh && !run.followUp && wider && wider.files.length>plan.files.length
        ? lookup(wider) : undefined
      const full=suite?.prior
      const covered=full && complete(full,plan.files)
      const {key,planKey,cached,prior,candidate}=covered && suite ? suite : exact
      // An old Home-wide component run is a hint only, never current proof.
      // Keep explicit runs, local servers and the original counterexample available.
      if (!prior && !fresh && !independent && prepare && verifyScope && serviceRequired && run.homeScope &&
          e.config.verificationOnly && !run.counterexamples?.length && !run.followUp && !plan.localServer &&
          !plan.expectsCapture && (plan.runner==='vitest' || plan.runner==='node') && previouslyPartial(e,key)) {
        const detail='相同输入的历史用例只提供局部证据，已略过自动重跑。仍需真实服务实测。'
        const stage=member.entry+' · '+plan.runner+' 查重'
        if (!run.evidence.some(ev=>ev.stage===stage && ev.combination===baseline.digest && ev.detail===detail)) {
          run.evidence.push({stage,at:now(),result:'unverified',combination:baseline.digest,detail})
          e.save()
        }
        return JSON.stringify({runner:plan.runner,historyHint:detail})
      }
      if (!prior && ++cost>12) conflict('本条已达本轮测试次数上限。')
      // The runner's spawn signal is the only launch counter. Waiting, paging,
      // reusing evidence and a missing database image never emit that signal.
      let launch:TestStart|undefined
      const started=()=>{
        if (prepare) run.reason='正在检查 '+member.entry+' · '+plan.runner+'。'
        launch={key,at:now(),runner:plan.runner,project,
          selection:family && key!==family.key ? {group:family.key,positions} : undefined,
          reason:fresh ? 'counterexample' : run.followUp ? 'followUp' :
            plan.browser ? 'browser' : prepare ? 'prepare' : 'request'}
        run.testStarts ??= []
        run.testStarts.push(launch)
        e.save()
      }
      const {result,reused}=prior ? {result:prior,reused:true} :
        // A deliberate counterexample recheck must not inherit an ordinary
        // in-flight measurement that started before the recheck was requested.
        await measureOnce(fresh ? hash([key,'recheck',run.id,run.round]) : key,async()=>{
          const images=new Map<string,Buffer>()
          const measured=await observeNativeTest(root,plan,combined,authorize,sandboxMode,environment,images,started)
          await current()
          archive(e,key,measured,images)
          return measured
        })
      combined.throwIfAborted()
      if (reused) await current()
      if (!prior && cache.size<64 && !plan.browser && (!result.issue || result.code===null && plan.postgres && !environment.image))
        cache.set(key,result)
      const receipt = trialReceipt(key,result)
      if (launch) launch.receipt=receipt
      const via:ProgressTrial['via']=covered ? 'suite' : cached ? 'batch' : prior ? 'project' :
        reused ? 'waiting' : launch ? 'started' : 'unavailable'
      const readback=result.readback
      const codes=new Map<string,number>()
      for (const c of result.cases) if (!c.passed && c.errorCode) codes.set(c.errorCode,(codes.get(c.errorCode) ?? 0)+1)
      const singleErrors=[...codes].filter(([,n])=>n===1).slice(0,16).map(([code])=>code)
      const repeatedErrors=[...codes].filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]).slice(0,16)
        .map(([code,count])=>({code,count}))
      const cases = result.cases.map((row,index)=>{
        const id = hash([receipt,index,row]).slice(0,16)
        const caseKey=hash([project,plan.runner,row.path,row.name]).slice(0,16)
        if (!result.issue && result.code!==null)
          observed.set(id,{...row,id,caseKey,receipt,project,argv:candidate.argv,runner:plan.runner,output:result.digest,code:result.code})
        return {id,caseKey,...row}
      })
      const failed = cases.filter(c=>!c.passed).length
      const partial = cases.filter(c=>c.partial).length
      const service = cases.filter(c=>!c.partial && c.service).length
      const skipped = 'skipped' in result ? result.skipped : undefined
      if (!run.evidence.some(r=>r.receipt===receipt && r.combination===baseline.digest)) {
        if (e.batch && !reused) (e.batch.measured ??= new Map()).set(receipt,{project,argv:[...argv]})
        run.evidence.push({stage:member.entry+' · '+plan.runner,at:now(),result:'unverified',
          detail:(reused?'复用实测 · ':'')+(result.issue ||
            '执行 '+cases.length+' 个用例，失败 '+failed+' 个'+(skipped?'，另跳过 '+skipped+' 个':'')+'，局部证据 '+partial+' 个。'),
          trial:{key,project,runner:plan.runner,plan:planKey,repeatedErrors,singleErrors,via,environment:environment.stamp,scope:independent?'project':'home',
            reused,total:cases.length,failed,partial,service,skipped},
          combination:baseline.digest,versions:baseline.versions,receipt})
        if (prepare) run.reason='正在核对测试回执与验收条件。'
        e.save()
      }
      const rows=cases.map(({id,caseKey,name,path,passed,partial,line,service,assertions,failureLine,errorCode})=>({id,caseKey,name,path,passed,partial,line,service,failureLine,errorCode,
        assertions:assertions?.slice(0,16),assertionCount:assertions?.length}))
        .sort((a,b)=>Number(a.passed)-Number(b.passed) || Number(a.partial)-Number(b.partial) ||
          Number(b.name.includes(run.clause))-Number(a.name.includes(run.clause)))
      const summary={receipt,code:result.code,issue:result.issue,total:rows.length,failed,partial,service,skipped,reused,via,repeatedErrors:repeatedErrors.slice(0,4)}
      const get=(offset:number)=>{
        const {entries,next}=page(rows,offset)
        return JSON.stringify({...summary,cases:entries,nextArgv:next?['cases',receipt,next]:undefined})
      }
      if (rows.length) pages.set(receipt,{project,mode:sandboxMode,get})
      if (prepare) {
        const first = rows.find(c=>c.name.includes(run.clause)) ?? rows[0]
        // Only a single, complete case with explicit references can carry
        // more than one review. Keep dynamic and competing plans independent.
        const sample = first && shared && observed.get(first.id)
        const index = shared?.get()
        let also
        if (invite && sample && index?.numbered && rows.length===1 && !skipped && !partial &&
            sample.passed && sample.code===0 && sample.assertions?.length && plan.recommended) {
          const refs = new Set(testClauseIds(sample.name))
          const unique = (id:string) => plan.labels?.includes(id) && index.forClause(id).filter(p=>p.recommended).length===1
          if (refs.has(run.clause.toUpperCase()) && refs.size>1 && unique(run.clause.toUpperCase()))
            also=invite(sample,[...refs].filter(unique))
        }
        const context=sample && verifyScope && plan.files.includes(sample.path)
          ? await assertionContext(root,sample,source.files).catch(()=>undefined) : undefined
        if (context) await current()
        if (index?.numbered && plan.recommended && result.code===0 && available.filter(p=>p.recommended).length===1 &&
            !run.followUp && !run.counterexamples?.length) {
          const complete=context?.full && sample?.passed && rows.length===1 && !partial && !skipped
          if (complete) prepared=[run.clause,...(also ?? []).map(row=>row.clause)]
          if (plan.expectsCapture && result.issue && !readback)
            automatic=JSON.stringify({clause:run.clause,result:'unverified',checks:[],reason:result.issue})
          const reader=e.reader()
          const required=requiredChecks(reader,run.clause)
          const ac=reader.acs.find(c=>c.id===run.clause)
          const prose=ac?.headers?.some((h,i)=>/可观察|预期|期望|应有结果|expected/i.test(h) && ac.cells?.[i]?.trim())
          if (!also && !prose && required.length && required.every(s=>/^[\p{L}\p{N}_]+\.[\p{L}\p{N}_]+=(?:\d+|true|false)$/u.test(s))) {
            const checks=complete && readback ? checkReadback(required,sample,readback,context.code) : undefined
            automatic=JSON.stringify({clause:run.clause,result:checks?'pass':'unverified',checks:checks ?? [],
              reason:checks?'必验项与本次断言和逐身份读回一致。':result.issue || '必验项、断言和本次读回无法逐项对应，保留待核实。'})
          }
        }
        return JSON.stringify({...summary,runner:plan.runner,context,readback:readback && {...readback,screenshots:readback.screenshots.map(s=>s.name)},
          sample:sample ? first : undefined, also,
          argv:rows.length?['cases',receipt,'0']:undefined})
      }
      return get(0)
    } finally {release()}
  }
  const noPrior = !fresh && !run.followUp && !run.counterexamples?.length && !run.evidence.some(ev=>ev.receipt || ev.trial)
  if (shared) command.structured=async()=>{
    if (observed.size>1 || (!automatic && !prepared)) return
    await same()
    if (automatic) return {answer:automatic,prepared:false}
    const lines=[...observed.values()][0]?.assertions?.map(a=>a.line)
    const job=run.jobs.at(-1)
    if (!prepared || !lines?.length || !job || job.stage!=='Home 验收') return
    job.reviewClauses=prepared
    e.save()
    return {prepared:true,schema:reviewSchema(prepared,lines)}
  }
  return {observed,command,close:()=>{active=false},same,
    empty:noPrior && !!catalog?.empty && !run.jobs.length && !run.evidence.length, unrelated:noPrior && noMatch}
}
