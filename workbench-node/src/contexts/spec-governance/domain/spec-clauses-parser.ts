import { stripFencesAndComments } from './spec-markdown-lines.js'
import { sha256 } from '../../../protocol.js'

export type FrSourceKind = 'heading' | 'table' | 'boldParagraph' | 'combinedTable'
export type AcSourceKind = 'boldParagraph' | 'table' | 'combinedTable' | 'heading' | 'list'

export type ParseWarningKind =
  | 'noStandardIds'
  | 'duplicateAc'
  | 'undefinedFrRef'
  | 'invalidRange'
  | 'nonTableAc'

export interface ParseWarning {
  kind: ParseWarningKind
  message: string
  clauseId?: string
  rawRef?: string
  line?: number
}

export interface ParsedFrClause {
  id: string
  title: string
  summary: string
  sourceKind: FrSourceKind
  line: number
  sectionHeading: string
  subClauseRefs: string[]
}

export interface ParsedAcClause {
  id: string
  title: string
  summary: string
  rawRowText: string
  endLine?: number
  normalizedFingerprint: string
  sourceKind: AcSourceKind
  line: number
  sectionHeading: string
  frRefs: string[]
  rawFrRefText: string
  undefinedFrRefs: string[]
  unlinkedToFr: boolean
  oqRefs: string[]
}

export interface ParsedSpecClauses {
  frs: ParsedFrClause[]
  acs: ParsedAcClause[]
  warnings: ParseWarning[]
  hasStandardIds: boolean
}

const FR_ID_BODY = 'FR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\\d+'
const FR_ID_STRICT = new RegExp(`^${FR_ID_BODY}$`)
const AC_ID_BODY = '(?:AC(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\\d+[a-z]?|AV-AC\\d+)'
const AC_ID_STRICT = new RegExp(`^${AC_ID_BODY}$`)

const HEADING_FR_RE = new RegExp(
  `^(#{1,6})\\s+(?:\\*{1,2}|__|\`)?(${FR_ID_BODY})(?:\\*{1,2}|__|\`)?(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+)(.*))?$`,
)
const HEADING_AC_RE = new RegExp(
  `^(#{1,6})\\s+(?:\\*{1,2}|__|\`)?(${AC_ID_BODY})(?:\\*{1,2}|__|\`)?(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+)(.*))?$`,
)
const BOLD_PARAGRAPH_FR_RE = new RegExp(
  `^\\*\\*(${FR_ID_BODY})(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+)([^*]+?))?\\*\\*(.*)$`,
)
const COMBINED_CELL_RE = new RegExp(
  `^(?:\\*{1,2}|\`)?(${FR_ID_BODY})(?:\\*{1,2}|\`)?\\s*/\\s*(?:\\*{1,2}|\`)?(${AC_ID_BODY})(?:\\*{1,2}|\`)?(.*)$`,
)
const TABLE_FR_CELL_RE = new RegExp(
  `^(?:\\*{1,2}|\`)?(${FR_ID_BODY})(?:\\*{1,2}|\`)?(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+)(.*))?$`,
)
const TABLE_AC_CELL_RE = new RegExp(
  `^(?:\\*{1,2}|\`)?(${AC_ID_BODY})(?:\\*{1,2}|\`)?(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+|(?=[（(]))(.*))?$`,
)
const LIST_AC_RE = new RegExp(
  `^(?:[-*+]|\\d+[.)])\\s+(?:\\*{1,2}|\`)?(${AC_ID_BODY})(?:\\*{1,2}|\`)?(?:(?:\\s*[·\\u3000:：—–-]\\s*|\\s+)(.*))?$`,
)
const SUB_CLAUSE_RE = new RegExp(`\\b(${FR_ID_BODY})((?:\\.\\d+)+)\\b`, 'g')
const OQ_REF_RE = /\b((?:OQ|RQ|CQ|Q|AV-Q|CM-Q|CBC-Q|OPT-Q)(?:-[A-Z0-9]+)*-?\d+)\b/g

