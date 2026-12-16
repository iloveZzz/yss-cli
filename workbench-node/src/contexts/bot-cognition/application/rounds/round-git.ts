import { z } from 'zod'
import { encodeDshRecord, recordedJob } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { boundGit } from '../../../execution-sandbox/index.js'
import { asObject } from '../local-bot-prompt.js'
import {
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'

const reject = (reason: string): never => {
  throw new WorkbenchError('CONFLICT', reason, 409)
}
const statusArgs = z.object({}).strict()
const diffArgs = z.object({ file: z.string().min(1).max(1024), staged: z.boolean().optional() }).strict()
const commitArgs = z
  .object({
    message: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[^\x00-\x1f\x7f]+$/),
  })
  .strict()
function tool(name: string, description: string, schema: z.ZodObject) {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema)
  return { name, description, inputSchema }
}

// Only a contiguous chain of durable, same-checkout write events proves ownership.
function writes(ctx: RoundRuntimeContext, id: string, checkout: ModelRow) {
  const map = new Map<string, { path: string; before: string | null; after: string }>()
  let cursor = 0
  for (;;) {
    const page = ctx.store.jobEvents(id, cursor)
    for (const event of page.items) {
      const p = asObject(event.payload)
      if (
        event.kind !== 'agentFileWritten' ||
        p.projectId !== checkout.projectId ||
        (p.checkout && p.checkout !== checkout.path)
      )
        continue
      if (
        typeof p.path !== 'string' ||
        typeof p.afterDigest !== 'string' ||
        !(p.beforeDigest === null || typeof p.beforeDigest === 'string')
      )
        reject('文件写入回执不完整。')
      const path = String(p.path)
      const previous = map.get(path)
      if (previous && previous.after !== p.beforeDigest) reject('文件修改期间存在其他写入，无法自动提交。')
      map.set(path, {
        path,
        before: previous ? previous.before : (p.beforeDigest as string | null),
        after: String(p.afterDigest),
      })
    }
    if (!page.hasMore || !page.items.length) break
    cursor = page.nextAfter
  }
  return [...map.values()]
}

function candidates(ctx: RoundRuntimeContext, params: ExecuteRoundParams) {
  const current = writes(ctx, params.jobId, params.checkoutSnapshot!)
  if (current.length || params.diffs.size || !params.operations?.followup)
    return { source: params.jobId, files: current }
  const boundary = ctx.directoryRepo.find('botConversation', params.convId)?.contextStart
  const prior = ctx.jobLedger
    .listJobsByConversationId(params.convId)
    .map(recordedJob)
    .filter((job) => job.id !== params.jobId && job.kind === 'botRound' && asObject(job.bot).contextStart === boundary)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  for (const job of prior) {
    const bot = asObject(job.bot)
    const source = String(job.id)
    if (bot.gitReceipt || bot.gitPending) reject('上次提交已有结果或待复核，请核对原回执，不能重复提交。')
    const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, source)
    if (evidence?.changeCount === 0 && evidence.captured === true) continue
    if (
      !bot.operations ||
      bot.assistantId !== params.assistantId ||
      bot.conversationId !== params.convId ||
      job.status !== 'completed' ||
      evidence?.captured !== true ||
      asObject(bot.checkout).identity !== params.checkoutSnapshot!.identity
    )
      break
    return { source, files: writes(ctx, source, params.checkoutSnapshot!) }
  }
  return reject('找不到同话题上一次可核验的写入任务，未提交。')
}

type Controls = {
  readOnly: boolean
  allowed: (path: string) => boolean
  verify: (commit: boolean, paths: string[]) => Promise<void>
  approve: (paths: string[], message: string, patch: string, mixed: string[], signal: AbortSignal) => Promise<void>
  hasClaim: () => boolean
}

