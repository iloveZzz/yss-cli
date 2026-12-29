import type { Reader } from '@/services/spec-reader'
import { mentionedClauseIds } from '@yss/protocol/spec-reader'

// Match an explicit, single reference. The draft stays in the composer and
// never enters history, shared storage, the progress request or a Bot prompt.
export function verificationReference(text:string, reader: Reader) {
  const identifiers = new Set(mentionedClauseIds(text))
  const candidates = [...reader.frs, ...reader.acs].filter(c =>
    identifiers.size ? identifiers.has(c.id) : c.title.length >= 2 && text.includes(c.title))
  if (identifiers.size > 1 || candidates.length !== 1 || !reader.version) return
  const ref = candidates[0]
  if (reader.issues?.some(i => i.clauseId === ref.id)) return
  return { spec: reader.specId, version: reader.version, id: ref.id, requirement: reader.frs.includes(ref) }
}

type Preview = NonNullable<ReturnType<typeof verificationReference>> & { identity:string }
let preview: { key:string; value:Preview } | undefined
export function stageVerification(value:Preview) {
  const key = crypto.randomUUID()
  preview = { key, value }
  return key
}
export function takeVerification(key:unknown) {
  if (!preview || preview.key !== key) return
  const result = preview.value
  preview = undefined
  return result
}
