import { dirname } from 'node:path'
import { z } from 'zod'
import { ProjectOperations, homeTargets, type Access, type ProjectEntry, type Services } from './project-operations.js'
import { newId, type ModelRow } from '../../../../store.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { inspectProjectGit } from '../../../execution-sandbox/index.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, freshConversation, loadBotCatalog,
  type LocalBotsAdminContext } from './admin-types-and-options.js'
import type { AssistantConfigService } from './assistant-config-service.js'
import type { ConversationMutationService } from './conversation-mutation-service.js'
import { directoryPin, suggestedHomeParents, installedProfile, rejectHome, specDirectories } from './channel-home-files.js'

const roles = ['spec','backend','frontend'] as const
type Role = typeof roles[number]
const inputTarget = z.strictObject({
  root: z.string().trim().min(1).max(4096),
  // Preserve how the local form was filled. Only the reviewed root is executed.
  fillMode: z.enum(['shared', 'separate', 'manual']).optional(),
  entryId: z.string().trim().min(1).max(100).regex(/^[\p{L}\p{N}_.-]+$/u),
  kind: z.enum(['new','reuse']),
  installSkills: z.boolean().optional(),
  installOnReuse: z.boolean().default(false),
})
const channelInput = z.strictObject({
  channelId: opaqueId, conversationId: opaqueId,
  name: z.string().trim().min(1).max(96).regex(/^[\p{L}\p{N} _.-]+$/u),
  targets: z.strictObject({spec:inputTarget,frontend:inputTarget,backend:inputTarget}),
  frontendVue: z.boolean(),
  backend: z.enum(['none','ddd','mvc']),
  basePackage: z.string().trim().max(150),
  groupId: z.string().trim().max(150),
})
type Request = z.infer<typeof channelInput>
const commandInput = z.discriminatedUnion('action',[
  z.strictObject({ action:z.literal('preview'), input:channelInput }),
  z.strictObject({ action:z.literal('latest'), channelId:opaqueId, conversationId:opaqueId }),
  z.strictObject({ action:z.literal('previewRecovery'), id:opaqueId, revision:z.int().nonnegative() }),
  z.strictObject({ action:z.literal('advance'), id:opaqueId, revision:z.int().nonnegative(), confirm:z.literal(true) }),
])
const recordKind = 'botHomeSetup'
type Entry = ProjectEntry
type Setup = {
  id:string; input:Request; revision:number; channelDigest:string; entries:Entry[]
  createdAt:string; mapDigest:string; mapFile:string; createMap:boolean; mapRows:string[]; directories:string[]
  members:{name:string;role:Role;id:string}[]; newTopic:boolean; readOnly:boolean
  transferDigest?:string; hasMatters:boolean
  recovery?:{role:Role; previewId?:string; transactionId?:string; operations?:number; jobId?:string}
  homeId?:string; resultConversationId?:string; error?:string; status:string
}
function response(task: Setup) {
  return {
    id:task.id,revision:task.revision,status:task.status,createdAt:task.createdAt,
    input:task.input, newTopic:task.newTopic, readOnly:task.readOnly,
    transfersMatter:!!task.transferDigest,hasMatters:task.hasMatters,
    recovery:task.recovery,
    members:task.members.map(({name,role})=>({name,role})),
    entries:task.entries.map(({rootPath,role,operation,count,skillCount,jobId,projectId,done,originalHead,originalCount})=>
      ({rootPath,role,operation,count,skillCount,jobId,projectId,done,originalHead,originalCount})),
    mapFile:task.mapFile,createMap:task.createMap,mapRows:task.mapRows,directories:task.directories,homeId:task.homeId,
    resultConversationId:task.resultConversationId,error:task.error,
  }
}

// Each click acknowledges one immutable preview. Subsequent advances only poll the
// admitted CLI job or move to the next action; no path comes from an execution request.
export class ChannelHomeSetup {
  private readonly running = new Set<string>()
  private readonly projects:ProjectOperations
  constructor(private ctx:LocalBotsAdminContext, private config:AssistantConfigService, private conversations:ConversationMutationService) { this.projects=new ProjectOperations(ctx) }