const BOLD_AC_RE = new RegExp('^\\*\\*(' + AC_ID_BODY + ')(?:[\\s·:：—–-]+([^*]*))?\\*\\*(.*)$')
const ACCEPTANCE_SECTION_RE = /(?:验收|acceptance|\bAC\b)/i
const RESULT_WRITEBACK_SECTION_RE = /(?:对照与闭环边界说明|验收执行记录|验收历史|实测结果|实测回写|实测验证|实测记录|实测矩阵|闭环实测|补验[\s\S]*实测|验收结果回写|测试回写|运行实测|回写记录)/
const NON_RULE_TABLE_SECTION_RE = /(?:已采纳|决策|澄清|未决|问题|来源|采用版本|依据|确认|非目标|范围与非目标|审查|修订|变更)/
const RULE_COL_HEADER_RE = /^(?:规则|规则引用|对应规则|覆盖规则|关联规则|关联|关联\s*FR|FR|规则编号|需求编号|对应\s*FR)$/i
const NON_FR_HEADER_RE = /^(?:题号|问题|OQ|材料|来源|确认事项|类别|角色|状态|阶段|AC|验收)/i

function cleanInlineMarkdown(input: string): string {
  return input
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|')) return null
  let inner = trimmed.slice(1)
  if (inner.endsWith('|')) inner = inner.slice(0, -1)
  const cells: string[] = []
  let current = ''
  let escaped = false
  let inCode = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      current += ch
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      current += ch
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line)
  if (!cells || cells.length < 2) return false
  return cells.every(cell => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, '')))
}

export function normalizeClauseText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

export function clauseFingerprint(raw: string): string {
  return sha256(normalizeClauseText(raw))
}

function splitFrParts(id: string): { prefix: string, num: number, padLen: number } | null {
  const m = /^(FR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?)(\d+)$/.exec(id)
  if (!m) return null
  return { prefix: m[1]!, num: Number.parseInt(m[2]!, 10), padLen: m[2]!.length }
}

function splitAcParts(id: string): { prefix: string, num: number, padLen: number } | null {
  const m = /^((?:AC(?:-[A-Z][A-Z0-9]*)*-[A-Z]?|AV-AC))(\d+)[a-z]?$/.exec(id)
  if (!m) return null
  return { prefix: m[1]!, num: Number.parseInt(m[2]!, 10), padLen: m[2]!.length }
}

export interface ReferenceExpansionResult {
  frIds: string[]
  acIds: string[]
  undefinedFrRefs: string[]
  invalidRanges: string[]
}

/**
 * Expand FR and AC references from cell text or OQ `affectedScope`.
 * Supports full IDs, omitted-prefix shorthands (`FR-01、04`, `FR-WIKI-03、05、06`),
 * and ranges (`FR-01～06`, `FR-01~06`, `FR-01 至 FR-03`) restricted to actually defined IDs.
 */
