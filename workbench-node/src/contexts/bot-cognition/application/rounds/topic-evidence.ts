import { readdirSync, realpathSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { readLocal } from '../../../../kernel/app-paths.js'
import { scanManagedContent } from '../../../../kernel/security/sanitize.js'
import { recordedJob } from '../../../../kernel/storage/history.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import type { DshFileWriteEvent } from '../../../agent-runtime/index.js'
import type { TopicWrite } from '../../../execution-sandbox/index.js'
import { asObject, PREVIEW_BYTES } from '../local-bot-prompt.js'
import { BOT_EVIDENCE_KIND, type ExecuteRoundParams, type RoundRuntimeContext } from './round-types.js'

export function sameCheckout(a: ModelRow, b: ModelRow) {
  return (
    !!a.repositoryKey &&
    !!a.path &&
    !!a.projectId &&
    ['projectId', 'repositoryKey', 'path', 'branch'].every((k) => a[k] === b[k]) &&
    (!a.worktreeKey || a.worktreeKey === b.worktreeKey)
  )
}

// Persist content only in local evidence, never in tool events or model previews.
export function writeEvidence(
  ctx: RoundRuntimeContext,
  params: ExecuteRoundParams,
  evt: DshFileWriteEvent,
  project: unknown,
  root: unknown,
  receiptPath = evt.path,
) {
  const { jobId: id, checkoutSnapshot: checkout } = params
  const git = !!params.operations && !!checkout && project === checkout.projectId && root === checkout.path
  const prior = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, id)
  const gitBlobs = { ...asObject(prior?.gitBlobs) }
  // Review-only snapshots must never grant eligibility to commit a Home or secondary project file.
  const reviewBlobs = { ...asObject(prior?.reviewBlobs) }
  let retained = Number(prior?.reviewBytes ?? 0)
  let changed = false
  const previous = params.diffs.get(receiptPath)
  // Keep the first and last version, including endpoints shared by other paths.
  // Git evidence has a separate lifecycle and must never be pruned here.
  const obsolete = previous?.afterDigest
  if (!git && obsolete && reviewBlobs[obsolete] && evt.beforeBytes && obsolete !== evt.afterDigest &&
      sha256(evt.beforeBytes) === obsolete && ![...params.diffs.values()].some(file =>
        file.beforeDigest === obsolete || (file !== previous && file.afterDigest === obsolete))) {
    delete reviewBlobs[obsolete]
    retained -= evt.beforeBytes.length
    changed = true
  }
  if (!git) for (const bytes of [previous ? null : evt.beforeBytes, evt.afterBytes]) {
    if (!bytes || bytes.length <= PREVIEW_BYTES || bytes.length > 2 * 1024 * 1024 ||
        retained + bytes.length > 8 * 1024 * 1024 || bytes.includes(0)) continue
    const key = sha256(bytes)
    if (reviewBlobs[key] || gitBlobs[key] || !scanManagedContent(evt.path, bytes).clean) continue
    reviewBlobs[key] = deflateSync(bytes).toString('base64')
    retained += bytes.length
    changed = true
  }
  if (!git && !changed) return []
  if (git) for (const bytes of [evt.beforeBytes, evt.afterBytes, evt.resource?.before, evt.resource?.after]) {
    if (!bytes || bytes.length > 16 * 1024 * 1024) continue
    const key = sha256(bytes)
    if (!gitBlobs[key] && scanManagedContent(evt.path, bytes).clean)
      gitBlobs[key] = deflateSync(bytes).toString('base64')
  }
  return [{ kind: BOT_EVIDENCE_KIND, id, payload: { id, captured: false, files: [], ...prior,
    ...(git ? { gitBlobs } : { reviewBlobs, reviewBytes: retained }) } }]
}

