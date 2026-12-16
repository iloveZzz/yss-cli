import { sha256, WorkbenchError } from '../../../protocol.js'
import type { AgentExecutionPort, AgentTurnRequest, AgentTurnResult, NativeExploration } from '../types.js'

type Child = Parameters<NativeExploration['explore']>[0]
type Stop = 'timeout' | 'revoked' | 'canceled' | 'parent_closed'
const denied = () => new WorkbenchError('FORBIDDEN', '仅可在原委派时限和读权限内进行一层、至多两个并行的代码探索。', 403)

// A missed deadline or a missing exit signal is never recorded as a confirmed stop.
async function confirmedExit(child: Child) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      child.waitForExit(),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 3000) }),
    ]) === true
  } catch { return false }
  finally { clearTimeout(timer) }
}

/** Adapter-only pilot. Supplying a deadline does not enable a host. No user-selected
 * plugin or model tool can request this capability through the Bot command protocol. */
export async function runWithExploration(port: AgentExecutionPort, req: AgentTurnRequest): Promise<AgentTurnResult> {
  const caps = port.nativeSubagent
  const deadline = req.explorationDeadline
  const server = req.editServer
  if (!caps?.observe || !caps.cancel || !caps.readOnly || !deadline || !Number.isSafeInteger(deadline) ||
      req.purpose !== 'bot-round' || !req.collaboration?.matterId || req.collaboration.role !== 'member' || req.automatedMatter ||
      !req.readOnly || !req.hasProjectCheckout || req.extensionPolicy !== 'none' || !server?.readOnly ||
      !server.allowFileTools || !server.invoke || !req.verifyRecipient || !req.model || !req.signal || !req.onEvent)
    return port.runTurn(req)

  const seen = new Set<string>()
  const active = new Map<string, { stop: (reason: Stop) => void; done: Promise<unknown> }>()
  let closing = false
  let unconfirmed = false
  let billed = 0
  const verify = () => {
    if (closing || unconfirmed || req.signal!.aborted || Date.now() >= deadline) throw denied()
    req.verifyRecipient!()
  }
  const exploration: NativeExploration = {
    explore(child) {
      verify()
      if (!child.id || child.id.length > 256 || seen.has(child.id) || active.size >= 2 || child.depth !== 1 ||
          child.purpose !== 'code-exploration' || child.model.provider !== req.model!.provider ||
          child.model.id !== req.model!.id || !child.cancel || !child.waitForExit) throw denied()
      const key = sha256(JSON.stringify([req.runId, child.id])).slice(0, 24)
      const controller = new AbortController()
      const { signal } = controller
      let tokens: number | null = null
      let reason: Stop | undefined
      let writes = Promise.resolve()
      const record = (state: string) => {
        const payload = { id: key, parentId: req.runId, host: port.hostId, depth: 1, model: req.model!.id,
          state, tokens, ...(reason ? { reason } : {}) }
        writes = writes.then(() => req.onEvent!('nativeExploration', payload))
        return writes
      }
      const stop = (why: Stop) => {
        if (signal.aborted) return
        reason = why
        controller.abort(new WorkbenchError('CANCELED', '原生探索已请求停止。', 409))
        void Promise.resolve().then(() => child.cancel()).catch(() => {})
      }
      const canceled = () => stop('canceled')
      seen.add(child.id)
      // Reserve the slot synchronously, before the first permission check can yield.
      const done = Promise.resolve().then(async () => {
        const timeout = setTimeout(() => stop('timeout'), Math.min(2_147_483_647, deadline - Date.now()))
        const watch = setInterval(() => {
          if (Date.now() >= deadline) stop('timeout')
          else try { verify() } catch { stop('revoked') }
        }, Math.max(1, Math.min(250, deadline - Date.now())))
        req.signal!.addEventListener('abort', canceled, { once: true })
        let started = false
        let complete = false
        let readable = false
        const verifyGrant = () => {
          if (!readable) throw denied()
          signal.throwIfAborted()
          try { verify() } catch (error) {
            stop(Date.now() >= deadline ? 'timeout' : 'revoked')
            throw error
          }
        }
        try {
          await record('running')
          verify()
          signal.throwIfAborted()
          started = readable = true
          const answer = await Promise.race([
            child.run({
              signal,
              async read(name, args) {
                verifyGrant()
                if (name !== 'read' && name !== 'list_files') throw denied()
                const output = await server.invoke!(name, args, signal)
                verifyGrant()
                return output
              },
              usage(value) {
                verifyGrant()
                if (!Number.isSafeInteger(value) || value < 0) throw denied()
                // Counters are cumulative for one child ID. Replayed samples
                // must neither cancel a live sibling nor charge a second time.
                if (tokens !== null && value <= tokens) return
                const delta = value - (tokens ?? 0)
                if (!Number.isSafeInteger(billed + delta)) throw denied()
                billed += delta
                tokens = value
                void record('usage').catch(() => stop('revoked'))
              },
            }),
            new Promise<never>((_, reject) => {
              if (signal.aborted) reject(signal.reason)
              else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            }),
          ])
          verifyGrant()
          if (tokens === null) throw new WorkbenchError('CONFLICT', '未取得子代理用量，无法结算原轮次。', 409)
          complete = true
          return answer
        } finally {
          readable = false
          if (!complete && started) stop(reason ?? 'parent_closed')
          const exited = !started || await confirmedExit(child)
          clearTimeout(timeout)
          clearInterval(watch)
          req.signal!.removeEventListener('abort', canceled)
          if (!exited) {
            unconfirmed = true
            stop('parent_closed')
          }
          await record(!exited ? 'unverified' : !started ? 'denied' : reason ? 'stopped' : 'completed')
          if (!exited) throw new WorkbenchError('CONFLICT', '未能确认原生子代理已退出，请核对执行追踪。', 409)
          signal.throwIfAborted()
        }
      }).finally(() => { active.delete(key) })
      active.set(key, { stop, done })
      return done
    },
  }
  let result: AgentTurnResult
  try {
    result = await port.runTurn(req, exploration)
  } finally {
    closing = true
    for (const entry of active.values()) entry.stop('parent_closed')
    await Promise.allSettled([...active.values()].map(entry => entry.done))
    if (unconfirmed) throw new WorkbenchError('CONFLICT', '原生子代理退出状态待核对。', 409, { nativeExit: 'unverified' })
  }
  // Pilot adapters report parent-only tokens. Child counters are cumulative.
  if (!billed || result.tokensUsed === null) return result
  const total = result.tokensUsed + billed
  if (!Number.isSafeInteger(total) || result.tokensUsed < 0) throw denied()
  return { ...result, tokensUsed: total }
}
