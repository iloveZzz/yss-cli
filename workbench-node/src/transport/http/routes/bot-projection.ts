import type { Request } from 'express'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext, SessionView } from '../context.js'

// Scope local copies to an authorized workbench and actor without exposing
// credentials, account identifiers, filesystem paths or the database ID.
export function draftCacheScope(ctx: BotsRoutesContext, session?: SessionView) {
  const database = ctx.getSession()?.databaseId
  if (!database || !session || session.readOnly || session.kind === 'mobile') return undefined
  let actor: string
  try { actor = ctx.teamBridge.team.memoryIdentity() }
  catch { return undefined } // Unreadable team settings must not select the local account's cache.
  return sha256(JSON.stringify([database, actor, session.kind, session.specId, session.jobId]))
}

/** A project filter or delegated role narrows the session; neither can grant private channel access. */
export function restrictedBotView(request: Request): boolean {
  return Boolean(request.get('x-yss-delegated-by')?.trim() || request.query.delegatedBy ||
    request.get('x-yss-allowed-projects') !== undefined || request.get('x-yss-project-role') === 'view')
}

// Queue-only access conveys neither workspace permissions nor channel administration.
export function canQueueInDsh(ctx: BotsRoutesContext, request: Request) {
  const view = ctx.sessionView(request.get('authorization'))
  return view?.kind === 'dsh' && !view.readOnly && !view.jobId && !view.specId && !restrictedBotView(request)
}

export function requireBotDetail(request: Request) {
  if (restrictedBotView(request)) {
    throw new WorkbenchError('FORBIDDEN', '受托或限工程入口只可按权限查看协作摘要。', 403)
  }
}

export function redactPaths<T>(value: T): T {
  if (value == null) return value
  return JSON.parse(JSON.stringify(value, (key, v) => key === 'checkoutIdentity' || ['requestDigest','worktreeKey','worktreeDependencies','worktreeChecks','worktreeNote','linkedFrom'].includes(key)
    ? undefined : typeof v === 'string'
    ? v.replace(/(?:\/(?:Users|home|private|tmp|var|Volumes|opt|mnt|root|srv|Applications)\/|[A-Za-z]:[\\/])[^\s"'，；。]*/gu, '[本机路径]')
    : v)) as T
}

export function redactGuiApprovalForDsh(raw: unknown, isReadOnlyDsh: boolean): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const g = { ...(raw as Record<string, unknown>) }
  if (typeof g.recheckNotice === 'string' || typeof g.recheckNoticeRedacted === 'string') {
    const safe = typeof g.recheckNoticeRedacted === 'string' && g.recheckNoticeRedacted.trim()
      ? g.recheckNoticeRedacted
      : '当前页面仍停留在非白名单外部页面，等待本机操作者完成跳转回到授权业务页后继续。'
    g.recheckNotice = safe
    g.recheckNoticeRedacted = safe
  }
  if (isReadOnlyDsh && 'thumbnailMediaFile' in g) {
    delete g.thumbnailMediaFile
  }
  return g
}
