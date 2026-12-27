import { join } from 'node:path'
import { newId } from '../../../../store.js'
import { sha256 } from '../../../../protocol.js'
import { delegationTree as git, probeGitBaseline } from '../../../execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { DelegationSharedState } from './delegation-types.js'
import { background } from './worktree-pool.js'
import type { Plan } from './worktree-planner.js'
import { digest, message, now, SNAPSHOT, TRIAL, type CheckResult, type WorktreeRecords, type Trial } from './worktree-records.js'

export interface ManualResult {id:string;status:'passed'|'failed'|'unavailable';evidence:string}
type Grant = {digest:string;generation:string;expires:number}
export class WorktreeValidation {
  private readonly homeRuns = new Map<string,AbortController>()
  closeHome() { for (const controller of this.homeRuns.values()) controller.abort() }

  async verifyHome(input: { action:'list'|'run'|'stop'; conversationId:string; projectId:string; homeId:string
    verifierId?:string; checkout?:string; configDigest?:string }, recheck: () => Promise<string>,
    combination?: { readOnlyHead?: boolean; upstream?: import('../../../execution-sandbox/index.js').VerificationInputs; signal: AbortSignal
      notStarted: () => void; confirm: (id: string) => void }) {
    const project = input.projectId
    const key = digest(['home',input.conversationId,input.homeId,project])
    if (input.action === 'stop') {
      this.homeRuns.get(key)?.abort()
      return { stopping:this.homeRuns.has(key) }
    }
    const service = this.state.ports?.verifiers
    if (!service || this.state.closed || this.state.ports?.isStalled()) {
      combination?.notStarted()
      return git.refuse('验证服务暂不可用。')
    }
    const resolve = async () => {
      const path = await recheck()
      const checkout = await this.state.admin.checkout(project)
      if (path !== checkout.path || (input.action === 'run' && input.checkout !== (combination?.readOnlyHead ? checkout.managedIdentity : checkout.identity)))
        return git.refuse('工程或检出已变化，请重新选择验证器。')
      const items = service.listMatterVerifiers(project,!!combination).items.filter(v => v.enabled && !v.localBrowser)
      return { checkout, items }
    }
    if (input.action === 'list') {
      const {checkout,items} = await resolve()
      return { checkout:checkout.identity, head:checkout.head, running:this.homeRuns.has(key),
        items:items.map(({id,name,configDigest}) => ({id,name,configDigest})) }
    }
    if (this.homeRuns.has(key)) {
      combination?.notStarted()
      return git.refuse('原工程正在验证。')
    }
    const controller = new AbortController()
    const signal = combination ? AbortSignal.any([controller.signal, combination.signal]) : controller.signal
    this.homeRuns.set(key, controller)
    let trial: Trial | undefined
    let checking = false
    let started = false
    let confirmed = false
    try {
      const {checkout,items} = await resolve()
      signal.throwIfAborted()
      const verifier = items.find(v => v.id === input.verifierId && v.configDigest === input.configDigest)
      if (!verifier) return git.refuse('验证器配置已变。')
      const approve = async () => {
        signal.throwIfAborted()
        const latest = await resolve()
        if (latest.checkout.head !== checkout.head ||
            !latest.items.some(v => v.id === verifier.id && v.configDigest === verifier.configDigest) ||
            this.state.closed || this.state.ports?.isStalled()) git.refuse('验证授权已失效。')
        signal.throwIfAborted()
      }
      const { baseline } = await probeGitBaseline(checkout.path)
      await approve()
      const id = newId()
      const binding = await git.addTree(this.directory,id,checkout.path,checkout.head)
      trial = { id, digest:key, tasks:[], binding, source:'', stamp:'', busy:true }
      this.save(trial)
      const overlay = combination?.upstream?.trialOverlay
      if (overlay && (overlay.projectId!==project || overlay.baseline!==binding.base))
        return git.refuse('受测文件与隔离工程版本不符。')
      const material = await background('materialize',[binding,this.directory,overlay?.changes ?? []])
      trial = { ...trial, ...material }
      this.save(trial)
      await approve()
      const timer = setInterval(() => {
        if (checking || signal.aborted) return
        checking = true
        void approve().catch(() => controller.abort()).finally(() => { checking = false })
      }, 1500).unref()
      try {
        started = true
        const receipt = await service.runVerifier({ store:this.state.store,projectId:project,
          mainCheckoutRoot:checkout.path, commonGitDir:baseline.commonDir, signal, verifier,
          upstream: combination?.upstream,
          candidate:{worktree:binding.root, prefix:binding.prefix, baseHead:binding.base} },
          combination ? () => { started = false } : undefined)
        if (!started) return git.refuse('联合验证器未启动，请检查受控验证命令和隔离环境。')
        if (service.hasActiveWorktreeLease(binding.root)) return git.refuse('验证进程退出待核对，已保留临时目录。')
        if (!signal.aborted) {
          await approve()
          if (combination && receipt.id) {
            combination.confirm(receipt.id)
            confirmed = true
          }
        }
        return { id:receipt.id, head:binding.base, status:signal.aborted ? 'stopped' : receipt.status }
      } finally { clearInterval(timer) }
    } catch (error) {
      if (!started && !signal.aborted) combination?.notStarted()
      if (trial && service.hasActiveWorktreeLease(trial.binding.root)) return git.refuse('验证进程退出待核对，已保留临时目录。')
      if (signal.aborted) return { status:'stopped' as const }
      throw error
    } finally {
      try {
        if (trial && !this.state.closed) {
          if (combination && started && !confirmed) this.retainInterrupted(trial)
          else {
            this.save({...trial,busy:false})
            await this.release(trial.id).catch(()=>{})
          }
        }
      } finally { this.homeRuns.delete(key) }
    }
  }

