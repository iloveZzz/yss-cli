import type { Express, Request } from 'express'
import { z } from 'zod'
import {
  delegationFilterBucketSchema,
  type DelegationViewAccess,
} from '../../../contexts/bot-cognition/index.js'
import { WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { redactPaths, requireBotDetail, restrictedBotView } from './bot-projection.js'

const cancelBodySchema = z.object({
  reason: z.string().trim().max(240).optional(),
})

export function resolveDelegationAccess(ctx: BotsRoutesContext, request: Request): DelegationViewAccess {
  const view = ctx.sessionView(request.get('authorization'))
  const kind = view?.kind ?? 'dsh'
  const readOnly = !view || view.readOnly || restrictedBotView(request)
  const headerDelegatedBy = request.get('x-yss-delegated-by')
  const rawDelegatedBy = typeof headerDelegatedBy === 'string' && headerDelegatedBy.trim()
    ? headerDelegatedBy.trim()
    : (typeof request.query.delegatedBy === 'string' ? request.query.delegatedBy.trim() : '')
  const delegatedBy = rawDelegatedBy.length > 0 ? rawDelegatedBy : null
  const allowedHeader = request.get('x-yss-allowed-projects')
  const allowedProjectIds: ReadonlySet<string> | null = allowedHeader !== undefined || delegatedBy
    ? new Set((allowedHeader ?? '').split(',').map(s => s.trim()).filter(Boolean))
    : null
  return {
    kind,
    readOnly,
    delegatedBy,
    allowedProjectIds,
  }
}

/** Client hints can narrow a team view, never establish delegation or a right to a project. */
export async function visibleDelegationAccess(ctx: BotsRoutesContext, request: Request) {
  const access = resolveDelegationAccess(ctx, request)
  if (!access.delegatedBy) return access
  const allowed = new Set<string>()
  const team = ctx.teamBridge.team
  if (team.configured()) {
    const projects = await team.projects().catch(() => null)
    if (projects?.freshness === 'online' && projects.value.delegatedBy === access.delegatedBy) {
      const readable = new Set(projects.value.items.filter(p => p.permissions.includes('view')).map(p => p.id))
      for (const project of ctx.workbench.store.rows('projects')) {
        if (project.active !== true) continue
        const id = String(project.id)
        if (request.get('x-yss-allowed-projects') !== undefined && !access.allowedProjectIds?.has(id)) continue
        const bindings = ctx.deliveryRepo.teamIdsForProject(id)
        if (bindings.length && bindings.every(key => readable.has(key))) allowed.add(id)
      }
    }
  }
  return { ...access, allowedProjectIds: allowed }
}

function delegationResponse<T>(ctx: BotsRoutesContext, request: Request, result: T) {
  const { kind } = resolveDelegationAccess(ctx, request)
  return kind === 'owner' || kind === 'local' ? result : redactPaths(result)
}

function assertDelegationMutationAllowed(ctx: BotsRoutesContext, request: Request, message: string): void {
  const access = resolveDelegationAccess(ctx, request)
  if (access.delegatedBy) {
    throw new WorkbenchError('FORBIDDEN', `受托账号（delegatedBy）禁止${message}。`, 403)
  }
  if (access.readOnly) {
    throw new WorkbenchError('FORBIDDEN', `只读会话禁止${message}。`, 403)
  }
}

function assertLocalAdmin(ctx: BotsRoutesContext, request: Request, message: string): void {
  requireBotDetail(request)
  const view = ctx.sessionView(request.get('authorization'))
  if (view?.kind !== 'owner' && view?.kind !== 'local') {
    throw new WorkbenchError('FORBIDDEN', message, 403)
  }
}

export function registerBotDelegationRoutes(app: Express, ctx: BotsRoutesContext): void {
  const taskId = z.string().regex(/^[a-f0-9]{32}$/)
  const ids = z.array(taskId).min(1).max(16)
  const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
  const action = z.discriminatedUnion('action',[
    z.object({action:z.literal('inspect'),id:taskId}),
    z.object({action:z.literal('history'),id:taskId,token:taskId}),
    z.object({action:z.literal('preview'),ids,materialize:z.boolean().optional(),refs:z.record(taskId,taskId).optional()}),
    z.object({action:z.literal('verify'),version:z.literal(2),ids,digest:fingerprint,evidence:z.array(z.object({
      id:z.string().min(1).max(256),status:z.enum(['passed','failed','unavailable']),evidence:z.string().trim().max(1024),
    })).max(200)}),
    z.object({action:z.literal('apply'),version:z.literal(2),ids,digest:fingerprint,token:taskId,confirmed:z.literal(true)}),
    z.object({action:z.literal('inventory'),version:z.literal(2)}),
    z.object({action:z.literal('recover'),version:z.literal(2),id:taskId,token:taskId}),
    z.object({action:z.literal('rebuildTrial'),version:z.literal(2),ids,refs:z.record(taskId,taskId)}),
    z.object({action:z.literal('releaseTrial'),version:z.literal(2),id:taskId}),
    z.object({action:z.literal('revision'),version:z.literal(2),id:taskId,revision:taskId,accept:z.literal(true).optional()}),
    z.object({action:z.literal('manageDependency'),version:z.literal(2),id:taskId,dep:taskId,revision:taskId,
      operation:z.enum(['add','update','remove']),confirmed:z.literal(true)}),
    z.object({action:z.literal('reconcile'),id:taskId,token:taskId}),
    z.object({action:z.literal('remove'),id:taskId,digest:fingerprint,discard:z.boolean(),confirmed:z.literal(true)}),
  ])
  app.post('/api/bots/delegations/worktrees',ctx.localRead(async request => {
    assertLocalAdmin(ctx,request,'工作树差异、写回及清理仅限本机有权用户。')
    const view = ctx.sessionView(request.get('authorization'))
    if (!view || view.jobId || view.specId) throw new WorkbenchError('FORBIDDEN','限单项入口不能办理工作树。',403)
    assertDelegationMutationAllowed(ctx, request, '办理工作树操作')
    const access=resolveDelegationAccess(ctx,request)
    if (access.readOnly || access.delegatedBy || access.allowedProjectIds) throw new WorkbenchError('FORBIDDEN','工作树操作仅限本机有权用户。',403)
    const result = action.safeParse(request.body)
    if (!result.success) throw new WorkbenchError('INVALID_INPUT','工作树请求或确认内容无效。',400)
    const input = result.data
    const service = ctx.botDelegation.trees
    const controller=new AbortController()
    request.res?.once('close',()=>{if (!request.res?.writableEnded) controller.abort()})
    const signal=controller.signal
    const dispatch=async()=>{
      switch (input.action) {
        case 'inventory': return service.inventory()
        case 'recover': return service.recover(input.id,input.token,signal)
        case 'rebuildTrial': return service.preview(input.ids,true,signal,true,input.refs)
        case 'releaseTrial': return service.releaseTrial(input.id)
        case 'revision': return service.revision(input.id,input.revision,input.accept)
        case 'manageDependency': return service.manageDependency(input.id,input.dep,input.operation,input.revision)
        case 'inspect': return service.inspect(input.id)
        case 'history': return service.history(input.id,input.token)
        case 'preview': return service.preview(input.ids,input.materialize,signal,false,input.refs)
        case 'verify': return service.verify(input.ids,input.digest,input.evidence,signal)
        case 'apply': return service.apply(input.ids,input.token,input.digest)
        case 'reconcile': return service.reconcile(input.id,input.token)
        case 'remove': await service.remove(input.id,input.digest,input.discard); return {removed:true}
      }
    }
    return {...await dispatch(),apiVersion:2}
  }))

  // Workbench-level delegation guardrails (FR-06, §2.1)
  app.get('/api/settings/delegation-guardrails', (_request, response) => {
    response.json(ctx.botDelegation.getGuardrails())
  })

  app.post('/api/settings/delegation-guardrails', (request, response) => {
    assertLocalAdmin(
      ctx,
      request,
      '修改跨 Bot 委派护栏默认上限仅限本机桌面（owner）或本机浏览器（local），DSH 入口不可修改。',
    )
    response.json(ctx.botDelegation.updateGuardrails(request.body))
  })

  // Overview records list (FR-09.3)
  app.get('/api/bots/delegations', ctx.localRead(async request => {
    const access = await visibleDelegationAccess(ctx, request)
    const rawBucket = typeof request.query.bucket === 'string' ? request.query.bucket : undefined
    const bucketParsed = rawBucket ? delegationFilterBucketSchema.safeParse(rawBucket) : null
    if (rawBucket && !bucketParsed?.success) {
      throw new WorkbenchError('INVALID_INPUT', `不支持的委派筛选分组：${rawBucket}`, 400)
    }
    const limit = typeof request.query.limit === 'string' ? Number.parseInt(request.query.limit, 10) : undefined
    const offset = typeof request.query.offset === 'string' ? Number.parseInt(request.query.offset, 10) : undefined
    return ctx.botDelegation.listOverview(
      {
        bucket: bucketParsed?.success ? bucketParsed.data : 'all',
        callerAssistantId:
          typeof request.query.callerAssistantId === 'string' && request.query.callerAssistantId.trim()
            ? request.query.callerAssistantId.trim()
            : undefined,
        calleeAssistantId:
          typeof request.query.calleeAssistantId === 'string' && request.query.calleeAssistantId.trim()
            ? request.query.calleeAssistantId.trim()
            : undefined,
        traceId:
          typeof request.query.traceId === 'string' && request.query.traceId.trim()
            ? request.query.traceId.trim()
            : undefined,
        q: typeof request.query.q === 'string' ? request.query.q : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
        offset: Number.isFinite(offset) ? offset : undefined,
      },
      access,
    )
  }))

  // Conversation-scoped delegations + active bar summary + restart notice + isolatedTask back-link
  app.get('/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})', ctx.localRead(async request => {
    const access = await visibleDelegationAccess(ctx, request)
    return ctx.botDelegation.listForConversation(request.params.conversationId, access)
  }))

  // Full call tree by traceId (FR-09.2; blocked for DSH readOnly & delegatedBy)
  app.get('/api/bots/delegations/traces/:traceId([0-9a-f]{32})', (request, response) => {
    const access = resolveDelegationAccess(ctx, request)
    response.json(ctx.botDelegation.getTraceTree(request.params.traceId, access))
  })

  // Paginated full reply for a delegation task (FR-03.3 / FR-06 secret-scanned)
  app.get(
    '/api/bots/delegations/:id([0-9a-f]{32})/reply',
    ctx.localRead(async (request, signal) => {
      const access = resolveDelegationAccess(ctx, request)
      const offset = typeof request.query.offset === 'string' ? Number.parseInt(request.query.offset, 10) : 0
      const limit = typeof request.query.limit === 'string' ? Number.parseInt(request.query.limit, 10) : 6000
      return await ctx.botDelegation.getTaskFullReplyForView(
        request.params.id,
        Number.isFinite(offset) ? offset : 0,
        Number.isFinite(limit) ? limit : 6000,
        access,
        signal,
        request.query.attempt === undefined ? undefined : z.coerce.number().int().positive().parse(request.query.attempt),
      )
    }),
  )

  // Cancel single delegation (+ cascade descendants); permitted during `stalled`
  app.post(
    '/api/bots/delegations/:id([0-9a-f]{32})/cancel',
    ctx.localRead(async (request) => {
      assertDelegationMutationAllowed(ctx, request, '中止委派任务')
      const parsed = cancelBodySchema.safeParse(request.body ?? {})
      const reason = parsed.success && parsed.data.reason ? parsed.data.reason : '操作者手动中止'
      const task = await ctx.botDelegation.cancel(request.params.id, reason, { userInitiated: true })
      return delegationResponse(ctx, request, { task })
    }),
  )

  // Cancel all in-flight delegations for a conversation; sets wait gates `aborted` (zero false wakeup)
  app.post(
    '/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})/cancel-all',
    ctx.localRead(async (request) => {
      assertDelegationMutationAllowed(ctx, request, '批量中止委派任务')
      const parsed = cancelBodySchema.safeParse(request.body ?? {})
      const reason = parsed.success && parsed.data.reason ? parsed.data.reason : '操作者一键全部中止'
      return await ctx.botDelegation.cancelAllForConversation(request.params.conversationId, reason)
    }),
  )

  // Explicit manual retry of a single retryable terminal task
  app.post(
    '/api/bots/delegations/:id([0-9a-f]{32})/retry',
    ctx.localRead(async (request) => {
      assertDelegationMutationAllowed(ctx, request, '重试委派任务')
      const task = await ctx.botDelegation.retry(request.params.id)
      return delegationResponse(ctx, request, { task })
    }),
  )

  // Explicit batch retry of interrupted tasks after cold restart
  app.post(
    '/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})/retry-interrupted',
    ctx.localRead(async (request) => {
      assertDelegationMutationAllowed(ctx, request, '批量重试中断的委派任务')
      return delegationResponse(ctx, request, await ctx.botDelegation.retryAllInterruptedForConversation(request.params.conversationId))
    }),
  )

  // Manual reconciliation of `unverifiable` -> `canceled` & protective write-lock release (owner/local only)
  app.post('/api/bots/delegations/:id([0-9a-f]{32})/reconcile-unverifiable', (request, response) => {
    assertLocalAdmin(
      ctx,
      request,
      '核查并核销「状态未证实」的委派任务仅限本机桌面（owner）或本机浏览器（local）操作。',
    )
    const task = ctx.botDelegation.reconcileUnverifiable(request.params.id)
    response.json({ task })
  })
}
