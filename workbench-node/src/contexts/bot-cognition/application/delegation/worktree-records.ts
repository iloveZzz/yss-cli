import { newId, type ModelRow } from '../../../../store.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { DelegationTaskRecord as Task } from '../../../../protocol/contracts/bot-delegation.js'
import { delegationTree as git } from '../../../execution-sandbox/index.js'
import type { DelegationSharedState } from './delegation-types.js'

export const TREE = 'botDelegationWorktree'
export const WRITE = 'botDelegationWrite'
export const REVISION = 'botCandidateRevision'
export const SNAPSHOT = 'botIntegrationSnapshot'
export const TRIAL = 'botDelegationTrial'
export const digest = (data:unknown) => sha256(JSON.stringify(data))
export const now = () => new Date().toISOString()
export const message = (error: unknown) => error instanceof WorkbenchError ? error.message : '工作树失联或无法核对，保留现场。'
export type Target = Awaited<ReturnType<DelegationSharedState['admin']['checkout']>>
export type Change = git.TreeChange

// This binding is only provenance. The live orchestration must still recheck the
// task, its independent review and explicit write authority at each mutation.
export function deliveryBinding(task:Task) {
  return (task.boardRun as { delivery?:string } | undefined)?.delivery
}

export interface ManagedWorktree extends ModelRow {
  id:string
  binding:git.TreeBinding
  taskId:string
  version:number
  revision?:string
  unconfirmed?:string
  seal?:string
  last?:string
  appliedDependencies?:Record<string,string>
  applied?:{path:string;hash:string}[]
  pending?:string
  removed?:string
  note?:string
  review?:boolean
}
type StoredImage = {sha256:string;executable:boolean}|null
type StoredChange = {path:string;before:StoredImage;after:StoredImage}
export interface CandidateRevision extends ModelRow {
  id:string
  treeId:string
  taskId:string
  attempt:number
  job?:string|null
  version:number
  at:string
  seal:string
  files:StoredChange[]
  dependencies:Record<string,string>
  result:'verified'|'review'|'migrated'
}
export interface CheckSpec {id:string;name:string;kind:'automatic'|'manual';config?:string}
export interface CheckResult {
  id:string
  kind:CheckSpec['kind']|'basic'
  status:string
  source:string
  digest:string
  at:string
  durationMs:number
  evidence?:string
  detail?:string
}
export interface IntegrationSnapshot extends ModelRow {
  upstreamDigest?:string
  id:string
  head:string
  target:string
  owner:string
  branch:string|null
  repository:string
  selected:string[]
  contributors:Record<string,string>
  bindings:Record<string,Record<string,string>>
  previous:Record<string,string|undefined>
  scopes:string[]
  checks:CheckSpec[]
  files:StoredChange[]
  results?:CheckResult[]
  generation?:string
  history?:{generation:string;results:CheckResult[]}[]
}
export interface WritebackReceipt extends ModelRow {
  id:string
  ids:string[]
  versions:string[]
  target:string
  head:string
  digest:string
  combination?:string
  resumedBy?:string
  recoveryOf?:string
  at:string
  evidence:string[]
  checks:string[]
  results?:CheckResult[]
  changes:Change[]
  candidates:{id:string;changes:Change[];revision?:string}[]
  status:'pending'|'partial'|'written'
  outcomes?:string[]
  files?:{path:string;status:string}[]
}
export interface Trial extends ModelRow {
  id:string
  digest:string
  binding:git.TreeBinding
  tasks:string[]
  source:string
  stamp:string
  busy?:boolean
  note?:string
  bytes?:number
}

// Immutable content is stored once per UTF-8 blob. A receipt references the original
// snapshot, including its full preimages, even after its task worktree is collected.
export class WorktreeRecords {
  constructor(private readonly state:DelegationSharedState) {}
  tree(id:string) {return this.state.directoryRepo.find(TREE,id) as ManagedWorktree|null}
  revision(id:string) {return this.state.directoryRepo.find(REVISION,id) as CandidateRevision|null}
  snapshot(id:string) {return this.state.directoryRepo.find(SNAPSHOT,id) as IntegrationSnapshot|null}
  private pack(changes:Change[]) {
    const data = new Map<string,Buffer>()
    function image(value:git.Image) {
      if (!value) return null
      const bytes = Buffer.from(value.text)
      const hash = sha256(bytes)
      data.set(hash,bytes)
      return {sha256:hash,executable:value.executable}
    }
    return {files:changes.map(c=>({path:c.path,before:image(c.before),after:image(c.after)})),
      blobs:[...data].map(([sha256,bytes])=>({sha256,bytes}))}
  }
  private unpack(files:StoredChange[]) {
    const image = (v:StoredImage) => v && ({text:Buffer.from(this.state.store.readArtifactBlob(v.sha256)).toString('utf8'),executable:v.executable})
    return files.map(c=>({path:c.path,before:image(c.before),after:image(c.after)}))
  }
  read(id:string) {
    const row = this.revision(id)
    if (!row) return git.refuse('成果版本缺失，保留现场。')
    const changes = this.unpack(row.files)
    if (digest(changes)!==row.seal) git.refuse('成果内容摘要不匹配。')
    return changes
  }
  capture(tree:ManagedWorktree,task:Task,changes:Change[],result:CandidateRevision['result']) {
    const stamp = digest(changes)
    if (result!=='migrated' && stamp===tree.seal && (tree.revision || tree.unconfirmed || !changes.length)) return
    tree.seal = stamp
    const effective = tree.revision && this.revision(tree.revision)
    const pending = tree.unconfirmed && this.revision(tree.unconfirmed)
    if (effective && effective.seal===stamp) {
      delete tree.unconfirmed
    } else {
      const {files,blobs} = this.pack(changes)
      const id = newId()
      const version = result==='migrated' ? tree.version : Math.max(tree.version,pending ? pending.version : 0)+1
      const payload:CandidateRevision = {id,treeId:tree.id,taskId:task.id,at:now(),seal:stamp,files,version,result,
        dependencies:task.dependencyVersions ?? {},attempt:task.attemptCount,job:task.lastCalleeJobId}
      if (result==='review') tree.unconfirmed=id
      else {
        tree.revision=id
        tree.version=version
        delete tree.unconfirmed
      }
      this.state.store.commitEffects({records:[{kind:REVISION,id,payload},{kind:TREE,id:tree.id,payload:tree}],blobs})
    }
  }
  saveSnapshot(row:IntegrationSnapshot,changes:Change[]) {
    if (this.snapshot(row.id)) return
    const {files,blobs} = this.pack(changes)
    this.state.store.commitEffects({records:[{kind:SNAPSHOT,id:row.id,payload:{...row,files}}],blobs})
  }
  receipt(id:string) {
    const row = this.state.directoryRepo.find(WRITE,id) as WritebackReceipt|null
    if (!row || row.changes) return row
    const snapshot = this.snapshot(row.digest)
    if (!snapshot) return git.refuse('组合记录丢失，不能自动接续。')
    row.changes=this.unpack(snapshot.files)
    row.candidates=Object.entries(snapshot.contributors).map(([id,revision])=>({id,revision,changes:this.read(revision)}))
    return row
  }
  compact(row:WritebackReceipt):ModelRow {
    return this.snapshot(row.digest) ? {...row,changes:undefined,candidates:undefined} : row
  }
}