export function roundGit(ctx: RoundRuntimeContext, params: ExecuteRoundParams, controls: Controls) {
  const { jobId, convId, operations, checkoutSnapshot: checkout, checkoutRoot: root } = params
  if (!operations || !checkout || !root) return
  const projectId = String(checkout.projectId)
  const canCommit = !controls.readOnly && operations.commit && params.accessMode !== 'readOnly'
  const definitions = [
    tool('git_status', '查看绑定工程允许范围内的 Git 分支、HEAD、变更。', statusArgs),
    tool('git_diff', '查看指定工程相对文件的差异。staged=true 为暂存区。', diffArgs),
    ...(canCommit
      ? [tool('git_commit', '最后调用一次，提交本任务已核验文件。仅传提交说明 message，不能推送。', commitArgs)]
      : []),
  ]
  let busy = false,
    denied = false
  let sealed = false
  const persist = (record: ModelRow, kind: string, payload: ModelRow, next?: ModelRow) => {
    const row = readJob(ctx.store, jobId, true)
    const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)!
    ctx.store.commitEffects({
      guards: [{ kind: BOT_CONVERSATION_KIND, id: convId, expectedVersion: Number(conv.version) }],
      records: [
        {
          kind: 'job',
          id: jobId,
          payload: encodeDshRecord('job', {
            ...row,
            updatedAt: new Date().toISOString(),
            bot: { ...asObject(row.bot), ...record },
          }),
        },
        ...(next
          ? [
              {
                kind: BOT_CONVERSATION_KIND,
                id: convId,
                payload: { ...conv, checkout: next, version: Number(conv.version) + 1 },
              },
            ]
          : []),
      ],
      events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
    })
    ctx.onChanged?.()
  }
  async function invoke(name: string, args: Record<string, unknown>, connection?: AbortSignal) {
    const signal = connection ? AbortSignal.any([connection, params.controller.signal]) : params.controller.signal
    signal.throwIfAborted()
    if (!definitions.some((d) => d.name === name)) return reject('当前轮未授权此操作。')
    const commit = name === 'git_commit'
    if (commit && (busy || denied)) return reject('已有提交在处理或已拒绝。')
    if (commit) busy = true
    try {
      const bot = asObject(readJob(ctx.store, jobId, true).bot)
      if (commit && bot.gitReceipt) {
        await controls.verify(false, [])
        return { text: JSON.stringify(bot.gitReceipt) }
      }
      if (commit && bot.gitPending) return reject('提交结果待核验，禁止重放。')
      await controls.verify(commit, [])
      const current = params.checkoutSnapshot!
      const repo = await boundGit(root!, String(current.head), String(current.digest), controls.allowed)
      if (!commit) {
        if (name === 'git_diff') {
          const { file, staged } = diffArgs.parse(args)
          const text = repo.diff(file, !!staged)
          return {
            text: text.length > 32000 ? text.slice(0, 32000) + '\n（差异已截断）' : text || '无已跟踪差异。',
          }
        }
        statusArgs.parse(args)
        const items = repo.status()
        return {
          text: JSON.stringify({
            branch: repo.branch,
            head: repo.head,
            total: items.length,
            files: items.slice(0, 160),
          }),
        }
      }
      const { message } = commitArgs.parse(args)
      const originalVersion = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)?.version
      const { source, files } = candidates(ctx, params)
      const subset = operations!.commitFiles
      if (subset.some((p) => !files.some((f) => f.path === p))) return reject('指定文件缺少本任务的写入回执。')
      const selected = files.filter((f) => !subset.length || subset.includes(f.path))
      const paths = selected.map((f) => f.path)
      await controls.verify(true, paths)
      const prepared = repo.prepare(selected, message)
      let claim: { release: () => void } | undefined
      try {
        if (params.accessMode === 'requestEdit' || prepared.mixed.length) {
          if (prepared.patch.length > 96000 || /Binary files .* differ/.test(prepared.patch))
            reject('无法完整展示差异，保留修改，未提交。')
          try {
            await controls.approve(prepared.paths, message, prepared.patch, prepared.mixed, signal)
          } catch (error) {
            denied = true
            throw error
          }
        }
        if (!controls.hasClaim()) {
          if (!ctx.projectWriteClaimAcquirer) return reject('工程占用服务不可用。')
          claim = await ctx.projectWriteClaimAcquirer(root!, 'Bot · 本地提交')
        }
        await controls.verify(true, paths)
        signal.throwIfAborted()
        const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)!
        if (conv.version !== originalVersion || asObject(conv.checkout).identity !== checkout!.identity) return reject('会话绑定已变化。')
        const base = {
          project: checkout!.name,
          branch: repo.branch,
          parent: repo.head,
          source,
          message,
          files: prepared.paths,
        }
        const { sha, nextDigest } = prepared.publish((sha, nextDigest) => {
          const pending = { ...base, sha, nextDigest, version: conv.version }
          sealed = true
          persist({ gitPending: pending }, 'botGitPrepared', pending)
        })
        const next = await ctx.admin.checkout(projectId)
        const live = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
        if (
          live?.version !== conv.version ||
          asObject(live?.checkout).identity !== checkout!.identity ||
          next.head !== sha ||
          next.branch !== repo.branch ||
          next.digest !== nextDigest ||
          next.repositoryKey !== checkout!.repositoryKey ||
          next.path !== root
        )
          return reject('提交结果待核对 · ' + sha + '。请勿再次提交。')
        let remaining: number | null = null
        try {
          remaining = repo.status().length
        } catch {
          /* Actual commit remains authoritative. */
        }
        const receipt = { ...base, sha, remaining }
        persist({ gitPending: null, gitReceipt: receipt, gitFailure: null }, 'botGitCommitted', receipt, next)
        params.checkoutSnapshot = next
        params.transientContext = true
        return { text: JSON.stringify(receipt) }
      } finally {
        prepared.cleanup()
        claim?.release()
      }
    } catch (error) {
      const reason =
        error instanceof WorkbenchError ? error.message : 'Git 操作失败，请核对参数、仓库状态及索引锁。'
      if (commit) persist({ gitFailure: reason }, sealed ? 'botGitUncertain' : 'botGitFailed', { reason })
      return { text: reason, isError: true, errorCode: 'git_failed' }
    } finally {
      if (commit) busy = false
    }
  }
  return {
    definitions,
    invoke,
    get writingBlocked() {
      return busy || sealed
    },
  }
}