  private grants=new Map<string,Grant>()
  private busy=new Set<string>()
  constructor(private state:DelegationSharedState,private records:WorktreeRecords) {}
  private get directory() {return this.state.store.directory}
  private get repo() {return this.state.directoryRepo}
  list() {return this.repo.list(TRIAL) as Trial[]}
  private save(row:Trial) {this.repo.save(TRIAL,row.id,row)}
  find(key:string) {return this.list().find(t=>t.digest===key && !t.note)}
  revoke(token:string) {this.grants.delete(token)}
  valid(token:string) {return (this.grants.get(token)?.expires ?? 0)>Date.now()}
  invalidate(trees:string[]) {
    for (const [token,grant] of this.grants) {
      const snapshot=this.records.snapshot(grant.digest)
      if (!snapshot || trees.some(id=>snapshot.contributors[id])) this.grants.delete(token)
    }
  }
  retainInterrupted(trial:Trial) {
    // A crashed verifier may still own the old directory. Allow a fresh trial under a new ID.
    if (trial.busy) this.save({...trial,note:'验证中断，尚未核实进程退出。原目录已保留，可另行生成。'})
  }
  async release(id:string) {
    const trial=this.repo.find(TRIAL,id) as Trial|null
    if (!trial) return
    if (this.state.ports?.verifiers?.hasActiveWorktreeLease(trial.binding.root) || trial.busy || this.busy.has(trial.digest) || !trial.digest || !trial.stamp)
      return git.refuse('验证尚未退出或目录归属待核对，保留现场。')
    try {
      const info=await background('inspectInventory',[trial.binding,this.directory])
      trial.bytes=info.bytes
      if (info.stamp!==trial.stamp) git.refuse('验证目录有新增或变化的文件，请先保留独有制品。')
      const current=this.repo.find(TRIAL,id)
      if (!current || current.busy || this.busy.has(trial.digest) || this.state.ports?.verifiers?.hasActiveWorktreeLease(trial.binding.root)) return
      this.save({...trial,busy:true})
      await background('removeTrial',[trial.binding,this.directory,trial.stamp])
      if (!this.state.closed) this.repo.collection(TRIAL).delete(id)
    } catch (error) {
      if (!this.state.closed && this.repo.find(TRIAL,id)) this.save({...trial,note:message(error)})
      throw error
    }
  }
  async create(plan:Plan,ids:string[],force:boolean,signal?:AbortSignal) {
    const key=plan.digest
    const old=this.find(key)
    if (this.busy.has(key) || old?.busy) return git.refuse('该组合正在验证或尚未核实退出。')
    if (old && !force) return old
    this.invalidate(plan.snapshot.selected)
    if (old) await this.release(old.id).catch(()=>{})
    if (this.busy.has(key)) return git.refuse('正在生成验证目录。')
    this.busy.add(key)
    let trial:Trial|undefined
    try {
      signal?.throwIfAborted()
      const id=newId()
      const binding=await git.addTree(this.directory,id,plan.target.path,plan.target.head)
      trial={id,digest:key,tasks:ids,binding,source:'',stamp:'',busy:true}
      this.save(trial)
      // Finish initialization before cleanup even if cancellation arrived during worktree add.
      const data=await background('materialize',[binding,this.directory,plan.full])
      trial={...trial,busy:false,source:data.source,stamp:data.stamp,bytes:data.bytes}
      this.save(trial)
      signal?.throwIfAborted()
      return trial
    } catch (error) {
      if (trial && !this.state.closed) this.save({...trial,busy:false,note:message(error)})
      throw error
    } finally {
      this.busy.delete(key)
      if (signal?.aborted && trial) await this.release(trial.id).catch(()=>{})
    }
  }
  private async checkTrial(plan:Plan,trial:Trial,signal?:AbortSignal) {
    const stamp=await background('validateTrial',[trial.binding,this.directory,plan.full],signal)
    if (stamp!==trial.source) git.refuse('验证目录已变化，请重新生成。')
  }
  async run(plan:Plan,manual:ManualResult[],refresh:()=>Promise<Plan>,signal?:AbortSignal,interactive=true) {
    const key=plan.digest
    const trial=this.find(key)
    if (this.busy.has(key) || trial?.busy) return git.refuse('验证仍在运行。')
    for (const [id,v] of this.grants) if (v.digest===key || v.expires<=Date.now()) this.grants.delete(id)
    if (manual.some(m=>!m || typeof m!=='object' || !plan.checks.some(c=>c.kind==='manual' && c.id===m.id)) ||
        new Set(manual.map(m=>m.id)).size!==manual.length) return git.refuse('需要结构化人工核验记录。')
    if (plan.checks.length && !trial) return git.refuse('请先生成当前组合的隔离验证目录。')
    this.busy.add(key)
    const generation=newId()
    const results:CheckResult[]=[{id:'basic',kind:'basic',status:'passed',digest:key,at:now(),durationMs:0,source:'范围、依赖、版本、冲突和文件内容'}]
    const blobs:{sha256:string;bytes:Buffer}[]=[]
    const prior=this.records.snapshot(key)!
    const history=prior.generation && prior.results ? [...prior.history??[],{generation:prior.generation,results:prior.results}] : prior.history
    const storeResults=()=>this.state.store.commitEffects({records:[{kind:SNAPSHOT,id:key,
      payload:{...prior,generation,results,history}}],blobs})
    try {
      storeResults()
      if (trial) {
        this.save({...trial,busy:true})
        await this.checkTrial(plan,trial,signal)
        for (const spec of plan.checks) {
          signal?.throwIfAborted()
          const start=Date.now()
          const result:CheckResult={id:spec.id,kind:spec.kind,source:spec.name,status:'unavailable',at:now(),durationMs:0,digest:key}
          try {
            if (spec.kind==='automatic') {
              const service=this.state.ports?.verifiers
              const verifier=service?.listMatterVerifiers(plan.target.projectId,plan.matter).items.find(v=>'verifier:'+v.id===spec.id)
              if (!service || !verifier?.enabled || verifier.configDigest!==spec.config) git.refuse('验证器未配置、已禁用或已变化。')
              const {baseline}=await probeGitBaseline(plan.target.path)
              if ((await refresh()).digest!==key) git.refuse('授权或组合内容已失效。')
              const record=await service!.runVerifier({store:this.state.store,projectId:plan.target.projectId,
                mainCheckoutRoot:plan.target.path,commonGitDir:baseline.commonDir,signal,verifier:verifier!,
                upstream:plan.upstream, candidate:{worktree:trial.binding.root,prefix:trial.binding.prefix,baseHead:trial.binding.base}})
              result.status=record.status
              result.evidence=record.id
              if (record.status!=='passed') result.detail='受管检查未通过 · '+record.status
            } else {
              const value=manual.find(m=>m.id===spec.id)
              if (!value || !['passed','failed','unavailable'].includes(value.status)) git.refuse('缺少明确的人工核验结果。')
              result.status=value!.status
              const file=value!.evidence
              if (!file || plan.full.some(c=>c.path===file)) git.refuse('请填写隔离目录内独立的核验制品路径。')
              const image=await background('report',[trial.binding,this.directory,file],signal)
              if (!image?.text.trim() || !scanStructuredSecrets('verification',image.text).clean) git.refuse('验证制品缺失、为空或含受保护内容。')
              const bytes=Buffer.from(image!.text)
              result.evidence=sha256(bytes)
              blobs.push({bytes,sha256:result.evidence})
              result.source=file
            }
          } catch (error) {result.status='unavailable';result.detail=message(error)}
          result.durationMs=Date.now()-start
          results.push(result)
          storeResults()
          await this.checkTrial(plan,trial,signal)
        }
      }
      signal?.throwIfAborted()
      if (results.some(r=>r.status!=='passed')) return {results,token:undefined,verified:false}
      if ((await refresh()).digest!==key) git.refuse('验证期间版本、授权或配置变化，检查已失效。')
      signal?.throwIfAborted()
      const grant={generation,digest:key,expires:Date.now()+600000}
      this.assertEvidence(plan,grant)
      if (!interactive) return {results,token:undefined,verified:true}
      const token=newId()
      this.grants.set(token,grant)
      return {results,token,verified:true}
    } finally {
      this.busy.delete(key)
      if (trial && !this.state.closed) {
        this.save({...trial,busy:false})
        await this.release(trial.id).catch(()=>{})
      }
    }
  }
  private assertEvidence(plan:Plan,grant:Grant) {
    const snapshot=this.records.snapshot(plan.digest)
    if (!snapshot || grant.digest!==plan.digest || grant.expires<=Date.now() || snapshot.generation!==grant.generation ||
        !snapshot.results || snapshot.results.length!==plan.checks.length+1) return git.refuse('组合或检查已变化，请重新验证。')
    for (const result of snapshot.results) {
      if (result.digest!==plan.digest || result.status!=='passed') git.refuse('组合验证未通过。')
      if (result.kind==='manual') this.state.store.readArtifactBlob(result.evidence!)
      if (result.kind==='automatic') {
        const row=this.state.ports?.verifiers?.getCredential(result.evidence!).credential
        if (!row || row.upstreamDigest!==plan.upstream?.digest || row.projectId!==plan.target.projectId || row.status!=='passed' || 'verifier:'+row.verifierId!==result.id ||
            row.verifierConfigDigest!==plan.checks.find(v=>v.id===result.id)?.config) git.refuse('受管检查凭据已失效。')
      }
    }
    return snapshot.results
  }
  consume(plan:Plan,token:string) {
    const grant=this.grants.get(token)
    if (!grant || !this.grants.delete(token)) return git.refuse('确认已使用或已过期。')
    return this.assertEvidence(plan,grant)
  }
}
