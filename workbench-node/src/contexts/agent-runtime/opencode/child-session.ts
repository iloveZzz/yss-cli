import { sha256, WorkbenchError } from '../../../protocol.js'
import { object } from '../shared/acp-stdio.js'

type Row = Record<string, unknown>

/** Guard only the active controlled session. OpenCode can send either the
 * negotiated child event or a nested update with child metadata. Neither may
 * reach the parent message stream, even when the child says it already ended. */
export function childSessionGuard(session: string, runId: string, blocked: (event: Row, cause: WorkbenchError) => void) {
  return (method: string, params: Row) => {
    const extension = method === '_opencode/session/child_update' || method === 'opencode/session/child_update'
    const metadata = object(object(object(params.update)._meta)['opencode/child-session'])
    const id = extension ? params.childSessionId : metadata.id
    const parent = extension ? params.parentSessionId : metadata.parentID
    const depth = extension ? params.depth : metadata.depth
    if (extension ? params.rootSessionId !== session : method !== 'session/update' || params.sessionId !== session) return
    if (typeof id !== 'string' || !id || id === session || typeof parent !== 'string' || !parent ||
        typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1) return
    const key = (child: string) => sha256(JSON.stringify([runId, child])).slice(0, 24)
    const error = new WorkbenchError('CONFLICT', '检测到未授权的原生子会话，已请求停止，请核对执行追踪。', 409,
      { nativeExit: 'unverified' })
    blocked({ id: key(id), parentId: runId, depth, ...(parent !== session ? { parentChildId: key(parent) } : {}),
      state: 'unverified', reason: 'unauthorized', tokens: null }, error)
    return error
  }
}
