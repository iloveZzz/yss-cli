import { assertAgentHost, dshOnlyMessage, withAgentPolicy } from '../../contexts/agent-runtime/index.js'
import { operationMiddleware } from './mobile-operations.js'
import express, { type RequestHandler } from 'express'
import { isStalledAllowedQueueAction } from '../../contexts/delivery-autonomy/index.js'
import { WorkbenchError } from '../../protocol.js'
import type { ServerContext } from './context.js'
import { checkMobilePathAccess, isMobileView, mobileActionPolicyMiddleware } from './mobile-auth-policy.js'

const SECURITY_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:", "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self'",
  "worker-src 'self' blob:", "frame-src 'self' http://127.0.0.1:*", "frame-ancestors 'none'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ')

const OWNER_ONLY_PATH = /^\/(dsh-view\/(grant|take|close|notices|draft-links)|local-view\/(grant|take)|spec-review|dsh-proposal|runtime\/cua\/restart|desktop\/extensions(\/import)?|desktop\/embedded-browser\/(register|unregister)|bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/gui-pause-handoff)$/
const LOCAL_ADMIN_PATH = /^\/(backups|restore-preview|restore|bots\/delegations\/[0-9a-f]{32}\/reconcile-unverifiable|bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/gui-focus|storage\/(maintain|gui-media\/purge|chat-media\/purge)|jobs\/recovery-required|jobs\/[A-Za-z0-9_.:-]+\/(?:resolve-recovery|dismiss-recovery-reminder)|runtime\/cua\/(mode|handoff-timeout|permissions\/(grant|reveal-app|reset)|profiles\/[^/]+\/clear)|runtime\/pi\/(check-updates|install|update|rollback|source|network|wizard|jobs\/[0-9a-f]{32}\/cancel|extensions\/(preset|install|uninstall|update|builtin|resolve-mcp-conflict|workbench-skip|web-access(?:\/safe-defaults)?)))$/

const DSH_READONLY_EXACT_PATHS = new Set([
  '/snapshot',
  '/node-session',
  '/workbench/catalog',
  '/workbench/overview',
  '/workbench/home-summary',
  '/clauses',
  '/projects',
  '/changes',
  '/source-state',
  '/queue',
  '/verifier/capability',
  '/dsh-view/runs',
  '/team/config',
  '/team/projects',
  '/team/specs',
  '/team/pending',
  '/settings/appearance',
  '/settings/openui-model',
  '/settings/delegation-guardrails',
  '/bots/overview',
  '/bots/delegations',
  '/bots/matters',
  '/bots/baseline-metrics',
  '/bots/watchers',
  '/bots/mr-review-drafts',
  '/bots/queued-notes',
  '/bots/cognitive-reviews',
  '/bots/search',
  '/bots/episodic-logs',
  '/bots/distill',
  '/bots/tidy-plans',
  '/bots',
  '/bots/avatar-activity',
  '/l1-drafts',
  '/coordinator-mandates',
  '/runtime/cua',
  '/storage/gui-media/stats',
  '/storage/chat-media/stats',
])

