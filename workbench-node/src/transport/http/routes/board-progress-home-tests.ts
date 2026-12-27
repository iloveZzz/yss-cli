import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import { discoverNativeTests, nativeEnvironment, observeNativeTest, selectTestClasses, verificationSources, type NativePlan, type TestObservation } from '../../../contexts/execution-sandbox/index.js'
import { hash, type Execution, type Session, type TestCommand, type PreviewFacts } from './board-progress-model.js'
import { archive, measureOnce, previousObservation, trialReceipt, type Trial } from './board-progress-observations.js'
import { now } from './acceptance-board-source.js'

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
  const versions = await Promise.all(home.members.map(async ({project})=>{
    await s.access(project,'read')
    const c = await (preview?.checkout(project) ?? s.ctx.botsAdmin.checkout(project))
    if (s.binding.checkouts[project]!==c.managedIdentity) conflict('原工程、提交或分支已变化，需要重新核验。')
    const tree = await verificationSources.currentTree(c.path,c.head)
    roots.set(project,{root:c.path,files:tree.files})
    return {project,head:c.head,snapshot:tree.snapshot}
  }))
  return {digest:hash([s.version,versions]),versions,roots}
}

type Version = Awaited<ReturnType<typeof homeVersion>>
const batchResults = new WeakMap<NonNullable<Session['batch']>,Map<string,Trial>>()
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

export function measurements(e:Execution, baseline:Version) {
  const {run,binding} = e
  const observed = new Map<string,Observation>()
  const plans = new Map<string,NativePlan[]>()
  const cache = e.batch && batchResults.get(e.batch) || new Map<string,Trial>()
  if (e.batch) batchResults.set(e.batch,cache)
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
    await check()
    await e.access(project,'write')
    await verifyScope?.()
    const target = prepare && !argv.length && run.followUp?.source && e.batch?.measured?.get(run.followUp.source)
    if (target && project!==target.project) return ''
    const clause=e.reader().acs.find(ac=>ac.id===run.clause)
    const available = plans.get(project) ?? await discoverNativeTests(root,source.files,clause)
    plans.set(project,available)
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
      const plans=new Set([broad ? native.find(p=>p.postgres) : undefined,
        native.find(p=>p.recommended) ?? (broad && native.length===1 ? native[0] : undefined)])
      const summaries=[]
      for (const selected of plans) if (selected && eligible(selected)) {
        const raw=await command({project,root,signal,sandboxMode,verifyScope,prepare,argv:selector(selected)})
        summaries.push(JSON.parse(raw))
      }
      return summaries.length ? JSON.stringify(summaries) : ''
    }
    const group = (prepare ? native : available).find(p=>hash(selector(p))===hash(argv.slice(0,2)))
    const plan = group && selectTestClasses(group,argv.slice(2))
    if (prepare && !plan) return ''
    if (!plan) conflict('仅允许执行该仓发现的测试命令。')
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
      const planKey=hash([plan.runner,plan.browser?.digest ?? plan.argv,plan.files])
      const schema=plan.postgres || plan.runner==='maven' ? 'trial-java-v7' : 'trial-v5'
      const key = hash([schema,e.identity,e.spec,e.version,run.homeScope ?? run.binding,!!e.config.verificationOnly,
        project,dependency(baseline),planKey,environment.stamp])
      const prior = cache.get(key) ?? (independent ? previousObservation(e,key) : undefined)
      if (!prior && ++cost>12) conflict('本条已达本轮测试次数上限。')
      if (prepare && !prior) {
        run.reason='正在检查 '+member.entry+' · '+plan.runner+'。'
        e.save()
      }
      const {result,reused}=prior ? {result:prior,reused:true} :
        await measureOnce(key,()=>observeNativeTest(root,plan,combined,authorize,sandboxMode,environment))
      combined.throwIfAborted()
      await current()
      if (!prior && cache.size<64 && !plan.browser && (!result.issue || result.code===null && plan.postgres && !environment.image))
        cache.set(key,result)
      const receipt = prior ? trialReceipt(key,result) : archive(e,key,result)
      const codes=new Map<string,number>()
      for (const c of result.cases) if (!c.passed && c.errorCode) codes.set(c.errorCode,(codes.get(c.errorCode) ?? 0)+1)
      const repeatedErrors=[...codes].filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]).slice(0,4)
        .map(([code,count])=>({code,count}))
      const cases = result.cases.map((row,index)=>{
        const id = hash([receipt,index,row]).slice(0,16)
        const caseKey=hash([project,plan.runner,row.path,row.name]).slice(0,16)
        if (!result.issue && result.code!==null)
          observed.set(id,{...row,id,caseKey,receipt,project,argv:plan.argv,runner:plan.runner,output:result.digest,code:result.code})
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
          trial:{key,project,runner:plan.runner,plan:planKey,repeatedErrors,environment:environment.stamp,scope:independent?'project':'home',
            reused,total:cases.length,failed,partial,service,skipped},
          combination:baseline.digest,versions:baseline.versions,receipt})
        e.save()
      }
      const rows=cases.map(({id,caseKey,name,path,passed,partial,line,service,assertions,failureLine,errorCode})=>({id,caseKey,name,path,passed,partial,line,service,failureLine,errorCode,
        assertions:assertions?.slice(0,16),assertionCount:assertions?.length}))
        .sort((a,b)=>Number(a.passed)-Number(b.passed) || Number(a.partial)-Number(b.partial) ||
          Number(b.name.includes(run.clause))-Number(a.name.includes(run.clause)))
      const summary={receipt,code:result.code,issue:result.issue,total:rows.length,failed,partial,service,skipped,reused,repeatedErrors}
      const get=(offset:number)=>{
        const {entries,next}=page(rows,offset)
        return JSON.stringify({...summary,cases:entries,nextArgv:next?['cases',receipt,next]:undefined})
      }
      if (rows.length) pages.set(receipt,{project,mode:sandboxMode,get})
      if (prepare) return JSON.stringify({...summary,runner:plan.runner,argv:rows.length?['cases',receipt,'0']:undefined})
      return get(0)
    } finally {release()}
  }
  return {observed,command,close:()=>{active=false},same}
}
