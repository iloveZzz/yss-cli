import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ScenarioPlan } from './verification-scenario.js'
import { readFile } from 'node:fs/promises'
import type { ServiceReading } from '../../../protocol/board-progress.js'
import type { JourneyService } from './scenario-journey.js'
import { type ServiceProfile, ServiceProblem } from './service-profile.js'

export type Observations=Pick<ServiceProfile,'endpoint'|'auxiliary'|'samples'|'summary'> & {
  retry?:RetryReading
  alternatives?:Pick<ServiceProfile,'samples'|'summary'>[]
}
type Fields=ServiceProfile['samples'][number]['query']
const read='/api/notifications/read'
const search='/api/notifications/search'
const validId=(v:unknown):v is string=>typeof v==='string' && /^\d{1,20}$/.test(v)

// Lose one downstream reply after the real command committed. Compare the
// two actual writes, the subsequent list and a separate database reading.
// No command key, notification text, subject ID or HTTP body is persisted.
class RetryReading {
  private initial:string[]=[]
  private first?:{key:string;command:string;id:string;body:string}
  private writes=0
  private replay=false
  private refreshed=false
  private mismatch=false
  required(path:string) { return path===search || path===read }
  observe(path:string,status:number,key:unknown,body:Buffer,content:Buffer,samples:ServiceReading['samples']) {
    const input=JSON.parse(body.toString('utf8')),response=JSON.parse(content.toString('utf8'))
    const value=response.data
    if (status!==200 || !response.success) this.mismatch=true
    if (path===search) {
      if (!Array.isArray(value)) { this.mismatch=true;return }
      const unread=value.filter(n=>!n.readAt)
      if (!this.writes && !this.initial.length) {
        this.initial=unread.map(n=>n.id)
        if (value.length!==2 || new Set(this.initial).size!==2 || !this.initial.every(validId) ||
            !unread.every(n=>n.category==='REMINDER')) this.mismatch=true
        samples.push({action:'打开通知',status,readback:'未读通知 '+unread.length+' 条'})
      } else if (this.writes===2 && !this.refreshed) {
        this.refreshed=true
        if (value.length!==2 || unread.length!==1 || unread[0].id===this.first?.id ||
            !this.initial.includes(unread[0].id) || !value.some(n=>n.id===this.first?.id && !!n.readAt)) this.mismatch=true
        samples.push({action:'重新查询通知',status,readback:'已读 '+(value.length-unread.length)+' 条，仍未读 '+unread.length+' 条'})
      }
      return false
    }
    const id=input.items?.[0]?.id,command=value?.commandId
    if (++this.writes>2 || !this.initial.includes(id) || input.items.length!==1 || typeof key!=='string' ||
        !key || key.length>200 || !validId(command) || value.status!=='SUCCEEDED') {
      this.mismatch=true
      samples.push({action:'校验已读请求 '+this.writes,status,readback:'请求范围或服务结果与预期不一致'})
      return false
    }
    if (this.writes===1) {
      this.first={key,command,id,body:body.toString('utf8')}
      samples.push({action:'标记已读后中断回信',status,readback:'服务已处理 1 条，页面未收到回信'})
      return true
    }
    this.replay=this.first?.key===key && this.first.command===command && this.first.body===body.toString('utf8')
    if (!this.replay) this.mismatch=true
    samples.push({action:'重试上次操作',status,readback:this.replay?'同一名单及请求键，服务返回同一条处理记录':'重试结果与上次不同'})
    return false
  }
  get failed() {return this.mismatch || this.writes!==2 || !this.refreshed || !this.replay}
}

