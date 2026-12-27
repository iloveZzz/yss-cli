import { captureAgentPolicy } from '../../agent-runtime/index.js'
import { WorkbenchError } from '../../../protocol.js'
import { channelPermission, conversationPermission, isBotPermission, limitBotPermission, type BotPermission, type TaskAccess } from '../../../protocol/contracts/bot-access.js'
import type { ModelRow } from '../../../store.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'

export type { TaskAccess } from '../../../protocol/contracts/bot-access.js'

type Reader = Pick<BotDirectoryRepository, 'find'>
export function defaultPermission(repo: Reader, conv: ModelRow): BotPermission {
  const catalog = repo.find('botCatalog', 'main')
  const channel = (catalog?.channels as ModelRow[] | undefined)?.find(row => row.id === conv.ownerId)
  if (channel) return channelPermission(channel.settings as ModelRow)
  const owner = (catalog?.assistants as ModelRow[] | undefined)?.find(row => row.id === conv.ownerId)
  if (!owner) throw new WorkbenchError('CONCURRENT_CHANGE', '权限来源已失效，请重新核对。', 409)
  const options = repo.find('botAssistantOptions', String(owner.id))
  return conversationPermission(options?.permission, 'requestEdit')
}

export function captureAccess(repo: Reader, conv: ModelRow): TaskAccess {
  return {
    ...captureAgentPolicy(),
    conversationId: String(conv.id),
    permission: conversationPermission(conv.permission, defaultPermission(repo, conv)),
    revision: Number(conv.permissionRevision ?? 0),
  }
}

export function savedAccess(value: unknown): TaskAccess | undefined {
  const data = value as TaskAccess | undefined
  if (data == null) return
  if (!isBotPermission(data.permission) || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
      typeof data.conversationId !== 'string' || !data.conversationId)
    throw new WorkbenchError('INVALID_INPUT', '任务权限记录无效，请重新发送。')
  return data
}

// Two monotone markers suffice for three levels. A restriction remains effective
// even if the user raises the default before the next tool call or a restart.
export function recordPermissionChange(conv: ModelRow, before: BotPermission, after: BotPermission) {
  if (before === after) return
  const revision = Number(conv.permissionRevision ?? 0) + 1
  conv.permissionRevision = revision
  if (after === 'readOnly') conv.readOnlySince = revision
  if (after === 'requestEdit' && before === 'fullAccess') conv.askSince = revision
}

export function currentAccess(repo: Reader, task: TaskAccess): BotPermission {
  const source = repo.find('botConversation', task.conversationId)
  if (!source || source.archived || Number(source.permissionRevision ?? 0) < task.revision)
    throw new WorkbenchError('CONCURRENT_CHANGE', '原会话权限已失效，请重新核对。', 409)
  if (Number(source.readOnlySince ?? 0) > task.revision) return 'readOnly'
  const accepted = Number(source.askSince ?? 0) > task.revision
    ? limitBotPermission(task.permission, 'requestEdit') : task.permission
  return limitBotPermission(captureAccess(repo, source).permission, accepted)
}

type Write = { kind: string; id: string; payload: ModelRow | null }
/** Include the markers in the same commit as a changed default. No rewrite on raises. */
export function recordInheritedDrop(repo: BotDirectoryRepository, writes: Write[], ownerId: string,
  before: BotPermission, after: BotPermission) {
  if (limitBotPermission(before, after) === before) return
  for (const source of repo.list('botConversation')) {
    if (source.ownerId !== ownerId || source.permission != null || source.delegationIsolated || source.archived) continue
    const pending = writes.find(row => row.kind === 'botConversation' && row.id === source.id)
    const payload = pending ? pending.payload : { ...source }
    if (!payload || payload.permission != null) continue
    recordPermissionChange(payload, before, after)
    if (!pending) writes.push({ kind: 'botConversation', id: String(source.id), payload })
  }
}

export function queuedAccess(repo: Reader, id: string) {
  const conv = repo.find('botConversation', id)
  if (!conv || conv.archived || conv.delegationIsolated)
    throw new WorkbenchError('CONFLICT', '请核对原会话后再加入队列。', 409)
  return { taskAccess: captureAccess(repo, conv), projectId: String((conv.checkout as ModelRow)?.projectId ?? '') || null }
}

export function writableAccess(mode: BotPermission) {
  if (mode === 'readOnly') throw new WorkbenchError('FORBIDDEN', '运行设置已收紧为仅工作区，可以继续读取。', 403)
  return mode
}

/** Refresh pending records for display without changing their original authorization. */
export function displayedAccess(repo: Reader, stored: unknown, mode: unknown) {
  try {
    const task = savedAccess(stored)
    return task ? limitBotPermission(mode, currentAccess(repo, task)) : conversationPermission(mode, 'readOnly')
  } catch {
    return 'readOnly' as const
  }
}
