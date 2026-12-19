import { z } from 'zod'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { asksForAnswer, asksForStatus, businessDelivery } from '../../../../protocol/contracts/bot-channel-routing.js'
import { currentMatterSpec } from '../matters/matter-spec.js'
import { pendingScope } from '../../../../protocol/contracts/bot-channel-activity.js'
import type { DirectRequest, DirectTarget } from '../../../../protocol/contracts/bot-direct.js'
import type { MatterSpecSource } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import type { ScopeAccess } from '../related-folders.js'
import type { RoundRuntimeContext } from './round-types.js'

const kind = 'botDirectRequest'
const version = z.int().nonnegative()
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const prepare = z.strictObject({ requestId: identifier, version, draftVersion: version, prompt: z.string().trim().min(1).max(32768),
  localOnly: z.literal(true).optional() })
const cancel = z.strictObject({ id: opaqueId })
const preview = z.strictObject({ id: opaqueId, conversationId: opaqueId, summary: z.string().trim().max(32768).optional() })
const confirm = preview.extend({ fingerprint: digest, summary: z.string().trim().min(1).max(32768) })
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

  // A proposal consumes just the typed text. Attachments, references and unrelated drafts stay private.
  async prepare(id: string, body: unknown, access: ScopeAccess) {
    const input = prepare.parse(body)
    const key = sha256(JSON.stringify([id, input.requestId])).slice(0, 32)
    return this.ctx.admin.runWithConversationLock(id, 'workbench', async () => {
      const source = await this.checkSource(id, access, true)
      const saved = this.ctx.directoryRepo.findForWrite(kind, key)
      if (saved) {
        if (saved.conversationId !== id || saved.ownerId !== source.ownerId || saved.contextStart !== source.contextStart ||
            saved.localOnly !== input.localOnly ||
            saved.prompt !== input.prompt || saved.draftVersion !== input.draftVersion) changed()
        return { id: key }
      }
      const { conversation, rounds } = this.ctx.bots.conversation(id)
      const draft = conversation.draft
      if (source.version !== input.version || draft.version !== input.draftVersion ||
          String(draft.text ?? '').trim() !== input.prompt || rounds.some(r => !terminalJobStatus(String(r.status))) ||
          this.ctx.handoff?.isDraftingForConversation(id)) changed('单聊或草稿已变化，请先核对原消息。')
      const now = new Date().toISOString()
      this.ctx.store.commitEffects({
        guards: [{ kind, id: key, mustNotExist: true }, { kind: 'botConversation', id, expectedVersion: input.version }],
        records: [
          { kind, id: key, payload: { id: key, version: 1, bot: { conversationId: id }, conversationId: id,
            ownerId: source.ownerId, contextStart: source.contextStart, prompt: input.prompt, draftVersion: input.draftVersion,
            localOnly: input.localOnly, createdAt: now, updatedAt: now } },
          { kind: 'botConversation', id, payload: { ...source,
            draft: { ...asObject(source.draft), version: input.draftVersion + 1, text: '' } } },
        ],
      })
      this.ctx.onChanged?.()
      return { id: key }
    })
  }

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

  private target(conversationId: string) {
    const ctx = this.ctx
    const runtime = ctx.matters
    if (!runtime) throw new WorkbenchError('NOT_READY', '频道服务暂不可用。', 503)
    const context = runtime.context(conversationId)
    const catalog = ctx.directoryRepo.findForWrite('botCatalog', 'main')
    const channel = asArray(catalog?.channels).find(c => c.id === context.channelId)
    const topic = ctx.directoryRepo.findForWrite('botConversation', conversationId)
    if (!channel || !topic || channel.currentId !== conversationId || topic.delegationIsolated) return changed('目标话题已变更，请重新选择频道。')
    const assistants = asArray(catalog?.assistants)
    const members = context.memberIds.map(id => {
      const assistant = assistants.find(a => a.id === id && !a.archived)
      if (!assistant) return changed()
      return { id, name: String(asObject(assistant.settings).name), host: context.hostId === id,
        version: assistant.version, revision: ctx.directoryRepo.find('botAssistantOptions', id)?.revision }
    })
    const project = ctx.workbench.catalog().projects.find(p => p.active && p.id === context.projectId)
    if (context.projectId && !project) return changed('目标工程已不可用。')
    const fingerprint = sha256(JSON.stringify([channel.id, channel.settings, channel.version, conversationId, topic.checkout,
      topic.permission, topic.contextStart, members, context.projectsByMember, project?.rootPath]))
    const target: DirectTarget = {
      conversationId, name: String(asObject(channel.settings).name), project: project ? String(project.name || project.id) : undefined,
      recipients: members.map(({ id, name, host }) => ({ id, name, host })), fingerprint,
    }
    return { runtime, target, context, topic, catalogVersion: Number(catalog?.version) }
  }

  private async reviewed(id: string, input: z.infer<typeof preview>, access: ScopeAccess) {
    const initial = this.target(input.conversationId)
    for (const pid of new Set([initial.context.projectId, ...initial.context.projectIds ?? []])) if (pid) await access(pid, 'read')
    const source = await this.checkSource(id, access, true)
    const row = this.records(source).at(-1)
    if (row?.id !== input.id || row.localOnly || row.cancelled) return changed('请核对本话题最新的转交请求。')
    const current = this.target(input.conversationId)
    if (current.target.fingerprint !== initial.target.fingerprint) return changed()
    const text = instructionText(input.summary ?? '')
    let spec: MatterSpecSource | undefined
    const explicit = /规格|spec/i.test(text)
    if (text && (asksForStatus(text) || asksForAnswer(text) || /(?:不许|禁止|不用|不要|暂不|别)(?:再)?(?:委派|转交|分工|转发|联系)/.test(text))) {
      current.target.issue = '咨询、进度查询或取消转交可留在原对话。'
    } else if (!row.matterId && current.context.projectId && (explicit || businessDelivery(text))) {
      try {
        spec = current.context.specSource?.(text)
        if (spec) {
          current.target.spec = { id: spec.specId, title: spec.title, version: spec.version, checks: spec.acceptance.length }
        } else if (explicit) current.target.issue = '请核对频道可用的规格与确认版。'
      } catch (cause) {
        current.target.issue = cause instanceof WorkbenchError ? cause.message : '请核对频道可用的规格与确认版。'
      }
    }
    current.target.fingerprint = sha256(JSON.stringify([current.target.fingerprint, row.id, input.summary,
      current.target.spec, spec?.decisionIds, spec?.scope, spec?.materials]))
    return { ...current, source, row, spec }
  }

  async preview(id: string, body: unknown, access: ScopeAccess) {
    const { target, row } = await this.reviewed(id, preview.parse(body), access)
    if (row.matterId) changed('这份请求已经处理，请刷新单聊。')
    return target
  }

  async confirm(id: string, body: unknown, access: ScopeAccess) {
    const input = confirm.parse(body)
    try { assertNoMemorySecrets('direct-handoff', input.summary) }
    catch { throw new WorkbenchError('INVALID_INPUT', '摘要中有敏感信息，请先移除再转交。', 400) }
    await this.ctx.matters?.capabilities.prepare()
    const { runtime, target, context, row, topic, source, catalogVersion, spec } = await this.reviewed(id, input, access)
    const fingerprint = sha256(JSON.stringify(input))
    if (row.matterId) {
      if (row.confirmation !== fingerprint) changed('原请求已经处理，请核对原消息。')
      return { accepted: true }
    }
    if (target.issue) return changed(target.issue)
    if (input.fingerprint !== target.fingerprint) return { accepted: false, target }
    if (!context.projectId || !target.project) changed('这个频道仅用于讨论，请先绑定工程。')
    if (!target.recipients.some(member => member.host)) changed('频道缺少可接手的成员。')

    // Reuse the channel's own intake path without starting a round or carrying over any permission.
    const records: Array<{ kind: string; id: string; payload: ModelRow }> = []
    const same = runtime.service.list(context.conversationId).filter(m => m.channelId === context.channelId &&
      m.projectId === context.projectId && m.goal === input.summary && m.status !== 'terminated' && m.status !== 'stopping' &&
      (m.preparation && !target.spec || m.specSource?.specId === target.spec?.id && m.specSource?.version === target.spec?.version))
    if (same.length > 1) changed('多份工作与摘要相符，请在频道内核对原事项。')
    const matter = same[0] ?? runtime.service.select(context, {
      requestId: sha256(JSON.stringify(['direct', input.id])).slice(0, 32), prompt: input.summary, newMatter: true,
    }, false, records).matter
    if (!matter) return changed('请写明要交办的目标。咨询或进度查询可留在原对话。')
    if (matter.specSource && (!currentMatterSpec(context, matter) || !matter.preparation &&
      (target.spec?.id !== matter.specSource.specId || target.spec.version !== matter.specSource.version)))
      return changed('确认版已变化，请重新核对再转交。')
    // Investigation-only work keeps its original checks and permissions. Still pin the exact version
    // reviewed in the private preview so the next handoff can find this same goal and version.
    if (spec && !matter.specSource) {
      const staged = records.find(r => r.kind === 'botChannelMatter' && r.id === matter.id)
      if (!staged || spec.projectId !== matter.projectId) return changed()
      staged.payload.specSource = spec
    }
    const key = { kind, id: input.id }
    this.ctx.store.commitEffects({
      guards: [{ ...key, expectedVersion: 1 }, { kind: 'botConversation', id, expectedVersion: Number(source.version) },
        { kind: 'botConversation', id: input.conversationId, expectedVersion: Number(topic.version) },
        { kind: 'botCatalog', id: 'main', expectedVersion: catalogVersion },
        ...records.map(r => ({ kind: r.kind, id: r.id, mustNotExist: true }))],
      records: [...records, { ...key, payload: { ...row, version: 2, updatedAt: new Date().toISOString(),
        confirmation: fingerprint, matterId: matter.id, target: matter.conversationId, channelId: matter.channelId, projectId: matter.projectId } }],
    })
    this.ctx.onChanged?.()
    return { accepted: true }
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