const DSH_READONLY_PATTERNS = [
  /^\/team\/(specs|local)\/[A-Za-z0-9_.:-]+$/,
  /^\/team\/specs\/[A-Za-z0-9_.:-]+\/(clauses|reader)$/,
  /^\/team\/receipts\/[A-Za-z0-9_.:-]+\/[A-Za-z0-9_.:-]+$/,
  /^\/specs\/[0-9a-f]{32}\/(source|clauses|reader)$/,
  /^\/specs\/[0-9a-f]{32}\/reader\/original\/[A-Za-z0-9_.:%-]+$/,
  /^\/mandates\/[0-9a-f]{32}$/,
  /^\/l1-drafts\/[0-9a-f]{32}$/,
  /^\/coordinator-mandates\/[0-9a-f]{32}$/,
  /^\/bots\/cognitive-reviews\/[0-9a-f]{32}$/,
  /^\/bots\/[0-9a-f]{32}$/,
  /^\/bots\/[0-9a-f]{32}\/canvases$/,
  /^\/bots\/[0-9a-f]{32}\/embedded-browser\/projection$/,
  /^\/bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/trace$/,
  /^\/bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/trace\/diagnosis(?:\/requests\/[0-9a-f]{32}(?:\/stream)?)?$/,
  /^\/bots\/setup\/proposals\/[0-9a-f]{32}$/,
  /^\/bots\/structured-inputs\/[0-9a-f]{32}$/,
  /^\/bots\/(assistants|channels)\/[A-Za-z0-9_.:-]+\/history(?:\/[0-9a-f]{32}\/preview)?$/,
  /^\/bots\/assistants\/[A-Za-z0-9_.:-]+\/(memory-journal|effective-context|configuration)$/,
  /^\/bots\/conversations\/[0-9a-f]{32}\/handoff$/,
  /^\/bots\/conversations\/[0-9a-f]{32}\/channel$/,
  /^\/bots\/delegations\/conversations\/[0-9a-f]{32}$/,
  /^\/projects\/[A-Za-z0-9_.:-]+\/facts(?:\/export)?$/,
  /^\/verifiers\/credentials\/[0-9a-f]{32}$/,
  /^\/bots\/deliveries\/[0-9a-f]{32}\/(mandates|triage)$/,
  /^\/bots\/deliveries\/[0-9a-f]{32}\/frozen\/[0-9a-f]{32}$/,
]

/**
 * In-memory view control-plane endpoints allowed during `stalled` so users can still
 * reopen windows or inspect diagnostics without mutating persisted business state (FR-04).
 */
const STALLED_ALLOWED_CONTROL_PATHS = new Set([
  '/local-view/grant',
  '/local-view/open',
  '/dsh-view/grant',
  '/dsh-view/open',
  '/dsh-view/take',
  '/dsh-view/close',
  '/dsh-view/notices',
  '/dsh-view/handoff',
  '/desktop/embedded-browser/register',
  '/desktop/embedded-browser/unregister',
])

/**
 * Emergency stop / revocation paths permitted during `stalled` to prevent runaway writers (FR-04).
 * Note: `/queue/:id/command` is only permitted when `action === 'pause'`.
 */
function isStalledEmergencyStop(method: string, path: string, body: unknown): boolean {
  if (method !== 'POST') return false
  if (/^\/bots\/automation-grants\/[a-f0-9]{32}\/revoke$/.test(path)) return true
  if (/^\/bots\/conversations\/[a-f0-9]{32}\/matters\/experience$/.test(path) && body && typeof body === 'object' &&
      'action' in body && body.action === 'stop') return true
  if (/^\/bots\/[a-f0-9]{32}\/home-workspace\/verify$/.test(path) && body && typeof body === 'object' &&
      'action' in body && body.action === 'stop') return true
  if ((path === '/automation/command' || path === '/bots/schedules') && body && typeof body === 'object' && 'action' in body &&
      ['pause', 'stop', 'revoke'].includes(String(body.action))) return true
  if (/^\/bot-cli\/requests\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\/stop$/.test(path)) return true
  if (/^\/jobs\/[0-9a-f]{32}\/cancel$/.test(path)) return true
  if (/^\/runtime\/pi\/jobs\/[0-9a-f]{32}\/cancel$/.test(path)) return true
  if (/^\/mandates\/[0-9a-f]{32}\/revoke$/.test(path)) return true
  if (/^\/coordinator-mandates\/[0-9a-f]{32}\/revoke$/.test(path)) return true
  if (/^\/bots\/watchers\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/cognitive-reviews\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/handoffs\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/distill\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/tidy-plans\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/setup-guide\/stop$/.test(path)) return true
  if (/^\/bots\/deliveries\/[0-9a-f]{32}\/requests\/[0-9a-f]{32}\/stop$/.test(path)) return true
  if (/^\/bots\/conversations\/[0-9a-f]{32}\/matters$/.test(path) && body && typeof body === 'object') {
    return ['takeover', 'terminate', 'revokeInvite', 'revokeScope', 'rejectScope'].includes(String((body as Record<string, unknown>).action))
  }
  if (/^\/bots\/delegations\/[0-9a-f]{32}\/cancel$/.test(path)) return true
  if (/^\/bots\/delegations\/conversations\/[0-9a-f]{32}\/cancel-all$/.test(path)) return true
  if (/^\/queue\/[0-9a-f]{32}\/command$/.test(path)) {
    const action = body && typeof body === 'object' ? (body as Record<string, unknown>).action : undefined
    return isStalledAllowedQueueAction(action)
  }
  if (/^\/jobs\/[0-9a-f]{32}\/input$/.test(path) && body && typeof body === 'object') {
    const rec = body as Record<string, unknown>
    if (rec.value === 'deny' && rec.handoffAbandon === true) return true
  }
  return false
}

