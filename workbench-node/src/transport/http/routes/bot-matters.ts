import { deliveryIdentity, experienceItems, matterFeedback } from '../../../protocol/contracts/bot-matter-experience.js'
import { registerDirectRoutes } from './bot-direct.js'
import { channelActivity } from '../../../protocol/contracts/bot-channel-activity.js'
import { requiredRecipients } from '../../../contexts/bot-cognition/index.js'
import type { Express, Request } from 'express'
import { z } from 'zod'
import { parseSecurityConstraintObject, wireObject } from '../../../protocol/wire.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { audienceChoice, transferParts, type ChannelMatter } from '../../../protocol/contracts/bot-matter.js'
import type { BotsRoutesContext } from '../context.js'
import { redactPaths } from './bot-projection.js'
import { resolveDelegationAccess, visibleDelegationAccess } from './bot-delegation.js'

export function matterRights(ctx: BotsRoutesContext, req: Request) {
  const access = resolveDelegationAccess(ctx, req)
  const session = ctx.sessionView(req.get('authorization'))
  if (!session || session.kind === 'mobile' || session.specId || session.jobId) {
    throw new WorkbenchError('FORBIDDEN', '此入口没有频道事项权限。', 403)
  }
  const canCoordinate = !access.readOnly && !access.delegatedBy && !access.allowedProjectIds
  const canManage = canCoordinate && (access.kind === 'local' || access.kind === 'owner')
  return { access, permissions: { canCoordinate, canManage } }
}

function project(item: ChannelMatter, { permissions }: ReturnType<typeof matterRights>): ChannelMatter {
  if (permissions.canManage) return item
  item = { ...item, preparation: undefined, repairSource: undefined, ruleDecisions: undefined, observations: undefined, isolation: undefined, specSource: undefined, ruleQuestion: undefined, subscribed: undefined, audience: undefined, home: undefined, related: undefined, writeHolds: undefined, revokedRecipientIds: undefined,
    goal: item.repairSource ? '核对交付反馈并独立复验' : item.goal,
    tasks: item.tasks.map(t => ({ ...t, upstreamSnapshotIds: undefined,
      validation: t.validation && { ...t.validation, snapshot: undefined } })),
    receipts: item.receipts.map(r => ({ ...r, transfers: undefined })),
    rounds: item.rounds.map(r => ({ ...r, pendingPaths: undefined, automation: undefined })),
    history: item.history.filter(h => !['observe', 'transferReceipt', 'reviewWrites', 'pauseWrites', 'proposeSource', 'replaceSource', 'keepSource', 'requireSources'].includes(h.action)),
    scopes: item.scopes.map(s => ({ ...s, completedPaths: undefined })), sourceChange: undefined, checks: item.checks.map(c => ({ ...c, requiredSources: undefined })), verifiedLabels: [], candidates: [], proposedGoal: undefined, originalGoal: undefined,
    evidence: item.evidence.map(e => ({ ...e, combination:undefined, files: undefined, unavailable: e.unavailable?.length ? ['请在本机核对'] : [] })) }
  if (permissions.canCoordinate) return redactPaths(item)
  // Never attach raw briefs, private history, approval payloads, evidence, or isolated conversation IDs to summaries.
  return redactPaths({
    ...item, plan: undefined, displayTitle: undefined, goal: '频道协作事项', sourceRequestId: 'redacted',
    final: null, nextStep: '请由有权的办理者在原频道核对。', blockers: [], history: [],
    scopes: [], invitations: [], tasks: [], rounds: [], receipts: [], checks: [], evidence: [],
    versions: {}, versionDependencies: {}, deliveries: [], changedFiles: [], recipientIds: [], unavailableMemberIds: [],
    budget: { ...item.budget, blockReason: null },
  })
}

