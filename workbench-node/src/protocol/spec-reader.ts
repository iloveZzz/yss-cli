export const evidenceStages = [
  'research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery',
] as const
export type EvidenceStage = typeof evidenceStages[number]

// Reading and navigation accept the same historical identifiers, including
// lettered subcases and AV-AC. New identifiers follow the Spec template.
export const FR_ID_BODY = 'FR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\\d+'
export const AC_ID_BODY = '(?:AC(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\\d+[a-z]?|AV-AC\\d+)'
export const EXTERNAL_HEADER_RE = /^(?:上游|原有?|其他|关联|引用|来源|历史|外部)(?:规格|Spec|条款)/i

const clauseBody = '(?:' + FR_ID_BODY + '|' + AC_ID_BODY + ')'
export const clauseId = new RegExp('^' + clauseBody + '$')
export const clauseReference = new RegExp('(?<![A-Za-z0-9_-])' + clauseBody + '(?![A-Za-z0-9_-])', 'g')
const precedingIds = new RegExp('(?:' + clauseBody + '[、,，和及\\s]+)+$')
// A draft can also mention a malformed id. Keep it for the scope check rather
// than silently discarding it. Historical subcases retain their lowercase suffix.
export const draftClause = /(?<![A-Z0-9_-])(?:AV-AC\d|(?:AC|FR)-[A-Z0-9])[A-Z0-9_-]*/gi
export function normalizeClauseId(value: string) {
  const upper = value.toUpperCase()
  if (!upper.startsWith('AC-')) return upper
  const subcase = upper.replace(/[A-Z]$/, suffix => suffix.toLowerCase())
  return clauseId.test(subcase) ? subcase : upper
}

export function mentionedClauseIds(text: string) {
  return [...new Set((text.match(draftClause) ?? []).map(normalizeClauseId))]
}

// Test labels are compared in uppercase. Keep a malformed token intact:
// treating it as an unnumbered test could credit it to an unrelated AC.
const testReference = /\b(?:AV-AC\d|AC-[A-Z0-9])[A-Z0-9_-]*/g
export function testClauseIds(text: string) {
  return text.toUpperCase().match(testReference)
}

export const enumeratedScope = new RegExp(
  '^\\s*' + clauseBody + '(?:\\s*[～~至]\\s*(?:' + clauseBody + '|[A-Z]?\\d+[a-z]?))?\\s*$',
)

export interface ReaderClause {
  id: string
  title: string
  summary: string
  line?: number
  headers?: string[]
  cells?: string[]
  frRefs?: string[]
}

export interface SpecEvidence {
  id: string
  stages: EvidenceStage[]
  observation: string
  source: string
  clauses: string[]
  version?: string
  actor?: string
  at?: string
  limits?: string
  environment?: string
  action?: string
  scenario?: string
  kind?: string
  /** Only when authorized to read the original. Never a URL to fetch implicitly. */
  original?: string
  jobId?: string
  related?: string[]
  title?: string
  target?: string
}

// Display only. A scope digest is not a source version or an execution grant.
export type ReaderAdoption =
  | { kind: 'unknown' | 'draft' | 'previous' | 'whole' }
  | { kind: 'partial'; current: string[]; changed: string[]; unavailable: string[]; omitted: number }

export interface SpecReader {
  adoption?: ReaderAdoption
  specId: string
  title: string
  projectId?: string
  projectName?: string
  sourcePath?: string
  text?: string
  version?: string
  frs: ReaderClause[]
  acs: ReaderClause[]
  evidence: SpecEvidence[]
  inline?: ReaderResource[]
  issues?: ClauseIssue[]
  attachments?: ReaderAttachment[]
  notices: string[]
  mentions?: SourceMention[]
  mentionCoverage?: 'complete' | 'partial'
}

export interface SourceMention {
  id: string
  clauses: string[]
  excluded?: string[]
  sourceRef: string
  sourceVersion: string
  lineStart: number
  lineEnd: number
  heading: string
  kind: 'observation' | 'expected' | 'reference' | 'navigation'
  interaction?: boolean
  scenario?: string
  environment?: string
  excerpt: string
  anchorDigest: string
  anchorLength: number
}


export interface ClauseIssue {
  kind: string
  dimension: 'fr' | 'ac'
  clauseId?: string
  line: number
  message: string
  excerpt: string
}

export interface ReaderAttachment {
  path: string
  label: string
  type: string
  clauses: string[]
  version?: string
}

export interface ReaderResource {
  path: string
  label: string
  kind: 'prototype' | 'interaction'
  reference?: boolean
  image?: boolean
  clauses?: string[]
  version?: string
}

// Complete numbered queries must respect the same token boundaries as the
// source index. Partial prefixes (e.g. AC-MUI-) and prose remain searchable.
export function matchesReaderText(text: string, query: string) {
  const needle = query.trim().toLowerCase()
  const content = text.toLowerCase()
  if (!content.includes(needle)) return false
  if (!/^(?:(?:ac|fr)(?:-[a-z0-9]+)+|av-ac\d+)$/.test(needle) || !/\d/.test(needle.split('-').at(-1)!)) return true
  for (let i = content.indexOf(needle); i >= 0; i = content.indexOf(needle, i + needle.length)) {
    if (!/[a-z0-9_-]/.test(content[i-1] ?? '') && !/[a-z0-9_-]/.test(content[i+needle.length] ?? '')) return true
  }
  return false
}

export function unobserved(value: string) {
  const text = value.replace(/[`*_]/g, '').trim()
  return !text || /^(?:[-—]$|未开始|待(?:验|执行|测试|实测|复验)|未(?:实际)?(?:验证|执行|运行|实测|测试|核实)|未测(?!出)|尚未|没有执行|无需执行|计划|预计|预期|应当|应该|应(?:显示|提示|返回|阻止|允许|保留|能|为|可)|待定|待确认|已完成$|进行中$)/.test(text)
}

// A reference can help pre-check a clause. It is never a formal verdict.
export function observationIndex(view?: Pick<SpecReader, 'evidence' | 'version'>) {
  const index = new Map<string, Map<string, SpecEvidence>>()
  if (!view?.version) return index
  for (const item of view.evidence) {
    if (item.version !== view.version || !item.stages.includes('verification') ||
        !item.scenario?.trim() || !item.environment?.trim() || unobserved(item.observation)) continue
    for (const id of item.clauses) {
      const refs = index.get(id) ?? new Map<string, SpecEvidence>()
      refs.set(item.id, item)
      index.set(id, refs)
    }
  }
  return index
}

// Exclusion is a reason to narrow a declared scope, never a way to infer one.
export function excludedClauses(text: string) {
  const omitted = new Set<string>()
  const normalized = text.replace(/[`*]/g, '')
  for (const m of normalized.matchAll(clauseReference)) {
    const before = normalized.slice(Math.max(0, m.index - 160), m.index)
      .replace(precedingIds, '')
    if (/(?:未(?:验证|覆盖|测试|实测|包括|关联)|不(?:含|包括|覆盖|涉及|适用|验证|关联)|排除|另稿|其他规格|外部规格)\s*(?:了|的|[：:])?\s*$/.test(before)
      || /^\s*(?:未覆盖|未验证|不适用|除外)/.test(normalized.slice(m.index + m[0].length))) omitted.add(m[0])
  }
  return omitted
}
