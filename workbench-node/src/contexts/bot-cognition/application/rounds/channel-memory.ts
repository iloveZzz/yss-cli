import { z } from 'zod'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { routingScope } from '../../../../protocol/contracts/bot-professional-routing.js'
import type { ModelRow } from '../../../../store.js'
import { asObject as obj, asArray } from '../local-bot-prompt.js'
import {
  decisionsByJob,
  historicalTurns,
  matterOf,
  roundAnswers,
  safeHistoryText,
  excerpt,
} from '../handoff/conversation-history.js'
import type { RoundRuntimeContext, ExecuteRoundParams } from './round-types.js'

export type Reader = { assistantId: string; scope: string; checkout: ModelRow }
function live(row: ModelRow) {
  return (
    !row.invalidatedNeedsFresh &&
    !row.archived &&
    !row.deleted &&
    !row.revoked &&
    !row.invalidated &&
    !row.withdrawn &&
    !['archived', 'deleted', 'revoked', 'invalidated', 'withdrawn'].includes(String(row.status))
  )
}
function ordinary(job: ModelRow, conv: ModelRow) {
  const bot = obj(job.bot)
  return (
    live(job) &&
    live(bot) &&
    live(conv) &&
    !conv.delegationIsolated &&
    !matterOf(job) &&
    bot.conversationId === conv.id &&
    bot.contextStart === conv.contextStart &&
    !bot.consultation &&
    !bot.fromQueuedNote &&
    !bot.submissionSource &&
    !bot.verificationSource &&
    !bot.matterExpert &&
    !bot.delivery &&
    !bot.delegation &&
    !bot.delegationWakeup &&
    !bot.approvedOpinions
  )
}

// Store audience at publication. A route identifies the handler, not the readers.
export function publication(ctx: RoundRuntimeContext, conv: ModelRow, recipient: string, restricted: boolean) {
  const current = ctx.matters!.context(String(conv.id))
  const readers = current.memberIds.flatMap((id) => {
    if (restricted && id !== recipient) return []
    let cap
    try {
      cap = current.capability?.(id)
    } catch {
      return []
    }
    return cap && !cap.blocked && cap.deliveryTag && cap.projectId && cap.folderScope !== 'blocked'
      ? [{ id, scope: sha256(routingScope(cap)) }]
      : []
  })
  return {
    channelId: conv.ownerId,
    projectId: obj(conv.checkout).projectId,
    visibility: restricted ? 'direct' : 'channel',
    readers,
  }
}

export function visibleTurn(conv: ModelRow, job: ModelRow, reader: Reader) {
  if (!ordinary(job, conv)) return false
  const bot = obj(job.bot),
    checkout = obj(bot.checkout),
    audience = obj(bot.topicAudience)
  if (bot.assistantId === reader.assistantId)
    return (
      bot.routingScope === reader.scope &&
      checkout.projectId === reader.checkout.projectId &&
      checkout.identity === reader.checkout.identity &&
      checkout.branch === reader.checkout.branch
    )
  return (
    !!conv.ownerId &&
    audience.channelId === conv.ownerId &&
    audience.visibility === 'channel' &&
    !!audience.projectId &&
    audience.projectId === obj(conv.checkout).projectId &&
    asArray(audience.readers).some((r) => r.id === reader.assistantId && r.scope === sha256(reader.scope))
  )
}

function currentReader(ctx: RoundRuntimeContext, cid: string, id: string, checkout: ModelRow) {
  const conv = ctx.directoryRepo.find('botConversation', cid)
  if (!conv || !live(conv) || conv.delegationIsolated || ctx.contextSync?.isConversationInvalidated(cid)) return
  const current = ctx.matters?.context(cid)
  const cap = current?.capability?.(id)
  if (
    !current?.memberIds.includes(id) ||
    !cap?.deliveryTag ||
    cap.blocked ||
    !cap.projectId ||
    cap.folderScope === 'blocked' ||
    cap.projectId !== checkout.projectId
  )
    return
  return { assistantId: id, scope: routingScope(cap), checkout }
}

