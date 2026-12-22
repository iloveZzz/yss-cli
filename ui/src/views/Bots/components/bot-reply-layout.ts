import { proseRanges } from '@/domains/markdown'

const heading = /^#{1,3}[ \t]+\S/
const richContent = /`{3}|~{3}|\{\{yss-citation:|\]\(|\$\$|\|/

const important = /风险|阻塞|隐患|限制|缺陷|缺口|局限|警告|注意|影响|例外|可能|建议|仍需|中断|取消|有误|未|待|没有|不(?:确定|支持|可用|通过|一致)|失败|异常退出|错误退出|无法|需(?:你|您|要你)|请确认|写入了|已(?:生成|写入|交付)|交付物|产物|落盘|[?？]|warning|fail|pending|todo|blocked|risk|not (?:run|tested|verified)/i
const detailTitle = /^(?:核实口径|核对依据|核实依据|核对详情|实现细节|详细说明|执行过程|验证依据|测试记录|参考资料|技术细节|操作明细|补充说明)$/

/** Only drop self-contained supporting sections in the reading copy. */
export function compactReply(text: string): string | undefined {
  if (text.length < 420 || richContent.test(text) || /^(?: {4}|\t|>|---)|<\/?[A-Za-z]|\]\[|\[\^/m.test(text)) return
  const headings = [...text.matchAll(/^(?:#{1,4}[ \t]+(.+?)|\*\*([^\n*]+)\*\*)[ \t]*\r?$/gm)]
  if (headings.length < 2) return
  const title = (i: number) => (headings[i]?.[1] || headings[i]?.[2] || '').trim().replace(/[：:]$/, '')
  const first = text.slice(0, headings[0]!.index).trim()
  if (first ? !/^(?:\*\*)?(?:已完成|结论|本轮结果|本轮已)/.test(first)
    : !/^(?:本轮结果|结论|实施结果|执行结果|交付结果|完成情况|核对结论|主要结论|摘要)$/.test(title(0))) return
  const visible = [first]
  let hidden = 0
  for (let i = 0; i < headings.length; i++) {
    const match = headings[i]!
    const section = text.slice(match.index, headings[i + 1]?.index).trim()
    if (!detailTitle.test(title(i)) || /^#{1,6}\s/m.test(section.slice(match[0].length))) {
      visible.push(section)
      continue
    }
    if (!important.test(section)) {
      hidden += section.length
      continue
    }
    // In a flat evidence list keep each caveat verbatim, including test provenance.
    const lines = section.split(/\r?\n/).slice(1).filter(line => line.trim())
    if (lines.length && lines.every(line => /^[-*+] \S/.test(line))) {
      const kept = [match[0], ...lines.filter(line => important.test(line))].join('\n')
      hidden += section.length - kept.length
      visible.push(kept)
    } else visible.push(section)
  }
  if (hidden >= 80) return visible.filter(Boolean).join('\n\n')
}

function sentenceBreaks(text: string, boundaries: Set<number>) {
  const cuts: number[] = []
  for (const { start, end } of proseRanges(text)) {
    const paragraph = text.slice(start, end).trimEnd()
    // Mask complete inline spans without shifting offsets. Leave complex markup alone.
    const plain = paragraph.replace(/`[^`\n]+`|\*\*[^*\n]+\*\*/g, span => 'x'.repeat(span.length))
    if (/[`$*<>\[\]\\]|\{\{yss-citation:/.test(plain)) continue
    let previous = 0
    for (const match of plain.matchAll(/[。！？.!?][ \t]*(?:\r?\n)?/g)) {
      const at = match.index + match[0].length
      if (at >= plain.length) break
      const after = plain.slice(at)
      const recorded = boundaries.has(start + at) || boundaries.has(start + match.index + 1)
      // Older transcripts may only have the concatenated text. In that case
      // break long Chinese prose at a sentence end, never in the middle of a word.
      const chineseEnd = /[。！？]/.test(match[0])
      const section = (recorded || chineseEnd) && heading.test(after)
      const long = chineseEnd && at - previous >= 100 && after.length >= 40 && !match[0].endsWith('\n')
      if (!section && !((recorded || long) && /^[\p{L}\p{N}「“（]/u.test(after))) continue
      cuts.push(start + at)
      previous = at
      if (section) break
    }
  }
  return cuts
}

/** A display copy only. Event IDs, raw messages, quotes and the model context stay intact. */
export function botReplyLayout(text: string, toolBreaks: readonly number[] = [], completed = false) {
  if (!toolBreaks.length && !/[。！？][ \t]*#{1,3}[ \t]/.test(text) &&
      (text.length < 160 || !/[。！？]/.test(text))) return { text }
  const cuts = sentenceBreaks(text, new Set(toolBreaks))

  // Only collapse a substantial preamble when the final tool return is followed
  // by a titled answer. Keep multipart answers and interactive content together.
  const last = toolBreaks.at(-1) ?? 0
  const intro = text.slice(0, last)
  const answer = text.slice(last).trimStart()
  const fold = completed && toolBreaks.length >= 2 && last >= 240 && heading.test(answer) &&
    /\n\s*\S/.test(answer) && (cuts.includes(last) || /\n\s*$/.test(intro)) &&
    !/(?:^|\n) {0,3}(?:#|\*\*)/.test(intro) && !richContent.test(intro) && !important.test(intro)
  function format(start: number, end: number) {
    const chunks: string[] = []
    for (const cut of cuts) {
      if (cut <= start || cut >= end) continue
      chunks.push(text.slice(start, cut))
      start = cut
    }
    chunks.push(text.slice(start, end))
    return chunks.join('\n\n')
  }
  if (!fold) return { text: format(0, text.length) }
  return { text: format(last, text.length).trimStart(), progress: format(0, last).trimEnd() }
}