export function isDshReadOnlyAllowed(path: string): boolean {
  return DSH_READONLY_EXACT_PATHS.has(path) || DSH_READONLY_PATTERNS.some(pattern => pattern.test(path))
}

export function securityAndOriginMiddleware(ctx: ServerContext): RequestHandler {
  return (request, response, next) => {
    response.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': SECURITY_CSP,
      'X-Frame-Options': 'DENY',
    })
    const session = ctx.getSession()
    if (!session || ctx.isClosing()) {
      return next(new WorkbenchError('UNAVAILABLE', '工作台服务正在准备或退出。', 503))
    }
    const origin = request.get('origin')
    if (
      request.get('host') !== new URL(session.origin).host ||
      (origin !== undefined && origin !== session.origin) ||
      request.get('sec-fetch-site') === 'cross-site'
    ) {
      return next(new WorkbenchError('FORBIDDEN', '请求来源无法核对。', 403))
    }
    next()
  }
}

export function apiAuthGateMiddleware(ctx: ServerContext): RequestHandler {
  return (request, _response, next) => {
    const session = ctx.getSession()
    if (!session) {
      return next(new WorkbenchError('UNAVAILABLE', '工作台服务正在准备或退出。', 503))
    }
    const readOnly = request.method === 'GET' || request.method === 'HEAD'
    if (!readOnly && request.get('sec-fetch-site') && !request.get('origin')) {
      return next(new WorkbenchError('FORBIDDEN', '浏览器写入请求缺少来源。', 403))
    }
    if (['/local-view/open', '/dsh-view/open'].includes(request.path) && request.method === 'POST') {
      if (request.get('origin') === session.origin) return next()
      return next(new WorkbenchError('FORBIDDEN', '无法核对工作台链接的请求来源。', 403))
    }
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind === 'owner') {
      // Plugin operations use the desktop's authenticated bridge. Recheck the
      // local switch when accepting native model receipts and proposed edits.
      if (request.get('x-yss-dsh-client') === 'dsh-runtime-only-v1' &&
          /^\/(spec-review|dsh-proposal)\/?$/i.test(request.path) && !ctx.views.dshAccessEnabled)
        return next(new WorkbenchError('FORBIDDEN', '当前 DSH 会话仅供查阅，请重新授权。', 403))
      return next()
    }
    if (!view) {
      return next(new WorkbenchError('SESSION_EXPIRED', '会话失效，请从工作台入口重新打开。', 401))
    }
    const ownerOnlyPath = OWNER_ONLY_PATH.test(request.path)
    if (view.kind === 'local') {
      if (request.path !== '/desktop/overview' && !ownerOnlyPath) return next()
      return next(new WorkbenchError('FORBIDDEN', '此操作须从工作台的启动入口办理。', 403))
    }
    if (isMobileView(view)) {
      try {
        checkMobilePathAccess(ctx, request, view)
        return next()
      } catch (cause) {
        return next(cause)
      }
    }
    if (/^\/runtime\/pi(?:\/|$)/i.test(request.path)) {
      return next(new WorkbenchError('FORBIDDEN', dshOnlyMessage, 403))
    }
    if (request.path === '/dsh-view/handoff' && request.method === 'POST') return next()
    if (!view.readOnly) {
      if (!ownerOnlyPath && !LOCAL_ADMIN_PATH.test(request.path) && !request.path.startsWith('/desktop/')) return next()
      return next(new WorkbenchError('FORBIDDEN', '此操作须从工作台的本地桌面或浏览器入口办理。', 403))
    }
    if (readOnly && isDshReadOnlyAllowed(request.path)) return next()
    if (request.method === 'POST' && ['/clauses/query', '/work-items'].includes(request.path)) return next()
    // Read-only resource requests carry the target in the body. Their handlers
    // require the selected spec, project read access and a registered resource.
    if (request.method === 'POST' && (request.path === '/document' ||
      /^\/specs\/[0-9a-f]{32}\/preview$/.test(request.path))) return next()
    // A read-only DSH view can only change its own display scale. The dedicated
    // handler also enforces the session kind and rejects any other payload keys.
    if (request.method === 'POST' && request.path === '/settings/appearance/zoom') return next()
    if (request.method === 'POST' && /^\/bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/trace\/diagnosis\/requests$/.test(request.path)) return next()
    return next(new WorkbenchError('FORBIDDEN', '当前 DSH 会话仅供查阅，请在 YSS 工作台设置中授权后重新连接。', 403))
  }
}

