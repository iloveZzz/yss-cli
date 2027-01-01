import type { EngineeringService } from '../../../kernel/storage/engineering-worker.js'
import type { Express, Request } from 'express'
import { creationAccess, interactiveWorkspaceAccess } from '../project-access.js'
import { requireBotDetail } from './bot-projection.js'
import { matterRights } from './bot-matters.js'
import { previewBotAssistant } from '../../../contexts/bot-cognition/index.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext, ServerContext } from '../context.js'

function extractSetupActor(request: Request, ctx: BotsRoutesContext) {
  const view = ctx.sessionView(request.get('authorization'))
  const delegatedBy = typeof request.get('x-yss-delegated-by') === 'string' && request.get('x-yss-delegated-by')!.trim()
    ? request.get('x-yss-delegated-by')!.trim()
    : null
  const allowedHeader = request.get('x-yss-allowed-projects')
  const allowedProjectIds = typeof allowedHeader === 'string' && allowedHeader.trim()
    ? new Set(allowedHeader.split(',').map(s => s.trim()).filter(Boolean))
    : null
  const localOwner = !!view && ['owner', 'local'].includes(view.kind) && !view.specId && !view.jobId && !view.readOnly && !delegatedBy
  return {
    canGrantPrototypePreview: localOwner,
    canChangeAssistantControls: localOwner,
    viewKind: view?.kind === 'mobile' ? 'local' : view?.kind,
    readOnly: Boolean(view?.readOnly),
    delegatedBy,
    allowedProjectIds,
    dshReadOnly: Boolean(view?.kind === 'dsh' && view.readOnly),
  }
}

