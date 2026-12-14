import { structuredPatch } from 'diff'
import type { Row } from './mobile-data'
export function changes(f: Row) {
  const patch = structuredPatch('before', 'after', String(f.before ?? ''), String(f.after ?? ''), '', '', {
    context: 3,
    maxEditLength: 4000,
    timeout: 150,
  })
  return patch?.hunks.map((h) => {
    let before = h.oldStart,
      after = h.newStart
    return h.lines.map((text) => ({
      text,
      kind: text[0] === '+' ? 'added' : text[0] === '-' ? 'removed' : 'context',
      before: ['+', '\\'].includes(text[0]) ? '' : before++,
      after: ['-', '\\'].includes(text[0]) ? '' : after++,
    }))
  })
}
