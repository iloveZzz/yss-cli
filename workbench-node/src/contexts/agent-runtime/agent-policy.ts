import { AsyncLocalStorage } from 'node:async_hooks'
import { WorkbenchError } from '../../protocol.js'

/**
 * Only the authenticated entry point and server-owned records can narrow a task.
 * A nested dispatch cannot widen it. Never change process-wide adapter registration:
 * the same workbench simultaneously serves local, mobile and DSH callers.
 */
const restricted = new AsyncLocalStorage<true>()
export interface AgentPolicy { dshOnly?: true }

export function dshOnly(): boolean {
  return restricted.getStore() === true
}

export function captureAgentPolicy(...parents: (AgentPolicy | undefined)[]): AgentPolicy {
  return dshOnly() || parents.some(parent => parent?.dshOnly) ? { dshOnly: true } : {}
}

export function withAgentPolicy<T>(policy: AgentPolicy | undefined, action: () => T): T {
  return policy?.dshOnly && !dshOnly() ? restricted.run(true, action) : action()
}

export const dshOnlyMessage = '该任务仅允许 DeepSeek Harness。其他宿主的历史记录可查阅，请用 DSH 助手新建会话。'

export function assertAgentHost(host: unknown, policy?: AgentPolicy): void {
  if ((dshOnly() || policy?.dshOnly) && host !== 'dsh') {
    throw new WorkbenchError('FORBIDDEN', dshOnlyMessage, 403)
  }
}
