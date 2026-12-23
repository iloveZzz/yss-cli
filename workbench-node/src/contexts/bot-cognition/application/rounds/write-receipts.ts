import { projectFile, readLocal } from '../../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { hasUnknownResult, historicalTurns, matterOf, withinConversationScope } from '../handoff/conversation-history.js'
import type { DshFileWriteEvent } from '../../../agent-runtime/index.js'
import { asArray, asObject, decodePreview } from '../local-bot-prompt.js'
import { scanManagedContent } from '../../../../kernel/security/sanitize.js'
import { BOT_EVIDENCE_KIND, type ExecuteRoundParams, type RoundRuntimeContext } from './round-types.js'

// File guards are independent of history compaction and native session reuse.
// Keep paths in memory only, never inject prior file contents or approval decisions.
export function priorWrites(ctx: RoundRuntimeContext, rounds: ModelRow[], conv: ModelRow, solo: boolean, matterId?: string) {
  const paths = new Set<string>()
  let unknown = false
  for (const round of historicalTurns(rounds)) {
    if (!withinConversationScope(conv, round, solo) || matterOf(round) !== (matterId ?? null)) continue
    const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, String(round.id))
    unknown ||= hasUnknownResult(round, evidence)
    for (const file of asArray(evidence?.files)) {
      if (typeof file.path !== 'string') continue
      if (round.status === 'completed' && !file.mixed) paths.delete(file.path)
      else paths.add(file.path)
    }
  }
  return { paths, unknown }
}

export function receiptGuard(params: ExecuteRoundParams) {
  const prior = params.priorWrites
  if (prior?.unknown) params.unknownReceipt = true
  const observed = new Map<string, string>()
  return {
    read(path: string, digest: string) {
      if (prior?.paths.has(path)) observed.set(path, digest)
    },
    check(path: string, digest: string | null) {
      if (!prior?.paths.has(path)) return
      if (!observed.has(path)) throw new WorkbenchError('READ_BEFORE_WRITE', '原轮已写入此文件。请先读取并核对当前内容，勿重复写入。', 409)
      if (observed.get(path) !== digest) throw new WorkbenchError('CONCURRENT_CHANGE', '核对后文件已变化，请重新读取。', 409)
    },
  }
}

// A durable receipt proves a write took place. A later mismatch does not undo it.
export async function checkWrittenFiles(params: ExecuteRoundParams, verify: () => Promise<void>) {
  const summary = { recorded: params.diffs.size, verified: 0, changed: 0, uncertain: params.uncertainWrites?.size ?? 0 }
  if (!summary.recorded || (!params.checkoutRoot && !params.home) || params.controller.signal.aborted) return summary
  try { if (!params.home) await verify() } catch { return summary }
  for (const file of params.diffs.values()) {
    if (!file.afterDigest || params.controller.signal.aborted) continue
    try {
      const root = file.workspace?.root ?? params.checkoutRoot
      if (!root) continue
      if (file.workspace) await file.workspace.verify()
      const bytes = readLocal(projectFile(root, file.workspace?.relative ?? file.path), 20 * 1024 * 1024)
      if (sha256(bytes) === file.afterDigest) summary.verified++
      else { file.later = true; summary.changed++ }
    } catch { /* Missing, protected or unreadable. Keep the receipt without claiming verification. */ }
  }
  return summary
}

export function recordDiff(diffs: ExecuteRoundParams['diffs'], path: string, evt: DshFileWriteEvent, workspace?: import('../local-bot-prompt.js').FileDiffRecord['workspace']) {
  const prev = diffs.get(path)
  const afterDec = decodePreview(evt.afterBytes)
  // Never present a credential-bearing fragment, even when the secret is past the preview boundary.
  const binary = !!evt.resource || !!evt.beforeBytes?.includes(0) || !!evt.afterBytes?.includes(0)
  const hidden = !binary && [evt.beforeBytes, evt.afterBytes].some(bytes =>
    bytes && !scanManagedContent(evt.path, bytes).clean)

  if (!prev) {
    const beforeDec = decodePreview(evt.beforeBytes)
    diffs.set(path, {
      path, workspace, hidden, binary,
      before: hidden ? null : beforeDec.text,
      beforeDigest: evt.beforeDigest,
      beforeTruncated: beforeDec.truncated,
      after: hidden ? null : afterDec.text,
      afterDigest: evt.afterDigest,
      afterTruncated: afterDec.truncated,
    })
  } else {
    // Continuity is checked on every edge. A later matching version cannot repair a broken edge.
    if (!prev.afterDigest || prev.afterDigest !== evt.beforeDigest || prev.workspace?.root !== workspace?.root)
      prev.mixed = true
    prev.restored = !prev.mixed && prev.beforeDigest === evt.afterDigest &&
      (prev.restored || prev.afterDigest !== evt.afterDigest)
    prev.hidden ||= hidden
    prev.binary ||= binary
    if (prev.hidden) prev.before = null
    prev.after = prev.hidden ? null : afterDec.text
    prev.afterDigest = evt.afterDigest
    prev.afterTruncated = afterDec.truncated
  }
}

export function priorTurnReceipts(ctx: RoundRuntimeContext, rounds: ModelRow[], conv: ModelRow, solo: boolean,
  useHome: boolean, delegation: boolean, scoped: boolean, tracksWrites: boolean,
  projectId: unknown, assistantId: string, source?: string) {
  if (useHome || projectId && !delegation && !scoped && tracksWrites) return priorWrites(ctx, rounds, conv, solo)
  if (!source || !projectId || !tracksWrites || delegation) return
  const eligible = rounds.filter(r => r.id === source && asObject(r.bot).assistantId === assistantId &&
    asObject(asObject(r.bot).checkout).projectId === projectId)
  const original = eligible[0]
  const prior = asObject(original?.bot)
  if (!original || prior.conversationId !== conv.id || prior.contextStart !== conv.contextStart ||
      original.revoked || original.withdrawn || original.deleted || original.invalidated ||
      ctx.directoryRepo.has('botChatVisibility', source)) return
  // A routed reply is intentionally outside shared history. Only enforce the source
  // receipt on an explicit same-recipient continuation. No text or approvals cross.
  const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, source)
  const paths = new Set(asArray(evidence?.files).flatMap(f => typeof f.path === 'string' ? [f.path] : []))
  return { paths, unknown: hasUnknownResult(original, evidence) }
}