  private channel(input: Pick<Request,'channelId'|'conversationId'>, validate:boolean) {
    const catalog = loadBotCatalog(this.ctx.directoryRepo,true)
    const channel = catalog.channels.find(c=>c.id===input.channelId)
    const conv = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND,input.conversationId)
    if (!channel || channel.archived || !conv || conv.archived || conv.ownerId!==channel.id || channel.currentId!==conv.id)
      rejectHome('请从当前有效的频道话题接入工程。')
    const settings = channel.settings as ModelRow
    const memberIds = settings.memberIds as string[]
    const members = memberIds.map(id=>{
      const assistant = catalog.assistants.find(a=>a.id===id && !a.archived)
      const options = assistant?.settings as ModelRow | undefined
      if (!options) rejectHome('当前频道有已停用成员，请先检查成员列表。')
      const dedicated = Array.isArray(settings.coordinationOnlyIds) && settings.coordinationOnlyIds.includes(id)
      return {id,name:String(options.name),role:dedicated ? 'coordinator' : String(options.profile)}
    })
    if (validate) {
      if (!roles.every(role=>members.some(m=>m.role===role))) rejectHome('接入三仓需要 Spec、后端和前端三个角色。')
      this.conversations.assertEditableConversation(conv,catalog,input.conversationId)
      if (this.ctx.delegationGuard?.hasBlockingForConversation(input.conversationId))
        rejectHome('频道仍有在途委派，暂不能变更成员工程。')
      if (this.conversations.hasQueue(input.conversationId))
        rejectHome('当前话题有待发送或未处理的排队消息，请先核对后再接入。')
    }
    const project = (conv.checkout as ModelRow|null)?.projectId as string|undefined
    const digest = sha256(JSON.stringify([channel, members, project, conv.version]))
    return {channel,settings,catalog,conv,members,digest,project}
  }

  async locations(body: unknown, access: Access) {
    const input = z.strictObject({channelId:opaqueId,conversationId:opaqueId}).parse(body)
    const {project} = this.channel(input,false)
    if (project) await access(project,'read')
    const current = project && this.ctx.workbench.project(project)
    const path = current && current.active ? String(current.rootPath) : undefined
    return { parents: suggestedHomeParents(this.ctx.store.directory,path) }
  }

  private transfer(source:string, target?:string, project?:string) {
    if (!this.ctx.delegationGuard?.hasOpenMatters?.(source)) return
    const transfer = this.ctx.delegationGuard.pendingHomeTransfer?.(source,target,project)
    if (!transfer) rejectHome('已有授权或派工等未结事项，请先结清再切换主工程，或复用当前 Spec 仓。')
    return transfer
  }

  private async preview(input:Request, services:Services, access:Access, signal:AbortSignal) {
    const {members,digest,project,settings} = this.channel(input,true)
    const entries=await this.projects.plan({...input,setupSessionId:input.conversationId,scenarioId:'channel-rnd-delivery',
      targets:roles.map(role=>({...input.targets[role],role,installSkills:input.targets[role].kind==='new' ? input.targets[role].installSkills??false : input.targets[role].installOnReuse}))},services,access,signal)
    const spec = entries[0]!
    const newTopic = Boolean(project && project !== spec.projectId)
    const hasMatters=!!this.ctx.delegationGuard?.hasOpenMatters?.(input.conversationId)
    const transferDigest=newTopic?this.transfer(input.conversationId)?.digest:undefined
    const map = services.governance.channelMapPreview(homeTargets(entries),input.name)
    const task:Setup={id:newId(),input,revision:0,createdAt:new Date().toISOString(),channelDigest:digest,
      readOnly:settings.channelReadOnly===true,hasMatters,transferDigest,
      members:members.filter(m=>[...roles,'test','coordinator'].includes(m.role) || m.id===settings.coordinatorId).map(m=>({...m,
        role:m.role==='backend'||m.role==='frontend'?m.role:'spec'})),newTopic,entries,mapFile:map.sourcePath,
      createMap:map.create,mapDigest:map.digest,mapRows:map.rows.map(r=>r.id),directories:specDirectories(spec.rootPath),status:'preview'}
    if (this.channel(input,true).digest!==digest) rejectHome('预览期间频道发生变化，请重试。')
    this.ctx.directoryRepo.save(recordKind,task.id,task)
    return response(task)
  }

  private async finish(task:Setup,services:Services,access:Access) {
    const {input,entries}=task
    const spec=entries[0]!
    this.projects.resumeHome(task,input.name,services.governance)
    const assertCurrent=()=>{
      services.active()
      const current=this.channel(input,true)
      if(current.digest!==task.channelDigest) rejectHome('频道及话题已有变化，请重新预览。')
      for(const row of entries) {
        if(directoryPin(row.rootPath)!==row.pin || row.receipt!==installedProfile(row.rootPath,row.role))
          rejectHome('工程收据或检出已变化，请重新核对。')
      }
      return current
    }
    for(const row of entries) {
      await this.projects.authorize(row.rootPath,access,row.projectId)
      if ((await inspectProjectGit(row.rootPath,true)).digest!==row.git) rejectHome('工程的 Git 状态已变化。')
    }
    assertCurrent()
    if (!task.homeId) return this.projects.bindHome(task,input.name,services,assertCurrent,()=>this.ctx.directoryRepo.save(recordKind,task.id,task))
    const maps=await services.governance.discoverBotHomeMaps(spec.rootPath,undefined)
    const map=maps.find(item=>item.root===spec.rootPath && item.sourcePath===task.mapFile)
    const checkouts=[]
    for(const row of entries) {
      const member=map?.members.find(m=>m.key===row.entryId)
      if(!map || !member || member.readOnly || !member.choices.some(c=>c.active && c.projectId===row.projectId && c.root===row.rootPath))
        rejectHome('无法核验「'+row.entryId+'」的本机 Home 身份。')
      await services.governance.verifyBotHomeMember(map,member,row.rootPath)
      checkouts.push(await this.config.checkout(row.projectId!))
    }
    if (new Set(checkouts.map(c=>c.repositoryKey)).size!==3) rejectHome('三仓不能共用同一个 Git 仓库。')
    if (services.governance.channelMapPreview(homeTargets(entries),input.name).digest!==task.mapDigest) rejectHome('Home 地图或绑定已变化。')
    const {catalog,channel,settings,conv}=assertCurrent()
    const guards=[{kind:BOT_CATALOG_KIND,id:'main',expectedVersion:catalog.version},
      {kind:BOT_CONVERSATION_KIND,id:input.conversationId,expectedVersion:Number(conv.version)}]
    const records:{kind:string,id:string,payload:ModelRow|null}[]=[
      ...(this.ctx.onManualConfigSnapshot?.('channel',input.channelId,channel,undefined,'接入产品 Home 与成员工程')??[]),
    ]
    let target = conv
    if(task.newTopic) {
      records.push({kind:BOT_CONVERSATION_KIND,id:input.conversationId,
        payload:{...conv,archived:true,grant:null,version:Number(conv.version??0)+1}})
      target=freshConversation(input.channelId,input.name+' · Home',null)
      const transfer = this.transfer(input.conversationId,String(target.id),spec.projectId)
      if (transfer?.digest!==task.transferDigest) rejectHome('原事项已变化，请重新预览。')
      if (transfer) for (const record of transfer.records) {
        records.push(record)
        guards.push({kind:record.kind,id:record.id,expectedVersion:Number(record.payload?.version)-1})
      }
      channel.currentId=target.id
    }
    if (!task.newTopic) this.conversations.assertCheckoutChange(target,catalog,String(target.id),spec.projectId!)
    task.resultConversationId=String(target.id)
    records.push({kind:BOT_CONVERSATION_KIND,id:task.resultConversationId,payload:{
      ...target,checkout:checkouts[0],unavailableProject:null,grant:null,version:Number(target.version??0)+1,
      runOverrides:[...new Set([...(Array.isArray(target.runOverrides)?target.runOverrides:[]),'project'])],
    }})
    const memberProjects={...settings.memberProjects as Record<string,string>}
    const grants={...settings.memberPrototypeProjects as Record<string,string>}
    for(const member of task.members) {
      const projectId=entries.find(e=>e.role===member.role)!.projectId!
      if(member.role==='spec') delete memberProjects[member.id]
      else memberProjects[member.id]=projectId
      if(grants[member.id]!==projectId) delete grants[member.id]
    }
    channel.settings={...settings,unassignedMemberIds:(settings.unassignedMemberIds as string[]|undefined)?.filter(id=>!task.members.some(m=>m.id===id)),memberProjects,memberProjectDefault:'channel',memberPrototypeProjects:grants}
    channel.version=Number(channel.version??0)+1
    catalog.version++
    task.status='completed'
    records.push({kind:BOT_CATALOG_KIND,id:'main',payload:{...catalog}},{kind:recordKind,id:task.id,payload:task})
    if(this.ctx.unitOfWork) this.ctx.unitOfWork.commitEffects({records,guards},[])
    else this.ctx.store.commitEffects({records,guards})
  }

  async command(raw:unknown,services:Services,access:Access,signal:AbortSignal) {
    const command=commandInput.parse(raw)
    services.active()
    if (command.action==='preview') return this.preview(command.input,services,access,signal)
    if (command.action==='latest') {
      this.channel(command,false)
      const tasks=this.ctx.directoryRepo.list(recordKind) as Setup[]
      const last=tasks.filter(t=>t.input.channelId===command.channelId && t.input.conversationId===command.conversationId)
        .sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0]
      if(last?.status==='completed') return null
      if (last) for(const row of last.entries) await this.projects.authorize(row.rootPath,access,row.projectId)
      return last ? response(last) : null
    }
    const task=this.ctx.directoryRepo.findForWrite(recordKind,command.id) as Setup | null
    if(!task) rejectHome('接入记录已失效。')
    if(this.running.has(task.input.channelId)) throw new WorkbenchError('LOCKED','工程接入正在执行，请稍后继续。',409)
    this.running.add(task.input.channelId)
    try {
      for (const e of task.entries) await this.projects.authorize(e.rootPath,access,e.projectId)
      if(task.revision!==command.revision || task.status==='completed') return response(task)
      if(command.action==='previewRecovery' || ['recoveryPreview','recovering'].includes(task.status))
        {
          await this.projects.recover(task,command.action==='previewRecovery',services,signal)
          this.ctx.directoryRepo.save(recordKind,task.id,task)
          return response(task)
        }
      if(task.status==='blocked') return response(task)
      if (this.channel(task.input,true).digest!==task.channelDigest) rejectHome('频道或话题已变化，请重新预览。')
      if (task.newTopic && this.transfer(task.input.conversationId)?.digest!==task.transferDigest)
        rejectHome('原事项已变化，请重新预览。')
      if (task.status==='preview') {
        for (const row of task.entries) {
          if (directoryPin(row.rootPath)!==row.pin || directoryPin(dirname(row.rootPath))!==row.parent ||
              (row.git && (await inspectProjectGit(row.rootPath,true)).digest!==row.git))
            rejectHome('预览后工程目录或 Git 身份有变化。')
        }
        if (services.governance.channelMapPreview(homeTargets(task.entries),task.input.name).digest!==task.mapDigest)
          rejectHome('预览后 Home 地图或绑定有变化。')
      }
      const row=task.entries.find(e=>!e.done)
      if (row && this.projects.inProgress(row)) return response(task)
      task.status='running'
      task.revision++
      if(row) await this.projects.step(task,row,services,access,signal,()=>{
        if (this.channel(task.input,true).digest!==task.channelDigest) rejectHome('频道或话题已变化，请重新预览。')
      },()=>this.ctx.directoryRepo.save(recordKind,task.id,task))
      else await this.finish(task,services,access)
      if(!task.resultConversationId) this.ctx.directoryRepo.save(recordKind,task.id,task)
      return response(task)
    } finally {
      this.running.delete(task.input.channelId)
    }
  }
}
