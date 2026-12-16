import { sha256 } from '../../../../protocol.js'
import type { ChannelMatter, MatterCommand, MatterReceipt, ReceiptTransfer, TransferPreview } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { asArray } from '../local-bot-prompt.js'
import type { MatterAudience } from './matter-audience.js'
import { checkHome } from './matter-home.js'
import { checkStart, conflict, denied, validScope } from './matter-state.js'

type Selection = Pick<ReceiptTransfer, 'batchId' | 'parts'> & { recipientId?: string }
type TransferCommand = Extract<MatterCommand, { action: 'transferReceipt' }>

// A previous receiver may have registered every item and stopped before its final reply.
// The replacement can review the approved materials for that reply, never revise a decision.
function remaining(receipt: MatterReceipt) {
  const pending = receipt.taskIds.filter(id => !receipt.decisions[id])
  return !pending.length && receipt.jobId ? receipt.taskIds : pending
}

// Match immutable snapshots only. Even between two edits, omit every unchanged
// line. Bound the line alignment cost and withhold a diff we cannot isolate.
function changedLines(row: ModelRow) {
  if (row.truncated !== false || typeof row.after !== 'string' || sha256(row.after) !== row.afterDigest ||
      (row.before === null ? row.beforeDigest !== null : typeof row.before !== 'string' || sha256(row.before) !== row.beforeDigest)) return
  const before = typeof row.before === 'string' ? row.before.split('\n') : []
  const after = row.after.split('\n')
  let first = 0
  while (first < before.length && before[first] === after[first]) first++
  while (before.length > first && after.length > first && before.at(-1) === after.at(-1)) {
    before.pop()
    after.pop()
  }
  const width = after.length - first + 1
  const cells = (before.length - first + 1) * width
  if (cells > 1_000_000) return
  const lengths = new Uint32Array(cells)
  const index = (i: number, j: number) => (i - first) * width + j - first
  for (let i = before.length - 1; i >= first; --i) {
    for (let j = after.length - 1; j >= first; --j) {
      lengths[index(i, j)] = before[i] === after[j] ? 1 + lengths[index(i + 1, j + 1)]
        : Math.max(lengths[index(i + 1, j)], lengths[index(i, j + 1)])
    }
  }
  const changes = []
  let i = first, j = first
  while (i < before.length || j < after.length) {
    if (before[i] === after[j]) { i++; j++; continue }
    const line = i + 1
    const added = [], removed = []
    while (before[i] !== after[j]) {
      if (i < before.length && (j === after.length || lengths[index(i + 1, j)] >= lengths[index(i, j + 1)])) removed.push(before[i++])
      else added.push(after[j++])
    }
    changes.push({ line, removed, added })
  }
  return changes.length ? { path: row.path, changes } : undefined
}

export class MatterReceiptTransfers {
  constructor(private readonly audience: MatterAudience, private readonly evidence: (jobId: string) => ModelRow | null) {}