function events(ctx: RoundRuntimeContext, id: string, kind: string) {
  const result: ModelRow[] = []
  let cursor = 0
  for (;;) {
    const page = ctx.store.jobEvents(id, cursor)
    for (const e of page.items) if (e.kind === kind) result.push(obj(e.payload))
    if (!page.hasMore || page.nextAfter <= cursor) break
    cursor = page.nextAfter
  }
  return result
}
function messages(ctx: RoundRuntimeContext, job: ModelRow) {
  const rows = events(ctx, String(job.id), 'item/completed').map((e) => obj(e.item))
  const replies = rows
    .filter((i) => live(i) && i.type === 'agentMessage' && typeof i.text === 'string')
    .map((i) => String(i.text))
  if (!replies.length && (job.reply || job.replyExcerpt)) replies.push(String(job.reply || job.replyExcerpt))
  return [String(obj(job.bot).prompt ?? ''), ...replies].map(safeHistoryText)
}

const shareInput = z.strictObject({
  jobId: opaqueId,
  recipient: opaqueId,
  index: z.number().int().nonnegative().optional(),
  digest: z.string().length(64).optional(),
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().positive().optional(),
})
export function shareHistory(ctx: RoundRuntimeContext, cid: string, body: unknown) {
  const input = shareInput.parse(body)
  const { conversation: conv, rounds } = ctx.bots.conversation(cid)
  const job = historicalTurns(rounds).find((r) => r.id === input.jobId)
  const cap = ctx.matters?.context(cid).capability?.(input.recipient)
  const reader = cap && currentReader(ctx, cid, input.recipient, { projectId: cap.projectId })
  if (
    !reader ||
    !job ||
    !ordinary(job, conv) ||
    !obj(job.bot).routingScope ||
    obj(obj(job.bot).topicAudience).visibility === 'direct' ||
    obj(job.bot).assistantId === input.recipient
  )
    throw new WorkbenchError('FORBIDDEN', '仅可分享有权转交的普通频道历史。', 403)
  const texts = messages(ctx, job)
  const digest = sha256(JSON.stringify([cid, input.jobId, input.recipient, reader.scope, texts]))
  if (input.index === undefined) return { texts, digest }
  const { index, start, end } = input
  const text = texts[index]
  if (
    !text ||
    start === undefined ||
    end === undefined ||
    start >= end ||
    end > text.length ||
    end - start > 4000 ||
    !text.slice(start, end).trim() ||
    digest !== input.digest ||
    safeHistoryText(text.slice(start, end)) !== text.slice(start, end)
  )
    throw new WorkbenchError('CONCURRENT_CHANGE', '请重新选择最多 4000 字的有效片段。', 409)
  // Only an offset grant. Never persist another copy of the source message.
  const payload = { ...input, scope: sha256(reader.scope) }
  if (
    !events(ctx, input.jobId, 'botHistoryShare').some(
      (e) => e.digest === digest && e.index === index && e.start === start && e.end === end,
    )
  )
    ctx.store.commitEffects({
      events: [{ jobId: input.jobId, kind: 'botHistoryShare', payload, createdAt: new Date().toISOString() }],
    })
  return { shared: true }
}
function shared(ctx: RoundRuntimeContext, job: ModelRow, reader: Reader) {
  const id = String(job.id)
  if (!ctx.store.firstJobEventPayload(id, 'botHistoryShare')) return []
  const grants = events(ctx, id, 'botHistoryShare').filter(
    (g) => g.recipient === reader.assistantId && g.scope === sha256(reader.scope),
  )
  if (!grants.length) return []
  const texts = messages(ctx, job)
  const digest = sha256(JSON.stringify([obj(job.bot).conversationId, id, reader.assistantId, reader.scope, texts]))
  return grants
    .filter((g) => g.digest === digest)
    .map((g) => '用户分享的片段 · ' + texts[Number(g.index)].slice(Number(g.start), Number(g.end)))
}