export async function finishRetry(channel:string,reading:ServiceReading) {
  const counts=await readFile(join(channel,'counts'),'utf8').catch(()=>'')
  if (!/^\[\d+, \d+\],\d+,\d+$/.test(counts)) throw new ServiceProblem('通知和提醒的状态暂时无法读回。')
  if (counts!=='[0, 1],1,2') {
    reading.result='failed'
    reading.observation='重试后的通知版本、已读数或提醒状态与预期不一致。'
  } else if (reading.result==='passed') {
    reading.observation='回信中断后重试，服务仅生效 1 次。重新查询时，1 条已读，另 1 条未读且可继续操作。两条提醒均未完成。'
    reading.samples.at(-1)!.readback+='。独立查库，通知版本为 0 和 1，未完成提醒 2 条。'
  }
}

// Prefer the project's current component driver over an older local
// recording of the same journey. Match every request and expected field
// (including the independent control); never supersede a distinct profile.
export function selectServiceProfile(saved:ServiceProfile|undefined,current:ScenarioPlan['service']) {
  if (!saved) return current
  if (current?.kind!=='journey' || current.api.module!==saved.module) return saved
  const readings=journeyReadings(current.input)
  if (readings.endpoint!==saved.endpoint || !isDeepStrictEqual(readings.auxiliary,saved.auxiliary)) return saved
  const checks=(steps:ServiceProfile['samples'])=>steps.map(({query,response})=>({query,response}))
  const same=readings.alternatives?.some(path=>isDeepStrictEqual(checks(path.samples),checks(saved.samples)))
  return same?current:saved
}

export function journeyReadings(input:JourneyService['input']):Observations {
  if (input.feature==='retry') return {endpoint:read,auxiliary:[],samples:[],summary:'已核对重试前后的读回。',retry:new RetryReading()}
  const {word,names:[a,b,c]}=input
  function sample(action:string,query:Fields,names:string[]) {
    return {action,query,response:{totalCount:names.length,'data.*.displayName':names}}
  }
  if (input.feature==='unbound') {
    const mine:Fields={pageIndex:1,pageSize:15,statuses:['ACTIVE'],staffIds:['101'],
      'conditions.*.fieldKey':['contactId'],'conditions.*.operator':['empty'],orderBy:'addedAt',orderDirection:'DESC'}
    return {endpoint:'/api/friend-relations/search',auxiliary:[],samples:[
      sample('打开未关联好友预览',mine,[a,b,c]),
      sample('按昵称搜索',{...mine,keyword:word},[a,b]),
      sample('进入好友完整列表',{...mine,keyword:word,pageSize:20},[a,b])],
    summary:'搜索「{2.query.keyword}」后，预览与完整列表分别读到 {2.response.totalCount} 和 {3.response.totalCount} 位好友，均为{3.response.data.*.displayName}。已关联、已删除和他人的好友都没有出现。'}
  }
  const mine={pageIndex:1,listView:'FOCUS',pageSize:15}
  const full={...mine,pageSize:20,keyword:word}
  const other={pageIndex:1,listView:'OWNED',pageSize:1}
  const owner={ownerStaffIds:['101']}
  // The service can already scope FOCUS to the signed-in employee.
  // Other clients apply that employee explicitly, sometimes after loading
  // the view definition. All paths require the same independent control.
  const preview=[sample('打开关注预览',mine,[a,b]),sample('在预览中搜索',{...mine,keyword:word},[a])]
  const opened=sample('打开完整列表',full,[a])
  const scoped=sample('核对负责人和关注范围',{...full,...owner},[a])
  const control=sample('去掉关注条件作对照',{...full,...owner,listView:'OWNED'},[a,c])
  function visit(...list:typeof preview) {
    const samples=[...preview,...list,control]
    const last=samples.length
    return {samples,summary:`搜索「{2.query.keyword}」后，预览与完整列表都只返回{${last-1}.response.data.*.displayName}。取消关注筛选后返回{${last}.response.data.*.displayName}。`}
  }
  return {endpoint:'/api/contacts/search',auxiliary:[other,{...other,...owner}],
    ...visit(opened),alternatives:[visit(opened,scoped),visit(scoped)]}
}
