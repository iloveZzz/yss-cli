import { apiRequest } from './workbench'
import type { DelegationStatus } from './workbench-delegation'

export interface TreeRow {
  id:string
  treeId:string
  title:string
  assistant:string
  version:number
  revision?:string
  base:string
  status:DelegationStatus
  state:'running'|'written'|'candidate'|'attention'|'retained'|'removed'
  branch:string|null
  deps:string[]
  dependencies:{id:string;title:string;version?:number;current?:number;stale:boolean}[]
  refs:string[]
  incremental:boolean
  note?:string
}
export interface TreeInfo extends TreeRow {
  task:string
  root:string
  head:string
  location:string|null
  occupied:number
  totalOccupied:number
  project:string
  removed?:string
  pending?:string
  unconfirmed?:string
  resumeIds?:string[]
  cleanup?:{digest:string;paths:string[];bytes:number;unique:boolean}
  candidates:TreeRow[]
  revisions:{id:string;at:string;version:number;result:string;attempt:number;seal:string}[]
  history:{id:string;at:string;status:string;head:string;versions:string[];outcomes?:string[];recoveryOf?:string;resumedBy?:string}[]
}
interface TreeInventory {
  occupied:number
  unknown:number
  queued:{id:string;project:string;branch:string|null;assistant:string;title:string;reason?:string}[]
  rows:(TreeRow & {project:string;group:string;root:string;occupied:number})[]
  trials:{id:string;task:string;location:string;bytes?:number;note?:string;busy?:boolean}[]
}
interface FileImage {text:string;executable:boolean}
export interface ManualResult {id:string;status:'passed'|'failed'|'unavailable';evidence:string}
export interface CheckResult {id:string;kind:string;status:string;at:string;source:string;evidence?:string;durationMs:number;detail?:string}
export interface TreePreview {
  digest:string
  versions:string[]
  root:string
  head:string
  branch:string|null
  checks:string[]
  requirements:{id:string;name:string;kind:'automatic'|'manual';config?:string}[]
  contributions:Record<string,string[]>
  authors:Record<string,string>
  retained:string[]
  contributors:Record<string,string>
  fullCount:number
  trial?:string
  trialId?:string
  recovered?:number
  changes:{path:string;before:FileImage|null;after:FileImage|null}[]
}
export interface TreeResult {id:string;status:'pending'|'partial'|'written';outcomes?:string[]}
function call<T>(body:Record<string,unknown>,signal?:AbortSignal) {
  return apiRequest<T>('/api/bots/delegations/worktrees',{body:{version:2,...body},signal,retryUncertain:false,trackIntent:false,persistInBrowser:false})
}
export const worktrees = {
  inventory:()=>call<TreeInventory>({action:'inventory'}),
  history:(id:string,token:string)=>call<Pick<TreePreview,'changes'|'versions'|'head'|'checks'> & {
    at:string;status:string;evidence:string[];consistent:boolean;results?:CheckResult[]} >({action:'history',id,token}),
  inspect:(id:string)=>call<TreeInfo>({action:'inspect',id}),
  revision:(id:string,revision:string,accept?:true)=>call<Pick<TreePreview,'changes'> & {version:number}>({action:'revision',id,revision,accept}),
  dependency:(id:string,dep:string,revision:string,operation:'update'|'remove')=>
    call<TreeInfo>({action:'manageDependency',id,dep,revision,operation,confirmed:true}),
  preview:(ids:string[],refs:Record<string,string>,signal:AbortSignal,materialize=false,rebuild=false)=>
    call<TreePreview>({action:rebuild?'rebuildTrial':'preview',ids,refs,materialize},signal),
  verify:(ids:string[],digest:string,evidence:ManualResult[],signal:AbortSignal)=>
    call<{token?:string;results:CheckResult[]}>({action:'verify',ids,digest,evidence},signal),
  releaseTrial:(id:string)=>call({action:'releaseTrial',id}),
  apply:(ids:string[],token:string,digest:string)=>call<TreeResult>({action:'apply',ids,token,digest,confirmed:true}),
  reconcile:(id:string,token:string)=>call<TreeResult>({action:'reconcile',id,token}),
  recover:(id:string,token:string,signal:AbortSignal)=>call<TreePreview & {ids:string[]}>({action:'recover',id,token},signal),
  remove:(id:string,digest:string,discard:boolean)=>call({action:'remove',id,digest,discard,confirmed:true}),
}
