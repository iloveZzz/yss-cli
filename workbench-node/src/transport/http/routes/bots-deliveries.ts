import { authorizeMemoryEdit, memoryCommand } from './bot-memory-context.js'
import { registerBotAvatarActivity } from './bot-avatar-activity.js'
import { matterRights } from './bot-matters.js'
import {mobileSelections} from '../mobile-marks.js'
import { executionCheck } from '../mobile-action-check.js'
import {authorizationScope,assistantFeatures} from '../mobile-assistants.js'
import { mobileCardIdentity } from '../mobile-card.js'
import { checkProjectAccess, creationAccess, interactiveWorkspaceAccess } from '../project-access.js'
import { extractActor } from './bot-handoff.js'
import { boardTurn, type BoardDispatch, roundEntry } from './bot-round-entry.js'
import { pendingPatch } from '../../../contexts/bot-cognition/index.js'
import type { Express, Request } from 'express'
import type { BotsRoutesContext } from '../context.js'
import { draftCacheScope, redactGuiApprovalForDsh, redactPaths, requireBotDetail } from './bot-projection.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { z } from 'zod'
import { digest, identifier, opaqueId, WorkbenchError } from '../../../protocol.js'

const CANVAS_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "worker-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "media-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ')

const CANVAS_SANDBOX_BOOTSTRAP_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <title>YSS Canvas Sandbox</title>
</head>
<body>
<script>
(function () {
  var params = new URLSearchParams(location.search);
  var mount = params.get('mount') || '';
  if (!/^[a-f0-9]{16,64}$/.test(mount)) return;
  function onMessage(ev) {
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object' || data.type !== 'yss-canvas-render' || data.mount !== mount) return;
    if (typeof data.html !== 'string') return;
    window.removeEventListener('message', onMessage);
    document.open('text/html', 'replace');
    document.write(data.html);
    document.close();
  }
  window.addEventListener('message', onMessage);
  try { window.parent.postMessage({ type: 'yss-canvas-ready', mount: mount }, '*'); } catch (_) {}
})();
</script>
</body>
</html>`

export function registerBotAndDeliveryRoutes(app: Express, ctx: BotsRoutesContext,
  board?: BoardDispatch): void {
  const workspaceAccess = (request: Request) => interactiveWorkspaceAccess(ctx, request)
  const external = ctx.botExternalRequests
  app.use('/api/bot-cli', (request, _response, next) => {
    if (ctx.sessionView(request.get('authorization'))?.kind === 'owner') return next()
    next(new WorkbenchError('FORBIDDEN', 'CLI 交办需要已核验的本机工作台连接。', 403))
  })
  app.post('/api/bot-cli/run', ctx.localRead(request => external.run(request.body)))
  app.get('/api/bot-cli/requests/:id', (request, response) => response.json(external.status(request.params.id)))
  app.get('/api/bot-cli/requests/:id/result', ctx.localRead((request, signal) => external.result(request.params.id, signal)))
  app.post('/api/bot-cli/requests/:id/stop', (request, response) => response.json(external.stop(request.params.id)))

  // Dedicated zero-data offline sandbox shell (no parent script-src 'self' inheritance; zero same-origin when mounted with sandbox="allow-scripts").
  app.get('/bot-canvas-sandbox', (_request, response) => {
    response.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': CANVAS_SANDBOX_CSP,
    })
    response.send(CANVAS_SANDBOX_BOOTSTRAP_HTML)
  })
  const entry = (request: Request) =>
    ctx.sessionView(request.get('authorization'))?.kind === 'dsh' ? 'dsh' as const : 'workbench' as const
  app.get('/api/mobile/self/assistants/:id',ctx.localRead(async(req,signal)=>{
    if(ctx.sessionView(req.get('authorization'))?.kind!=='mobile')throw new WorkbenchError('FORBIDDEN','仅限配对设备查询。',403)
    return assistantFeatures(ctx,req.params.id,String(req.query.conversation??''),signal)
  }))
  app.post('/api/bots/:id/rounds/:job/opened',ctx.localRead(async req=>{
    const session=ctx.sessionView(req.get('authorization'))
    if(!session || !['owner','local'].includes(session.kind) || session.readOnly)
      throw new WorkbenchError('FORBIDDEN','仅限桌面原话题。',403)
    const view=ctx.bots.conversation(req.params.id)
    const job=view.rounds.find(r=>r.id===req.params.job)
    if(!job || String(job.updatedAt)!==req.body.version || ((job.bot as Record<string,unknown>)?.matterId??'')!==req.body.matter ||
      ((view.conversation.checkout as Record<string,unknown>)?.projectId??'')!==req.body.project)
      throw new WorkbenchError('CONFLICT','原事项或成果版本已经变化。',409)
    const openedAt=new Date().toISOString()
    ctx.mobileControl.receipts.saveDesktopOpen(String(job.id), job.updatedAt, openedAt)
    return {openedAt}
  }))
  app.get('/api/agent/runtime', ctx.localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const providerRaw = request.query.selectedProvider ?? request.query.provider
    const modelRaw = request.query.selectedModel ?? request.query.model
    const provider = typeof providerRaw === 'string' && providerRaw.trim() ? providerRaw.trim() : null
    const id = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null
    const selectedModel = provider && id ? { provider, id } : null
    const force = request.query.refresh === '1'
    const probed = await ctx.agentRuntimes.probe(rawHost, {
      dataDir: ctx.dataDir,
      force,
      selectedModel,
      signal,
    })
    return probed.status
  }))

  app.get('/api/agent/models', ctx.localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const force = request.query.refresh === '1'
    return ctx.agentRuntimes.listModels(rawHost, {
      dataDir: ctx.dataDir,
      force,
      signal,
    })
  }))

  const forEntry = <T>(request: Request, value: T) => entry(request) === 'dsh' ? redactPaths(value) : value
  function canManageBots(request: Request) {
    const session = ctx.sessionView(request.get('authorization'))
    return (session?.kind === 'owner' || session?.kind === 'local')
      && !session.readOnly && !session.jobId && !session.specId && matterRights(ctx, request).permissions.canManage
  }
  app.post('/api/bots/conversations/:id/history-share', (request,response) => {
    const actor=extractActor(request)
    if (!canManageBots(request) || actor.delegatedBy || actor.allowedProjectIds || !actor.hasProjectReportPermission || entry(request)==='dsh')
      throw new WorkbenchError('FORBIDDEN','仅本机频道管理者可分享历史片段。',403)
    response.set('Cache-Control','no-store').json(ctx.botRounds.shareHistory(identifier.parse(request.params.id),request.body))
  })
  app.get('/api/bots', (request, response) => {
    requireBotDetail(request)
    const canManage = canManageBots(request)
    const includeReplies = canManage && request.query.replies === '1'
    if (includeReplies) response.set('Cache-Control', 'no-store')
    const view = ctx.bots.catalog(includeReplies)
    if (ctx.sessionView(request.get('authorization'))?.kind==='mobile'){
      const member=({id,archived,avatar,currentId,settings}:Record<string,unknown>)=>{
        const {name,title,avatar:picture,memberIds,defaultAssistantId,profile}=(settings??{}) as Record<string,unknown>
        return {id,archived,avatar,currentId,settings:{name,title,avatar:picture,memberIds,defaultAssistantId,profile}}
      }
      const {assistants,channels,version}=view.catalog
      response.json({conversations:view.conversations,projects:view.projects.map(({id,name,active})=>({id,name,active})),
        catalog:{version,assistants:assistants.map(member),channels:channels.map(member)}})
      return
    }
    response.json(forEntry(request, { ...view, capabilities: { ...view.capabilities, deleteArchivedObjects: canManage, deleteAssistants: canManage,
      forceDeleteArchivedChannel: canManage && !!workspaceAccess(request) && entry(request) !== 'dsh' } }))
  })
  registerBotAvatarActivity(app, ctx)
  app.get('/api/bots/overview', ctx.localRead(async (request) => {
    const teamContext = await ctx.teamBridge.overviewContext()
    return ctx.overview.snapshot(entry(request), teamContext)
  }))
  app.post('/api/bots/reminders/dismiss', ctx.localRead(async (request) => {
    requireBotDetail(request)
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind === 'dsh' && view.readOnly) {
      throw new WorkbenchError('FORBIDDEN', '只读入口禁止清理系统提醒。', 403)
    }
    const teamContext = await ctx.teamBridge.overviewContext()
    const snapshot = ctx.overview.snapshot(entry(request), teamContext)
    const result = ctx.bots.dismissReminders(request.body, new Set(snapshot.items.flatMap(row => row.reminderIds ?? [])))
    ctx.overview.invalidate()
    return result
  }))
  app.post('/api/bots/overview/cards', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind === 'dsh' && view.readOnly)
      throw new WorkbenchError('FORBIDDEN', '只读入口禁止归档或移除总览卡片。', 403)
    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : ''
    if (body.action === 'removeAttention') {
      requireBotDetail(request)
      if (!canManageBots(request)) throw new WorkbenchError('FORBIDDEN', '请在本机工作台移除待办。', 403)
      const result = ctx.bots.removeAttention(itemId)
      ctx.overview.invalidate()
      return response.json(result)
    }
    const action = body.action === 'archive' || body.action === 'restore' || body.action === 'dismiss' ? body.action : null
    if (!itemId || itemId.length > 320 || !action)
      throw new WorkbenchError('INVALID_INPUT', '请提供有效的总览卡片标识与操作类型（archive / restore / dismiss / removeAttention）。', 400)
    const snap = ctx.overview.snapshot(entry(request))
    if (snap.items.some(row => row.id === itemId && row.section !== 'recent'))
      throw new WorkbenchError('CONFLICT', '仅「近期结果」列已结束卡片支持归档或从总览移除。', 409)
    const knownRecent = snap.items.some(row => row.id === itemId && row.section === 'recent')
      || snap.archivedRecent.some(row => row.id === itemId)
    if (!knownRecent && action !== 'restore') {
      throw new WorkbenchError('NOT_FOUND', '未在总览近期结果中找到该卡片，请刷新后重试。', 404)
    }
    const result = ctx.bots.setOverviewCardState(itemId, action)
    ctx.overview.invalidate()
    response.json(result)
  })
  app.get('/api/bots/attention', (_request, response) => response.json(ctx.bots.attention()))
  app.post('/api/bots/attention/:id', (request, response) => {
    const result = ctx.bots.review(request.params.id)
    response.json(result)
  })

  app.post('/api/bots/creations/:id', ctx.localRead(async (request) => {
    const projects = ctx.conversationalSetup.projects
    const { content, prepareProjects } = projects.request(request.body, creationAccess(ctx, request))
    const id = identifier.parse(request.params.id)
    return projects.serial('manual:' + id, () => ctx.botsAdmin.create(id, content, prepareProjects))
  }))
  app.post('/api/bots/creations/:id/receipt', ctx.localRead(async request => {
    // A lost response may race an initialization that has not yet committed its catalog and receipt.
    const id = identifier.parse(request.params.id)
    return ctx.conversationalSetup.projects.serial('manual:' + id, async () => ctx.botsAdmin.creationReceipt(id))
  }))
  app.get('/api/bots/objects/:id/archive', (request, response) => {
    response.json(ctx.botsAdmin.archiveImpact(request.params.id))
  })
  app.post('/api/bots/channels/:id/member-skills', ctx.localRead(async (request,signal) => {
    if (!canManageBots(request) || extractActor(request).delegatedBy)
      throw new WorkbenchError('FORBIDDEN','仅限本机频道管理者调整成员能力。',403)
    await ctx.setupScenarios.warmBundleCatalog(signal)
    return ctx.botsAdmin.channelSkills(request.params.id,request.body,async id => { await checkProjectAccess(ctx,request,id,'read') })
  }))
  app.get('/api/bots/assistants/:id/configuration', ctx.localRead(async (request, signal) => {
    await ctx.setupScenarios.warmBundleCatalog(signal)
    const view = ctx.sessionView(request.get('authorization'))
    const manageSkills = (view?.kind === 'owner' || view?.kind === 'local') && !extractActor(request).delegatedBy
    if (!manageSkills && request.query.importName) throw new WorkbenchError('FORBIDDEN','仅本人可在本机导入技能。',403)
    if (typeof request.query.projectId === 'string' && request.query.projectId) await checkProjectAccess(ctx,request,request.query.projectId,'read')
    const config = ctx.botsAdmin.configuration(request.params.id, { ...request.query, manageSkills })
    const access = workspaceAccess(request)
    if (request.query.workspace === '1' && access && typeof request.query.projectId === 'string' &&
        !request.query.channel && !request.query.channelId && !request.query.composer) {
      return { ...config, workspace: await ctx.botRounds.folderSettings(request.params.id, request.query.projectId, access) }
    }
    return config
  }))
  app.post('/api/bots/assistants/:id/configuration', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    const bodyObj = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    if (bodyObj.action === 'skillComposition' || (bodyObj.action === 'projectBinding' && bodyObj.initialBundleSkills)) {
      if ((view?.kind !== 'owner' && view?.kind !== 'local') || extractActor(request).delegatedBy)
        throw new WorkbenchError('FORBIDDEN','仅本人可在本机维护技能组合。',403)
      if (typeof bodyObj.projectId === 'string') await checkProjectAccess(ctx,request,bodyObj.projectId,'read')
      await ctx.setupScenarios.warmBundleCatalog()
    }
    if (bodyObj.action === 'guiControl' && view?.kind !== 'owner' && view?.kind !== 'local') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '修改助手的 GUI 桌面与浏览器控制权限及白名单仅限本机桌面（owner）或本机浏览器（local），DSH 入口不可修改。',
        403,
      )
    }
    if (bodyObj.action === 'delegation' && view?.kind !== 'owner' && view?.kind !== 'local') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '修改助手的跨 Bot 委派协作权限与白名单仅限本机桌面（owner）或本机浏览器（local），DSH 入口不可修改。',
        403,
      )
    }
    if (/memory/i.test(String(bodyObj.action)) || bodyObj.action === 'recentWorkEnabled')
      await authorizeMemoryEdit(ctx, request, bodyObj, canManageBots(request))
    if (bodyObj.action === 'folders' && typeof bodyObj.projectId === 'string') {
      const access = workspaceAccess(request)
      if (!access) throw new WorkbenchError('FORBIDDEN', '仅本人可在本机维护文件夹。', 403)
      await access(bodyObj.projectId, 'write')
      if (bodyObj.mode === 'related' && Array.isArray(bodyObj.siblingIds) && bodyObj.siblingIds.length) {
        const ids = new Set(bodyObj.siblingIds)
        const { candidates } = await ctx.botRounds.folderSettings(request.params.id, bodyObj.projectId, access)
        const verified = candidates.filter(c => ids.has(c.id) && !c.linked && !c.reason)
        return ctx.botsAdmin.changeConfiguration(request.params.id, request.body, verified)
      }
    }
    return ctx.botsAdmin.changeConfiguration(request.params.id, request.body)
  }))
  app.get('/api/bots/checkout', ctx.localRead((request) =>
    ctx.botsAdmin.checkout(typeof request.query.projectId === 'string' ? request.query.projectId : '')))

  // Deliveries & MR Triage (specific routes must precede `/api/bots/deliveries/:id`)
  app.get('/api/bots/deliveries', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    const bin = request.query.bin
    if (ctx.sessionView(request.get('authorization'))?.kind === 'mobile' && bin && bin !== 'active') {
      throw new WorkbenchError('FORBIDDEN', '请在工作台管理回收站。', 403)
    }
    response.json(ctx.delivery.list(specId, bin === 'trash' || bin === 'all' ? bin : 'active'))
  })
  app.get('/api/bots/deliveries/source/:specId', ctx.localRead((request) =>
    ctx.delivery.source(request.params.specId)))
  app.post('/api/bots/deliveries/create/:id', ctx.localRead(async (request) => {
    const result = await ctx.delivery.create(request.params.id, request.body)
    return result
  }))
  app.get('/api/bots/deliveries/:id/frozen/:version/patch', (request, response) => {
    const requirePassed = request.query.requirePassed === '1'
    const payload = ctx.delivery.frozenPatch(request.params.id, request.params.version, { requirePassed })
    if (request.query.raw === '1') {
      response.type('text/plain; charset=utf-8').send(payload.patch)
      return
    }
    response.json(payload)
  })
  app.get('/api/bots/deliveries/:id/frozen/:version', (request, response) => {
    const requirePassed = request.query.requirePassed === '1'
    response.json(ctx.delivery.frozen(request.params.id, request.params.version, { requirePassed }))
  })
  app.post('/api/bots/deliveries/:id/acceptance-requests', (request, response) => {
    response.json(ctx.delivery.prepareAcceptance(request.params.id, request.body, entry(request)))
  })
  app.get('/api/bots/deliveries/:id/evidence/:evidenceId', (request, response) => {
    response.json(ctx.delivery.evidence(request.params.id, request.params.evidenceId))
  })
  app.get('/api/bots/deliveries/:id/rounds/:round', (request, response) => {
    response.json(ctx.delivery.round(request.params.id, request.params.round))
  })
  app.get('/api/bots/deliveries/:id/requests/:requestId', (request, response) => {
    response.json(ctx.delivery.preview(request.params.id, request.params.requestId))
  })
  app.post('/api/bots/deliveries/:id/requests/:requestId/send', ctx.localRead(async (request) => {
    const result = await ctx.delivery.send(request.params.id, request.params.requestId, request.body)
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/reconcile', ctx.localRead(async (request) => {
    const result = await ctx.delivery.reconcile(request.params.id, request.params.requestId, false)
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/stop', ctx.localRead(async (request) => {
    const result = await ctx.delivery.reconcile(request.params.id, request.params.requestId, true)
    return result
  }))
  app.get('/api/bots/deliveries/:id/mandates', (request, response) => {
    response.json({ items: ctx.mandates.listForDelivery(request.params.id) })
  })
  app.post('/api/bots/deliveries/:id/mandates', ctx.localRead(async (request) => {
    const result = await ctx.mandates.issue(request.params.id, request.body)
    return result
  }))

  // MR Triage routes (preserved from working tree)
  app.get('/api/bots/deliveries/:id/triage', (request, response) => {
    response.json(ctx.triage.getForDelivery(request.params.id))
  })
  app.post('/api/bots/deliveries/:id/triage/bind', ctx.localRead(async (request, signal) => {
    return await ctx.triage.bind(request.params.id, request.body, signal)
  }))
  app.post('/api/bots/deliveries/:id/triage/unbind', (request, response) => {
    response.json(ctx.triage.unbind(request.params.id, request.body))
  })
  app.post('/api/bots/deliveries/:id/triage/refresh', ctx.localRead(async (request, signal) => {
    const useLlm = Boolean(
      request.body && typeof request.body === 'object' && (request.body as Record<string, unknown>).useLlm === true,
    )
    return await ctx.triage.refresh(request.params.id, signal, { useLlm })
  }))
  app.post('/api/triage/items/:id/draft', (request, response) => {
    response.json(ctx.triage.createDraftFromItem(request.params.id, request.body))
  })
  app.post('/api/triage/items/:id/ignore', (request, response) => {
    response.json(ctx.triage.ignoreItem(request.params.id, request.body))
  })

  app.get('/api/bots/deliveries/:id', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    response.json(ctx.delivery.get(request.params.id, specId, entry(request)))
  })
  app.post('/api/bots/deliveries/:id', ctx.localRead(async (request) => {
    const result = await ctx.delivery.command(request.params.id, request.body, entry(request))
    return result
  }))

  app.post('/api/bots/:id/channel-info', ctx.localRead(async request => {
    requireBotDetail(request)
    const access = workspaceAccess(request)
    if (!access || !canManageBots(request)) throw new WorkbenchError('FORBIDDEN', '请在本机频道内查询。', 403)
    return ctx.botRounds.answerChannelQuestion(request.params.id, request.body, access)
  }))

  app.get('/api/bots/:id([0-9a-f]{32})', (request, response, next) => {
    requireBotDetail(request)
    const source = ctx.bots.conversation(request.params.id)
    const session = ctx.sessionView(request.get('authorization'))
    const view = { ...ctx.bots.chatView(source), draftCacheScope: draftCacheScope(ctx, session) }
    const isDsh = session?.kind === 'dsh'
    const isReadOnlyDsh = isDsh && session.readOnly
    if ((isReadOnlyDsh || session?.kind === 'mobile') && view.conversation.delegationIsolated) {
      throw new WorkbenchError('FORBIDDEN', '该入口不提供隔离会话原文，请在原频道查看委派摘要。', 403)
    }
    if (session?.kind === 'mobile') {
      response.set('Cache-Control', 'no-store')
      const cards = view.structuredInputs.filter(c=>c.sessionKind==='conversation')
      const {conversation,rounds} = view
      const {id,ownerId,title,archived,version,permission,runtime,grant}=conversation
      const checkout=(conversation.checkout??{}) as Record<string,unknown>
      const verified=ctx.mobileControl.isFullAccessSessionVerified(session.deviceId,authorizationScope(ctx,conversation,session.deviceId))
      response.json({ conversation: {id,ownerId,title,archived,version,permission,runtime,verified,projectId:checkout.projectId??null,projectName:checkout.name,grant:grant?{id:(grant as Record<string,unknown>).id}:null, mobilePermissions: ctx.bots.mobilePermissions(conversation),
          matterDrafts: undefined, draft: {version:(conversation.draft as {version?:number})?.version} },
        rounds: rounds.map((row: Record<string, unknown>) => {
        const {id,status,requestId,agentHost,createdAt,updatedAt,replyExcerpt}=row
        const original=(row.bot??{}) as Record<string,unknown>
        const {prompt,assistantId,accessMode,writeApproval,guiApproval,matterId}=original
        const error=(row.error??{}) as Record<string,unknown>
        row={id,status,requestId,agentHost,createdAt,updatedAt,replyExcerpt,error:{message:error.message},
          bot:{prompt,assistantId,accessMode,writeApproval,guiApproval,matterId,requestId:original.requestId,
            imageCount:Array.isArray(original.images)?original.images.length:0}}
        const openedAt = ctx.mobileControl.receipts.desktopOpenedAt(String(id), updatedAt)
        if (openedAt) row.desktopOpenedAt = openedAt
        const history=cards.filter(c=>c.jobId===row.id)
        const latest=history.find(c=>c.status==='pending')??history.at(-1)
        row.cardHistory=[...history.map(({id,status,readableSummary,reason,resolvedBy,updatedAt})=>({id,status,summary:readableSummary,reason,resolvedBy,updatedAt})),
          ...ctx.mobileControl.receipts.questionHistory(String(id))]
        row.cardIdentity=mobileCardIdentity(original,latest?ctx.structuredInputs.get(String(latest.id)):undefined,
          status==='waitingInput'?ctx.bots.mobileQuestion(String(id)):undefined)
        if (latest) {
          const c = ctx.structuredInputs.get(String(latest.id))
          const pack = c.interaction
          const business = (!pack || pack.purpose==='clarify') && !pack?.prototypeHtml && !pack?.spec
          row = { ...row, mobileCard: {
            id:c.id, jobId:c.jobId, title:c.title, state:c.status, summary:c.readableSummary, reason:c.reason,
            revision:c.revision, updatedAt:c.updatedAt, resolvedBy:c.resolvedBy,
            ...(business?{ type:pack?'clarify':c.cardType, questions:pack?.questions, fields:c.fields,
              options:c.options, multiSelect:c.multiSelect, confirmActions:c.confirmActions, confirmPreview:c.confirmPreview,
              draftContent:c.draftContent }:{ type:'desktop' }),
          } }
        }
        const receipt = ctx.bots.mobileQuestionReceipt(String(row.id))
        if (receipt) row={...row, questionReceipt:receipt}
        const bot = row.bot as Record<string, unknown> | undefined
        const decision = bot?.writeApproval as Record<string, unknown> | undefined
        if (decision?.status !== 'pending') {
          const question = row.status === 'waitingInput' ? ctx.bots.mobileQuestion(String(row.id)) : undefined
          return question ? { ...row, bot: { ...bot, question } } : row
        }
        const diff = decision.scoped ? undefined : pendingPatch(String(row.id), String(decision.id))
        return { ...row, bot: { ...bot, writeApproval: { ...decision, diff: diff ?? null } } }
      }) })
      return
    }
    if (!isDsh) {
      const rounds = canManageBots(request) ? ctx.botRounds.withGuidance(view.rounds) : view.rounds
      for (const row of rounds) {
        const bot = row.bot as Record<string, unknown> | undefined
        const approval = bot?.writeApproval as Record<string, unknown> | undefined
        if ((approval?.skillRevision || approval?.scoped) && approval.status === 'pending') {
          response.set('Cache-Control', 'no-store')
          row.bot = { ...bot, writeApproval: { ...approval, diff: pendingPatch(String(row.id), String(approval.id)) } }
        }
      }
      const access = workspaceAccess(request)
      if (access && canManageBots(request) && ctx.bots.isChannelOwner(String(view.conversation.ownerId))) {
        response.set('Cache-Control', 'no-store')
        const inbox = ctx.bots.channelInbox(source)
        void ctx.botRounds.channelAnswers(view.conversation, access)
          .then(channelAnswers => response.json({ ...view, rounds, ...inbox, channelAnswers })).catch(next)
      } else response.json({ ...view, rounds, ...(canManageBots(request) ? ctx.bots.channelInbox(source) : {}) })
      return
    }
    const redactImages = (arr: unknown) => (Array.isArray(arr) && arr.length > 0
      ? arr.map((_, idx) => ({ mediaId: `redacted_${idx}`, name: '已脱敏图片', mimeType: 'image/png', bytes: 0, width: 1, height: 1, sha256: '0'.repeat(64), createdAt: '', redactedForReadonly: true }))
      : [])
    const conv = view.conversation as Record<string, unknown>
    const draftObj = isReadOnlyDsh && conv.draft && typeof conv.draft === 'object'
      ? { ...(conv.draft as Record<string, unknown>), images: redactImages((conv.draft as Record<string, unknown>).images) }
      : conv.draft
    const roundsRedacted = view.rounds.map(r => {
      const bot = r.bot && typeof r.bot === 'object' ? (r.bot as Record<string, unknown>) : null
      if (!bot) return r
      if (isReadOnlyDsh && bot.matterId) {
        return { id: r.id, kind: r.kind, title: r.title, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
          roots: [], error: null, bot: { matterId: bot.matterId, conversationId: bot.conversationId, runtime: bot.runtime,
            assistantId: bot.assistantId, assistantName: bot.assistantName, assistantProfile: bot.assistantProfile,
            prompt: '频道协作事项（只读摘要）', draftVersion: -1, grantId: null, checkout: null, edit: false } }
      }
      const nextBot: Record<string, unknown> = { ...bot }
      let changed = false
      if (nextBot.guiApproval && typeof nextBot.guiApproval === 'object') {
        nextBot.guiApproval = redactGuiApprovalForDsh(nextBot.guiApproval, isReadOnlyDsh)
        changed = true
      }
      if (isReadOnlyDsh && Array.isArray(nextBot.images) && nextBot.images.length > 0) {
        nextBot.images = redactImages(nextBot.images)
        changed = true
      }
      return changed ? { ...r, bot: nextBot } : r
    })
    const privateRounds = new Set(isReadOnlyDsh ? view.rounds.filter(r => (r.bot as Record<string, unknown>)?.matterId).map(r => r.id) : [])
    response.json(redactPaths({
      ...view,
      conversation: { ...conv, draft: draftObj, ...(isReadOnlyDsh ? { matterDrafts: undefined } : {}) },
      structuredInputs: view.structuredInputs.filter(c => !privateRounds.has(String(c.jobId)) && !(isReadOnlyDsh && c.interaction)),
      canvases: view.canvases.filter(c => !privateRounds.has(c.roundId)),
      rounds: roundsRedacted,
    }))
  })
  app.get('/api/bots/:id([0-9a-f]{32})/canvases', (request, response) => {
    requireBotDetail(request)
    const session = ctx.sessionView(request.get('authorization'))
    const items = ctx.bots.canvasesForConversation(request.params.id)
    if (session?.kind === 'dsh' && session.readOnly) {
      const view = ctx.bots.conversation(request.params.id)
      const hidden = new Set(view.rounds.filter(r => (r.bot as Record<string, unknown>)?.matterId).map(r => r.id))
      response.json(redactPaths({ items: items.filter(c => !hidden.has(c.roundId)) }))
      return
    }
    response.json(forEntry(request, { items }))
  })
  app.post('/api/bots', ctx.localRead(async (request,signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    const bodyObj = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    if ((bodyObj.action === 'syncRunSettings' || (bodyObj.action === 'setRunSettings' &&
        (bodyObj.confirmSwitch || bodyObj.choices || bodyObj.permissionOnly))) &&
        (view?.readOnly || (view?.kind !== 'owner' && view?.kind !== 'local'))) {
      throw new WorkbenchError('FORBIDDEN', '请在本机工作台确认话题运行设置。', 403)
    }
    if(view?.kind==='mobile' && bodyObj.action==='setRunSettings'){
      const conv=ctx.bots.conversation(String(bodyObj.id)).conversation
      bodyObj.checkout=(conv.checkout as Record<string,unknown>)?.identity??null
      if(bodyObj.runtime){
        const options=await assistantFeatures(ctx,String(conv.ownerId),String(conv.id),signal)
        const choice=(bodyObj.runtime as Record<string,unknown>).model as Record<string,unknown>
        const found=options.models.find(m=>m.id===choice?.id && m.provider===choice?.provider)
        if(!options.canSwitch || !found)throw new WorkbenchError('CONCURRENT_CHANGE','当前会话不可切换到此模型。',409)
        bodyObj.runtime={...(conv.runtime as Record<string,unknown>),model:{id:found.id,provider:found.provider}}
      }
    }
    if ((bodyObj.action === 'removeChatRound' || bodyObj.action === 'clearChatHistory') && !canManageBots(request))
      throw new WorkbenchError('FORBIDDEN', '请在本机工作台清理聊天记录。', 403)
    if (bodyObj.action === 'memoryContext' || bodyObj.action === 'changeContext')
      return memoryCommand(ctx, request, bodyObj, canManageBots(request))
    const isDraft = bodyObj.action === 'saveDraft'
    requireBotDetail(request)
    if (bodyObj.action === 'clearChatHistory' && ctx.botRounds.isConversationBusy(opaqueId.parse(bodyObj.id)))
      throw new WorkbenchError('CONFLICT', '任务尚未结束，请等待执行完成后再清空。', 409)
    if (bodyObj.action === 'channelIntake') {
      if (!canManageBots(request) || !matterRights(ctx, request).permissions.canCoordinate || extractActor(request).delegatedBy)
        throw new WorkbenchError('FORBIDDEN', '仅可在本机频道办理自己的消息。', 403)
      return ctx.bots.chatView(ctx.bots.intake(request.body))
    }
    if ((bodyObj.action === 'previewAssistantDeletion' || bodyObj.action === 'deleteAssistants') &&
        !canManageBots(request)) {
      throw new WorkbenchError('FORBIDDEN', '只有本机工作台管理者可以批量删除助手。', 403)
    }
    if ((bodyObj.action === 'previewArchivedCleanup' || bodyObj.action === 'deleteArchivedObjects') &&
        !canManageBots(request)) {
      throw new WorkbenchError('FORBIDDEN', '仅本机桌面和本机浏览器可批量清理已归档对象。', 403)
    }
    if (isDraft && view?.kind === 'mobile' && (bodyObj.matterId || bodyObj.newMatter || bodyObj.replyMatterId || bodyObj.recipientIds)) {
      throw new WorkbenchError('FORBIDDEN', '该入口不可操作频道事项草稿。', 403)
    }
    if (bodyObj.action === 'setRunSettings' && bodyObj.guiControl !== undefined) {
      if (view?.kind !== 'owner' && view?.kind !== 'local' && view?.kind !== 'mobile') {
        throw new WorkbenchError(
          'FORBIDDEN',
          '修改会话的 GUI 档位、白名单、传图或录制开关仅限本机桌面（owner）、本机浏览器（local）或授权移动设备，DSH 入口不可修改。',
          403,
        )
      }
    }
    if (bodyObj.action === 'deleteArchivedChannel' && bodyObj.forceRevision !== undefined) {
      const access = workspaceAccess(request)
      if (!access || !canManageBots(request) || entry(request) === 'dsh')
        throw new WorkbenchError('FORBIDDEN', '仅本机工作台管理者可强制删除已归档频道。', 403)
      await access(undefined, 'write')
      if (ctx.botRounds.hasChannelInFlight(identifier.parse(bodyObj.id)))
        throw new WorkbenchError('CONFLICT', '频道仍有任务在执行，请先停止任务再删除。', 409)
    }
    if (bodyObj.action === 'deleteArchivedConversation' && bodyObj.cleanupDelegations === true) {
      if (view?.kind !== 'owner' && view?.kind !== 'local') {
        throw new WorkbenchError(
          'FORBIDDEN',
          '永久清理关联委派调用树与隔离会话仅限本机桌面（owner）或本机浏览器（local），DSH 入口不可执行。',
          403,
        )
      }
    }
    if (bodyObj.action === 'saveChannel') {
      const project = (bodyObj.settings as Record<string, unknown> | undefined)?.mainProjectId
      if (project !== undefined) {
        const access = workspaceAccess(request)
        if (!canManageBots(request) || !access || !matterRights(ctx, request).permissions.canCoordinate || extractActor(request).delegatedBy)
          throw new WorkbenchError('FORBIDDEN', '请在本机频道核对要绑定的工程。', 403)
        if (project !== null) await access(identifier.parse(project), 'read')
      }
    }
    if (bodyObj.action === 'newConversation' && bodyObj.reuseProjectId !== undefined) {
      const access = workspaceAccess(request)
      if (!canManageBots(request) || !access || !matterRights(ctx, request).permissions.canCoordinate || extractActor(request).delegatedBy)
        throw new WorkbenchError('FORBIDDEN', '请在本机频道核对要沿用的主工程。', 403)
      await access(identifier.parse(bodyObj.reuseProjectId), 'read')
    }
    const mobileCap =
      bodyObj.action === 'newConversation' && view?.kind === 'mobile'
        ? ({ capPermission: 'requestEdit' as const })
        : undefined
    const result = isDraft ? ctx.bots.save(request.body) : await ctx.botsAdmin.command(request.body, undefined, mobileCap)
    if (view?.kind === 'mobile') {
      return {selectedId:(result as Record<string,unknown>).selectedId}
    }
    return forEntry(request, ctx.bots.chatView(result))
  }))
  app.post('/api/bots/:id/receipt/:requestId', (request, response) => {
    requireBotDetail(request)
    const withdraw = request.body?.withdraw === undefined ? false
      : parseSecurityConstraintObject({ withdraw: z.boolean() }, request.body, '频道回执操作').withdraw
    if (withdraw && (!canManageBots(request) || extractActor(request).delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '请在本机有管理权限的频道核对并撤回。', 403)
    const receipt = ctx.bots.receipt(request.params.id, request.params.requestId, withdraw)
    const session = ctx.sessionView(request.get('authorization'))
    if (session?.kind === 'mobile') {
      const job = receipt.job
      const own = job && (job.bot as Record<string, unknown>)?.submittedByDeviceId === session.deviceId
      response.json(
        own
          ? { state: 'accepted', job: { id: job.id, status: job.status } }
          : { state: receipt.state === 'pending' && !('canWithdraw' in receipt) ? 'pending' : 'missing' },
      )
      return
    }
    response.json(forEntry(request, receipt))
  })
  const localOwner = (request: Request) => ctx.sessionView(request.get('authorization'))?.kind === 'owner'
  app.get('/api/bots/:id/home-workspace', ctx.localRead(async (request) => {
    const access = workspaceAccess(request)
    return access ? ctx.botRounds.homeWorkspace(request.params.id,
      typeof request.query.home === 'string' ? request.query.home : undefined, access, localOwner(request)) : null
  }))
  app.post('/api/bots/:id/home-workspace/verify', ctx.localRead(async request => {
    const access = workspaceAccess(request)
    if (!access || request.get('x-yss-project-role') === 'view') throw new WorkbenchError('FORBIDDEN','请由本机管理者运行受控验证。',403)
    const input = parseSecurityConstraintObject({
      action:z.enum(['list','run','stop']), projectId:identifier, homeId:identifier, scopeVersion:digest,
      verifierId:identifier.optional(), configDigest:digest.optional(), checkout:digest.optional(),
    }, request.body, '成员仓验证')
    const conversationId = identifier.parse(request.params.id)
    return ctx.botDelegation.trees.verifyHome({ ...input, conversationId }, async () => {
      const preview = await ctx.botRounds.homeWorkspace(conversationId,undefined,access,localOwner(request))
      const home = preview?.homes.find(h => !h.localOnly && h.id === input.homeId)
      const choices = home?.members.filter(m => !m.reason).flatMap(m => m.choices).filter(c =>
        c.projectId === input.projectId && c.active && !c.pending && !c.denied && c.source !== 'manual' &&
        c.scope === 'default' && c.disposition !== 'removed' && c.disposition !== 'archived')
      if (!preview || preview.scopeVersion !== input.scopeVersion || choices?.length !== 1)
        throw new WorkbenchError('FORBIDDEN','请选择一个仍有完整读取资格的 Home 成员仓。',403)
      await access(input.projectId,'read')
      return choices[0]!.root
    })
  }))
  app.post('/api/bots/:id/channel-selection', ctx.localRead(async request => {
    requireBotDetail(request)
    if (!matterRights(ctx, request).permissions.canManage)
      throw new WorkbenchError('FORBIDDEN', '请在本机频道核对接收范围。', 403)
    const body = parseSecurityConstraintObject({
      version: z.int().nonnegative(), service: z.string().length(64),
      intakeId: identifier.optional(), once: z.boolean().optional(),
      receivers: z.record(identifier, z.string().length(64)).optional(),
    }, request.body, '频道选人')
    const cancel = new AbortController()
    request.res?.once('close', () => { if (!request.res?.writableEnded) cancel.abort() })
    const { id, kind, member, automatic, scope } = await ctx.botRounds.selectMember(request.params.id, body.version, body.service, cancel.signal, body)
    return { id, kind, member, automatic, scope }
  }))
  app.post('/api/bots/:id/consultation-resume', ctx.localRead(async request => {
    requireBotDetail(request)
    if (!matterRights(ctx, request).permissions.canManage)
      throw new WorkbenchError('FORBIDDEN', '请在本机核对等待成员。', 403)
    const { root, member } = parseSecurityConstraintObject({ root: identifier, member: identifier }, request.body, '继续等待项')
    return forEntry(request, await ctx.botRounds.resumeWaitingMember(request.params.id, root, member))
  }))
  app.post('/api/bots/:id/consultation-retry', ctx.localRead(async request => {
    requireBotDetail(request)
    if (!matterRights(ctx, request).permissions.canManage)
      throw new WorkbenchError('FORBIDDEN', '请在本机核对原答复。', 403)
    const { root, member, previous, images } = parseSecurityConstraintObject({
      root: identifier, member: identifier, previous: identifier, images: z.array(identifier).max(6).default([]),
    }, request.body, '单人补答')
    return forEntry(request, await ctx.botRounds.retryMember(request.params.id, root, member, previous, images))
  }))
  app.post('/api/bots/:id/rounds', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    const isMobile = view?.kind === 'mobile'
    requireBotDetail(request)
    const refs = request.body?.composerReferences
    if (Array.isArray(refs) && refs.some(r => r?.kind === 'history' || r?.kind === 'ignore_memory')) {
      if (extractActor(request).delegatedBy || (view?.kind !== 'owner' && view?.kind !== 'local'))
        throw new WorkbenchError('FORBIDDEN', '请在本机普通单聊中使用历史资料。', 403)
      const pid = (ctx.bots.conversation(request.params.id).conversation.checkout as { projectId?: string } | null)?.projectId
      if (pid) await checkProjectAccess(ctx, request, pid, 'read')
    }
    let body = request.body
    if (isMobile && body?.mobileUpload !== undefined) {
      if (
        !/^[a-f0-9]{32}$/.test(body.requestId) ||
        body.requestId !== request.get('x-yss-mobile-request-id') ||
        body.mobileImage !== undefined
      )
        throw new WorkbenchError('INVALID_INPUT', '请核对上传原请求。', 400)
      const receipt = ctx.bots.receipt(request.params.id, body.requestId)
      const result = ctx.mobileControl.uploads.resolve(view.deviceId, request.params.id, body, receipt.job)
      if (result.accepted) return forEntry(request, result.accepted)
      body = result.body
    }
    const { record, policy } = await boardTurn(request, body?.prompt, canManageBots(request) ? board : undefined)
    if (policy) body = { ...body, turnPolicy: policy }
    const job = await ctx.botRounds.start(request.params.id, body, {
      ...roundEntry(ctx,request), readonlyTaskProjects: record?.readonlyTaskProjects,
      homeOwner: localOwner(request),
      workspaceAccess: workspaceAccess(request),
      manageAudience: !!(body?.audience || body?.deliveryTags || body?.approvedOpinions) && matterRights(ctx, request).permissions.canManage,
    }).catch(error => { record?.release(); throw error })
    if (typeof job.id === 'string') record?.record(job.id)
    record?.release()
    if (isMobile && typeof job.id === 'string') {
      ctx.mobileControl.trackDeviceInFlightJob(view.deviceId, job.id)
    }
    return forEntry(request, job)
  }))
  app.post('/api/bots/:id/rounds/:job/verifications/:item/retry', ctx.localRead(async request => {
    requireBotDetail(request)
    const access = workspaceAccess(request)
    if (!access) throw new WorkbenchError('FORBIDDEN', '仅本机个人会话可补充验证。', 403)
    const { requestId } = parseSecurityConstraintObject({ requestId: identifier }, request.body, '补验请求')
    const job = await ctx.botRounds.retryVerification(request.params.id, request.params.job,
      identifier.parse(request.params.item), requestId, access)
    return forEntry(request, job)
  }))
  app.post('/api/bots/:id/rounds/:job/guide', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    const isMobile = view?.kind === 'mobile'
    requireBotDetail(request)
    if (view?.kind === 'dsh' && view.readOnly) throw new WorkbenchError('FORBIDDEN', '只读入口不能引导或中止任务。', 403)
    if ((request.body?.composerDraftVersion !== undefined || request.body?.expectedQueuedRevision !== undefined) && (isMobile || !canManageBots(request) || extractActor(request).delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '当前入口不可发送运行中补充。', 403)
    const result = await ctx.botRounds.guide(request.params.id, request.params.job, request.body, {
      lookupOnly: request.query.receipt === '1',
      allowDeferredReply: request.body?.sendAfterReply === true && canManageBots(request),
      recheckMobile: executionCheck(request),
      clientScope: isMobile ? 'mobile' : 'desktop',
      deviceId: isMobile ? view.deviceId : 'desktop',
      deviceName: isMobile ? view.deviceName : '桌面端',
      homeOwner: view?.kind === 'owner',
      workspaceAccess: workspaceAccess(request),
    })
    if (isMobile && result.newJobId) {
      ctx.mobileControl.trackDeviceInFlightJob(view.deviceId, result.newJobId)
    }
    return forEntry(request, result)
  }))
  app.get('/api/bots/:id/rounds/:job/trace', (request, response) => {
    requireBotDetail(request)
    const view = ctx.sessionView(request.get('authorization'))
    const isDshReadonly = Boolean(view?.kind === 'dsh' && view.readOnly)
    if (isDshReadonly && ctx.bots.conversation(request.params.id, true).rounds
      .some(r => r.id === request.params.job && (r.bot as Record<string, unknown>)?.matterId)) {
      throw new WorkbenchError('FORBIDDEN', '当前入口仅可查看协作摘要。', 403)
    }
    response.json(forEntry(request, ctx.botRounds.trace(
      request.params.id,
      request.params.job,
      isDshReadonly
        ? { restricted: true, reason: '当前处于 DSH 只读会话，已隐藏原始截图、点击落点、轨迹视频与本机绝对路径。' }
        : undefined,
    )))
  })
  app.get('/api/bots/:id/rounds/:job/mobile-result', (request,response)=>{
    requireBotDetail(request)
    const offset=Number(request.query.offset??0)
    if(ctx.sessionView(request.get('authorization'))?.kind!=='mobile'||!Number.isSafeInteger(offset)||offset<0)
      throw new WorkbenchError('INVALID_INPUT','正文位置无效。',400)
    const {id,job}=request.params
    response.set('Cache-Control','no-store').json(mobileSelections(ctx,id,job,offset))
  })
  app.get('/api/bots/:id/rounds/:job/evidence', ctx.localRead(async request => {
    requireBotDetail(request)
    const { id, job } = request.params
    const details = request.query.view === 'changes'
    const access = workspaceAccess(request)
    if (details && !access) throw new WorkbenchError('FORBIDDEN', '当前入口无法查看原轮文件。', 403)
    // Omitting the view must not grant access to unfiltered paths or saved previews.
    return forEntry(request, await ctx.botRounds.reviewEvidence(id, job, access, details))
  }))
  app.get('/api/bots/:id/rounds/:job/messages', ctx.localRead(async (request, signal) => {
    requireBotDetail(request)
    return forEntry(request, await ctx.bots.messages(request.params.id, request.params.job, request.query, signal))
  }))
}
