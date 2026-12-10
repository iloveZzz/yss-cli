import type { Express, Request } from 'express'
import { z } from 'zod'
import {
  delegationFilterBucketSchema,
  type DelegationViewAccess,
} from '../../../contexts/bot-cognition/index.js'
import { WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'

const cancelBodySchema = z.object({
  reason: z.string().trim().max(240).optional(),
})

function resolveDelegationAccess(ctx: BotsRoutesContext, request: Request): DelegationViewAccess {
  const view = ctx.sessionView(request.get('authorization'))
  const kind = view?.kind ?? 'dsh'
  const readOnly = view ? view.readOnly : true
  const headerDelegatedBy = request.get('x-yss-delegated-by')
  const rawDelegatedBy = typeof headerDelegatedBy === 'string' && headerDelegatedBy.trim()
    ? headerDelegatedBy.trim()
    : (typeof request.query.delegatedBy === 'string' ? request.query.delegatedBy.trim() : '')
  const delegatedBy = rawDelegatedBy.length > 0 ? rawDelegatedBy : null
  const allowedHeader = request.get('x-yss-allowed-projects')
  const allowedProjectIds: ReadonlySet<string> | null = typeof allowedHeader === 'string' && allowedHeader.trim()
    ? new Set(allowedHeader.split(',').map(s => s.trim()).filter(Boolean))
    : delegatedBy
      ? new Set<string>(
          ctx.workbench.store
            .rows('projects')
            .filter(p => p.active === true)
            .map(p => String(p.id)),
        )
      : null
  return {
    kind,
    readOnly,
    delegatedBy,
    allowedProjectIds,
  }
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
  const view = ctx.sessionView(request.get('authorization'))
  if (view?.kind !== 'owner' && view?.kind !== 'local') {
    throw new WorkbenchError('FORBIDDEN', message, 403)
  }
}

export function registerBotDelegationRoutes(app: Express, ctx: BotsRoutesContext): void {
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
  app.get('/api/bots/delegations', (request, response) => {
    const access = resolveDelegationAccess(ctx, request)
    const rawBucket = typeof request.query.bucket === 'string' ? request.query.bucket : undefined
    const bucketParsed = rawBucket ? delegationFilterBucketSchema.safeParse(rawBucket) : null
    if (rawBucket && !bucketParsed?.success) {
      throw new WorkbenchError('INVALID_INPUT', `不支持的委派筛选分组：${rawBucket}`, 400)
    }
    const limit = typeof request.query.limit === 'string' ? Number.parseInt(request.query.limit, 10) : undefined
    const offset = typeof request.query.offset === 'string' ? Number.parseInt(request.query.offset, 10) : undefined
    response.json(
      ctx.botDelegation.listOverview(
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
      ),
    )
  })

  // Conversation-scoped delegations + active bar summary + restart notice + isolatedTask back-link
  app.get('/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})', (request, response) => {
    const access = resolveDelegationAccess(ctx, request)
    response.json(ctx.botDelegation.listForConversation(request.params.conversationId, access))
  })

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
      return { task }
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
      return { task }
    }),
  )

  // Explicit batch retry of interrupted tasks after cold restart
  app.post(
    '/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})/retry-interrupted',
    ctx.localRead(async (request) => {
      assertDelegationMutationAllowed(ctx, request, '批量重试中断的委派任务')
      return await ctx.botDelegation.retryAllInterruptedForConversation(request.params.conversationId)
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