/**
 * Blocks new writes and dispatches while the service is in `stalled` runtime health,
 * while preserving read-only queries, in-memory view control-plane operations, and
 * emergency stop/revocation controls (FR-04). Never amplifies DSH read-only permissions.
 */
export function stalledWriteGateMiddleware(ctx: ServerContext): RequestHandler {
  return (request, _response, next) => {
    const readOnly = request.method === 'GET' || request.method === 'HEAD'
    if (readOnly) return next()
    if (ctx.health.snapshot().status !== 'stalled') return next()
    if (STALLED_ALLOWED_CONTROL_PATHS.has(request.path)) return next()
    if (request.method === 'POST' && ['/clauses/query', '/work-items'].includes(request.path)) return next()
    if (isStalledEmergencyStop(request.method, request.path, request.body)) return next()
    return next(
      new WorkbenchError(
        'SERVICE_STALLED',
        '本机工作台服务异步 I/O 停滞，已阻断新的写入与任务派发。请先核对在途作业并保留本地草稿，再手动重启工作台服务。',
        503,
        { runtimeHealth: 'stalled', recoveryAction: 'manual_restart_after_review' },
      ),
    )
  }
}

export function apiJsonAndActiveMiddleware(ctx: ServerContext): RequestHandler[] {
  const regular = express.json({ limit:'256kb', strict:true })
  const fullText = express.json({limit:'13mb',strict:true})
  const screenshot = express.json({ limit:'1mb', strict:true })
  return [
    (req,res,next) => {
      if(req.method==='POST' && req.path==='/spec-edit' && ['owner','local'].includes(ctx.sessionView(req.get('authorization'))?.kind??''))
        return fullText(req,res,next)
      const mobileRound = req.method==='POST' && /^\/bots\/[0-9a-f]{32}\/rounds$/.test(req.path)
        && ctx.sessionView(req.get('authorization'))?.kind==='mobile'
      return (mobileRound?screenshot:regular)(req,res,next)
    },
    (request, _response, next) => {
      ctx.assertActive()
      // Body readers can resume in a different async resource. Bind after parsing,
      // using only the verified view. Do not accept a scope from the client.
      const view = ctx.sessionView(request.get('authorization'))
      if (!view && !(request.method === 'POST' && ['/local-view/open', '/dsh-view/open'].includes(request.path)))
        return next(new WorkbenchError('SESSION_EXPIRED', '会话已失效，请重新连接。', 401))
      if (view?.kind !== 'dsh') return next()
      return withAgentPolicy({ dshOnly: true }, () => {
        if (/^\/agent\/(runtime|models)\/?$/i.test(request.path) && request.query.host !== undefined)
          assertAgentHost(request.query.host)
        next()
      })
    },
    stalledWriteGateMiddleware(ctx),
    operationMiddleware(ctx),
    mobileActionPolicyMiddleware(ctx),
  ]
}