function* sources(ctx: RoundRuntimeContext, conv: ModelRow, reader: Reader, onlyOther: boolean) {
  const main = obj(conv.checkout).projectId
  const structured = ctx.directoryRepo.list('botStructuredInput').filter(live)
  const others = ctx.directoryRepo
    .list('botConversation')
    .filter(
      (c) =>
        c.id !== conv.id &&
        !!main &&
        c.ownerId === conv.ownerId &&
        live(c) &&
        !c.delegationIsolated &&
        obj(c.checkout).projectId === main,
    )
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  for (const c of onlyOther ? others : [conv, ...others]) {
    const cid = String(c.id)
    if (!live(c) || ctx.contextSync?.isConversationInvalidated(cid)) continue
    let target = reader
    if (c !== conv) {
      try {
        const other = currentReader(ctx, cid, reader.assistantId, reader.checkout)
        if (!other || other.scope !== reader.scope) continue
        target = other
      } catch {
        continue
      }
    }
    const jobs = historicalTurns(ctx.bots.conversation(cid).rounds).reverse()
    const cards = decisionsByJob(structured, cid, null)
    for (const job of jobs) {
      if (!ordinary(job, c)) continue
      const id = String(job.id)
      if (!visibleTurn(c, job, target)) {
        for (const text of shared(ctx, job, reader)) yield { cid, id, time: String(job.createdAt), text, kind: '分享' }
        continue
      }
      const bot = obj(job.bot)
      const decisions = [...roundAnswers(ctx.store, id), ...(cards.decisions.get(id) ?? []).map(safeHistoryText)]
      if (cards.conflicts.has(id)) decisions.unshift('存在冲突，仅核对有歧义的条目。')
      const label = String(bot.assistantName ?? '助手') + ' · ' + String(job.status)
      for (const text of decisions) yield { cid, id, time: String(job.createdAt), text, kind: '用户答复' }
      if (onlyOther) {
        const summary = String(job.replyExcerpt ?? job.reply ?? '').trim()
        if (summary && ['completed', 'succeeded'].includes(String(job.status)))
          yield {
            cid,
            id,
            time: String(job.createdAt),
            text: excerpt(safeHistoryText(summary), 420),
            kind: label + ' · 助手进度，非用户决定',
          }
        const prompt = safeHistoryText(String(bot.prompt ?? ''))
        yield { cid, id, time: String(job.createdAt), text: prompt, kind: label + ' · 任务' }
      } else {
        const texts = messages(ctx, job)
        for (let i = texts.length - 1; i >= 0; i--)
          yield { cid, id, time: String(job.createdAt), text: texts[i], kind: i ? label : '用户' }
      }
    }
  }
}

export function projectContinuity(ctx: RoundRuntimeContext, conv: ModelRow, reader: Reader, compact: boolean) {
  const lines: string[] = []
  const decisions: string[] = []
  let size = 0,
    decisionSize = 0
  for (const s of sources(ctx, conv, reader, true)) {
    const line =
      '[' + s.cid.slice(0, 8) + '/' + s.id.slice(0, 8) + ' ' + s.kind + '] ' + excerpt(s.text, compact ? 320 : 900)
    if (s.kind === '用户答复' || s.kind === '分享') {
      if (decisionSize + line.length <= (compact ? 900 : 3600)) {
        decisions.push(line)
        decisionSize += line.length
      }
    } else if (size + line.length <= (compact ? 700 : 2400)) {
      lines.push(line)
      size += line.length
    }
    if (decisionSize >= (compact ? 650 : 2800) && size >= (compact ? 350 : 1600)) break
  }
  return [...lines.reverse(), ...decisions.reverse()].join('\n')
}
export function topicShares(ctx: RoundRuntimeContext, conv: ModelRow, reader: Reader, rounds: ModelRow[]) {
  return rounds
    .filter((r) => ordinary(r, conv) && !visibleTurn(conv, r, reader))
    .flatMap((r) => shared(ctx, r, reader))
    .join('\n')
    .slice(-8000)
}