export function expandClauseReferences(
  rawText: string,
  knownFrOrder: string[],
  knownAcOrder: string[],
): ReferenceExpansionResult {
  const knownFrSet = new Set(knownFrOrder)
  const knownAcSet = new Set(knownAcOrder)
  const frOut: string[] = []
  const acOut: string[] = []
  const undefinedFrs: string[] = []
  const invalidRanges: string[] = []

  const pushUnique = (list: string[], value: string) => {
    if (!list.includes(value)) list.push(value)
  }

  const cleaned = cleanInlineMarkdown(rawText)
  if (!cleaned) {
    return { frIds: frOut, acIds: acOut, undefinedFrRefs: undefinedFrs, invalidRanges }
  }

  // Split into segments separated by Chinese/ASCII punctuation while preserving range tokens
  const segments = cleaned
    .split(/[、,，;；/／\n]+/)
    .map(s => s.trim())
    .filter(Boolean)

  let lastFrPrefix: string | null = null
  let lastFrPad = 2
  let lastAcPrefix: string | null = null
  let lastAcPad = 2
  let lastKind: 'fr' | 'ac' | null = null

  const resolveEndpoint = (
    token: string,
    kindHint: 'fr' | 'ac' | null,
  ): { kind: 'fr' | 'ac', id: string, prefix: string, num: number, padLen: number } | null => {
    const trimmed = token.trim().replace(/^[（(【\[]+|[）)】\]]+$/g, '')
    // Strip sub-clause suffix like FR-05.3 -> FR-05
    const base = trimmed.replace(/\.\d+(?:\.\d+)*/g, '')
    if (FR_ID_STRICT.test(base)) {
      const parts = splitFrParts(base)
      if (parts) return { kind: 'fr', id: base, ...parts }
    }
    if (AC_ID_STRICT.test(base)) {
      const parts = splitAcParts(base)
      if (parts) return { kind: 'ac', id: base, ...parts }
    }
    const bareNum = /^([A-Z]?)(\d{1,4})$/.exec(base)
    if (bareNum) {
      const letter = bareNum[1]!
      const digits = bareNum[2]!
      if (kindHint === 'fr' && lastFrPrefix) {
        const prefix = letter && !lastFrPrefix.endsWith(letter) ? `${lastFrPrefix}${letter}` : lastFrPrefix
        const id = `${prefix}${digits.padStart(lastFrPad, '0')}`
        const parts = splitFrParts(id)
        if (parts) return { kind: 'fr', id, ...parts }
      }
      if (kindHint === 'ac' && lastAcPrefix) {
        const prefix = letter && !lastAcPrefix.endsWith(letter) ? `${lastAcPrefix}${letter}` : lastAcPrefix
        const id = `${prefix}${digits.padStart(lastAcPad, '0')}`
        const parts = splitAcParts(id)
        if (parts) return { kind: 'ac', id, ...parts }
      }
    }
    return null
  }

  const expandRange = (rawRange: string, leftStr: string, rightStr: string) => {
    const left = resolveEndpoint(leftStr, lastKind)
    if (left) {
      lastKind = left.kind
      if (left.kind === 'fr') {
        lastFrPrefix = left.prefix
        lastFrPad = left.padLen
      } else {
        lastAcPrefix = left.prefix
        lastAcPad = left.padLen
      }
    }
    const right = resolveEndpoint(rightStr, left?.kind ?? lastKind)
    if (!left || !right) {
      pushUnique(invalidRanges, rawRange)
      return
    }
    if (left.kind !== right.kind || left.prefix !== right.prefix || left.num > right.num) {
      pushUnique(invalidRanges, rawRange)
      return
    }
    if (left.kind === 'fr') {
      lastKind = 'fr'
      lastFrPrefix = left.prefix
      lastFrPad = left.padLen
      if (knownFrOrder.length > 0 && (!knownFrSet.has(left.id) || !knownFrSet.has(right.id))) {
        pushUnique(invalidRanges, rawRange)
        return
      }
      if (knownFrOrder.length > 0) {
        for (const id of knownFrOrder) {
          const p = splitFrParts(id)
          if (p && p.prefix === left.prefix && p.num >= left.num && p.num <= right.num) {
            pushUnique(frOut, id)
          }
        }
      } else {
        for (let n = left.num; n <= right.num && n - left.num < 200; n++) {
          pushUnique(frOut, `${left.prefix}${String(n).padStart(left.padLen, '0')}`)
        }
      }
    } else {
      lastKind = 'ac'
      lastAcPrefix = left.prefix
      lastAcPad = left.padLen
      if (knownAcOrder.length > 0 && (!knownAcSet.has(left.id) || !knownAcSet.has(right.id))) {
        pushUnique(invalidRanges, rawRange)
        return
      }
      if (knownAcOrder.length > 0) {
        for (const id of knownAcOrder) {
          const p = splitAcParts(id)
          if (p && p.prefix === left.prefix && p.num >= left.num && p.num <= right.num) {
            pushUnique(acOut, id)
          }
        }
      } else {
        for (let n = left.num; n <= right.num && n - left.num < 200; n++) {
          pushUnique(acOut, `${left.prefix}${String(n).padStart(left.padLen, '0')}`)
        }
      }
    }
  }

  // Range pattern inside a segment: e.g. FR-01～06, FR-01~FR-06, FR-01 至 FR-03, AC-01～AC-05
  const rangeRe = new RegExp(
    `((?:${FR_ID_BODY}|${AC_ID_BODY}|[A-Z]?\\d{1,4})(?:\\.\\d+)*)\\s*(?:[～~]|\\s*至\\s*)\\s*((?:${FR_ID_BODY}|${AC_ID_BODY}|[A-Z]?\\d{1,4})(?:\\.\\d+)*)`,
    'g',
  )
  const singleIdRe = new RegExp(`(${FR_ID_BODY}|${AC_ID_BODY})(?:\\.\\d+)*`, 'g')

  for (const segment of segments) {
    // 1. Check range matches first
    rangeRe.lastIndex = 0
    const rangeMatches = [...segment.matchAll(rangeRe)]
    if (rangeMatches.length > 0) {
      let remainder = segment
      for (const m of rangeMatches) {
        expandRange(m[0], m[1]!, m[2]!)
        remainder = remainder.replace(m[0], ' ')
      }
      // Process any remaining explicit IDs in the same segment
      singleIdRe.lastIndex = 0
      for (const sm of remainder.matchAll(singleIdRe)) {
        const ep = resolveEndpoint(sm[1]!, null)
        if (!ep) continue
        if (ep.kind === 'fr') {
          lastKind = 'fr'; lastFrPrefix = ep.prefix; lastFrPad = ep.padLen
          if (knownFrOrder.length > 0 && !knownFrSet.has(ep.id)) pushUnique(undefinedFrs, ep.id)
          else pushUnique(frOut, ep.id)
        } else {
          lastKind = 'ac'; lastAcPrefix = ep.prefix; lastAcPad = ep.padLen
          if (knownAcOrder.length === 0 || knownAcSet.has(ep.id)) pushUnique(acOut, ep.id)
        }
      }
      continue
    }

    // 2. Check explicit FR/AC IDs inside segment (handles mixed natural text like "FR-01、FR-08 中关于默认入口")
    singleIdRe.lastIndex = 0
    const explicitMatches = [...segment.matchAll(singleIdRe)]
    if (explicitMatches.length > 0) {
      for (const m of explicitMatches) {
        const ep = resolveEndpoint(m[1]!, null)
        if (!ep) continue
        if (ep.kind === 'fr') {
          lastKind = 'fr'; lastFrPrefix = ep.prefix; lastFrPad = ep.padLen
          if (knownFrOrder.length > 0 && !knownFrSet.has(ep.id)) pushUnique(undefinedFrs, ep.id)
          else pushUnique(frOut, ep.id)
        } else {
          lastKind = 'ac'; lastAcPrefix = ep.prefix; lastAcPad = ep.padLen
          if (knownAcOrder.length === 0 || knownAcSet.has(ep.id)) pushUnique(acOut, ep.id)
        }
      }
      continue
    }

    // 3. Omitted-prefix shorthand segment: pure number like "04" or "E05" right after FR-01 / AC-01
    const shorthand = resolveEndpoint(segment, lastKind)
    if (shorthand) {
      if (shorthand.kind === 'fr') {
        if (knownFrOrder.length > 0 && !knownFrSet.has(shorthand.id)) pushUnique(undefinedFrs, shorthand.id)
        else pushUnique(frOut, shorthand.id)
      } else {
        if (knownAcOrder.length === 0 || knownAcSet.has(shorthand.id)) pushUnique(acOut, shorthand.id)
      }
    }
  }

  return { frIds: frOut, acIds: acOut, undefinedFrRefs: undefinedFrs, invalidRanges }
}