// The durable intent contains the exact commit object verified before update-ref.
// Recover only that object and the expected index. Never move a ref during recovery.
export function reconcileLocalCommit(
  ctx: RoundRuntimeContext,
  conv: ModelRow,
  rounds: ModelRow[],
  next: ModelRow,
) {
  const row = rounds.find((job) => asObject(job.bot).gitPending)
  if (!row) return
  const id = String(row.id),
    job = readJob(ctx.store, id, true)
  const bot = asObject(job.bot),
    pending = asObject(bot.gitPending),
    old = asObject(bot.checkout)
  if (
    !pending.sha ||
    bot.conversationId !== conv.id ||
    bot.assistantId !== conv.ownerId ||
    old.identity !== asObject(conv.checkout).identity ||
    pending.version !== conv.version ||
    old.projectId !== next.projectId ||
    old.path !== next.path ||
    old.repositoryKey !== next.repositoryKey ||
    old.branch !== next.branch ||
    pending.parent !== old.head
  )
    return
  const published = next.head === pending.sha && next.digest === pending.nextDigest
  if (!published && next.identity !== old.identity) return
  const { nextDigest, version, ...base } = pending
  const receipt = published ? { ...base, remaining: null } : null
  const updated = {
    ...bot,
    gitPending: null,
    gitReceipt: receipt,
    gitFailure: published ? null : '原提交未生效，已核对 HEAD 与暂存区，未重放。',
  }
  const convId = String(conv.id)
  ctx.store.commitEffects({
    guards: [{ kind: BOT_CONVERSATION_KIND, id: convId, expectedVersion: Number(version) }],
    records: [
      { kind: 'job', id, payload: encodeDshRecord('job', { ...job, bot: updated }) },
      ...(published ? [{ kind: BOT_CONVERSATION_KIND, id: convId, payload: { ...conv, checkout: next } }] : []),
    ],
    events: [
      {
        jobId: id,
        kind: 'botGitReconciled',
        payload: { published, sha: pending.sha },
        createdAt: new Date().toISOString(),
      },
    ],
  })
  if (published) Object.assign(asObject(conv.checkout), next)
  ctx.onChanged?.()
}