type Edit = { oldText: string; newText: string }
function legacyEdits(directory: string, conv: string) {
  const edits = new Map<string, Edit[]>()
  if (!/^[\w-]+$/.test(conv)) return edits
  const root = join(directory, 'bot-pi-sessions', conv)
  let budget = 64 * 1024 * 1024
  try {
    if (realpathSync(root) !== root) return edits
    for (const file of readdirSync(root)
      .filter((f) => f.endsWith('.jsonl'))
      .slice(-64)) {
      const path = join(root, file),
        stat = lstatSync(path)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > budget) continue
      budget -= stat.size
      const calls = new Map<string, ModelRow>()
      for (const line of readLocal(path, stat.size).toString().split('\n')) {
        if (!line) continue
        try {
          const m = JSON.parse(line).message
          if (m?.role === 'assistant' && Array.isArray(m.content))
            for (const c of m.content) {
              if (
                c.type === 'toolCall' &&
                (c.name === 'edit' || (c.name === 'home_workspace' && c.arguments?.action === 'edit'))
              )
                calls.set(c.id, c.arguments)
            }
          if (m?.role !== 'toolResult' || m.isError) continue
          const a = calls.get(m.toolCallId)
          if (!a || typeof a.path !== 'string' || typeof a.oldText !== 'string' || typeof a.newText !== 'string')
            continue
          const list = edits.get(a.path) ?? []
          list.push({ oldText: a.oldText, newText: a.newText })
          edits.set(a.path, list)
        } catch {
          /* incomplete trailing record */
        }
      }
    }
  } catch {
    /* Local history is optional. */
  }
  return edits
}
function restore(write: TopicWrite, known: Map<string, Buffer>, pairs: Edit[]) {
  // Hints are untrusted. Each recovered intermediate must match both receipt hashes.
  for (const reverse of [true, false]) {
    for (const edit of reverse ? [...write.edits].reverse() : write.edits) {
      const from = reverse ? edit.after : edit.before,
        to = reverse ? edit.before : edit.after
      if (!from || !to || known.has(to)) continue
      const bytes = known.get(from)
      if (!bytes) continue
      const text = bytes.toString()
      for (const pair of pairs) {
        const old = reverse ? pair.newText : pair.oldText,
          next = reverse ? pair.oldText : pair.newText
        if (!old) continue
        let at = text.indexOf(old)
        for (let i = 0; at >= 0 && i < 64; i++, at = text.indexOf(old, at + 1)) {
          const candidate = Buffer.from(text.slice(0, at) + next + text.slice(at + old.length))
          if (sha256(candidate) === to) {
            known.set(to, candidate)
            break
          }
        }
        if (known.has(to)) break
      }
    }
  }
}

