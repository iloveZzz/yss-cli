import type { Express, Request } from 'express'
import type { ServerContext } from '../context.js'
import type { EngineeringService } from '../../../kernel/storage/engineering-worker.js'
import { WorkbenchError } from '../../../protocol.js'
import { interactiveWorkspaceAccess } from '../project-access.js'

export function registerChannelHomeRoutes(app: Express, ctx: ServerContext, engineering: EngineeringService) {
  async function ownerAccess(request: Request) {
    const access = interactiveWorkspaceAccess(ctx, request)
    if (!access || request.get('x-yss-allowed-projects') !== undefined || request.get('x-yss-project-role') === 'view')
      throw new WorkbenchError('FORBIDDEN','仅本机有工程管理权限的用户可以办理工程初始化或接入。',403)
    await access(undefined, 'write')
    return access
  }
  app.post('/api/home/project-paths/check', ctx.localRead(async (request, signal) => {
    const access = await ownerAccess(request)
    return ctx.botsAdmin.scenarioProjects.checkPaths(request.body, {
      access, signal, governance: ctx.specGovernance,
      session: () => ctx.setupGuide.currentSessionId(),
      channel: ids => ctx.botsAdmin.homeSetup.pathCheckProject(ids, access),
    })
  }))
  for (const action of ['preview','proposal','advance','latest','preview-recovery']) {
    app.post('/api/bots/setup/projects/'+action,ctx.localRead(async(request,signal)=>{
      const access=await ownerAccess(request)
      const result=await ctx.botsAdmin.scenarioProjects.command(action,request.body,{
        engineering,governance:ctx.specGovernance,active:ctx.assertActive,claim:root=>ctx.queue.claimImmediateWrite(root),
      },access,signal,()=>ctx.setupGuide.activeSelection({}).id)
      if (action==='advance' && result?.status==='completed') {
        ctx.refreshProjection()
        ctx.specSync.request(result.entries.flatMap(e=>e.projectId?[e.projectId]:[]),undefined,false)
      }
      return result
    }))
  }
  app.post('/api/home/channel/initialize', ctx.localRead(async (request, signal) => {
    const access = await ownerAccess(request)
    return ctx.botsAdmin.initialization.command(request.body, {
      engineering, governance: ctx.specGovernance, active: ctx.assertActive,
      claim: root => ctx.queue.claimImmediateWrite(root),
    }, access, signal)
  }))
  app.post('/api/home/channel/locations', ctx.localRead(async request =>
    ctx.botsAdmin.homeSetup.locations(request.body, await ownerAccess(request))))
  app.post('/api/home/channel', ctx.localRead(async (request, signal) => {
    const access = await ownerAccess(request)
    const result = await ctx.botsAdmin.homeSetup.command(request.body, {
      engineering, governance:ctx.specGovernance, active:ctx.assertActive,
      claim: root => ctx.queue.claimImmediateWrite(root),
    }, access, signal)
    if (result?.status === 'completed') {
      ctx.refreshProjection()
      ctx.specSync.request(result.entries.flatMap(e=>e.projectId ? [e.projectId] : []), undefined, false)
    }
    return result
  }))
}
