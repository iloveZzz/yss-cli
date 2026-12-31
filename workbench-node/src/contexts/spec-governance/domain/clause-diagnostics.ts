import { clauseId, FR_ID_BODY } from '../../../protocol/spec-reader.js'

export type ParseWarningKind =
  | 'noStandardIds'
  | 'duplicateAc'
  | 'duplicateFr'
  | 'undefinedFrRef'
  | 'malformedAc'
  | 'malformedFr'
  | 'malformedFrRef'
  | 'invalidRange'
  | 'nonTableAc'

export interface ParseWarning {
  kind: ParseWarningKind
  message: string
  clauseId?: string
  rawRef?: string
  line?: number
}

// Only diagnose identifier positions. Never turn a spelling guess into a
// definition or link, or change the text used for existing scope digests.
export function suspectLabel(value: string) {
  const token = /^(?:(?:FR|AC)[-_－][A-Z0-9_－-]*|AV-AC\d[A-Z0-9_-]*)/i.exec(value)?.[0]
  if (!token || !clauseId.test(token)) return token
  // A trailing period is not an AC title separator. FR-01.2 can be a valid subclause.
  if (token.startsWith('AC-') && value[token.length] === '.') return token + '.'
}

export function malformedLabel(token: string, line: number): ParseWarning {
  const fr = /^FR/i.test(token)
  return {
    kind: fr ? 'malformedFr' : 'malformedAc', line,
    message: '疑似' + (fr ? '需求' : '验收') + '编号 ' + token.slice(0, 96) + ' 格式有误，该编号未计入，请核对原文。',
  }
}

const combinedLabel = new RegExp('^' + FR_ID_BODY + '\\s*[/／]\\s*(.+)$')

// The FR on the left can be valid even if the AC after the slash is malformed.
export function suspectCombinedAc(cell: string) {
  const right = combinedLabel.exec(cell)?.[1]
  return right && !/^FR/i.test(right) ? suspectLabel(right) : undefined
}

export function referenceWarning(cell: string, id: string, line: number): ParseWarning | undefined {
  const labels = new Set<string>()
  for (const [ref] of cell.matchAll(/(?<![\w-])FR[-_－][A-Z0-9_－-]*/gi)) {
    if (!clauseId.test(ref)) labels.add(ref.slice(0, 96))
    if (labels.size >= 4) break
  }
  if (labels.size) return {
    kind: 'malformedFrRef', clauseId: id, line,
    message: id + ' 的对应需求中有未识别的编号 ' + [...labels].join('、') + '，请核对本行的全部关联。',
  }
}