interface PendingAc {
  id: string
  title: string
  summary: string
  rawRowText: string
  endLine?: number
  sourceKind: AcSourceKind
  line: number
  sectionHeading: string
  rawFrRefText: string
  oqRefs: string[]
}

/** Optional display context. It never contributes to fingerprints or the persisted scope. */
export type TableRows = Map<number, { line: number; headers: string[]; cells: string[] }>
export function parseSpecClauses(source: string, tables?: TableRows): ParsedSpecClauses {
  const lines = stripFencesAndComments(source)
  const warnings: ParseWarning[] = []
  const frMap = new Map<string, ParsedFrClause>()
  const frOrder: string[] = []
  const subClauseMap = new Map<string, Set<string>>()
  const acMap = new Map<string, PendingAc>()
  const acOrder: string[] = []

  const addFr = (entry: ParsedFrClause, priority: number, priorities: Map<string, number>) => {
    const existing = frMap.get(entry.id)
    const prevPriority = priorities.get(entry.id) ?? -1
    if (!existing) {
      frMap.set(entry.id, entry)
      frOrder.push(entry.id)
      priorities.set(entry.id, priority)
    } else if (priority > prevPriority) {
      frMap.set(entry.id, { ...entry, subClauseRefs: existing.subClauseRefs })
      priorities.set(entry.id, priority)
    }
  }
  const frPriorities = new Map<string, number>()

  let currentSection = ''
  let currentH2 = ''
  let inAcceptanceSection = false
  let acceptanceDepth = 0
  let inResultWritebackSection = false
  let writebackDepth = 0
  let activeFrHeadingId: string | null = null
  let activeFrHeadingDepth = 0

  const captureSubClauses = (text: string) => {
    SUB_CLAUSE_RE.lastIndex = 0
    for (const m of text.matchAll(SUB_CLAUSE_RE)) {
      const parentId = m[1]!
      const fullSub = `${parentId}${m[2]!}`
      let set = subClauseMap.get(parentId)
      if (!set) {
        set = new Set()
        subClauseMap.set(parentId, set)
      }
      set.add(fullSub)
    }
  }

  let idx = 0
  while (idx < lines.length) {
    const item = lines[idx]!
    const { lineNumber, trimmed } = item
    if (!trimmed) {
      idx++
      continue
    }

    captureSubClauses(trimmed)

    // 1. Heading lines
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const depth = headingMatch[1]!.length
      const headingText = cleanInlineMarkdown(headingMatch[2]!)
      currentSection = headingText
      if (depth <= 2) currentH2 = headingText

      if (inResultWritebackSection && depth <= writebackDepth) {
        inResultWritebackSection = false
      }
      if (RESULT_WRITEBACK_SECTION_RE.test(headingText)) {
        inResultWritebackSection = true
        writebackDepth = depth
        inAcceptanceSection = false
        activeFrHeadingId = null
        idx++
        continue
      }

      if (activeFrHeadingId && depth <= activeFrHeadingDepth) {
        activeFrHeadingId = null
      }

      // Check FR heading FIRST (e.g. "### FR-01 孤立规则（无 AC 覆盖）") so FR titles mentioning "AC"/"验收"
      // never falsely flip `inAcceptanceSection = true` and suppress bold/table FRs underneath!
      const frH = HEADING_FR_RE.exec(trimmed)
      if (frH && !inResultWritebackSection) {
        if (inAcceptanceSection && depth <= acceptanceDepth) {
          inAcceptanceSection = false
        }
        const id = frH[2]!
        const title = cleanInlineMarkdown(frH[3] ?? '')
        addFr({
          id,
          title: title || id,
          summary: '',
          sourceKind: 'heading',
          line: lineNumber,
          sectionHeading: currentH2 || headingText,
          subClauseRefs: [],
        }, 3, frPriorities)
        activeFrHeadingId = id
        activeFrHeadingDepth = depth
        idx++
        continue
      }

      if (inAcceptanceSection && depth <= acceptanceDepth) {
        inAcceptanceSection = false
      }
      if (!inAcceptanceSection && ACCEPTANCE_SECTION_RE.test(headingText) && !RESULT_WRITEBACK_SECTION_RE.test(headingText)) {
        inAcceptanceSection = true
        acceptanceDepth = depth
      }

      // Check non-table heading AC (e.g. "### AC-07 比较与通过标准")
      const acH = HEADING_AC_RE.exec(trimmed)
      if (acH && !inResultWritebackSection && (inAcceptanceSection || depth >= 3)) {
        const id = acH[2]!
        const title = cleanInlineMarkdown(acH[3] ?? '')
        // Collect following body lines until next heading for summary & fingerprint
        const bodyLines: string[] = [trimmed]
        let look = idx + 1
        while (look < lines.length && !/^#{1,6}\s+/.test(lines[look]!.trimmed) && !BOLD_AC_RE.test(lines[look]!.trimmed) && !LIST_AC_RE.test(lines[look]!.trimmed)) {
          if (lines[look]!.trimmed) {
            captureSubClauses(lines[look]!.trimmed)
            bodyLines.push(lines[look]!.trimmed)
          }
          look++
        }
        const rawBlock = bodyLines.join('\n')
        const bodySummary = cleanInlineMarkdown(bodyLines.slice(1).join(' ')).slice(0, 260)
        if (!acMap.has(id)) {
          acMap.set(id, {
            id,
            title: title || id,
            summary: bodySummary || title || id,
            rawRowText: rawBlock, endLine: lines[look - 1]!.lineNumber,
            sourceKind: 'heading',
            line: lineNumber,
            sectionHeading: currentH2 || headingText,
            rawFrRefText: [title, ...(rawBlock.match(/\bFR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+/g) ?? [])].join('、'),
            oqRefs: [...new Set([...rawBlock.matchAll(OQ_REF_RE)].map(m => m[1]!))],
          })
          acOrder.push(id)
          warnings.push({
            kind: 'nonTableAc',
            clauseId: id,
            line: lineNumber,
            message: `${id} 为非表格标题定义，已按兼容模式纳入并标注来源形态。`,
          })
        } else if (/补充对照|比较与通过标准|补充条件|验收细则/.test(title)) {
          const existing = acMap.get(id)!
          existing.rawRowText += '\n' + rawBlock
          existing.oqRefs.push(...[...rawBlock.matchAll(OQ_REF_RE)].map(m => m[1]!))
        } else if (clauseFingerprint(acMap.get(id)!.rawRowText) !== clauseFingerprint(rawBlock)) {
          warnings.push({ kind: 'duplicateAc', clauseId: id, line: lineNumber, message: id + ' 存在多处不同的定义。' })
        }
        idx = look
        continue
      }

      idx++
      continue
    }

    // 2. Markdown tables
    if (trimmed.startsWith('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1]!.trimmed)) {
      const columns = splitTableRow(trimmed) ?? []
      const headers = columns.map(h => cleanInlineMarkdown(h))
      const firstHeader = headers[0] ?? ''
      const ruleColIdx = headers.findIndex((h, i) => i > 0 && RULE_COL_HEADER_RE.test(h))
      const isNonRuleHeader = NON_FR_HEADER_RE.test(firstHeader)
      const isNonRuleSection = NON_RULE_TABLE_SECTION_RE.test(currentH2) || NON_RULE_TABLE_SECTION_RE.test(currentSection)

      idx += 2 // skip header + separator
      while (idx < lines.length) {
        if (!lines[idx]!.trimmed) {
          while (idx < lines.length && !lines[idx]!.trimmed) idx++
          // Acceptance authors sometimes separate rows with a blank line without repeating the header.
          const nextCell = splitTableRow(lines[idx]?.trimmed ?? '')?.[0] ?? ''
          if (!inAcceptanceSection || !TABLE_AC_CELL_RE.test(cleanInlineMarkdown(nextCell))) break
        }
        if (!lines[idx]!.trimmed.startsWith('|')) break
        if (idx + 1 < lines.length && isTableSeparator(lines[idx + 1]!.trimmed)) break
        const rowItem = { ...lines[idx]! }
        // A continuation cell or an indented paragraph belongs to the same definition.
        while (idx + 1 < lines.length && !inResultWritebackSection &&
          (/^\|\s*\|/.test(lines[idx + 1]!.trimmed) || /^\s{2,}[^|\s*#-]/.test(lines[idx + 1]!.raw))) {
          rowItem.trimmed += '\n' + lines[++idx]!.trimmed
        }
        const cells = splitTableRow(rowItem.trimmed)
        if (!cells?.length) { idx++; continue }
        tables?.set(rowItem.lineNumber, { line: lineNumber, headers: columns, cells })
        captureSubClauses(rowItem.trimmed)
        const firstCell = cleanInlineMarkdown(cells[0] ?? '')
        const restSummary = cells.slice(1).map(c => cleanInlineMarkdown(c)).filter(Boolean).join(' · ')

        if (inResultWritebackSection || /实测结果|验证回写|完成记录|执行结果/.test(headers.join(' '))) { idx++; continue }
        const key = COMBINED_CELL_RE.exec(firstCell)?.[2] ?? TABLE_AC_CELL_RE.exec(firstCell)?.[1]
        if (key && acMap.get(key)?.rawRowText === rowItem.trimmed) { idx++; continue }
        // 2a. Combined FR / AC row: "| FR-01 / AC-01 | 规则 | 验收 |"
        const combined = COMBINED_CELL_RE.exec(firstCell)
        if (combined && !inResultWritebackSection) {
          const frId = combined[1]!
          const acId = combined[2]!
          const colRule = cleanInlineMarkdown(cells[1] ?? '')
          const colAc = cleanInlineMarkdown(cells[2] ?? cells[1] ?? '')
          addFr({
            id: frId,
            title: colRule.slice(0, 80) || frId,
            summary: colRule.slice(0, 260),
            sourceKind: 'combinedTable',
            line: rowItem.lineNumber,
            sectionHeading: currentH2 || currentSection,
            subClauseRefs: [],
          }, 2, frPriorities)
          if (!acMap.has(acId)) {
            acMap.set(acId, {
              id: acId,
              title: colAc.slice(0, 80) || acId,
              summary: colAc.slice(0, 260),
              rawRowText: rowItem.trimmed, endLine: lines[idx]!.lineNumber,
              sourceKind: 'combinedTable',
              line: rowItem.lineNumber,
              sectionHeading: currentH2 || currentSection,
              rawFrRefText: frId,
              oqRefs: [...new Set([...rowItem.trimmed.matchAll(OQ_REF_RE)].map(m => m[1]!))],
            })
            acOrder.push(acId)
          } else {
            warnings.push({
              kind: 'duplicateAc',
              clauseId: acId,
              line: rowItem.lineNumber,
              message: `主验收区重复出现 ${acId}，已保留首条定义并跳过重复行。`,
            })
          }
          idx++
          continue
        }

        // 2b. AC table row
        const acCell = TABLE_AC_CELL_RE.exec(firstCell)
        if (acCell) {
          const acId = acCell[1]!
          const tail = (acCell[2] ?? '').trim()
          if (inResultWritebackSection) {
            // Isolate writeback result sub-tables: deduplicate against main AC table without error
            idx++
            continue
          }
          if (acMap.has(acId)) {
            warnings.push({
              kind: 'duplicateAc',
              clauseId: acId,
              line: rowItem.lineNumber,
              message: `主验收区重复出现 ${acId}，已保留首条定义并跳过重复行。`,
            })
            idx++
            continue
          }
          let rawFrRefText = ''
          if (ruleColIdx > 0 && cells[ruleColIdx]) {
            rawFrRefText = cleanInlineMarkdown(cells[ruleColIdx]!)
          } else if (tail) {
            rawFrRefText = tail
          }
          const oqRefs = [...new Set([...(firstCell + ' ' + rawFrRefText).matchAll(OQ_REF_RE)].map(m => m[1]!))]
          const summaryCols = cells
            .filter((_, colI) => colI > 0 && colI !== ruleColIdx)
            .map(c => cleanInlineMarkdown(c))
            .filter(Boolean)
          const acSummary = summaryCols.join(' · ').slice(0, 300)
          const acTitle = (tail && !/^[（(]?\s*FR-/i.test(tail) ? tail : summaryCols[0] ?? acId).slice(0, 120)
          acMap.set(acId, {
            id: acId,
            title: acTitle || acId,
            summary: acSummary || acTitle || acId,
            rawRowText: rowItem.trimmed, endLine: lines[idx]!.lineNumber,
            sourceKind: 'table',
            line: rowItem.lineNumber,
            sectionHeading: currentH2 || currentSection,
            rawFrRefText,
            oqRefs,
          })
          acOrder.push(acId)
          idx++
          continue
        }

        // 2c. FR table row (skip non-rule tables like review summary, decision tables, or writeback sections)
        const frCell = TABLE_FR_CELL_RE.exec(firstCell)
        if (frCell && !inAcceptanceSection && !inResultWritebackSection && !isNonRuleHeader && !isNonRuleSection) {
          const frId = frCell[1]!
          const inlineTitle = (frCell[2] ?? '').trim()
          const secondCol = cleanInlineMarkdown(cells[1] ?? '')
          const title = (inlineTitle || secondCol || frId).slice(0, 120)
          const summary = (inlineTitle ? restSummary : cells.slice(2).map(c => cleanInlineMarkdown(c)).filter(Boolean).join(' · ') || secondCol).slice(0, 280)
          addFr({
            id: frId,
            title,
            summary,
            sourceKind: 'table',
            line: rowItem.lineNumber,
            sectionHeading: currentH2 || currentSection,
            subClauseRefs: [],
          }, 2, frPriorities)
          activeFrHeadingId = null
          idx++
          continue
        }

        idx++
      }
      continue
    }

    // 3. Bold paragraph FR definition (e.g. "**FR-01　选择专项工程身份。** 正文...")
    const boldFr = BOLD_PARAGRAPH_FR_RE.exec(trimmed)
    if (boldFr && !inAcceptanceSection && !inResultWritebackSection && !NON_RULE_TABLE_SECTION_RE.test(currentH2)) {
      const frId = boldFr[1]!
      const boldTitle = cleanInlineMarkdown(boldFr[2] ?? '').replace(/[。.:：]+$/, '')
      const afterText = cleanInlineMarkdown(boldFr[3] ?? '')
      addFr({
        id: frId,
        title: boldTitle || afterText.slice(0, 80) || frId,
        summary: (afterText || boldTitle).slice(0, 280),
        sourceKind: 'boldParagraph',
        line: lineNumber,
        sectionHeading: currentH2 || currentSection,
        subClauseRefs: [],
      }, 2, frPriorities)
      activeFrHeadingId = null
      idx++
      continue
    }

    // 4. Non-table list AC inside acceptance section (explicitly ignore Markdown task checkboxes `- [ ]` / `- [x]`)
    const boldAc = BOLD_AC_RE.exec(trimmed)
    if ((inAcceptanceSection || boldAc) && !inResultWritebackSection && !/^(?:[-*+]|\d+[.)])\s+\[[ xX]\]/.test(trimmed)) {
      const listAc = boldAc ?? LIST_AC_RE.exec(trimmed)
      if (listAc) {
        const acId = listAc[1]!
        const parts = [trimmed]
        while (idx + 1 < lines.length) {
          const next = lines[idx + 1]!
          if (!next.trimmed || /^(?:#{1,6}\s|\||\*\*FR-)/.test(next.trimmed) || LIST_AC_RE.test(next.trimmed) ||
              BOLD_AC_RE.test(next.trimmed) || (!boldAc && /^(?:[-*+]|\d+[.)])\s+/.test(next.trimmed) && !/^\s{2}/.test(next.raw))) break
          parts.push(next.trimmed)
          idx++
        }
        const rawBlock = parts.join('\n')
        const tail = cleanInlineMarkdown([listAc[2], listAc[3], ...parts.slice(1)].filter(Boolean).join(' '))
        if (!tail || /^(?:说明|已完成|实测结果|回写|复验结果)[：:]/.test(tail) || acMap.get(acId)?.rawRowText === rawBlock) { idx++; continue }
        if (!acMap.has(acId)) {
          acMap.set(acId, {
            id: acId,
            title: tail.slice(0, 120) || acId,
            summary: tail.slice(0, 280) || acId,
            rawRowText: rawBlock, endLine: lines[idx]!.lineNumber,
            sourceKind: boldAc ? 'boldParagraph' : 'list',
            line: lineNumber,
            sectionHeading: currentH2 || currentSection,
            rawFrRefText: tail,
            oqRefs: [...new Set([...rawBlock.matchAll(OQ_REF_RE)].map(m => m[1]!))],
          })
          acOrder.push(acId)
          warnings.push({
            kind: 'nonTableAc',
            clauseId: acId,
            line: lineNumber,
            message: `${acId} 为非表格列表定义，已按兼容模式纳入并标注来源形态。`,
          })
        } else {
          warnings.push({
            kind: 'duplicateAc',
            clauseId: acId,
            line: lineNumber,
            message: `主验收区重复出现 ${acId}，已保留首条定义并跳过重复项。`,
          })
        }
        idx++
        continue
      }
    }

    // 5. Capture first paragraph summary for active FR heading
    if (activeFrHeadingId && !/^[-*+]\s+\[[ xX]\]/.test(trimmed)) {
      const fr = frMap.get(activeFrHeadingId)
      if (fr && fr.summary.length < 220) {
        const cleanedLine = cleanInlineMarkdown(trimmed)
        if (cleanedLine) {
          fr.summary = fr.summary ? `${fr.summary} ${cleanedLine}`.slice(0, 260) : cleanedLine.slice(0, 260)
        }
      }
    }

    idx++
  }

  // Finalize FR list with sub-clause references
  const frs: ParsedFrClause[] = frOrder.map(id => {
    const entry = frMap.get(id)!
    const subs = subClauseMap.get(id)
    return {
      ...entry,
      subClauseRefs: subs ? [...subs].sort() : [],
    }
  })

  // Expand FR references for each AC and emit warnings
  const acs: ParsedAcClause[] = acOrder.map(id => {
    const raw = acMap.get(id)!
    const references = raw.rawFrRefText || (raw.rawRowText.match(/\bFR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+/g) ?? []).join('、')
    const expanded = expandClauseReferences(references, frOrder, [])
    for (const undef of expanded.undefinedFrRefs) {
      warnings.push({
        kind: 'undefinedFrRef',
        clauseId: id,
        rawRef: undef,
        line: raw.line,
        message: `${id} 引用了未在本篇定义的规则 ${undef}（可能为外部规则或笔误）。`,
      })
    }
    for (const badRange of expanded.invalidRanges) {
      warnings.push({
        kind: 'invalidRange',
        clauseId: id,
        rawRef: badRange,
        line: raw.line,
        message: `${id} 包含无法展开的规则区间「${badRange}」，已保留原文引用。`,
      })
    }
    const unlinkedToFr = expanded.frIds.length === 0 && expanded.undefinedFrRefs.length === 0 && expanded.invalidRanges.length === 0
    return {
      id: raw.id,
      title: raw.title,
      summary: raw.summary,
      rawRowText: raw.rawRowText, endLine: raw.endLine ?? raw.line,
      normalizedFingerprint: clauseFingerprint(raw.rawRowText),
      sourceKind: raw.sourceKind,
      line: raw.line,
      sectionHeading: raw.sectionHeading,
      frRefs: expanded.frIds,
      rawFrRefText: raw.rawFrRefText,
      undefinedFrRefs: expanded.undefinedFrRefs,
      unlinkedToFr,
      oqRefs: raw.oqRefs,
    }
  })

  const hasStandardIds = frs.length > 0 || acs.length > 0
  if (!hasStandardIds) {
    warnings.push({
      kind: 'noStandardIds',
      message: '未识别到标准 FR/AC 编号，请查看原文。',
    })
  }

  return { frs, acs, warnings, hasStandardIds }
}
