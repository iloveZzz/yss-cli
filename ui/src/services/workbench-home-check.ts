import { apiRequest } from './workbench'

export interface HomeCheckRequest {
  action:'list'|'run'|'stop'
  homeId:string
  projectId:string
  scopeVersion:string
  checkout?:string
  verifierId?:string
  configDigest?:string
}
export interface HomeCheckResult {
  running?:boolean
  head?:string
  checkout?:string
  items?:{ id:string; name:string; configDigest:string }[]
  id?:string
  status?:string
  stopping?:boolean
}
export function verifyHomeProject(conversationId:string, body:HomeCheckRequest) {
  return apiRequest<HomeCheckResult>('/api/bots/' + encodeURIComponent(conversationId) + '/home-workspace/verify',
    { body, trackIntent:false, retryUncertain:false })
}