export function channelSearch(ctx: RoundRuntimeContext, p: ExecuteRoundParams, verify?: () => Promise<void>) {
  if (
    !p.historyScope ||
    !p.checkoutSnapshot ||
    !p.channelId ||
    p.matterId ||
    p.separateAnswer ||
    p.matterExpert ||
    p.channelMaterials ||
    p.delegation ||
    p.automatedMatter
  )
    return
  const scope = p.historyScope
  const cursors = new Map<string, { key: string; offset: number; expires: number }>()
  return async (
    input: { query: string; scope?: string; since?: string; cursor?: string },
    signal?: AbortSignal,
    budget = 8000,
  ) => {
    const fail = (text: string) => ({ text, isError: true, errorCode: 'history_unavailable' })
    try {
      signal?.throwIfAborted()
      p.controller.signal.throwIfAborted()
      await verify?.()
      signal?.throwIfAborted()
      p.verifyChannelDelivery?.()
      const reader = currentReader(ctx, p.convId, p.assistantId, p.checkoutSnapshot!)
      const conv = ctx.directoryRepo.find('botConversation', p.convId)
      if (!reader || reader.scope !== scope || !conv || conv.ownerId !== p.channelId || ctx.isClosing())
        return fail('接收范围已变化，请在当前话题重新查询。')
      if (input.scope === 'personal_memory') return fail('频道不提供个人记忆。')
      const query = input.query.trim().toLowerCase()
      const terms = query.split(/\s+/).filter(Boolean)
      const matches = (value: string) => terms.every((term) => value.includes(term))
      const hits: string[] = []
      if (
        input.scope &&
        !['conversation', 'conversation_round', 'channel', 'project_fact', 'all', 'history'].includes(input.scope)
      )
        return fail('当前频道可检索对话原文或工程事实。')
      const since = input.since ? Date.parse(input.since) : 0
      if (!Number.isFinite(since)) return fail('请提供有效的起始时间。')
      const limit = Math.min(8000, Math.max(512, budget))
      const step = Math.min(1800, Math.floor(limit / 2))
      if (!input.scope || input.scope === 'all' || input.scope === 'project_fact') {
        const facts = ctx.memoryFacts?.getInjectableFactsForProject(String(reader.checkout.projectId)).eligible ?? []
        for (const f of facts)
          if (Date.parse(f.updatedAt) >= since && matches(f.text.toLowerCase()))
            hits.push('[工程事实 ' + f.id.slice(0, 8) + '] ' + excerpt(safeHistoryText(f.text), step))
      }
      if (input.scope !== 'project_fact')
        for (const s of sources(ctx, conv, reader, false)) {
          if (
            (input.scope === 'conversation' && s.cid !== p.convId) ||
            !s.text ||
            s.id === p.jobId ||
            Date.parse(s.time) < since
          )
            continue
          const haystack = s.text.toLowerCase()
          if (!matches(haystack)) continue
          const match = terms.length ? Math.min(...terms.map((term) => haystack.indexOf(term))) : 0
          const label = '[' + s.cid.slice(0, 8) + '/' + s.id.slice(0, 8) + ' ' + s.kind.slice(0, 80) + '] '
          for (let off = query ? Math.max(0, match - Math.floor(step / 3)) : 0; off < s.text.length; off += step) {
            hits.push(label + s.text.slice(off, off + step))
          }
        }
      const key = sha256(JSON.stringify([p.jobId, scope, input.scope, query, since, hits]))
      let index = 0
      if (input.cursor) {
        const page = cursors.get(input.cursor)
        if (!page || page.expires <= Date.now() || page.key !== key) return fail('历史或权限已变化，请重新检索。')
        index = page.offset
      }
      const start = index
      let text = '频道历史引用，仅供核对，不代表操作授权。\n'
      while (index < hits.length && text.length + hits[index].length + 100 <= limit) text += hits[index++] + '\n'
      if (index < hits.length) {
        const cursor = sha256(key + ':' + index)
        for (const [id, page] of cursors) if (page.expires <= Date.now() || cursors.size >= 128) cursors.delete(id)
        cursors.set(cursor, { key, offset: index, expires: Date.now() + 900000 })
        text += '下一页 cursor=' + cursor
      }
      ctx.store.commitEffects({
        events: [
          {
            jobId: p.jobId,
            kind: 'botReadOnlyToolCall',
            createdAt: new Date().toISOString(),
            payload: { tool: 'search_memory_and_history', scope: 'channel', hitCount: index - start, denied: false },
          },
        ],
      })
      return { text: hits.length ? text : '当前可见频道历史中未找到匹配内容。' }
    } catch {
      return fail('频道历史检索暂不可用，请继续处理不依赖该记录的部分。')
    }
  }
}
