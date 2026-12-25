import { contrastReason, missingScope } from '../../../kernel/runtime/memory-chinese.js'
import { matchTopicRecall, type TopicRecallCandidate } from './bot-memory-security.js'

export const dynamicLimit = 12 * 1024
type Ranked = TopicRecallCandidate & { category?: unknown, updatedAt?: unknown, lastVerifiedAt?: unknown, source?: string, refresh?: boolean }

/** One stable selection across both layers. Account for the rendered numbered line including its newline. */
export function recallTopics<T extends Ranked>(candidates: readonly T[], prompt: string) {
  const matches = matchTopicRecall(candidates.filter(item => !item.refresh), prompt, candidates.length)
  for (const item of candidates) {
    if (item.refresh) matches.push({ item, hitReason: '已使用条目发生修订，以本版替代历史内容' })
  }
  const scored = matches.map(hit => ({
    ...hit,
    bytes: Buffer.byteLength('1. [' + hit.item.topic + '] ' + hit.item.text + '\n'),
    score: (hit.item.refresh ? 20 : 0) + (hit.item.category === 'decision' ? 10 : 0) + (hit.hitReason.includes('关键词') ? 1 : 2),
    verified: String(hit.item.lastVerifiedAt ?? hit.item.updatedAt ?? ''),
  })).sort((a, b) => b.score - a.score || b.verified.localeCompare(a.verified) ||
    String(a.item.id).localeCompare(String(b.item.id)) || String(a.item.source).localeCompare(String(b.item.source)))
  const selected: typeof scored = []
  const skipped = new Map<T, string>()
  const omittedReasons: string[] = []
  function omit(item: T, reason: string) {
    skipped.set(item, reason)
    omittedReasons.push(reason)
  }
  const unique = new Set<string>()
  let bytes = 0
  for (const hit of scored) {
    // Explicit topic, alias and path hits (including refreshes) cannot
    // override the conditions of the actual text. Never splice a partial rule.
    const clauses=hit.item.text.split(/[，。；;\n]/u)
    if (clauses.some(part=>contrastReason(prompt,part) || missingScope(prompt,part))) {
      omit(hit.item, '适用条件不符或不完整')
      continue
    }
    const key = hit.item.text.trim().normalize('NFKC').replace(/\s+/g, ' ')
    if (unique.has(key)) omit(hit.item, '重复内容')
    else if (selected.length >= 8) omit(hit.item, '达到 8 条上限')
    else if (bytes + hit.bytes > dynamicLimit) omit(hit.item, '超出动态记忆字节预算')
    else {
      unique.add(key)
      selected.push(hit)
      bytes += hit.bytes
    }
  }
  return { selected, skipped, usage: { bytes, omitted: omittedReasons.length, omittedReasons, limitBytes: dynamicLimit } }
}
