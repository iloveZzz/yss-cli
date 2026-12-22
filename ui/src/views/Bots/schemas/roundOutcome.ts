import { fileOutcome, requestsFileChange, shortReply, targetPaths } from '@yss/protocol/contracts/bot-turn-outcome.js'
import { topicPreviewOnly } from '@yss/protocol/contracts/bot-matter-control.js'
import { objectValue } from '@/services/workbench-platform'
import type { BotRound, BotEvidence } from '@/services/workbench-bots'

export function roundFiles(job: BotRound, evidence?: BotEvidence) {
  const bot = job.bot
  if (bot.fileOutcome) {
    const saved = bot.fileOutcome
    if (!evidence) return saved
    const allowed = evidence.visibleOnly ? new Set(evidence.visiblePaths) : null
    const unknown = new Set([...saved.uncertain, ...(evidence.uncertainPaths ?? [])])
    const restored = new Set([...(saved.restored ?? []), ...evidence.files.filter(f => f.confirmed && f.restored).map(f => f.path)])
    const visible = (path: string) => !allowed || allowed.has(path)
    const resolved = (path: string) => visible(path) && !unknown.has(path) && !restored.has(path)
    return {
      ...saved, written: saved.written.filter(resolved), identical: saved.identical.filter(resolved),
      restored: [...restored].filter(path => visible(path) && !unknown.has(path)),
      uncertain: [...unknown].filter(visible), failed: saved.failed.filter(resolved), pending: saved.pending.filter(resolved),
    }
  }
  const files = evidence?.files.filter(file => file.confirmed) ?? []
  const pending = !evidence?.visibleOnly && requestsFileChange(bot.prompt) ? targetPaths(bot.prompt) : []
  const unknown = [...(evidence?.uncertainPaths ?? []), ...(evidence?.files.filter(f => !f.confirmed).map(f => f.path) ?? [])]
  return fileOutcome(files, evidence?.writeFailures.map(f => f.path) ?? [], unknown, pending)
}

export function roundOutcome(job: BotRound, evidence?: BotEvidence, issue?: string, answered = false) {
  const bot = job.bot
  const files = roundFiles(job, evidence)
  const recorded = objectValue(objectValue(job.result).writeReceipt)
  const count = files.written.length
  const uncertain = files.uncertain.length || recorded.uncertain || job.status === 'recoveryRequired'
  const failed = files.failed.length || files.unassignedFailures || files.pending.length
  const warning = (label: string) => ({ label, tone: 'warn' })
  const ok = (label: string) => ({ label, tone: 'ok' })
  const neutral = (label: string) => ({ label, tone: '' })
  const write = bot.turnPolicy?.action === 'edit' || requestsFileChange(bot.prompt)
  const stopped = ['interrupted', 'canceled', 'cancelled', 'stopped'].includes(job.status)
  const stopLabel = job.status === 'interrupted' ? '已中断' : '已终止'
  if (stopped && uncertain) return warning(stopLabel + ' · 结果待核对')
  if (uncertain) return warning(count ? '部分完成 · 结果待核对' : '结果待核对')
  if (stopped) return warning(stopLabel)
  if (count && (failed || job.status === 'failed' || issue || recorded.changed)) return warning('部分完成')
  if (bot.writeApproval?.status === 'denied' || bot.writeApproval?.status === 'invalidated') return warning('未写入')
  if (job.status === 'failed') return warning('执行失败')
  if (issue) return warning(issue)
  if (count) return bot.delegation ? neutral('已生成候选') : ok('已写入')
  if (files.restored?.length && !failed) return neutral('已恢复原状')
  if (evidence?.visibleOnly) return neutral('部分信息受限')
  if (files.identical.length && !failed) return neutral('无需修改')
  if (files.failed.length || files.unassignedFailures) return warning('未写入')
  if (bot.turnPolicy?.action === 'preview' || topicPreviewOnly(bot.prompt)) return neutral('仅预览')
  if (recorded.recorded || evidence?.writes.length) return warning('写入结果待核对')
  if (evidence?.captured && !evidence.writes.length && (write || failed || shortReply(bot.prompt)))
    return warning('未写入')
  if (write || failed || (shortReply(bot.prompt) && bot.accessMode === 'readOnly'))
    return warning(bot.accessMode === 'readOnly' ? '未写入' : '未证实写入')
  return neutral(answered ? '已答复' : '未取得答复')
}

export function markdownDocument(text: string) {
  const block = /(?:^|\n)\x60{3,}(?:md|markdown)\s*\n([\s\S]+?)\n\x60{3,}(?=\s|$)/i.exec(text)
  const source = block?.[1]?.trim()
  if (!block || !source) return
  const title = source.match(/^#\s+(.+)$/m)?.[1] ?? source.match(/^title:\s*(.+)$/m)?.[1]
  if (!title) return
  return { title, source, version: source.match(/^version:\s*(.+)$/m)?.[1], rest: text.replace(block[0], '\n\n').trim() }
}