  preview(m: ChannelMatter, selection: Selection, authorized?: ReceiptTransfer): TransferPreview {
    const { batchId, recipientId, parts } = selection
    const receipt = m.receipts.find(r => r.batchId === batchId)
    if (!receipt || ['aborted', 'processed', 'generated'].includes(receipt.status)) conflict('原批次未齐备、已中止或已经处理。')
    checkStart(m, false)
    if (authorized && receipt.transfers?.at(-1)?.requestId !== authorized.requestId) denied('原转交决定已失效。')
    const ctx = this.audience.context(m.conversationId)
    if (ctx.channelId !== m.channelId || (m.projectId && ctx.projectId !== m.projectId)) denied('原频道或绑定工程已变化。')
    const prior = authorized ? undefined : receipt.transfers?.at(-1)
    const candidates = ctx.memberIds.filter(id => id !== receipt.recipientId && id !== prior?.recipientId)
      .map(id => this.audience.recipient(m, id, ctx, true)).filter(x => !x.issue)
    const recipients = candidates.map(({ row: { id, name, service } }) => ({ id, name, service }))
    if (!recipientId) return { recipients }
    const chosen = candidates.find(x => x.row.id === recipientId)
    if (!chosen) denied('请选择仍有权接收本批回执的其他频道成员。')
    const ids = authorized?.taskIds ?? remaining(receipt)
    if (!ids.length || new Set(parts).size !== parts.length) conflict('没有待处理项或共享范围有重复。')
    const rows = ids.map(id => {
      const attempt = receipt.memberAttempts[id]
      const task = m.tasks.find(t => t.id === id && t.attempt === attempt && t.batchId === batchId)
      if (!task || !attempt || task.callerAssistantId !== receipt.recipientId) denied('无法核对原任务和尝试。')
      const pid = task.projectId
      const scope = pid && checkHome(m, pid) && ctx.projectIds?.includes(pid) && chosen.row.projectId === pid
        ? this.audience.folder(recipientId, pid) : null
      const readable = (path: string) => !!scope && validScope(path) && !path.endsWith('/') &&
        !/(^|\/)\.git(\/|$)/i.test(path) && (scope.mode !== 'selected' ||
          Object.keys(scope.directories).some(dir => path.startsWith(dir + '/')))
      const files = task.changedFiles.filter(readable)
      const complete = (!pid || !!scope) && files.length === task.changedFiles.length
      const data: Record<string, unknown> = {}
      if (parts.includes('summary') && complete && task.summary) data.summary = task.summary
      if (parts.includes('files') && files.length) data.files = files
      if (parts.includes('verification') && complete && task.jobId) {
        const checks = m.evidence.filter(e => e.jobId === task.jobId && e.assistantId === task.calleeAssistantId &&
          e.projectId === pid && ctx.canShare?.(recipientId, e) && (!pid || !!e.files?.length) &&
          (e.files ?? []).every(f => f.projectId === pid && readable(f.path)))
          .map(({ actual, passed, environment, steps, source, files }) => ({ actual, passed, environment, steps, source, files }))
        if (checks.length) data.verification = checks
        if (task.validation?.verified && task.validation.digest && files.length) {
          const { digest, checks, verified, checkedHead } = task.validation
          data.validation = { digest, checks, verified, checkedHead }
        }
      }
      if (parts.includes('diff') && files.length && task.jobId) {
        const snapshot = this.evidence(task.jobId)
        if (snapshot?.captured === true && snapshot.id === task.jobId && (snapshot.uncertainPaths === undefined ||
            (Array.isArray(snapshot.uncertainPaths) && !snapshot.uncertainPaths.length)) &&
            Array.isArray(snapshot.files) && snapshot.changeCount === snapshot.files.length) {
          const diff = asArray(snapshot.files).filter(f => typeof f.path === 'string' && files.includes(f.path))
            .map(changedLines).filter(Boolean)
          if (diff.length) data.diff = diff
        }
      }
      if (!Object.keys(data).length) denied('有分工缺少可共享的所选材料。请核对接收范围或改选材料。')
      return { delegationId: id, attempt, status: task.status, ...data }
    })
    const brief = JSON.stringify(rows)
    if (brief.length > 30000 || !scanStructuredSecrets('receipt-transfer', brief).clean)
      denied('所选材料含敏感内容或超出限制，请缩小范围。')
    const digest = sha256(JSON.stringify(['receipt-transfer/v1', m.id, batchId, receipt.recipientId,
      chosen.fingerprint(false), m.home?.mapDigest, parts, brief]))
    if (authorized && authorized.digest !== digest) denied('接收服务、权限或共享内容已变化，请重新核对转交。')
    return { recipients, digest, brief }
  }

  approve(m: ChannelMatter, cmd: TransferCommand, principal?: string): ReceiptTransfer {
    const preview = this.preview(m, cmd)
    if (preview.digest !== cmd.digest) conflict('原批次、服务或共享材料已变化，请重新核对。')
    const receipt = m.receipts.find(r => r.batchId === cmd.batchId)!
    return {
      requestId: cmd.requestId, batchId: cmd.batchId, conversationId: m.conversationId,
      originalId: receipt.recipientId, recipientId: cmd.recipientId, digest: cmd.digest, parts: cmd.parts,
      taskIds: remaining(receipt), priorJobId: receipt.jobId,
      authorizedBy: principal ?? '本机授权用户', at: new Date().toISOString(), result: 'pending',
    }
  }
}