export function registerBotConversationalSetupRoutes(app: Express, ctx: ServerContext, engineering:EngineeringService): void {
  app.post('/api/bots/assistant-draft/preview', ctx.localRead(async (request, signal) => {
    const actor = extractSetupActor(request, ctx)
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '此会话无法调用助手草稿的模型。', 403)
    }
    return previewBotAssistant(ctx.agentRuntimes, ctx.dataDir, request.body, signal)
  }))

  // === FR-04.1: System-level "用对话搭建" Setup Guide Session (403 for DSH read-only & delegatedBy) ===
  app.get('/api/bots/setup-guide', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    return ctx.setupGuide.getView(actor, request.query.view === 'templates' ? 'templates' : 'guide')
  }))

  app.post('/api/bots/setup-guide/draft', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    response.json(ctx.setupGuide.saveDraft(request.body, actor))
  })

  app.post('/api/bots/setup-guide/runtime', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    response.json(ctx.setupGuide.setRuntime(request.body, actor, request.query.view === 'templates' ? 'templates' : 'guide'))
  })

  app.post('/api/bots/setup-guide/send', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    return ctx.setupGuide.send(request.body, actor)
  }))

  app.post('/api/bots/setup-guide/stop', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const stalled = ctx.health.snapshot().status === 'stalled'
    response.json(ctx.setupGuide.stop(stalled, actor))
  })

  app.post('/api/bots/setup-guide/reset', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const mode = body.mode === 'clear' ? 'clear' : 'new'
    response.json(ctx.setupGuide.clearOrReset(mode, actor))
  })

  // === FR-02 & FR-03: Controlled Setup Inspect, Scenario Catalog & Declarative Batch Setup Proposals ===
  app.get('/api/bots/setup/scenarios', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId.trim()
      ? request.query.projectId.trim()
      : null
    return ctx.setupScenarios.getCatalog({ projectId }, {
      ...actor, canViewProjectPaths: !!interactiveWorkspaceAccess(ctx,request) &&
        request.get('x-yss-project-role') !== 'view' && request.get('x-yss-allowed-projects') === undefined,
    })
  }))

  app.post('/api/bots/setup/scenarios/:id/skills', ctx.localRead(async request =>
    ctx.setupScenarios.previewChannelSkills(request.params.id, request.body, extractSetupActor(request, ctx)),
  ))

  const projects = ctx.conversationalSetup.projects
  app.post('/api/bots/setup/project-readiness', ctx.localRead(async (request, signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view || !['local', 'owner'].includes(view.kind) || view.specId || view.jobId || extractSetupActor(request, ctx).delegatedBy)
      throw new WorkbenchError('FORBIDDEN', '请在本机工作台检查工程。', 403)
    const items=await projects.preview(request.body?.projectIds,creationAccess(ctx,request))
    const eligible=!!interactiveWorkspaceAccess(ctx,request) && request.get('x-yss-project-role')!=='view' &&
      request.get('x-yss-allowed-projects')===undefined
    return {items:await ctx.botsAdmin.scenarioProjects.describe(items,engineering,signal,eligible,request.body?.profile)}
  }))

  function preparationAccess(request:Request) {
    const access=interactiveWorkspaceAccess(ctx,request)
    if(!access || request.get('x-yss-allowed-projects')!==undefined || request.get('x-yss-project-role')==='view')
      throw new WorkbenchError('FORBIDDEN','请在本机工作台核对已准备工程。',403)
    return access
  }

  app.post('/api/bots/setup/scenarios/:id/instantiate', ctx.localRead(async (request) => {
    const { content, ...creation } = projects.request(request.body, creationAccess(ctx, request))
    const run = async () => {
      if(content.preparationId) {
        const session=ctx.setupGuide.activeSelection(extractSetupActor(request,ctx)).id
        const access=preparationAccess(request)
        const replay=content.idempotencyKey && ctx.conversationalSetup.listProposalsForConversation(session).some(p=>
          p.scenarioRequest?.key===content.idempotencyKey && p.status==='applied')
        if (!replay) await ctx.botsAdmin.scenarioProjects.verifyBinding(opaqueId.parse(content.preparationId),session,
          ctx.specGovernance,access,{scenarioId:request.params.id,input:content})
      }
      return ctx.setupScenarios.instantiate(request.params.id, content,
      { ...extractSetupActor(request, ctx), ...creation }, { stalled: ctx.health.snapshot().status === 'stalled' })
    }
    return typeof content.idempotencyKey === 'string'
      ? projects.serial('scenario:' + content.idempotencyKey.trim(), run) : run()
  }))

  app.get('/api/bots/setup/inspect', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    const scope = request.query.scope === 'assistant' || request.query.scope === 'channel' ? request.query.scope : 'overview'
    const id = typeof request.query.id === 'string' && request.query.id.trim() ? request.query.id.trim() : undefined
    const name = typeof request.query.name === 'string' && request.query.name.trim() ? request.query.name.trim() : undefined
    return ctx.conversationalSetup.inspectBotSetup({ scope, id, name }, actor)
  }))

  app.post('/api/bots/setup/proposals/dry-run', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    if (actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止校验或提交配置提案。', 403)
    }
    const proposal = typeof request.query.proposalId === 'string'
      ? ctx.conversationalSetup.getProposal(request.query.proposalId)
      : undefined
    return ctx.conversationalSetup.dryRunProposal(request.body, {
      actor,
      guideProposal: proposal,
    })
  }))

  app.get('/api/bots/setup/proposals/:id', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止查看个人工作台配置提案卡。', 403)
    }
    const proposal = ctx.conversationalSetup.getProposal(opaqueId.parse(request.params.id))
    if (actor.dshReadOnly && proposal.sessionKind === 'setup_guide') {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止查阅系统搭建引导会话内容。', 403)
    }
    response.json(proposal)
  })

  app.post('/api/bots/setup/proposals/:id/apply', ctx.localRead(async (request) => {
    const { content, ...creation } = projects.request(request.body, creationAccess(ctx, request))
    const proposal=ctx.conversationalSetup.getProposal(opaqueId.parse(request.params.id))
    const prep=proposal.scenarioRequest?.preparationId
    if (prep && proposal.status!=='applied') {
      const ids=await ctx.botsAdmin.scenarioProjects.verifyBinding(prep,proposal.conversationId,ctx.specGovernance,preparationAccess(request))
      const prepare=creation.prepareProjects
      creation.prepareProjects=async (actual,guard,checkout)=>{
        if (actual.length!==ids.length || actual.some(id=>!ids.includes(id))) throw new WorkbenchError('CONFLICT','提案与已准备工程不一致。',409)
        return prepare(actual,guard,checkout)
      }
    }
    return ctx.conversationalSetup.applyProposal(proposal.id, content,
      { ...extractSetupActor(request, ctx), ...creation })
  }))

  app.post('/api/bots/setup/proposals/:id/dismiss', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const out = ctx.conversationalSetup.dismissProposal(opaqueId.parse(request.params.id), request.body, actor)
    response.json(out)
  })

  app.post('/api/bots/setup/proposals/:id/retry-receipt', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const out = ctx.conversationalSetup.retryDismissReceipt(opaqueId.parse(request.params.id), actor)
    response.json(out)
  })

  app.post('/api/bots/mobile-clarifications/:id', (request, response) => {
    requireBotDetail(request)
    const view = ctx.sessionView(request.get('authorization'))
    const card = ctx.structuredInputs.get(opaqueId.parse(request.params.id))
    const {conversationId, jobId, updatedAt, value} = request.body ?? {}
    if (view?.kind!=='mobile' || card.sessionKind!=='conversation' ||
        (card.interaction && (card.interaction.purpose!=='clarify' || card.interaction.spec ||
         card.interaction.prototypeHtml || value?.source!=='selection'))) {
      throw new WorkbenchError('FORBIDDEN','请回到桌面原话题办理。',403)
    }
    if (card.status!=='pending' || conversationId!==card.conversationId || jobId!==card.jobId || updatedAt!==card.updatedAt)
      throw new WorkbenchError('CONFLICT','原题已变更，请核对最新卡片。',409)
    const original = ctx.bots.conversation(card.conversationId)
    const round = original.rounds.find(r=>r.id===jobId)
    if (original.conversation.delegationIsolated || original.conversation.archived ||
        round?.status!=='waitingInput' || (round.bot as Record<string,unknown>)?.homeWorkspace)
      throw new WorkbenchError('CONFLICT','原轮已变更或不允许手机办理。',409)
    if ((card.cardType==='choice' && !(Array.isArray(value)?value:[value]).every(v=>card.options.some(o=>o.label===v))) ||
        (card.cardType==='confirm' && !card.confirmActions.includes(value)))
      throw new WorkbenchError('INVALID_INPUT','请重新核对可选答案。',400)
    const result = ctx.structuredInputs.submit(card.id,{value},{resolvedBy:'移动端（'+view.deviceName+'）'})
    response.json({id:result.id, state:result.status, summary:result.readableSummary})
  })

  // Skill materials must never leak through the per-card endpoint to a restricted client.
  app.use('/api/bots/structured-inputs/:id', (request, _response, next) => {
    requireBotDetail(request)
    const session = ctx.sessionView(request.get('authorization'))
    const card = ctx.structuredInputs.get(opaqueId.parse(request.params.id))
    if (card.interaction && (session?.kind === 'mobile' || (session?.kind === 'dsh' && (session.readOnly || card.matterId)))) {
      throw new WorkbenchError('FORBIDDEN', '请回到有权的桌面原话题办理技能答复。', 403)
    }
    next()
  })
  // === FR-05: Structured Interactive Input Cards ===
  app.get('/api/bots/structured-inputs/:id', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止查看个人结构化收集卡。', 403)
    }
    const card = ctx.structuredInputs.get(opaqueId.parse(request.params.id))
    if (actor.dshReadOnly && card.sessionKind === 'setup_guide') {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止查阅系统搭建引导收集卡。', 403)
    }
    response.json({ ...card, scopeIssue: ctx.structuredInputs.channelScopeIssue(card) })
  })

  app.post('/api/bots/structured-inputs/:id/stop-waiting', (request, response) => {
    if (!matterRights(ctx, request).permissions.canManage)
      throw new WorkbenchError('FORBIDDEN', '请在本机原频道处理待答轮次。', 403)
    const card = ctx.structuredInputs.get(opaqueId.parse(request.params.id))
    const job = ctx.jobLedger.readJob(card.jobId, true)
    // Compare and stop synchronously. A late click must never cancel a resumed or different turn.
    if (card.jobId !== request.body?.jobId || card.conversationId !== request.body?.conversationId ||
        card.updatedAt !== request.body?.updatedAt || job.kind !== 'botRound' || job.status !== 'waitingInput' ||
        (job.bot as Record<string, unknown> | undefined)?.conversationId !== card.conversationId ||
        !ctx.structuredInputs.channelScopeIssue(card))
      throw new WorkbenchError('CONCURRENT_CHANGE', '待答状态或接收范围已更新，未停止本轮。请核对最新状态。', 409)
    const result = ctx.botRounds.cancelJob(card.jobId)
    if (result.status !== 'stopping')
      throw new WorkbenchError('CONFLICT', '未能确认本轮停止，请核对原任务状态。', 409)
    response.json(ctx.structuredInputs.get(card.id))
  })

  app.post('/api/bots/structured-inputs/:id/submit', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const card = ctx.structuredInputs.submit(opaqueId.parse(request.params.id), request.body, actor)
    response.json(card)
  })

  app.post('/api/bots/structured-inputs/:id/cancel', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const card = ctx.structuredInputs.cancel(opaqueId.parse(request.params.id), request.body, actor)
    response.json(card)
  })

  app.post('/api/bots/structured-inputs/:id/revise', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const session = ctx.sessionView(request.get('authorization'))
    if (actor.delegatedBy || actor.readOnly || !session || session.kind === 'mobile' || session.kind === 'dsh') {
      throw new WorkbenchError('FORBIDDEN', '请在有权的桌面或 Web 原话题修订。', 403)
    }
    const card = ctx.structuredInputs.get(opaqueId.parse(request.params.id))
    const view = ctx.bots.conversation(card.conversationId)
    if (view.conversation.archived || view.contextSession.invalidatedNeedsFresh ||
      !view.rounds.some(r => r.id === card.jobId) ||
      view.rounds.some(r => ['queued','running','waitingInput','stopping'].includes(String(r.status)))) {
      throw new WorkbenchError('CONFLICT', '话题已变更或仍有执行中的任务，请刷新后再修订。', 409)
    }
    response.json(ctx.structuredInputs.revise(card.id, request.body))
  })

  app.post('/api/bots/structured-inputs/:id/retry', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const card = ctx.structuredInputs.retryDelivery(opaqueId.parse(request.params.id), actor)
    response.json(card)
  })

  // === FR-06.1: Config History Snapshots & Rollback ===
  // Snapshots may include instructions and assignments for multiple projects.
  app.use('/api/bots/:targetKind(assistants|channels)/:id/history', (request, response, next) => {
    requireBotDetail(request)
    response.set('Cache-Control', 'no-store')
    next()
  })
  app.get('/api/bots/:targetKind(assistants|channels)/:id/history', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const targetKind = request.params.targetKind === 'channels' ? 'channel' : 'assistant'
    const targetId = identifier.parse(request.params.id)
    response.json({ items: ctx.conversationalSetup.listConfigSnapshots(targetKind, targetId, actor) })
  })

  app.delete('/api/bots/:targetKind(assistants|channels)/:id/history/:snapshotId', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const targetKind = request.params.targetKind === 'channels' ? 'channel' : 'assistant'
    const targetId = identifier.parse(request.params.id)
    const snapshotId = opaqueId.parse(request.params.snapshotId)
    ctx.conversationalSetup.deleteConfigSnapshot(targetKind, targetId, snapshotId, actor)
    response.status(204).end()
  })

  app.get('/api/bots/:targetKind(assistants|channels)/:id/history/:snapshotId/preview', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const targetKind = request.params.targetKind === 'channels' ? 'channel' : 'assistant'
    const targetId = identifier.parse(request.params.id)
    const snapshotId = opaqueId.parse(request.params.snapshotId)
    response.json(ctx.conversationalSetup.previewRollback(targetKind, targetId, snapshotId, actor))
  })

  app.post('/api/bots/:targetKind(assistants|channels)/:id/history/:snapshotId/rollback', (request, response) => {
    const actor = extractSetupActor(request, ctx)
    const targetKind = request.params.targetKind === 'channels' ? 'channel' : 'assistant'
    const targetId = identifier.parse(request.params.id)
    const snapshotId = opaqueId.parse(request.params.snapshotId)
    const out = ctx.conversationalSetup.executeRollback(targetKind, targetId, snapshotId, request.body, actor)
    response.json(out)
  })

  // === FR-06.2: Effective Context & Capability Boundaries Transparent Panel ===
  app.get('/api/bots/assistants/:id/effective-context', ctx.localRead(async (request) => {
    const actor = extractSetupActor(request, ctx)
    const assistantId = identifier.parse(request.params.id)
    return ctx.conversationalSetup.getEffectiveContextPreview(assistantId, actor)
  }))
}
