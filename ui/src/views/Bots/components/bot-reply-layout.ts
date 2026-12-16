import { proseRanges } from '@/domains/markdown'

const heading = /^#{1,3}[ \t]+\S/
const richContent = /`{3}|~{3}|\{\{yss-citation:|\]\(|\$\$|\|/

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
    !/(?:^|\n) {0,3}(?:#|\*\*)/.test(intro) && !richContent.test(intro)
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
