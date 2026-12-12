import type { Request } from 'express'
import { WorkbenchError } from '../../../protocol.js'

/** A project filter or delegated role narrows the session; neither can grant private channel access. */
export function restrictedBotView(request: Request): boolean {
  return Boolean(request.get('x-yss-delegated-by')?.trim() || request.query.delegatedBy ||
    request.get('x-yss-allowed-projects') !== undefined || request.get('x-yss-project-role') === 'view')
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
