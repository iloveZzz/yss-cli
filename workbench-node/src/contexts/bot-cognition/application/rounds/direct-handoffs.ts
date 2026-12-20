import { z } from 'zod'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { pendingScope } from '../../../../protocol/contracts/bot-channel-activity.js'
import type { DirectRequest } from '../../../../protocol/contracts/bot-direct.js'
import type { ModelRow } from '../../../../store.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import type { ScopeAccess } from '../related-folders.js'
import type { RoundRuntimeContext } from './round-types.js'

const kind = 'botDirectRequest'
const version = z.int().nonnegative()
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const cancel = z.strictObject({ id: opaqueId })
const retry = z.strictObject({ roundId: opaqueId, version, homeId: identifier.optional(), scopeRef: digest.optional(), scopeVersion: digest.optional() })
const changed = (reason = '话题或接收范围已变化，请重新核对。'): never => {
  throw new WorkbenchError('CONCURRENT_CHANGE', reason, 409)
}

export class DirectHandoffs {
  constructor(private readonly ctx: RoundRuntimeContext) {}

  private source(id: string) {
    const row = this.ctx.directoryRepo.findForWrite('botConversation', id)
    const directory = this.ctx.directoryRepo.find('botCatalog', 'main')
    if (!row || row.delegationIsolated || row.archived || this.ctx.contextSync?.isConversationInvalidated(id) ||
        !asArray(directory?.assistants).some(a => a.id === row.ownerId && !a.archived))
      throw new WorkbenchError('FORBIDDEN', '原单聊不可用。', 403)
    return row
  }

  private async checkSource(id: string, access: ScopeAccess, writing = false) {
    const source = this.source(id)
    await access(String(asObject(source.checkout).projectId || '') || undefined, 'read')
    const live = this.source(id)
    if (source.ownerId !== live.ownerId || source.contextStart !== live.contextStart ||
        JSON.stringify(source.checkout) !== JSON.stringify(live.checkout)) changed()
    if (writing && (this.ctx.isClosing() || this.ctx.isStalled?.()))
      throw new WorkbenchError('NOT_READY', '服务中断，恢复后请手动核对。', 503)
    return live
  }

  private records(source: ModelRow) {
    return this.ctx.directoryRepo.listByIndex(kind, '$.bot.conversationId', String(source.id))
      .filter(r => r.conversationId === source.id && r.ownerId === source.ownerId && r.contextStart === source.contextStart)
      .sort((a, b) => Number(a.draftVersion) - Number(b.draftVersion))
  }

  async list(id: string, access: ScopeAccess) {
    const source = await this.checkSource(id, access)
    const rows = this.records(source)
    const items = await Promise.all(rows.map(async (row): Promise<DirectRequest> => {
      const result: DirectRequest = {
        kind: 'directRequest', id: String(row.id), createdAt: String(row.createdAt), updatedAt: String(row.createdAt),
        prompt: String(row.prompt), pending: row === rows.at(-1) && !row.matterId && !row.localOnly && !row.cancelled,
        cancelled: row.cancelled ? true : undefined,
        localOnly: row.localOnly ? true : undefined,
      }
      if (!row.matterId) return result
      try {
        const m = this.ctx.matters?.service.get(String(row.matterId))
        if (!m || m.channelId !== row.channelId || m.conversationId !== row.target || m.projectId !== row.projectId) return result
        const projects = [m.projectId, ...m.home?.members.map(p => p.projectId) ?? [], ...m.plan?.steps.map(s => s.projectId) ?? [],
          ...m.tasks.map(t => t.projectId), ...m.scopes.map(s => s.projectId),
          ...m.evidence.map(e => e.projectId), ...m.deliveries.flatMap(d => d.projectIds)]
        for (const project of new Set(projects)) if (project) await access(project, 'read')
        const live = this.ctx.matters!.context(m.conversationId)
        if (live.channelId !== m.channelId || live.projectId !== m.projectId ||
            this.ctx.matters!.service.get(m.id)?.version !== m.version) return result
        result.link = { conversationId: m.conversationId, matterId: m.id, status: m.status,
          pendingAuthorization: m.status === 'authorization' || m.scopes.some(s => pendingScope(m, s)),
          paused: !!m.deferred, delivered: m.status === 'completed' && !!m.isolation, revoked: !!m.isolation?.revokedAt }
        result.updatedAt = m.updatedAt
      } catch { /* No existence, names, counts or project hints for inaccessible work. */ }
      return result
    }))
    const live = this.source(id)
    if (source.ownerId !== live.ownerId || source.contextStart !== live.contextStart || source.version !== live.version) changed()
    return { items }
  }

  // Old private requests may be dismissed. They are never forwarded.
  async cancel(id: string, body: unknown, access: ScopeAccess) {
    const input = cancel.parse(body)
    return this.ctx.admin.runWithConversationLock(id, 'workbench', async () => {
      const source = await this.checkSource(id, access, true)
      const rows = this.records(source)
      const row = rows.find(r => r.id === input.id)
      if (!row || row.matterId || row.localOnly) return changed('请求状态已变化，请核对原消息。')
      if (row.cancelled) return { cancelled: true }
      if (row !== rows.at(-1)) return changed()
      // Confirmation and cancellation compete for the same unconsumed request.
      // Leave the original text in private history without touching a newer draft.
      this.ctx.store.commitEffects({
        guards: [{ kind, id: input.id, expectedVersion: 1 },
          { kind: 'botConversation', id, expectedVersion: Number(source.version) }],
        records: [{ kind, id: input.id, payload: { ...row, version: 2, cancelled: true, updatedAt: new Date().toISOString() } }],
      })
      this.ctx.onChanged?.()
      return { cancelled: true }
    })
  }

  async retry(id: string, body: unknown, access: ScopeAccess, homeOwner: boolean) {
    const input = retry.parse(body)
    const source = await this.checkSource(id, access, true)
    const requestId = sha256(JSON.stringify(['direct-retry', id, input.roundId])).slice(0, 32)
    const { rounds } = this.ctx.bots.conversation(id)
    if (rounds.some(r => r.requestId === requestId && asObject(r.bot).directRetryOf === input.roundId)) return { accepted: true }
    const prior = rounds.at(-1)
    const bot = asObject(prior?.bot)
    if (!prior || prior.id !== input.roundId || source.version !== input.version || bot.assistantId !== source.ownerId ||
        source.contextStart !== bot.contextStart || !['canceled', 'cancelled', 'stopped'].includes(String(prior.status)) ||
        bot.gitPending || bot.gitPushPending || bot.delegation || bot.delegationWakeup || bot.fromQueuedNote || bot.submissionSource ||
        !bot.prompt || bot.reference || asArray(bot.images).length || asArray(bot.composerReferences).length ||
        asObject(source.checkout).projectId !== asObject(bot.checkout).projectId)
      changed('原答复的范围或材料需要核对，请在原消息中检查。')
    await this.ctx.startRound(id, {
      requestId, prompt: bot.prompt, assistantId: source.ownerId, version: input.version, draftVersion: 0, grantId: null,
      expectedRuntime: bot.requestedRuntime ?? bot.runtime, homeId: input.homeId, scopeVersion: input.scopeVersion, scopeRef: input.scopeRef,
    }, { directRetryOf: input.roundId, fromGuidance: true, workspaceAccess: access, homeOwner })
    return { accepted: true }
  }
}
