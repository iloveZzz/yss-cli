import { z } from 'zod'
import { sameCheckout, topicHistory } from './topic-evidence.js'
import { encodeDshRecord } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { boundGit } from '../../../execution-sandbox/index.js'
import { asObject } from '../local-bot-prompt.js'
import { BOT_CONVERSATION_KIND, type ExecuteRoundParams, type RoundRuntimeContext } from './round-types.js'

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
function tool(name: 'git_status' | 'git_diff' | 'git_commit' | 'git_push', description: string, schema: z.ZodObject) {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema)
  return { name, description, inputSchema }
}

type Controls = {
  liveAccess: () => ExecuteRoundParams['accessMode']
  readOnly: boolean
  allowed: (path: string) => boolean
  verify: (commit: boolean, paths: string[], push?: boolean) => Promise<void>
  approve: (
    paths: string[],
    message: string,
    patch: string,
    mixed: string[],
    signal: AbortSignal,
    pushTarget?: string,
  ) => Promise<void>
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
      ? [tool('git_commit', '提交本话题跨轮累积的已核验差异。只传 message，不含推送。', commitArgs)]
      : []),
    ...(!controls.readOnly && operations.push && params.accessMode !== 'readOnly'
      ? [tool('git_push', '推送本话题已核验差异到专属分支，回读远端 SHA。无参数。', statusArgs)]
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
  async function approve(
    paths: string[],
    message: string,
    patch: string,
    mixed: string[],
    signal: AbortSignal,
    target?: string,
  ) {
    if (controls.liveAccess() !== 'requestEdit') return false
    if (patch.length > 96000 || /Binary files .* differ/.test(patch)) reject('无法完整展示差异，保留本地内容。')
    try {
      await controls.approve(paths, message, patch, mixed, signal, target)
      return true
    } catch (error) {
      denied = true
      throw error
    }
  }
  const open = async (write: boolean, push = false) => {
    await controls.verify(write, [], push)
    const current = params.checkoutSnapshot!
    return boundGit(root!, String(current.head), String(current.digest), controls.allowed)
  }
  async function local(message: string, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      let claim: { release: () => void } | undefined
      let prepared: ReturnType<Awaited<ReturnType<typeof boundGit>>['prepare']> | undefined
      try {
        const repo = await open(true)
        const history = topicHistory(ctx, params)
        const { files, total } = history
        const missing = operations!.commitFiles.filter((path) => !files.some((f) => f.path === path))
        await controls.verify(
          true,
          files.map((w) => w.path),
        )
        prepared = repo.prepare(files, message)
        const { paths, skipped, covered, excluded } = prepared
        for (const path of missing) skipped.push({ path, reason: '没有本话题尚未提交的写入回执。' })
        const consumed = prepared.consumed
        const pairs = Object.fromEntries(
          files.filter((w) => w.pair && paths.includes(w.path)).map((w) => [w.path, w.pair!]),
        )
        const base = {
          pairs,
          project: checkout!.name,
          branch: repo.branch,
          parent: repo.head,
          source: jobId,
          message,
          files: paths,
          consumed,
          total,
          excluded,
          covered,
          skipped,
        }
        if (!paths.length) {
          const reason = skipped.length
            ? '没有可独立提交的差异。'
            : covered.length
              ? '差异已在 HEAD 中或已抵消。'
              : '当前话题没有尚未提交的可核验变更。'
          persist({ gitSummary: base, gitFailure: reason }, 'botGitFailed', { reason, ...base })
          return { text: JSON.stringify({ reason, ...base }), isError: !!skipped.length }
        }
        const confirmed = await approve(paths, message, prepared.patch, prepared.mixed, signal)
        if (!controls.hasClaim()) {
          if (!ctx.projectWriteClaimAcquirer) return reject('工程占用服务不可用。')
          claim = await ctx.projectWriteClaimAcquirer(root!, 'Bot · 本地提交')
        }
        await controls.verify(true, paths)
        if (!confirmed && controls.liveAccess() === 'requestEdit') {
          await approve(paths, message, prepared.patch, prepared.mixed, signal)
          await controls.verify(true, paths)
        }
        signal.throwIfAborted()
        const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)!
        if (!sameCheckout(asObject(conv.checkout), params.checkoutSnapshot!)) return reject('会话绑定已变化。')
        const { sha, nextDigest } = prepared.publish((sha, nextDigest) => {
          const pending = {
            ...base,
            sha,
            nextDigest,
            version: conv.version,
            originalDigest: params.checkoutSnapshot!.digest,
          }
          sealed = true
          persist({ gitPending: pending }, 'botGitPrepared', pending)
        })
        const next = await ctx.admin.checkout(projectId)
        const live = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
        if (
          live?.version !== conv.version ||
          !sameCheckout(params.checkoutSnapshot!, next) ||
          next.head !== sha ||
          next.digest !== nextDigest
        )
          return reject('提交结果待核对 · ' + sha + '，请勿再次提交。')
        let remaining: number | null = null
        try {
          remaining = repo.status().length
        } catch {
          /* ref is authoritative */
        }
        const receipt = { ...base, sha, remaining }
        persist(
          { gitPending: null, gitReceipt: receipt, gitFailure: null, gitSummary: null },
          'botGitCommitted',
          receipt,
          next,
        )
        params.checkoutSnapshot = next
        params.transientContext = true
        return { text: JSON.stringify(receipt) }
      } catch (error) {
        if (
          attempt >= 2 ||
          denied ||
          sealed ||
          !(error instanceof WorkbenchError) ||
          !/工程基线已变化|HEAD 或暂存区已变化|确认后目标内容发生变化/.test(error.message)
        )
          throw error
      } finally {
        prepared?.cleanup()
        claim?.release()
      }
    }
  }
  async function push(signal: AbortSignal) {
    const repo = await open(true, true)
    const { prior, pending, sources, total } = topicHistory(ctx, params)

    const paths = [...new Set(sources.flatMap((s) => s.files))]
    await controls.verify(true, paths, true)
    const plan = await repo.push(convId, sources, prior, pending, signal)
    let result = plan.recovered
    if (!result && plan.receipt) {
      const { receipt, patch, publish } = plan
      const target = receipt.remote + '/' + receipt.branch
      const confirmPush = () => approve(paths, '推送至 ' + target, patch || '远端已有相同内容，仅核对话题分支。', [], signal, target)
      const confirmed = await confirmPush()
      result = await publish(async () => {
        await controls.verify(true, paths, true)
        if (!confirmed && controls.liveAccess() === 'requestEdit') {
          await confirmPush()
          await controls.verify(true, paths, true)
        }
        signal.throwIfAborted()
        persist({ gitPushPending: receipt }, 'botGitPushPrepared', receipt)
      })
    }
    if (!result) return reject('推送结果尚未核实。')
    sealed = true
    const receipt = { ...result, total }
    persist({ gitPushPending: null, gitPushReceipt: receipt, gitPushFailure: null }, 'botGitPushed', receipt)
    return { text: JSON.stringify(receipt) }
  }
  async function invoke(name: string, args: Record<string, unknown>, connection?: AbortSignal) {
    const signal = connection ? AbortSignal.any([connection, params.controller.signal]) : params.controller.signal
    signal.throwIfAborted()
    if (!definitions.some((d) => d.name === name)) return reject('当前工程工具列表中没有这项 Git 操作。')
    const remote = name === 'git_push',
      write = remote || name === 'git_commit'
    if (write && (busy || denied)) return reject('已有 Git 操作在处理或已拒绝。')
    if (write) busy = true
    try {
      if (!write) {
        const repo = await open(false)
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
      const bot = asObject(readJob(ctx.store, jobId, true).bot)
      await controls.verify(true, [], remote)
      const prior = remote ? bot.gitPushReceipt : bot.gitReceipt
      if (prior) return { text: JSON.stringify(prior) }
      if (bot.gitPending) return reject('本地提交结果待核验，禁止重放。')
      if (!remote) return await local(commitArgs.parse(args).message, signal)
      statusArgs.parse(args)
      if (canCommit && !bot.gitReceipt && topicHistory(ctx, params).files.length) {
        const result = await local('提交当前话题变更', signal)
        if (result.isError && !topicHistory(ctx, params).sources.length) return result
      }
      return await push(signal)
    } catch (error) {
      const reason =
        error instanceof WorkbenchError ? error.message : 'Git 操作失败，请核对参数、仓库状态及索引锁。'
      if (remote) persist({ gitPushFailure: reason }, 'botGitPushFailed', { reason })
      else if (write) persist({ gitFailure: reason }, sealed ? 'botGitUncertain' : 'botGitFailed', { reason })
      return { text: reason, isError: true, errorCode: 'git_failed' }
    } finally {
      if (write) busy = false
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
export function reconcileLocalCommit(ctx: RoundRuntimeContext, conv: ModelRow, rounds: ModelRow[], next: ModelRow) {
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
    !sameCheckout(asObject(conv.checkout), next) ||
    !sameCheckout(old, next)
  )
    return
  const published = next.head === pending.sha && next.digest === pending.nextDigest
  if (!published && (next.head !== pending.parent || next.digest !== (pending.originalDigest ?? old.digest))) return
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
    guards: [{ kind: BOT_CONVERSATION_KIND, id: convId, expectedVersion: Number(conv.version) }],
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