const delivery = { matterId:opaqueId, deliveryId:z.string().regex(/^[a-f0-9]{64}$/) }
const feedback = { ...delivery, requestId:identifier, note:matterFeedback.shape.note }
function experienceCommand(input:unknown) {
  const { action } = wireObject({ action:z.enum(['status','start','stop','record','repair']) }).parse(input)
  switch (action) {
    case 'stop': return parseSecurityConstraintObject({ ...delivery,action:z.literal(action),instanceId:opaqueId },input,'停止体验')
    case 'record': return parseSecurityConstraintObject({ ...feedback,action:z.literal(action) },input,'记录反馈')
    case 'repair': return parseSecurityConstraintObject({ ...feedback,action:z.literal(action),audience:audienceChoice.optional() },input,'反馈修复')
    default: return parseSecurityConstraintObject({ ...delivery,action:z.literal(action) },input,'本机体验')
  }
}

function localSession(ctx:BotsRoutesContext, auth:string | undefined) {
  return () => {
    const view = ctx.sessionView(auth)
    return !!view && (view.kind === 'local' || view.kind === 'owner') && !view.readOnly && !view.specId &&
      !view.jobId && ctx.activeStream(auth,true)
  }
}

export function registerMatterRoutes(app: Express, ctx: BotsRoutesContext) {
  registerDirectRoutes(app, ctx, req => matterRights(ctx, req).permissions.canManage)
  const scoped = '/api/bots/conversations/:conversationId([0-9a-f]{32})/matters'
  const runtime = ctx.botMatters
  // A deliberately narrow projection. No matter commands, private briefs or writable desktop model.
  app.get('/api/bots/mobile-matters', ctx.localRead(async req => {
    const access = resolveDelegationAccess(ctx, req)
    if (access.kind !== 'mobile' || access.delegatedBy || access.allowedProjectIds)
      throw new WorkbenchError('FORBIDDEN','仅限已配对设备查看原事项。',403)
    return redactPaths({items:runtime.service.list().map(m=>({
      id:m.id, conversationId:m.conversationId, channelId:m.channelId, projectId:m.projectId, goal:m.repairSource ? '核对交付反馈并独立复验' : m.goal,
      version:m.version, status:m.status, hostId:m.hostId, nextStep:m.nextStep, blockers:m.blockers, updatedAt:m.updatedAt,
      rounds:m.rounds.map(({jobId,assistantId,status,projectId,summary,reason,delegationId})=>
        ({jobId,assistantId,status,projectId,summary,reason,delegationId})),
      tasks:m.tasks.map(({id,title,status,calleeAssistantId,projectId,reason,summary})=>
        ({id,title,status,calleeAssistantId,projectId,reason,summary})),
      evidence:m.evidence.map(({expected,actual,passed,source,environment,steps,versions,uncovered,stale,at})=>
        ({expected,actual,passed,source,environment,steps,versions,uncovered,stale,at})),
      deliveries:m.deliveries, final:m.final, changedFiles:m.changedFiles,
    }))})
  }))
  const revisions = scoped + '/:matterId([0-9a-f]{32})/spec-revision'
  app.get(revisions, ctx.localRead(async req => {
    if (!matterRights(ctx, req).permissions.canManage) throw new WorkbenchError('FORBIDDEN', '没有查看规格差异的权限。', 403)
    return runtime.specRevision(req.params.conversationId, req.params.matterId)
  }))
  app.post(revisions, ctx.localRead(async req => {
    if (!matterRights(ctx, req).permissions.canManage) throw new WorkbenchError('FORBIDDEN', '没有订阅权限。', 403)
    const update = wireObject({ version: z.int().positive(), enabled: z.boolean() }).parse(req.body)
    return runtime.specRevision(req.params.conversationId, req.params.matterId, update)
  }))
  app.get(scoped + '/homes', ctx.localRead(async req => {
    if (!matterRights(ctx, req).permissions.canManage) throw new WorkbenchError('FORBIDDEN', '请在本机核对工程。', 403)
    return { homes: await runtime.homes(identifier.parse(req.params.conversationId)) }
  }))
  app.get(['/api/bots/matters', scoped], ctx.localRead(async req => {
    const auth = matterRights(ctx, req)
    const id = req.params.conversationId
    const { permissions } = auth
    const access = auth.access.delegatedBy ? await visibleDelegationAccess(ctx, req) : auth.access
    if (id && permissions.canCoordinate && ctx.health.snapshot().status !== 'stalled') {
      await runtime.refreshOrigins(id)
      if (ctx.health.snapshot().status !== 'stalled') runtime.reconcile(id)
    }
    const pid = access.allowedProjectIds
    const onlyActivity = !id && req.query.activity === 'only'
    const visible = onlyActivity ? [] : runtime.service.list(id).filter(m => {
      if (!id && req.query.history !== 'include' && ['completed', 'terminated'].includes(m.status)) return false
      if (access.delegatedBy && !pid?.has(m.projectId)) return false
      if (!pid) return true
      return [m.projectId, ...m.scopes.map(s => s.projectId), ...m.tasks.map(t => t.projectId),
        ...m.evidence.map(e => e.projectId), ...m.deliveries.flatMap(d => d.projectIds)].every(project => !project || pid.has(project))
    })
    const receipt = id && req.query.requestId && permissions.canCoordinate
      ? runtime.receipt(id, identifier.parse(req.query.requestId)) : undefined
    const activity = permissions.canCoordinate && !pid && !access.delegatedBy && (onlyActivity || req.query.activity === 'include')
      ? id || onlyActivity ? runtime.service.activity(permissions.canManage) : channelActivity(visible, permissions.canManage)
      : undefined
    const projectsByAssistant = id && permissions.canManage ? await runtime.projects(id) : []
    const capabilities = id && permissions.canManage && !access.delegatedBy && !pid
      ? await runtime.capabilities.preview(runtime.context(id, true), undefined, true).catch(() => undefined) : undefined
    return {
      capabilities,
      ...(activity ? { activity } : {}),
      permissions, matters: visible.map(m => project(m, auth)), projectsByAssistant, ...(receipt ? { receipt } : {}),
    }
  }))

  app.post(scoped + '/experience', ctx.localRead(async req => {
    const { access, permissions } = matterRights(ctx,req)
    const auth = req.get('authorization')
    if (!auth || !permissions.canManage) throw new WorkbenchError('FORBIDDEN','请在有权限的本机回执中办理。',403)
    const body = experienceCommand(req.body)
    const m = runtime.service.require(body.matterId)
    if (m.conversationId !== req.params.conversationId) throw new WorkbenchError('NOT_FOUND','未找到此对话的事项。',404)
    const operator = access.kind === 'owner' ? '本机工作台所有者' : '本机授权用户'
    return runtime.experience.command(m,body.deliveryId,body,sha256(auth),operator,localSession(ctx,auth))
  }))

  app.post(scoped + '/isolation', ctx.localRead(async req => {
    if (!matterRights(ctx,req).permissions.canManage) throw new WorkbenchError('FORBIDDEN','需要本机管理权限。',403)
    const body = wireObject({ matterId:opaqueId, action:z.enum(['preview','heartbeat','artifacts','experience']), grantId:identifier.optional(),
      deliveryId:delivery.deliveryId.optional() }).parse(req.body)
    const m = runtime.service.require(body.matterId)
    if (m.conversationId !== req.params.conversationId) throw new WorkbenchError('NOT_FOUND','未找到此对话的事项。',404)
    if (body.action === 'preview') return runtime.isolation.preview(m)
    const deliveryId = deliveryIdentity(m)
    const active = localSession(ctx,req.get('authorization'))
    if (body.action === 'artifacts' || body.action === 'experience') {
      if (!deliveryId || (m.isolation?.application || body.deliveryId) && deliveryId !== body.deliveryId)
        throw new WorkbenchError('CONFLICT','取回版本不一致，请从原回执重新核对。',409)
    }
    if (body.action === 'experience') {
      if (!m.isolation || m.isolation.suspended || m.isolation.revokedAt || Date.parse(m.isolation.expiresAt) <= Date.now() ||
          m.isolation.verifying || m.ruleQuestion || m.writeHolds?.length || ['stopping','terminated','completed'].includes(m.status) ||
          !experienceItems(m).some(row => row.who === 'self' && row.proof && !row.observation))
        throw new WorkbenchError('CONFLICT','当前没有可供本人体验的受测版本。',409)
      const { verified, ...material } = await runtime.isolation.inspectProof(m)
      if (!verified || !active() || material.combination.digest !== deliveryId)
        throw new WorkbenchError('CONFLICT','无法核实本次受测版本或访问权限，请重新核对。',409)
      return { matterId:m.id, deliveryId, spec:m.specSource, ...material }
    }
    if (body.action === 'artifacts') {
      const material = await runtime.isolation.artifacts(m)
      if (!active() || material.combination.digest !== deliveryId)
        throw new WorkbenchError('CONFLICT','无法核实本次交付版本或访问权限，请重新核对。',409)
      return { ...material, deliveryId }
    }
    runtime.isolation.heartbeat(m,body.grantId ?? '')
    return { active:true }
  }))

  app.post(scoped + '/receipt-transfer', ctx.localRead(async req => {
    if (!matterRights(ctx, req).permissions.canManage) throw new WorkbenchError('FORBIDDEN', '请在本机核对转交材料。', 403)
    const body = wireObject({
      matterId: opaqueId, batchId: opaqueId, recipientId: identifier.optional(), parts: transferParts,
    }).parse(req.body)
    const m = runtime.service.require(body.matterId)
    if (m.conversationId !== req.params.conversationId) throw new WorkbenchError('NOT_FOUND', '未找到此对话的事项。', 404)
    return runtime.transfers.preview(m, body)
  }))

  app.post(scoped + '/recipients', ctx.localRead(async req => {
    if (!matterRights(ctx, req).permissions.canManage) throw new WorkbenchError('FORBIDDEN', '请在本机管理接收范围。', 403)
    const body = wireObject({
      requestId: identifier, prompt: z.string().max(32768), recipientIds: z.array(identifier).max(100).optional(),
      matterId: opaqueId.optional(), replyMatterId: opaqueId.optional(), newMatter: z.boolean().optional(),
      confirmedMatterVersion: z.int().positive().optional(), manage: z.boolean().optional(),
    }).parse(req.body)
    const id = req.params.conversationId
    const context = runtime.context(id)
    if (body.manage && body.matterId) {
      const m = runtime.service.require(body.matterId)
      if (m.conversationId !== id) throw new WorkbenchError('NOT_FOUND', '原事项不属于此对话。', 404)
      return runtime.previewAudience(m, [m.hostId])
    }
    await runtime.capabilities.prepare()
    const route = runtime.service.select(context, body, true)
    if (!route.matter) return { needsConfirmation: false }
    const m = route.matter
    const required = requiredRecipients(m, route.assistantId, route.recipientIds, body.prompt)
    if (m.sourceRequestId === body.requestId && m.projectId && !m.home && !m.deliveries.length && !m.deliveryAmbiguous &&
        context.memberIds.some(member => !context.unassignedMemberIds?.includes(member) && runtime.projectFor(member, m.projectId, id) !== m.projectId)) {
      return runtime.firstAudience(m, required, await runtime.homes(id))
    }
    return runtime.previewAudience(m, required)
  }))

  app.post(scoped, ctx.localRead(async req => {
    const auth = matterRights(ctx, req)
    if (!auth.permissions.canCoordinate) throw new WorkbenchError('FORBIDDEN', '只读或受托身份不能办理频道事项。', 403)
    const result = await runtime.command(req.params.conversationId, req.body, auth.permissions.canManage,
      auth.access.kind === 'owner' ? '本机工作台所有者' : '本机授权用户')
    return auth.permissions.canManage ? result : redactPaths({ ...result, matter: project(result.matter, auth) })
  }))

  app.post('/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})/recover-summaries',
    ctx.localRead(async req => {
      const { permissions } = matterRights(ctx, req)
      if (!permissions.canCoordinate) throw new WorkbenchError('FORBIDDEN', '当前身份不能恢复回执。', 403)
      const body = wireObject({ matterId: opaqueId.nullish(), batchId: opaqueId.optional(), manual: z.boolean().optional() }).parse(req.body ?? {})
      const id = req.params.conversationId
      if (body.matterId && runtime.service.require(body.matterId).conversationId !== id) {
        throw new WorkbenchError('NOT_FOUND', '原回执不属于此会话。', 404)
      }
      const result = await ctx.botDelegation.recoverSummaries(id, body.matterId, body.batchId, !!body.batchId && body.manual === true)
      return permissions.canManage ? result : redactPaths(result)
    }))
}