type Published = { target: string; branch: string; sha: string; base: string; files: string[]; keys: string[] }
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p) => typeof p === 'string') : [])
export function topicHistory(ctx: RoundRuntimeContext, params: ExecuteRoundParams) {
  const boundary = ctx.directoryRepo.find('botConversation', params.convId)?.contextStart
  const jobs = ctx.jobLedger
    .listJobsByConversationId(params.convId)
    .map(recordedJob)
    .filter((job) => {
      const bot = asObject(job.bot)
      return (
        job.kind === 'botRound' &&
        bot.conversationId === params.convId &&
        bot.assistantId === params.assistantId &&
        (bot.contextStart ?? null) === (boundary ?? null) &&
        !!bot.operations &&
        sameCheckout(asObject(bot.checkout), params.checkoutSnapshot!)
      )
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  const consumed = new Set<string>(),
    pushed = new Set<string>(),
    old = new Set<string>()
  const commits: { sha: string; parent: string; files: string[]; pairs: Record<string, string> }[] = []
  let prior: Published | undefined, pending: Published | undefined
  for (const job of jobs) {
    const bot = asObject(job.bot),
      receipt = asObject(bot.gitReceipt)
    if (bot.gitPending)
      throw new WorkbenchError(
        'CONFLICT',
        '本地提交结果待核验，请先核对 ' + String(asObject(bot.gitPending).sha),
        409,
      )
    if (receipt.sha && receipt.parent) {
      const files = strings(receipt.files)
      if (receipt.consumed) {
        commits.push({
          sha: String(receipt.sha),
          parent: String(receipt.parent),
          files,
          pairs: asObject(receipt.pairs) as Record<string, string>,
        })
      } else for (const path of files) old.add(receipt.source + ':' + path)
    }
    for (const key of strings(receipt.consumed ?? asObject(bot.gitSummary).consumed)) consumed.add(key)
    if (bot.gitPushPending) pending = bot.gitPushPending as Published
    if (bot.gitPushReceipt) {
      prior = bot.gitPushReceipt as Published
      pending = undefined
      for (const key of prior.keys) pushed.add(key)
    }
  }
  const map = new Map<string, TopicWrite>(),
    all = new Set<string>(),
    blobs = new Map<string, string>()
  let hints: Map<string, Edit[]> | undefined
  for (const job of jobs) {
    const source = String(job.id)
    const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, source)
    if (source !== params.jobId && evidence?.captured !== true && !evidence?.gitBlobs) continue
    for (const [key, value] of Object.entries(asObject(evidence?.gitBlobs)))
      if (typeof value === 'string') blobs.set(key, value)
    if (Array.isArray(evidence?.files))
      for (const file of evidence.files) {
        for (const side of ['before', 'after']) {
          const text = file[side],
            key = file[side + 'Digest']
          if (typeof text === 'string' && typeof key === 'string' && !blobs.has(key) && sha256(text) === key)
            blobs.set(key, deflateSync(Buffer.from(text)).toString('base64'))
        }
      }
    let cursor = 0
    for (;;) {
      const page = ctx.store.jobEvents(source, cursor)
      for (const event of page.items) {
        const p = asObject(event.payload),
          path = p.path,
          checkout = params.checkoutSnapshot!
        if (
          event.kind !== 'agentFileWritten' ||
          typeof path !== 'string' ||
          p.projectId !== checkout.projectId ||
          (p.checkout && p.checkout !== checkout.path) ||
          (p.branch && p.branch !== checkout.branch)
        )
          continue
        all.add(path)
        const id = source + ':' + event.id
        if (consumed.has(id) || old.has(source + ':' + path)) continue
        if (
          ![p.beforeDigest, p.afterDigest].every(
            (d) => d === null || (typeof d === 'string' && /^[0-9a-f]{64}$/.test(d)),
          )
        )
          continue
        let item = map.get(path)
        if (!item) {
          item = {
            path,
            edits: [],
            resolve(key, known) {
              const value = blobs.get(key)
              if (value) return inflateSync(Buffer.from(value, 'base64'), { maxOutputLength: 16 * 1024 * 1024 })
              hints ??= legacyEdits(ctx.store.directory, params.convId)
              restore(map.get(path)!, known, hints.get(path) ?? [])
              return known.get(key)
            },
          }
          map.set(path, item)
        }
        if (typeof p.pair === 'string') item.pair = p.pair
        item.edits.push({ id, before: p.beforeDigest as string | null, after: p.afterDigest as string | null })
      }
      if (!page.hasMore || !page.items.length) break
      cursor = page.nextAfter
    }
  }
  // A verified delete + create with the exact same content can be paired even
  // when the original writer used separate receipts. Never infer from git status.
  const adds = [...map.values()].filter((w) => w.edits[0]?.before === null)
  for (const write of map.values()) {
    if (write.pair || write.edits.at(-1)?.after !== null || !write.edits[0]?.before) continue
    const matches = adds.filter((w) => w.edits.at(-1)?.after === write.edits[0]?.before)
    if (matches.length === 1 && !matches[0]!.pair) {
      write.pair = matches[0]!.path
      matches[0]!.pair = write.path
    }
  }
  const subset = params.operations!.commitFiles
  const include = (p: string) => !subset.length || subset.includes(p)
  const sources = commits
    .map((c) => ({ ...c, files: c.files.filter((p) => include(p) && !pushed.has(c.sha + ':' + p)) }))
    .filter((c) => c.files.length)
  return { prior, pending, sources, total: all.size, files: [...map.values()].filter((w) => include(w.path)) }
}
