import { delegationTree as git } from '../../../execution-sandbox/index.js'
import type { DelegationTaskRecord as Task } from '../../../../protocol/contracts/bot-delegation.js'
import type { DelegationLedger, DelegationSharedState } from './delegation-types.js'
import { background } from './worktree-pool.js'
import type { Contribution } from './worktree-operations.js'
import { digest, TREE, type CheckSpec, type IntegrationSnapshot, type ManagedWorktree as Tree, type Target, type WorktreeRecords } from './worktree-records.js'

type Hooks = {
  active:(id:string)=>boolean
  migrate:(tree:Tree)=>void
  scope:(task:Task,target:Target,paths:string[],write:boolean)=>string
  independent:(task:Task)=>void
}
export type Plan = Awaited<ReturnType<WorktreePlanner['build']>>
export class WorktreePlanner {
  constructor(private state:DelegationSharedState,private ledger:DelegationLedger,private records:WorktreeRecords,private hooks:Hooks) {}

  pin(task:Task,existing:Record<string,string>={}) {
    const graph=new Map<string,string[]>()
    for (const other of this.ledger.allTasks()) {
      if (!other.worktreeId || other.worktreeReviewVersion!==undefined) continue
      const tree=this.records.tree(other.worktreeId)
      if (!tree || tree.taskId===other.id) graph.set(other.worktreeId,other.worktreeDependencies ?? [])
    }
    graph.set(task.worktreeId!,task.worktreeDependencies ?? [])
    const visited=new Set<string>()
    const stack=new Set<string>()
    function visit(id:string) {
      if (stack.has(id)) git.refuse('存在循环依赖，请先解除引用。')
      if (visited.has(id)) return
      stack.add(id)
      for (const next of graph.get(id) ?? []) visit(next)
      stack.delete(id)
      visited.add(id)
    }
    visit(task.worktreeId!)
    return Object.fromEntries((task.worktreeDependencies ?? []).map(id=>[id,existing[id] ?? this.records.tree(id)?.revision ?? 'pending']))
  }

  private checks(project:string,labels:Set<string>,matter:boolean) {
    const items=this.state.ports?.verifiers?.listMatterVerifiers(project,matter).items ?? []
    const result=new Map<string,CheckSpec>()
    for (const label of labels) {
      const explicit=label.startsWith('verifier:')
      const key=explicit?label.slice(9):label
      const matches=items.filter(v=>v.id===key || !explicit && v.name===key)
      if (matches.length>1) git.refuse('验证器名称有歧义，请指定 ID。')
      const v=matches[0]
      const spec:CheckSpec = v || explicit ? {id:'verifier:'+(v?.id??key),kind:'automatic',name:v?.name??key,
        config:v?.enabled?v.configDigest:'unavailable'} : {id:'manual:'+digest(label),kind:'manual',name:label}
      result.set(spec.id,spec)
    }
    return [...result.values()]
  }

