import { readdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { type ModelRow } from '../../../../store.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { DelegationTaskRecord as Task } from '../../../../protocol/contracts/bot-delegation.js'
import { delegationTree as git } from '../../../execution-sandbox/index.js'
import { isDelegationNonTerminal } from '../../domain/delegation-state-machine.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import { BOT_OPTIONS_KIND, BOT_DELEGATION_TASK_KIND, type DelegationLedger, type DelegationSharedState } from './delegation-types.js'

import { WorktreePlanner, type Plan } from './worktree-planner.js'
import { WorktreeValidation, type ManualResult } from './worktree-validation.js'
import { frozenCandidate } from './worktree-snapshots.js'
import { WorktreeRecords, deliveryBinding, digest, now, message, TREE, WRITE, REVISION, type CandidateRevision,
  type ManagedWorktree as Tree, type WritebackReceipt as Receipt, type Target as Snapshot } from './worktree-records.js'
import { background } from './worktree-pool.js'

type DeliveryGuard = { current:(task:Task)=>Promise<boolean>; signal?:AbortSignal }

const blocked = (task: Task) => task.status === 'unverifiable' || isDelegationNonTerminal(task.status)
export class DelegationWorktrees {
  canWriteBoardCandidate?: (task: Task) => Promise<boolean>
  private readonly records:WorktreeRecords
  private readonly planner:WorktreePlanner
  private readonly validation:WorktreeValidation
  private readonly preparing=new Set<string>()
  private readonly previews=new Map<string,{controller:AbortController;request:Promise<Plan>;consumers:number}>()
  private readonly confirmations=new Map<string,{key:string;request:ReturnType<DelegationWorktrees['write']>}>()
  private readonly writing=new Set<string>()
  constructor(private readonly state: DelegationSharedState, private readonly ledger: DelegationLedger) {
    this.records=new WorktreeRecords(state)
    this.planner=new WorktreePlanner(state,ledger,this.records,{active:id=>this.active(id),migrate:t=>this.migrate(t),
      independent:t=>this.assertIndependent(t),scope:(...args)=>this.scope(...args)})
    this.validation=new WorktreeValidation(state,this.records)
  }
  verifyHome(...args:Parameters<WorktreeValidation['verifyHome']>) { return this.validation.verifyHome(...args) }
  closeHome() { this.validation.closeHome() }
  // Source files are obtained from the approved Git object. Store only the
  // declared files, never a live checkout or the surrounding source tree.
  archiveBaseline(target: Awaited<ReturnType<DelegationSharedState['admin']['checkout']>>, paths: string[]) {
    if (!target.head || !paths.length || paths.length > 100) return git.refuse('分支或待复用文件不可核对。')
    const images = git.committedFiles(target.path,target.head,paths)
    const files = paths.map(path => {
      const image = images.get(path)
      if (!image || !git.sameImage(image,git.diskImage(target.path,path))) return git.refuse('分支文件缺失或另有本地修改，未采用。')
      return { path,before:image,after:image }
    })
    const data = JSON.stringify(files)
    if (data.length > 65536 || !scanStructuredSecrets('candidate-input',data).clean)
      return git.refuse('原分支材料超限或含受保护内容，未共享。')
    const seal = sha256(data)
    this.state.store.commitEffects({blobs:[{sha256:seal,bytes:Buffer.from(data)}]})
    return seal
  }
  frozenBaseline(task: import('../../../../protocol/contracts/bot-matter.js').MatterTask) {
    const snapshotRef = task.validation?.snapshot
    const checks = task.validation?.checks
    const service = this.state.ports?.verifiers
    if (!snapshotRef || snapshotRef.sourceKind !== 'baseline' || snapshotRef.stale || !task.readOnly ||
        snapshotRef.sourceTaskId !== task.id || task.attempt !== snapshotRef.sourceAttempt ||
        snapshotRef.projectId !== task.projectId || !service || !checks?.length ||
        digest(checks.map(c => [c.id,c.config,c.evidence,c.status,c.at])) !== snapshotRef.verificationDigest)
      return git.refuse('原分支或验证依据已变化。')
    const enabled = service.listMatterVerifiers(snapshotRef.projectId).items
    for (const check of checks) {
      const proof = check.evidence && service.getCredential(check.evidence).credential
      if (!proof || proof.status !== 'passed' || proof.projectId !== snapshotRef.projectId ||
          proof.verifierConfigDigest !== check.config || 'verifier:' + proof.verifierId !== check.id ||
          !enabled.some(v => v.enabled && v.id === proof.verifierId && v.configDigest === check.config))
        return git.refuse('原分支的验证凭据已失效。')
    }
    const bytes = this.state.store.readArtifactBlob(snapshotRef.contentDigest)
    const files: git.TreeChange[] = JSON.parse(Buffer.from(bytes).toString('utf8'))
    if (digest(files) !== snapshotRef.contentDigest ||
        digest(files.map(f => f.path)) !== digest(snapshotRef.allowedFiles)) return git.refuse('原分支文件不可核对。')
    return { snapshotRef, files }
  }
  pinDependencies(task:Task,existing?:Record<string,string>) { return this.planner.pin(task,existing) }
  private migrate(tree:Tree) {
    if (tree.removed || tree.revision || tree.unconfirmed || tree.review || !tree.version) return
    const changes=this.snapshot(tree)
    if (!scanStructuredSecrets('candidate',JSON.stringify(changes)).clean) git.refuse('原成果含受保护内容，请人工核对。')
    if (tree.last) {
      const receipt=this.receipt(tree.last)
      if (receipt?.status!=='written' || !receipt.candidates.some(c=>c.id===tree.id && digest(c.changes)===tree.seal))
        return git.refuse('旧版成果与回执不一致，保留历史供人工核对。')
    }
    this.records.capture(tree,this.ledger.requireTask(tree.taskId),changes,'migrated')
  }
  started(task:Task) {
    const tree=this.tree(task.worktreeId!)
    if (!tree || tree.removed || tree.pending) return git.refuse('接手时工作树已失效。')
    this.validation.invalidate([tree.id])
    tree.taskId=task.id
    delete tree.note
    this.save(tree)
  }

  private get directory() { return this.state.store.directory }
  private tree(id: string) { return this.state.directoryRepo.find(TREE,id) as Tree | null }
  private receipt(id: string) { return this.records.receipt(id) }
  private save(tree: Tree) { this.state.directoryRepo.save(TREE,tree.id,tree) }
  private group(id: string) { return this.ledger.allTasks().filter(t => t.worktreeId === id) }
  private active(id: string) {
    return this.preparing.has(id) || this.group(id).some(t => blocked(t) || this.state.activeWriteClaims.has(t.id) ||
      !!t.lastCalleeJobId && !!this.state.ports?.isJobActive(t.lastCalleeJobId))
  }
  private intact(tree: Tree, target: Snapshot) {
    return !!tree.applied?.length && tree.applied.every(file =>
      git.imageHash(git.diskImage(target.path,file.path)) === file.hash)
  }
  private references(id: string) {
    return this.ledger.allTasks().filter(t => t.worktreeDependencies?.includes(id) &&
      t.worktreeResult !== 'reclaimed' && this.tree(t.worktreeId!)?.taskId===t.id).map(t => t.title)
  }
  assertIndependent(t: Task) {
    if (t.matterId || !t.targetProjectId) return
    const goal = [t.title, t.taskBrief, t.attempts.at(-1)?.prompt].filter(Boolean).join(' ')
    const delivery = this.state.ports?.matchingDelivery?.(goal, t.targetProjectId)
    if (delivery) throw new WorkbenchError('CONFLICT', '同一目标已有正式交付，请关联并跟踪原交付 ' + delivery + '，不重复派写。', 409)
  }

  private scope(t: Task, target: Snapshot, paths: string[], write: boolean, cleanup = false) {
    if (this.state.closed || this.state.ports?.isStalled() || !t.targetProjectId || t.targetProjectId !== target.projectId ||
        this.ledger.isAssistantArchived(t.calleeAssistantId) || this.ledger.isAssistantArchived(t.callerAssistantId))
      throw new WorkbenchError('FORBIDDEN','参与者或工程已失效。',403)
    const options = parseBotAssistantOptions(this.state.directoryRepo.find(BOT_OPTIONS_KIND,t.calleeAssistantId))
    const scope = computeBotFolderScope(options,target.projectId,target.path)
    const caller = parseBotAssistantOptions(this.state.directoryRepo.find(BOT_OPTIONS_KIND,t.callerAssistantId)).delegation
    if (write && (!caller.canDelegate || !options.delegation.allowBeingDelegated ||
        (caller.allowedTargetMode === 'selected' && !caller.allowedTargetIds.includes(t.calleeAssistantId)) ||
        this.state.ports?.isConversationInvalidated?.(t.rootConversationId)))
      throw new WorkbenchError('FORBIDDEN','当前委派授权已失效。',403)
    if (t.matterId && (cleanup || !write) && !this.state.ports?.canReviewMatterTree?.(t,paths,cleanup))
      throw new WorkbenchError('FORBIDDEN','当前频道成员或授权范围不允许核对这份工作树。',403)
    if (t.matterId && write && !cleanup) this.ledger.matterPolicy(t.matterId)?.authorize(t,'read')
    if (scope.mode === 'blocked' || scope.reason || write && t.effectivePermission === 'readOnly' ||
        paths.some(p => scope.mode === 'selected' && !Object.keys(scope.directories).some(dir => p.startsWith(dir+'/'))) ||
        write && !cleanup && t.matterId && ![undefined,...paths].every(p =>
          this.state.ports?.canWriteMatter?.(t.matterId!,t.calleeAssistantId,target.projectId,this.grantIdentity(t,target),p)))
      throw new WorkbenchError('FORBIDDEN','当前参与者、目录或事项授权不覆盖本次操作。',403)
    return digest([scope.mode,Object.keys(scope.directories).sort(),options.delegation,caller,t.matterId,t.matterInvitationId,
      t.matterId && this.state.ports?.matterGrants?.(t)])
  }
  private grantIdentity(task:Task,target:Snapshot) {
    const attempt=task.attempts.at(-1)
    return attempt?.managedIdentity===target.managedIdentity && attempt?.checkoutIdentity ? attempt.checkoutIdentity : target.identity
  }
  private snapshot(tree: Tree) {
    if (tree.removed) git.refuse('工作树已回收，请另开关联委派。')
    git.verifyTree(tree.binding,this.directory)
    const changes = git.changes(tree.binding)
    if (tree.review || tree.seal !== digest(changes)) git.refuse('候选在结束后发生变化或未核实，请核对原树。')
    return changes
  }
  async prepare(t: Task, root: string) {
    const id = t.worktreeId!
    if (t.effectivePermission === 'readOnly') {
      const existing = this.tree(id)
      if (!existing || existing.pending || existing.unconfirmed || existing.version !== t.worktreeReviewVersion || existing.revision!==t.worktreeReviewRevision)
        return git.refuse('原成果不可读取或指定版本已改变。')
      const current = await this.state.admin.checkout(t.targetProjectId!)
      const snapshot=await background('examine',[existing.binding,this.directory])
      await background('guard',[existing.binding,root,current.head,[]])
      if (current.path!==root || existing.seal!==digest(snapshot)) git.refuse('指定版本或原检出已变化，不能继续核对。')
      this.scope(this.ledger.requireTask(existing.taskId),current,snapshot.map(c=>c.path),false)
      this.scope(t,current,snapshot.map(c=>c.path),false)
      return join(existing.binding.root,existing.binding.prefix)
    }
    if (this.preparing.has(id)) git.refuse('原工作树正在准备。')
    this.preparing.add(id)
    try {
      const current = await this.state.admin.checkout(t.targetProjectId!)
      const attempt = t.attempts.at(-1)!
      if ((attempt.managedIdentity ? current.managedIdentity!==attempt.managedIdentity : current.identity !== attempt.checkoutIdentity) || current.path !== root) git.refuse('原检出或基线变化，请重新核对。')
      let tree = this.tree(id)
      if (!tree) {
        if (id !== t.id || t.attempts.slice(0,-1).some(a=>a.jobId && a.effectivePermission!=='readOnly')) git.refuse('原受管树不存在，不能改用原目录。')
        const binding = await git.addTree(this.directory,id,root,current.head)
        tree = { id, binding, taskId:t.id, version:0, seal:digest([]) }
        this.save(tree)
      }
      if (tree.pending) git.refuse('有未核实的写回，请先查询原操作。')
      this.migrate(tree)
      if (tree.unconfirmed) git.refuse('请先核对上次中断产生的修改。')
      const changes=await background('examine',[tree.binding,this.directory])
      if (tree.review || tree.seal!==digest(changes) || tree.binding.base!==current.head)
        git.refuse('原任务基线或成果已变化，请先核对依赖与授权。')
      const paths=changes.map(c=>c.path)
      await background('guard',[tree.binding,root,current.head,paths])
      this.scope(t,current,paths,true)
      if (this.ledger.requireTask(t.id).status !== 'queued') git.refuse('任务已经停止。')
      return join(tree.binding.root,tree.binding.prefix)
    } finally { this.preparing.delete(id) }
  }
  assertRunning(id: string, root: string, attempt?: number, current?:Snapshot) {
    const task = this.ledger.requireTask(id)
    const tree = task.worktreeId && this.tree(task.worktreeId)
    if (!tree || (tree.taskId !== id && task.effectivePermission !== 'readOnly') || tree.removed || task.attemptCount !== attempt ||
        !['queued','running','waiting_human'].includes(task.status) || Date.parse(task.deadlineAt) <= Date.now() ||
        task.paused || join(tree.binding.root,tree.binding.prefix) !== root || (task.effectivePermission !== 'readOnly' && !this.state.activeWriteClaims.has(task.id)))
      throw new WorkbenchError('CANCELED','当前委派已失效，不能访问工作树。',409)
    git.verifyTree(tree.binding,this.directory)
    if (current) {
      this.scope(task,current,[],task.effectivePermission!=='readOnly')
      if (task.effectivePermission!=='readOnly') this.assertIndependent(task)
    }
    if (task.worktreeReviewVersion !== undefined) {
      if (task.worktreeReviewVersion !== tree.version || task.worktreeReviewRevision!==tree.revision) git.refuse('候选已变化，请重新核对。')
      this.snapshot(tree)
    }
  }
  seal(t: Task) {
    const tree = this.tree(t.worktreeId!)
    if (!tree || tree.taskId !== t.id || tree.pending || tree.removed || !t.lastCalleeJobId) return
    try {
      git.verifyTree(tree.binding,this.directory)
      const changes = git.changes(tree.binding)
      if (!scanStructuredSecrets('candidate',JSON.stringify(changes)).clean) git.refuse('成果含敏感内容，请在原树核对。')
      this.migrate(tree)
      tree.review = false
      this.records.capture(tree,t,changes,t.status==='completed' || t.status==='running' ? 'verified':'review')
      const last=tree.last && this.receipt(tree.last)
      t.worktreeResult=tree.unconfirmed?'review':last && last.candidates.some(c=>c.id===tree.id && digest(c.changes)===tree.seal)
        ? 'written' : changes.length || tree.last ? 'candidate' : undefined
      t.worktreeNote = tree.unconfirmed?'中断修改待核对，保留上一有效版本':t.worktreeResult==='candidate'?'隔离候选待采用，原工程尚未更新':undefined
    } catch (error) {
      tree.review = true
      t.worktreeResult = 'review'
      t.worktreeNote = message(error)
    }
    this.save(tree)
  }

  private async context(id: string) {
    const original = this.ledger.requireTask(id)
    if (!original.worktreeId || !original.targetProjectId) return git.refuse('这项委派没有工作树。')
    const target = await this.state.admin.checkout(original.targetProjectId)
    const tree = this.tree(original.worktreeId)
    if (!tree) return git.refuse(original.attempts.some(a=>a.jobId)
      ? '工作树记录已失联，原工程未被改用。' : '工作树尚未创建。' + (original.queuedReason || original.failureDetail || '请核对委派状态。'))
    const task = this.ledger.requireTask(tree.taskId)
    this.scope(task,target,[],false)
    return { tree, task, target }
  }
  private sameTarget(a:Tree,b:Tree) {
    return a.binding.repository===b.binding.repository && a.binding.owner===b.binding.owner &&
      a.binding.branch===b.binding.branch && a.binding.prefix===b.binding.prefix
  }
  private describe(tree:Tree,target:Snapshot) {
    const owner=this.ledger.requireTask(tree.taskId)
    const deps=(owner.worktreeDependencies ?? []).map(id=>{
      const revision=owner.dependencyVersions?.[id] ?? 'pending'
      const source=this.tree(id)
      const related=source && this.ledger.getTask(source.taskId)
      if (!source || !related) return {id,revision,title:'来源缺失',stale:true}
      this.scope(related,target,[],false)
      return {id,revision,title:related.title,version:this.records.revision(revision)?.version,current:source.version,
        stale:source.revision!==revision || !!source.unconfirmed || !!source.review}
    })
    const active=this.active(tree.id)
    const written=tree.last && digest(tree.appliedDependencies??{})===digest(owner.dependencyVersions??{}) && this.receipt(tree.last)?.candidates.some(c=>c.id===tree.id &&
      (c.revision ? c.revision===tree.revision : digest(c.changes)===tree.seal))
    const reason=active ? owner.queuedReason || owner.waitingReason || owner.failureDetail || owner.worktreeNote :
      tree.binding.branch!==target.branch ? '原分支已切换，请回到原检出核对' : tree.note ?? owner.worktreeNote
    return {id:owner.id,treeId:tree.id,title:owner.title,assistant:owner.calleeAssistantNameSnapshot,version:tree.version,
      revision:tree.revision,dependencies:deps,refs:this.references(tree.id),deps:owner.worktreeDependencies ?? [],
      base:tree.binding.base,branch:tree.binding.branch,incremental:!!tree.last,status:owner.status,active,
      state:tree.removed?'removed':tree.binding.branch!==target.branch || tree.pending || tree.review || tree.unconfirmed || deps.some(d=>d.stale) ||
        owner.status==='unverifiable'?'attention':active?'running':written?'written':tree.revision?'candidate':'retained',
      note:deps.some(d=>d.stale)?'前置成果已更新，请复核依赖':reason}
  }
  async inspect(id:string) {
    const {tree,task,target}=await this.context(id)
    let note=tree.note ?? task.worktreeNote
    const candidates=(this.state.directoryRepo.list(TREE) as Tree[]).flatMap(row=>{
      if (row.removed || row.review || this.active(row.id) || !this.sameTarget(row,tree) || row.pending!==tree.pending) return []
      const t=this.ledger.getTask(row.taskId)
      if (!t || t.targetProjectId!==target.projectId) return []
      try {
        this.scope(t,target,[],false)
        this.migrate(row)
        if (row.id===tree.id) Object.assign(tree,row)
        const info=this.describe(row,target)
        if (!row.revision || info.state==='written' || row.binding.branch!==target.branch ||
            join(row.binding.original,row.binding.prefix)!==target.path) return []
        return [info]
      } catch (error) { if (row.id===tree.id) note=message(error);return [] }
    })
    let cleanup
    if (!tree.removed && !tree.pending && !this.active(tree.id)) {
      try {cleanup=await this.removal(tree,task,target)} catch (error) { note=message(error) }
    }
    const active=this.ledger.allTasks().filter(t=>t.worktreeId && this.state.activeWriteClaims.has(t.id))
    const history=(this.state.directoryRepo.list(WRITE) as Receipt[]).filter(r=>r.ids.includes(tree.id))
      .map(item=>{
        const r=this.receipt(item.id)!
        const files=new Set(r.candidates.find(c=>c.id===tree.id)?.changes.map(c=>c.path))
        this.scope(task,target,[...files],false)
        return {id:r.id,at:r.at,status:r.status,head:r.head,recoveryOf:r.recoveryOf,resumedBy:r.resumedBy,versions:r.versions,
          outcomes:r.outcomes?.filter((_,i)=>files.has(r.changes[i]?.path))}
      })
    const partial=tree.pending && this.receipt(tree.pending)
    const resumeIds=partial && partial.status==='partial' && !partial.resumedBy && partial.files?.every(f=>['applied','missing'].includes(f.status))
      ? partial.ids.map(k=>this.tree(k)?.taskId).filter((v):v is string=>!!v) : undefined
    const revisions=(this.state.directoryRepo.list(REVISION) as CandidateRevision[]).filter(r=>r.treeId===tree.id)
      .map(r=>({id:r.id,version:r.version,at:r.at,result:r.result,attempt:r.attempt,task:r.taskId,seal:r.seal}))
    return {...this.describe(tree,target),task:task.title,resumeIds,revisions,unconfirmed:tree.unconfirmed,
      occupied:active.filter(t=>t.worktreeKey===task.worktreeKey).length,totalOccupied:active.length,
      location:tree.removed ? null : join(tree.binding.root,tree.binding.prefix),
      project:target.name,head:target.head,root:target.path,removed:tree.removed,
      pending:tree.pending,note,cleanup,candidates,history}
  }

  async history(id: string, token: string) {
    const {tree,target} = await this.context(id)
    const row = this.receipt(token)
    if (!row || !row.ids.includes(tree.id) || row.target !== target.projectId)
      return git.refuse('未找到当前成果的回执。')
    for (const c of row.candidates) {
      const source = this.tree(c.id)
      if (!source) return git.refuse('历史来源待核对。')
      this.scope(this.ledger.requireTask(source.taskId),target,c.changes.map(file=>file.path),false)
    }
    const owners=new Set(row.candidates.flatMap(c=>c.changes.map(change=>change.path)))
    this.scope(this.ledger.requireTask(tree.taskId),target,row.changes.filter(c=>!owners.has(c.path)).map(c=>c.path),false)
    const files=await background('inspectFiles',[tree.binding,target.path,row.head,row.changes]).catch(()=>[])
    const actualChanges=row.changes.filter(c=>!git.sameImage(c.before,c.after))
    return {consistent:!!files.length && files.every(f=>f.status==='applied'),results:row.results,at:row.at,head:row.head,versions:row.versions,changes:actualChanges,checks:row.checks,evidence:row.evidence,status:row.status}
  }

  private async removal(tree:Tree,task:Task,target:Snapshot) {
    if (tree.pending || tree.removed || this.active(tree.id)) git.refuse('仍有执行、待核对写回或已回收。')
    const refs = this.references(tree.id)
    if (refs.length) git.refuse('保留工作树，仍被引用 · '+refs.join('、'))
    await background('guard',[tree.binding,target.path,target.head,[]])
    const {paths,stamp,bytes}=await background('inspectInventory',[tree.binding,this.directory])
    const all=await background('examine',[tree.binding,this.directory]).catch(()=>null)
    this.scope(task,target,paths,true,true)
    const last = tree.last && this.receipt(tree.last)
    const unique = !this.intact(tree,target) || !last || last.status !== 'written' || !all || all.length!==paths.length || digest(all) !== tree.seal ||
      !last.candidates.some(c => c.id === tree.id && digest(c.changes) === tree.seal) ||
      !last.changes.every(c => git.sameImage(git.diskImage(target.path,c.path),c.after))
    return {bytes,stamp,digest:digest([tree.id,tree.taskId,tree.version,tree.last,target.managedIdentity,stamp,unique]),unique,paths}
  }
  async remove(id:string, expected:string, discard:boolean, automatic=false) {
    const {tree,task,target} = await this.context(id)
    const info = await this.removal(tree,task,target)
    if (this.active(tree.id) || digest(this.tree(tree.id))!==digest(tree) || this.references(tree.id).length) git.refuse('占用或引用已变化。')
    if ((!automatic && expected !== info.digest) || (info.unique && (automatic || !discard))) git.refuse('内容变化或仍有独有成果，已保留。')
    if (git.verifyTarget(tree.binding,target.path)!==target.head || (!info.unique && !this.intact(tree,target)))
      git.refuse('回收前目标检出或已采用成果已变化。')
    this.validation.invalidate([tree.id])
    git.removeTree(tree.binding,this.directory,info.stamp)
    tree.removed = now()
    tree.note = (automatic ? '主会话归档，已自动回收' : '已手动回收') + ' · ' + tree.removed
    this.save(tree)
    for (const member of this.group(tree.id)) {
      member.worktreeResult='reclaimed'
      member.worktreeNote=tree.note
      this.ledger.saveTask(member)
    }
  }
  async archive(conversationId:string) {
    const seen = new Set<string>()
    for (const task of this.ledger.allTasks()) {
      const id = task.worktreeId
      if (task.rootConversationId !== conversationId || !id || seen.has(id)) continue
      seen.add(id)
      const tree = this.tree(id)
      if (!tree || tree.removed) continue
      try { await this.remove(task.id,'',false,true) }
      catch(error) {
        const live = this.tree(id)
        if (live && !live.removed) {
          live.note = '归档保留 · '+message(error)
          this.save(live)
        }
      }
    }
  }

  async inventory() {
    const rows:(ReturnType<DelegationWorktrees['describe']> & {project:string;root:string;group:string;occupied:number})[]=[]
    const trials=[]
    const targets=new Map<string,Snapshot>()
    const all=this.state.directoryRepo.list(TREE) as Tree[]
    for (const tree of all) {
      const task=this.ledger.getTask(tree.taskId)
      if (!task?.targetProjectId || tree.removed) continue
      try {
        const target=targets.get(task.targetProjectId) ?? await this.state.admin.checkout(task.targetProjectId)
        targets.set(task.targetProjectId,target)
        this.scope(task,target,[],false)
        const peers=all.filter(t=>!t.removed && t.binding.repository===tree.binding.repository)
        const occupied=peers.filter(t=>this.group(t.id).some(g=>this.state.activeWriteClaims.has(g.id))).length
        const info=this.describe(tree,target)
        rows.push({...info,project:target.name,root:join(tree.binding.original,tree.binding.prefix),
          group:digest([tree.binding.repository,tree.binding.owner,tree.binding.branch,tree.binding.prefix]),occupied})
      } catch { /* do not disclose inaccessible trees */ }
    }
    for (const trial of this.validation.list()) {
      if (!trial.tasks?.length || !trial.tasks.every(id=>rows.some(r=>r.id===id))) continue
      trials.push({id:trial.id,task:trial.tasks[0],busy:trial.busy,note:trial.note,bytes:trial.bytes,
        location:join(trial.binding.root,trial.binding.prefix)})
    }
    const queued=[]
    for (const task of this.ledger.allTasks()) {
      if (!task.worktreeId || !task.targetProjectId || task.status!=='queued' || all.some(t=>t.id===task.worktreeId)) continue
      try {
        const target=targets.get(task.targetProjectId) ?? await this.state.admin.checkout(task.targetProjectId)
        this.scope(task,target,[],false)
        queued.push({id:task.id,title:task.title,assistant:task.calleeAssistantNameSnapshot,
          project:target.name,branch:target.branch,reason:task.queuedReason})
      } catch { /* scoped out */ }
    }
    const unknown=await this.unknownDirs()
    return {rows,trials,queued,unknown,occupied:this.ledger.allTasks().filter(t=>t.worktreeId && this.state.activeWriteClaims.has(t.id)).length}
  }
  async releaseTrial(id:string) {
    if (!(await this.inventory()).trials.some(t=>t.id===id)) return git.refuse('未找到可办理的验证目录。')
    await this.validation.release(id)
    return {removed:true}
  }
  private async unknownDirs() {
    const owned=new Set([...this.state.directoryRepo.list(TREE) as Tree[],...this.validation.list()].map(t=>t.binding?.id))
    const names=await readdir(join(this.directory,'delegation-worktrees')).catch(()=>[])
    return names.filter(name=>!owned.has(name)).length
  }
  async startup() {
    // Unknown entries are never adopted or deleted. Reconcile only recorded bindings.
    await this.unknownDirs()
    for (const trial of this.validation.list()) {
      if (this.state.closed) return
      if (trial.busy && !trial.note) this.validation.retainInterrupted(trial)
      if (trial.digest && !trial.busy && trial.stamp && this.records.snapshot(trial.digest))
        await this.validation.release(trial.id).catch(()=>{})
    }
    for (const tree of this.state.directoryRepo.list(TREE) as Tree[]) {
      if (this.state.closed) return
      if (tree.removed || this.active(tree.id)) continue
      try {
        if (tree.pending) await this.reconcile(tree.taskId,tree.pending)
        else this.migrate(tree)
      } catch (error) {
        if (!this.state.closed && digest(tree)===digest(this.tree(tree.id))) this.save({...tree,note:message(error)})
      }
    }
  }
  async manageDependency(id:string,dep:string,action:'update'|'remove'|'add',expected:string) {
    const {tree,task,target}=await this.context(id)
    if (!tree.revision || tree.revision!==expected || tree.taskId!==id || this.active(tree.id) || tree.pending || tree.removed)
      return git.refuse('当前版本已变化或仍在使用。')
    const source=this.tree(dep)
    if (!source || !this.sameTarget(source,tree)) return git.refuse('依赖与原目标不一致。')
    const other=this.ledger.requireTask(source.taskId)
    if (task.targetProjectId!==other.targetProjectId || task.rootConversationId!==other.rootConversationId ||
        task.callerAssistantId!==other.callerAssistantId || task.parentConversationId!==other.parentConversationId ||
        task.matterId!==other.matterId || this.active(dep) || source.pending) git.refuse('仅可核对同源且已结束的依赖。')
    if (tree.unconfirmed || git.verifyTarget(tree.binding,target.path)!==target.head) git.refuse('请先核对原树和基线。')
    this.scope(task,target,this.snapshot(tree).map(c=>c.path),true)
    const deps=new Set(task.worktreeDependencies)
    const pins={...task.dependencyVersions}
    if (action==='remove') deps.delete(dep)
    else {
      if (!source.revision || source.removed || source.unconfirmed || source.review) return git.refuse('依赖尚无有效版本。')
      this.scope(other,target,this.snapshot(source).map(c=>c.path),false)
      deps.add(dep)
      pins[dep]=source.revision
    }
    task.worktreeDependencies=[...deps]
    task.dependencyVersions=this.planner.pin(task,pins)
    this.validation.invalidate([tree.id])
    this.ledger.saveTask(task)
    return this.inspect(id)
  }
  async revision(id:string,revision:string,accept=false) {
    const {tree,task,target}=await this.context(id)
    const row=this.records.revision(revision)
    if (!row || row.treeId!==tree.id) return git.refuse('找不到指定版本。')
    const changes=this.records.read(row.id)
    this.scope(task,target,changes.map(c=>c.path),accept)
    if (accept) {
      if (this.active(tree.id) || tree.pending || tree.unconfirmed!==revision || tree.seal!==row.seal ||
          digest(this.snapshot(tree))!==row.seal) git.refuse('待核对版本已变化。')
      this.validation.invalidate([tree.id])
      tree.revision=revision
      tree.version=row.version
      delete tree.unconfirmed
      task.worktreeResult='candidate'
      task.worktreeNote='已核对中断修改，待采用'
      this.state.store.commitEffects({records:[{kind:TREE,id:tree.id,payload:tree},
        {kind:BOT_DELEGATION_TASK_KIND,id:task.id,payload:task as unknown as ModelRow}]})
    }
    return {version:row.version,changes}
  }

  async preview(ids:string[],materialize=false,signal?:AbortSignal,force=false,refs?:Record<string,string>,extraChecks:string[]=[]) {
    const key=digest([[...ids].sort(),refs,extraChecks])
    signal?.throwIfAborted()
    let entry=this.previews.get(key)
    if (!entry || entry.controller.signal.aborted) {
      const controller=new AbortController()
      entry={controller,request:this.planner.build(ids,controller.signal,extraChecks),consumers:0}
      this.previews.set(key,entry)
    }
    entry.consumers++
    let plan:Plan
    let cancel:()=>void=()=>{}
    try {
      const canceled=new Promise<never>((_,reject)=>{
        cancel=()=>reject(new WorkbenchError('CANCELED','预览已取消。',409))
        signal?.addEventListener('abort',cancel,{once:true})
      })
      plan=await Promise.race([entry.request,canceled])
    } finally {
      signal?.removeEventListener('abort',cancel)
      if (!--entry.consumers) {
        entry.controller.abort()
        if (this.previews.get(key)===entry) this.previews.delete(key)
      }
    }
    if (refs && plan.sources.some(s=>s.selected && refs[s.tree.id]!==s.revision)) git.refuse('所选版本已经更新，请重新选择。')
    let trial=this.validation.find(plan.digest)
    if (materialize) {
      trial=await this.validation.create(plan,ids,force,signal)
      try {
        if ((await this.planner.build(ids,signal,extraChecks)).digest!==plan.digest) git.refuse('准备期间目标变化，原验证已失效。')
      } catch (error) {
        await this.validation.release(trial.id).catch(()=>{})
        throw error
      }
    }
    return {digest:plan.digest,changes:plan.remaining,versions:plan.versions,head:plan.target.head,
      contributors:plan.snapshot.contributors,contributions:plan.contributions,fullCount:plan.full.length,
      authors:Object.fromEntries(plan.sources.map(s=>[s.tree.id,s.title+' v'+this.records.revision(s.revision)!.version])),
      retained:plan.full.filter(c=>!plan.remaining.some(d=>d.path===c.path)).map(c=>c.path),
      recovered:plan.recovery ? plan.actual.length-plan.remaining.length : undefined,
      root:plan.target.path,branch:plan.target.branch,checks:plan.checks.map(c=>c.name),requirements:plan.checks,
      trialId:trial?.id,trial:trial ? join(trial.binding.root,trial.binding.prefix) : undefined}
  }
  async recover(id:string,token:string,signal?:AbortSignal) {
    const {tree}=await this.context(id)
    const row=this.receipt(token)
    if (!row || tree.pending!==token || row.status!=='partial' || row.resumedBy) return git.refuse('请先核对原回执。')
    const ids=row.ids.map(k=>this.tree(k)!.taskId)
    return {ids,...await this.preview(ids,false,signal)}
  }
  frozen(id: string, key: string, upstreamSnapshotIds: string[]) {
    return frozenCandidate(this.state,this.records,this.ledger.requireTask(id),key,upstreamSnapshotIds)
  }
  async verify(ids:string[],fingerprint:string,evidence:ManualResult[],signal?:AbortSignal,extraChecks:string[]=[]) {
    const build=async () => {
      for (const id of ids) {
        const task = this.ledger.requireTask(id)
        if (task.matterId) await this.state.ports?.verifyMatterInputs?.(task,false)
      }
      return this.planner.build(ids,signal,extraChecks)
    }
    const plan=await build()
    if (plan.digest!==fingerprint) return git.refuse('预览已失效，请重新选择和检查。')
    const result = await this.validation.run(plan,evidence,build,signal,extraChecks.length === 0)
    const checks = result.results.filter(r => r.kind !== 'basic').map(r => ({
      id: r.id, at: r.at, source: r.source, evidence: r.evidence, status: r.status,
      config: plan.checks.find(c => c.id === r.id)?.config,
    }))
    // The validation record is informational. Only consume() can authorize the exact writeback.
    for (const id of ids) {
      const task = this.ledger.requireTask(id)
      if (!task.matterId) continue
      this.state.ports?.onCandidateValidation?.(task, {
        digest: plan.digest, checks, failed: checks.some(r => r.status === 'failed'),
        verified: result.verified && plan.checks.some(c => c.kind === 'automatic') && checks.length === plan.checks.length &&
          checks.every(r => r.status === 'passed' && !!r.evidence),
      }, extraChecks.length === 0)
    }
    return { results:result.results, token:result.token }
  }
  async apply(ids:string[],token:string,expected?:string,delivery?:DeliveryGuard) {
    const key=digest([[...ids].sort(),expected,!!delivery])
    const existing=this.confirmations.get(token)
    if (existing) {
      if (key!==existing.key) return git.refuse('确认与原操作不一致。')
      return existing.request
    }
    const request=this.write(ids,token,expected,delivery)
    this.confirmations.set(token,{key,request})
    try {return await request}
    finally {this.validation.revoke(token);this.confirmations.delete(token)}
  }
  private async exclusive(path:string,token:string,signal?:AbortSignal) {
    for (;;) {
      signal?.throwIfAborted()
      if (this.state.closed || !this.state.ports || this.state.ports.isStalled() || !this.validation.valid(token))
        return git.refuse('确认已过期或授权已失效，请重新验证。')
      try {return await this.state.ports.acquireProjectWriteLock(path,'委派成果写回')}
      catch (error) {
        if (!(error instanceof WorkbenchError) || error.code!=='LOCKED') throw error
        await delay(500,undefined,{signal})
      }
    }
  }
  private async write(ids:string[],token:string,expected?:string,delivery?:DeliveryGuard) {
    const authorized = (task:Task) => deliveryBinding(task)
      ? delivery?.current(task)
      : !delivery && this.canWriteBoardCandidate?.(task)
    const previous=this.receipt(token)
    if (previous) {
      if ((expected && previous.digest!==expected) ||
          digest(previous.ids)!==digest(ids.map(id=>this.ledger.requireTask(id).worktreeId).sort())) return git.refuse('请求内容不一致。')
      return this.reconcile(ids[0],token)
    }
    if (!this.state.ports || this.writing.has(token)) return git.refuse('操作仍在办理，请查询原回执。')
    const {target}=await this.context(ids[0])
    const claim=await this.exclusive(target.path,token,delivery?.signal)
    this.writing.add(token)
    try {
      const plan=await this.planner.build(ids,delivery?.signal)
      if (delivery && (plan.sources.length!==1 || !deliveryBinding(this.ledger.requireTask(plan.sources[0].tree.taskId))))
        return git.refuse('自动写回仅限当前任务已批准的单仓候选。')
      if (target.path!==plan.target.path || (expected && plan.digest!==expected)) return git.refuse('目标或组合已变化。')
      const trees=plan.sources.filter(s=>s.selected).map(v=>v.tree)
      const paths=plan.actual.map(c=>c.path)
      await background('guard',[trees[0].binding,target.path,plan.target.head,paths])
      for (const source of plan.sources) {
        const task = this.ledger.requireTask(source.tree.taskId)
        if (task.boardRun) {
          const last = task.boardRun.checks.at(-1)
          if (!await authorized(task) || !last || last.status !== 'passed' || !last.evidence || last.digest !== plan.digest ||
              task.boardRun.checks.length !== task.attemptCount ||
              !plan.checks.some(c => c.id === 'verifier:' + task.boardRun!.verifier && c.config === task.boardRun!.config))
            return git.refuse('需重新核实原任务的候选、受管检查和执行凭证。')
        }
        if (task.matterId) await this.state.ports.verifyMatterInputs?.(task, true)
      }
      this.planner.assertCurrent(plan.sources,plan.target)
      const results=this.validation.consume(plan,token)
      const receipt:Receipt={id:token,ids:plan.snapshot.selected,target:target.projectId,head:plan.target.head,
        digest:plan.digest,recoveryOf:plan.recovery?.id,at:now(),checks:plan.checks.map(c=>c.name),
        results,evidence:results.slice(1).map(r=>r.evidence??''),changes:plan.actual,
        versions:plan.versions,candidates:[],status:'pending',outcomes:plan.actual.map(c=>c.path+' · 待核实')}
      const record=()=>({kind:WRITE,id:token,payload:this.records.compact(receipt)})
      this.state.store.commitEffects({records:[record(),
        ...(plan.recovery?[{kind:WRITE,id:plan.recovery.id,payload:{...this.records.compact(plan.recovery),resumedBy:token}}]:[]),
        ...trees.map(t=>({kind:TREE,id:t.id,payload:{...t,pending:token}}))]})
      try {
        for (const change of plan.remaining) {
          await background('guard',[trees[0].binding,target.path,plan.target.head,[change.path]])
          for (const t of trees) {
            const owner = this.ledger.requireTask(t.taskId)
            if ((delivery || owner.boardRun) && !await authorized(owner)) git.refuse('原任务权限已变化。')
            if (this.tree(t.id)?.pending!==token || this.active(t.id)) git.refuse('写回占用已变化。')
            this.scope(this.ledger.requireTask(t.taskId),plan.target,plan.sources.find(s=>s.tree.id===t.id)!.changes.map(c=>c.path),true)
          }
          if (delivery) {
            delivery.signal?.throwIfAborted()
            if (git.verifyTarget(trees[0].binding,target.path)!==plan.target.head) git.refuse('写回前目标检出已变化。')
            git.assertUnstagedMany(target.path,[change.path])
          }
          git.writeChange(target.path,change)
          receipt.outcomes![paths.indexOf(change.path)]=change.path+' · 已写入待核实'
          this.state.store.commitEffects({records:[record()]})
        }
      } catch { /* Never replay an uncertain write. Reconcile every file below. */ }
      this.writing.delete(token)
      return await this.reconcile(ids[0],token)
    } finally { this.writing.delete(token);claim.release() }
  }

  // Recheck the receipt in the original checkout. Never treat an unchanged HEAD
  // alone (or a successful manual checkbox) as proof of a managed change.
  async writtenHead(id: string, attempt: number, fingerprint: string): Promise<string | null> {
    const { tree, task, target } = await this.context(id)
    if (task.id !== id || task.attemptCount !== attempt || !tree.last || tree.pending || tree.unconfirmed ||
        task.worktreeResult !== 'written' || !task.matterId || !target.head) return null
    const row = this.receipt(tree.last)
    if (row?.digest !== fingerprint || row.head !== target.head || row.target !== target.projectId ||
        row.status !== 'written' || !row.ids.includes(tree.id) || !row.changes.length || !row.results?.length) return null
    const snapshot = this.records.snapshot(fingerprint)
    if (!snapshot || !snapshot.checks.some(c => c.kind === 'automatic') ||
        row.results.length !== snapshot.checks.length + 1) return null
    // A combined writeback has one receipt, but each participant's grant
    // covers only its own contribution. Revalidate all contributors and still
    // inspect the entire combination, including shared and removed files.
    const covered = new Set<string>()
    const sources: (typeof tree)[] = []
    for (const contribution of row.candidates) {
      const source = this.tree(contribution.id)
      if (!source || contribution.revision !== snapshot.contributors[source.id] ||
          source.pending || source.unconfirmed || row.ids.includes(source.id) && source.last !== tree.last) return null
      sources.push(source)
      const paths = new Set(contribution.changes.map(c => c.path))
      for (const file of source.applied ?? []) paths.add(file.path)
      this.scope(this.ledger.requireTask(source.taskId), target, [...paths], false)
      for (const path of paths) covered.add(path)
    }
    if (!sources.some(s => s.id === tree.id) || row.changes.some(c => !covered.has(c.path))) return null
    const files = await background('inspectFiles', [tree.binding, target.path, row.head, row.changes])
    if (files.some(f => f.status !== 'applied') || sources.some(s => digest(this.tree(s.id)) !== digest(s))) return null
    const verifiers = this.state.ports?.verifiers
    const live = verifiers?.listMatterVerifiers(target.projectId,!!task.matterId).items
    for (const result of row.results) {
      if (result.status !== 'passed' || result.digest !== fingerprint) return null
      if (result.kind === 'basic') continue
      const check = snapshot.checks.find(c => c.id === result.id && c.kind === result.kind)
      if (!check || !result.evidence) return null
      if (result.kind === 'manual') {
        this.state.store.readArtifactBlob(result.evidence)
      } else {
        const proof = verifiers?.getCredential(result.evidence).credential
        if (!proof || proof.upstreamDigest !== snapshot.upstreamDigest || proof.projectId !== row.target || proof.status !== 'passed' ||
            'verifier:' + proof.verifierId !== check.id || proof.verifierConfigDigest !== check.config ||
            !live?.some(v => v.id === proof.verifierId && v.enabled && v.configDigest === check.config)) return null
      }
    }
    return row.head
  }

  async reconcile(id:string,token:string) {
    const {tree,target}=await this.context(id)
    const row=this.receipt(token)
    if (!row || !row.ids.includes(tree.id) || row.target!==target.projectId) return git.refuse('写回记录不存在。')
    if (row.status === 'written') {
      const files = await background('inspectFiles',[tree.binding,target.path,row.head,row.changes])
      if (this.state.closed || target.head !== row.head || files.some(f => f.status !== 'applied'))
        return git.refuse('历史写回已完成，当前文件或基线已变化。请保留现场并重新核验，勿重复写入或签收。')
    } else if (!row.resumedBy && !this.writing.has(token)) {
      const members=row.candidates.map(c=>{
        const item=this.tree(c.id)
        if (!item || (row.ids.includes(c.id) ? item.pending!==token : !!item.pending)) return git.refuse('回执或目标已变化。')
        this.scope(this.ledger.requireTask(item.taskId),target,c.changes.map(f=>f.path),false)
        return item
      })
      const files=await background('inspectFiles',[tree.binding,target.path,row.head,row.changes])
      if (this.state.closed) return git.refuse('服务已停止，回执待核对。')
      if (this.writing.has(token) || this.receipt(token)?.resumedBy || members.some(m=>digest(this.tree(m.id))!==digest(m)))
        return git.refuse('核对期间操作已变化，请重查。')
      const complete=files.every(f=>f.status==='applied') && row.head===target.head
      const labels:Record<string,string>={applied:'已生效',missing:'未生效',staged:'有暂存改动，待协调',
        unknown:'文件不可核实，待协调',conflict:'有额外修改，待协调'}
      row.files=files
      row.outcomes=files.map(f=>f.path+' · '+labels[f.status])
      row.status=complete?'written':'partial'
      const records:{kind:string;id:string;payload:ModelRow}[]=[{kind:WRITE,id:token,payload:this.records.compact(row)}]
      if (complete) for (const t of members) {
        const selected=row.ids.includes(t.id)
        const files=row.candidates.find(c=>c.id===t.id)!.changes
        const updated=row.changes.filter(c=>files.some(f=>f.path===c.path) || t.applied?.some(f=>f.path===c.path))
        t.applied=updated.map(c=>({path:c.path,hash:git.imageHash(c.after)}))
        if (selected) {
          delete t.pending
          t.last=token
          t.appliedDependencies=this.records.snapshot(row.digest)?.bindings[t.id]
          const checks = (row.results ?? []).filter(check => check.kind !== 'basic' && check.status === 'passed' &&
            check.digest === row.digest && check.evidence).map(check => ({
            id: check.id, at: check.at, source: check.source, evidence: check.evidence!,
          }))
          this.state.ports?.stageWriteback?.(this.ledger.requireTask(t.taskId),updated.map(c=>c.path),records, {
            digest: row.digest, verified: !!row.results?.some(r => r.kind === 'automatic') && checks.length === row.checks.length, checks,
          })
          t.note='已写回 · 未暂存、未提交 · '+row.at
          for (const task of this.group(t.id)) {
            if (task.worktreeReviewVersion!==undefined) continue
            task.worktreeResult=t.unconfirmed?'review':'written'
            task.worktreeNote=t.note
            records.push({kind:BOT_DELEGATION_TASK_KIND,id:task.id,payload:task as unknown as ModelRow})
          }
        }
        records.push({kind:TREE,id:t.id,payload:t})
      }
      this.state.store.commitEffects({records})
      this.state.ports?.onChanged?.()
      if (complete) for (const t of members) {
        const matterId = this.ledger.getTask(t.taskId)?.matterId
        if (matterId && row.ids.includes(t.id)) this.state.ports?.onWriteback?.(matterId)
      }
    }
    return {id:row.id,status:row.status,outcomes:row.outcomes,at:row.at,resumedBy:row.resumedBy,files:row.files,
      recoverable:row.status==='partial' && !row.resumedBy && !!row.files?.every(f=>['applied','missing'].includes(f.status))}
  }
}