  private authority(task:Task,target:Target,paths:string[],chosen:boolean) {
    return digest([task.id,task.attemptCount,task.dependencyVersions,task.worktreeDependencies,task.worktreeChecks,
      task.matterId && this.state.ports?.matterChecks?.(task.matterId),task.effectivePermission,
      this.hooks.scope(task,target,paths,chosen)])
  }
  async build(ids:string[],signal?:AbortSignal,extraChecks:string[]=[]) {
    if (!ids.length || new Set(ids).size!==ids.length) return git.refuse('请选择不同的完整成果。')
    const tasks=[...ids].sort().map(id=>this.ledger.requireTask(id))
    const first=tasks[0]
    if (!first.targetProjectId || !first.worktreeId) return git.refuse('缺少原工程或工作树。')
    const target=await this.state.admin.checkout(first.targetProjectId)
    const pending=this.records.tree(first.worktreeId)?.pending
    const recovery=pending?this.records.receipt(pending):null
    const selected=tasks.map(t=>t.worktreeId!).sort()
    if (pending && (!recovery || recovery.status!=='partial' || recovery.resumedBy ||
      recovery.target!==target.projectId || digest(recovery.ids)!==digest(selected)))
      git.refuse('回查原操作后请对同一组合重新预览。')
    const all=(this.state.directoryRepo.list(TREE) as Tree[]).sort((a,b)=>a.id.localeCompare(b.id))
    const origin=all.find(t=>t.id===first.worktreeId)
    if (!origin) return git.refuse('工作树不存在。')
    const participants=new Map<string,Contribution>()
    const versions:string[]=[]
    const labels=new Set<string>(extraChecks.map(id=>'verifier:'+id))
    const scopes:string[]=[]
    const bindings:Record<string,Record<string,string>>={}
    const paths=new Set<string>()
    const visiting=new Set<string>()
    const add=(id:string,dependency=false)=>{
      if (visiting.has(id)) return git.refuse('存在循环依赖，请先核对。')
      if (participants.has(id)) return
      visiting.add(id)
      const tree=all.find(t=>t.id===id)
      if (!tree || tree.binding.owner!==origin.binding.owner || tree.binding.branch!==origin.binding.branch ||
          tree.binding.prefix!==origin.binding.prefix || tree.binding.repository!==origin.binding.repository)
        return git.refuse('原检出、分支或仓库不同，不能组合。')
      const chosen=selected.includes(id)
      const task=this.ledger.requireTask(tree.taskId)
      if (task.targetProjectId!==target.projectId || (chosen ? tree.pending!==pending : !!tree.pending) ||
          this.hooks.active(id) || (chosen && (!ids.includes(task.id) || tree.removed || tree.review)))
        return git.refuse('来源仍占用、待核实或不属于当前目标 · '+task.title)
      this.hooks.migrate(tree)
      const receipt=tree.last?this.records.receipt(tree.last):null
      const prior=receipt?.candidates.find(c=>c.id===id)
      if (tree.last && (!prior || receipt?.status!=='written' || !tree.applied))
        return git.refuse('缺少可证明的贡献记录 · '+task.title)
      const adopted=prior?.revision ?? (prior && digest(prior.changes)===tree.seal?tree.revision:undefined)
      if (prior && !adopted) return git.refuse('旧回执无法证明贡献版本 · '+task.title)
      const revision=chosen ? tree.revision : adopted
      if (!revision || (chosen && adopted===revision && digest(tree.appliedDependencies??{})===digest(task.dependencyVersions??{})) || (dependency && revision!==tree.revision))
        return git.refuse('请选择有效成果及尚未采用的前置版本 · '+task.title)
      const changes=this.records.read(revision)
      const touched=[...changes,...prior?.changes??[],...tree.applied??[]].map(c=>c.path)
      touched.forEach(p=>paths.add(p))
      if (chosen) this.hooks.independent(task)
      const authority=this.authority(task,target,touched,chosen)
      scopes.push(authority)
      versions.push(task.calleeAssistantNameSnapshot+' · '+task.title+' v'+this.records.revision(revision)!.version)
      if (task.worktreeDependencies?.some(dep=>!task.dependencyVersions?.[dep])) git.refuse('旧版依赖未绑定成果版本，请复核依赖。')
      const pins=this.pin(task,task.dependencyVersions)
      bindings[id]=pins
      for (const dep of task.worktreeDependencies ?? []) {
        const source=all.find(t=>t.id===dep)
        if (!source?.revision || source.revision!==pins[dep] || source.unconfirmed || source.review)
          return git.refuse('前置成果已更新或未核实，请复核依赖 · '+task.title)
        add(dep,true)
        if (participants.get(dep)?.revision!==pins[dep]) git.refuse('缺少指定的前置版本。')
      }
      for (const label of [...task.worktreeChecks??[],...task.matterId?this.state.ports?.matterChecks?.(task.matterId)??[]:[]]) labels.add(label)
      participants.set(id,{tree,authority,revision,changes,title:task.title,previous:prior?.changes,selected:chosen})
      visiting.delete(id)
    }
    for (const id of selected) add(id)
    // Close over co-authors transitively. Their adopted revision may differ from their latest draft.
    let size=0
    while (size!==participants.size) {
      size=participants.size
      for (const tree of all) if (tree.binding.owner===origin.binding.owner && tree.binding.branch===origin.binding.branch &&
          tree.binding.prefix===origin.binding.prefix && tree.applied?.some(p=>paths.has(p.path))) add(tree.id)
    }
    const sources=[...participants.values()].sort((a,b)=>a.tree.id.localeCompare(b.tree.id))
    // A scheduled preview runs only registered verifiers. Human business checks remain
    // mandatory for a separate interactive writeback preview. Explicit task checks still apply.
    const taskChecks = extraChecks.length ? new Set(sources.flatMap(s =>
      this.ledger.requireTask(s.tree.taskId).worktreeChecks ?? [])) : null
    const checks=this.checks(target.projectId,labels,!!first.matterId).filter(check =>
      !taskChecks || check.kind === 'automatic' || taskChecks.has(check.name))
    const contributors=Object.fromEntries(sources.map(s=>[s.tree.id,s.revision]))
    const previous=Object.fromEntries(sources.map(s=>[s.tree.id,s.tree.last]))
    const old=recovery && this.records.snapshot(recovery.digest)
    if (recovery && (old ? digest(old.contributors)!==digest(contributors) :
      recovery.candidates.some(c=>digest(c.changes)!==digest(participants.get(c.id)?.changes))))
      git.refuse('原组合版本已变化，请先核对原回执。')
    const {actual,full,contributions}=await background('compose',[{directory:this.state.store.directory,root:target.path,
      head:target.head,sources,recovery:recovery??undefined}],signal)
    this.assertCurrent(sources,target)
    const supplied = sources.filter(s => s.selected).map(s =>
      this.state.ports?.verificationInputs?.(this.ledger.requireTask(s.tree.taskId)))
    const upstream = supplied[0]
    if (supplied.some(inputs => inputs?.digest !== upstream?.digest)) git.refuse('候选采用的跨仓输入不同，不能组合验证。')
    const identity={...(upstream ? { upstreamDigest:upstream.digest } : {}),target:target.projectId,head:target.head,branch:target.branch,owner:origin.binding.owner,
      repository:origin.binding.repository,bindings,selected,previous,contributors,scopes,checks}
    const key=digest([identity,target.managedIdentity,actual,full,pending])
    const snapshot:IntegrationSnapshot={...identity,id:key,files:[]}
    this.records.saveSnapshot(snapshot,actual)
    const remaining=actual.filter(c=>!git.sameImage(c.before,c.after))
    return {matter:!!first.matterId,digest:key,snapshot,upstream,versions,sources,checks,remaining,actual,full,target,contributions,recovery}
  }
  assertCurrent(sources:Contribution[],target:Target) {
    for (const source of sources) {
      const row=this.records.tree(source.tree.id)
      if (!row || digest(row)!==digest(source.tree) || this.hooks.active(row.id)) return git.refuse('组合核对期间工作树已变化。')
      const task=this.ledger.requireTask(row.taskId)
      if (source.selected) this.hooks.independent(task)
      const paths=[...source.changes,...source.previous??[],...row.applied??[]].map(c=>c.path)
      if (this.authority(task,target,paths,source.selected)!==source.authority) git.refuse('授权或依赖已变化。')
    }
  }
}
