import { stripFencesAndComments } from '../../../protocol/spec-markdown-lines.js'
import { sha256 } from '../../../protocol.js'
import { AC_ID_BODY, EXTERNAL_HEADER_RE, FR_ID_BODY } from '../../../protocol/spec-reader.js'
import { malformedLabel, referenceWarning, suspectCombinedAc, suspectLabel, type ParseWarning } from './clause-diagnostics.js'
export type { ParseWarning, ParseWarningKind } from './clause-diagnostics.js'

export type FrSourceKind = 'heading' | 'table' | 'boldParagraph' | 'combinedTable'
export type AcSourceKind = 'boldParagraph' | 'table' | 'combinedTable' | 'heading' | 'list'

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

// Keep the ID boundary identical across headings, paragraphs, lists and table cells.
const LABEL_SEPARATOR = String.raw`(?:\s*[·:：—–-]\s*|\s+|(?=[（(【]))`
const LIST_MARKER = String.raw`(?:[-*+]|\d+[.)、])\s+`
function clauseLabel(id: string) {
  const marker = '(?:\\*{1,2}|__|`)?'
  return `${marker}(${id})${marker}(?:${LABEL_SEPARATOR}(.*))?`
}
function boldLabel(id: string) {
  return new RegExp(`^(?:\\*\\*|__)(${id})(?:${LABEL_SEPARATOR}(.+?))?(?:\\*\\*|__)(.*)$`)
}
const FR_LABEL_RE = new RegExp(`^${clauseLabel(FR_ID_BODY)}$`)
const AC_LABEL_RE = new RegExp(`^${clauseLabel(AC_ID_BODY)}$`)
const BOLD_PARAGRAPH_FR_RE = boldLabel(FR_ID_BODY)
const BOLD_AC_RE = boldLabel(AC_ID_BODY)
const LIST_AC_RE = new RegExp(`^${LIST_MARKER}${clauseLabel(AC_ID_BODY)}$`)
const LIST_MARKER_RE = new RegExp(`^${LIST_MARKER}`)
const COMBINED_CELL_RE = new RegExp(`^(${FR_ID_BODY})\\s*[/／]\\s*(${AC_ID_BODY})(?=$|[\\s·:：（(])`)
const SUB_CLAUSE_RE = new RegExp(`\\b(${FR_ID_BODY})((?:\\.\\d+)+)\\b`, 'g')
const OQ_REF_RE = /(?<![\w-])((?:[A-Za-z][A-Za-z0-9]*-)*(?:OQ|RQ|CQ|Q)(?:-[A-Z0-9]+)*-?\d+)\b/g

const ACCEPTANCE_SECTION_RE = /(?:验收|acceptance|\bAC\b)/i
const RESULT_WRITEBACK_SECTION_RE = /(?:对照与闭环边界说明|验收执行记录|验收历史|实测结果|实测(?:状态)?回写|实测验证|实测记录|实测矩阵|闭环实测|补验[\s\S]*实测|验收结果回写|测试回写|运行实测|回写记录)/
const NON_RULE_TABLE_SECTION_RE = /(?:已采纳|决策|澄清|未决|问题|来源|采用版本|依据|确认|非目标|范围与非目标|审查|修订|变更)/
const RULE_COL_HEADER_RE = /^(?:(?:对应|覆盖|关联|引用)?(?:规则|需求|FR)(?:编号|引用|ID)?|关联)(?:[（(]FR[）)])?$/i
const AC_COL_HEADER_RE = /^(?:AC(?:编号|ID)?|验收(?:编号|ID)|验收[（(]AC[）)])$/i
const NUMBERED_RULE_HEADER_RE = /^(?:AC|验收|编号|AC编号)(?:[·与及/／]|和)(?:规则|条款|FR)$/i
const RULE_SECTION_RE = /业务规则|功能需求|功能规则|^规则$|^FR(?:\s|$)/i
const RULE_NUMBER_LIST_RE = /^\d{1,4}(?:\s*[、,，;；/／～~至]\s*\d{1,4})*$/
const SUPPLEMENT_RE = /^(?:补充对照|比较与通过标准|补充条件|验收细则|的.{0,16}(?:验收步骤|分支对照))(?:$|[\s：:（(])/
const EXAMPLE_TITLE_RE = /(?:对照|分支)(?:[（(][^）)]*[）)])?[。：:]?$/
const NON_FR_HEADER_RE = /^(?:题号|问题|OQ|材料|来源|确认事项|类别|角色|状态|阶段|AC|验收)/i

function questionRefs(text: string) {
  return [...new Set([...text.matchAll(OQ_REF_RE)].map(m => m[1]!))]
}

function cleanInlineMarkdown(input: string): string {
  return input
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  let inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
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
  return cells.length >= 2 ? cells : null
}

function isTableSeparator(line: string): boolean {
  if (!/^[|:\s-]+$/.test(line)) return false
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

export interface ReferenceExpansionResult {
  frIds: string[]
  acIds: string[]
  undefinedFrRefs: string[]
  invalidRanges: string[]
}

const EXPLICIT_ID = `(?:${FR_ID_BODY}|${AC_ID_BODY})`
const REFERENCE_RE = new RegExp(`(?<![\\w-])(${EXPLICIT_ID})(?:\\.\\d+)*(?![\\w-])`, 'g')
// Continuations are sticky: a prefix never crosses prose, another field (Q4、Q6),
// or unrelated sample data. Only explicit IDs may carry a sub-clause suffix.
const SHORT_ID = String.raw`([A-Z]?)(\d{1,4})([a-z])?(?!\.\d)`
const SHORT_BOUNDARY = /\s*(?:$|[、,，;；/／～~至·。：:（）()【】\[\]!！?？])/y
const NEXT_REFERENCE_RE = new RegExp(
  String.raw`\s*([、,，;；/／～~]|至)\s*((${EXPLICIT_ID})(?:\.\d+)*|${SHORT_ID})(?![\w-])`, 'y',
)

function endpoint(id: string) {
  const [, prefix, digits, suffix] = /^(.*?)(\d+)([a-z]?)$/.exec(id)!
  return { id, prefix, digits, num: Number(digits), suffix, fr: id.startsWith('FR-') }
}

/** Expand explicit references and adjacent short forms, bounded by the actual definitions. */
export function expandClauseReferences(
  rawText: string,
  knownFrOrder: string[],
  knownAcOrder: string[],
): ReferenceExpansionResult {
  const frIds = new Set<string>()
  const acIds = new Set<string>()
  const undefinedFrRefs = new Set<string>()
  const invalidRanges = new Set<string>()
  const text = cleanInlineMarkdown(rawText)

  function add(ref: ReturnType<typeof endpoint>) {
    if (ref.fr) {
      if (knownFrOrder.length && !knownFrOrder.includes(ref.id)) undefinedFrRefs.add(ref.id)
      else frIds.add(ref.id)
    } else if (!knownAcOrder.length || knownAcOrder.includes(ref.id)) {
      acIds.add(ref.id)
    }
  }

  function range(left: ReturnType<typeof endpoint>, right: ReturnType<typeof endpoint>, raw: string) {
    const order = left.fr ? knownFrOrder : knownAcOrder
    const out = left.fr ? frIds : acIds
    const compare = (a: typeof left, b: typeof left) => a.num - b.num || a.suffix.localeCompare(b.suffix)
    if (!Number.isSafeInteger(left.num) || !Number.isSafeInteger(right.num) ||
        left.prefix !== right.prefix || compare(left, right) > 0 ||
        (order.length && (!order.includes(left.id) || !order.includes(right.id)))) {
      invalidRanges.add(raw)
      return
    }
    if (order.length) {
      for (const id of order) {
        if (!id.startsWith(left.prefix) || !/\d[a-z]?$/.test(id)) continue
        const p = endpoint(id)
        if (p.prefix === left.prefix && compare(left, p) <= 0 && compare(p, right) <= 0) out.add(id)
      }
    } else if (!left.suffix && !right.suffix && right.num - left.num < 200) {
      for (let n = left.num; n <= right.num; n++) out.add(left.prefix + String(n).padStart(left.digits.length, '0'))
    } else {
      invalidRanges.add(raw)
    }
  }

  const ids = new RegExp(REFERENCE_RE)
  let match: RegExpExecArray | null
  while ((match = ids.exec(text))) {
    let current = endpoint(match[1]!)
    let start = match.index
    let included = false
    while (ids.lastIndex < text.length) {
      NEXT_REFERENCE_RE.lastIndex = ids.lastIndex
      const next = NEXT_REFERENCE_RE.exec(text)
      if (!next) break
      const [, separator, token, explicit, letter, digits, suffix] = next
      const isRange = /^[～~至]$/.test(separator)
      if (!explicit) {
        if ((letter && !current.prefix.endsWith(letter)) || (suffix && current.fr)) break
        // "FR-28～32 交互体验" has a clear end, while "FR-01，5000 字" has no second rule.
        SHORT_BOUNDARY.lastIndex = NEXT_REFERENCE_RE.lastIndex
        if (!isRange && !SHORT_BOUNDARY.test(text)) break
      }
      const right = endpoint(explicit || current.prefix + digits.padStart(current.digits.length, '0') + (suffix || ''))
      if (isRange) {
        range(current, right, text.slice(start, NEXT_REFERENCE_RE.lastIndex))
        included = true
      } else {
        if (!included) add(current)
        included = false
      }
      current = right
      ids.lastIndex = NEXT_REFERENCE_RE.lastIndex
      start = ids.lastIndex - token.length
    }
    if (!included) add(current)
  }
  return { frIds: [...frIds], acIds: [...acIds], undefinedFrRefs: [...undefinedFrRefs], invalidRanges: [...invalidRanges] }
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
  parentFrId?: string | null
  numberedRules?: boolean
}

function tableStart(lines: ReturnType<typeof stripFencesAndComments>, index: number) {
  return index + 1 < lines.length && lines[index]!.trimmed.includes('|') && isTableSeparator(lines[index + 1]!.trimmed)
}

const RULE_REF = String.raw`${FR_ID_BODY}(?:\.\d+)*(?![\w-])`
const RULE_SERIES = String.raw`${RULE_REF}(?:\s*[、,，/／～~至]\s*(?:${RULE_REF}|${SHORT_ID}))*`
const RULE_MAPPING_RE = new RegExp(
  String.raw`(?<![不未无])(?:对应|关联|覆盖)(?:的?(?:规则|需求))?\s*[:：]?\s*(${RULE_SERIES})`, 'g',
)
const ONLY_RULES_RE = new RegExp(`^${RULE_SERIES}$`)
// A mixed rule/notes cell must start with an explicit list of FR identifiers.
// Stop before any note, other reference family or linked document.
const RULE_PREFIX = new RegExp(String.raw`^(${RULE_REF}(?:\s*[、,，/／～~至]\s*${RULE_REF})*)(?=\s*(?:[、,，。；;：:]|$))`)

export function leadingRuleReferences(cell: string, known: string[]) {
  const prefix = RULE_PREFIX.exec(cell.trim().replace(/[\x60*]/g, ''))?.[1]
  return prefix && known.length ? expandClauseReferences(prefix, known, []).frIds : []
}

// A scenario name in the ID column must not hide an explicit mapping in a result cell.
// Restrict the fallback to labelled references, never IDs quoted in example data.
function inlineRuleRefs(cells: string[]) {
  return cells.flatMap(cell => {
    const text = cleanInlineMarkdown(cell)
    return ONLY_RULES_RE.test(text) ? [text] : [...text.matchAll(RULE_MAPPING_RE)].map(m => m[1]!)
  }).join('、')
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
  const supplements = new Set<string>()

  function checkParagraph(text: string, line: number) {
    const plain = text.replace(LIST_MARKER_RE, '')
    const bold = /^(?:\*\*|__)/.test(plain)
    if (!bold && plain === text) return
    const token = suspectLabel(cleanInlineMarkdown(plain))
    if (!token) return
    if (/^FR/i.test(token)
      ? bold && !inAcceptanceSection && !NON_RULE_TABLE_SECTION_RE.test(currentH2)
      : inAcceptanceSection || activeFrHeadingId) warnings.push(malformedLabel(token, line))
  }

  // Only explicitly marked continuations enrich an existing definition. A second
  // independent definition (including a second same-titled continuation) is ambiguous.
  function isSupplement(id: string, title: string, note = '') {
    const prior = acMap.get(id)
    if (!prior || supplements.has(id) || title.includes('FR-')) return false
    if (SUPPLEMENT_RE.test(title)) return true
    return prior.sourceKind === 'table' && prior.sectionHeading === currentH2 &&
      EXAMPLE_TITLE_RE.test(title) && (/下方|表后|下表/.test(prior.rawRowText) || /下表/.test(note))
  }

  function appendSupplement(id: string, raw: string) {
    const prior = acMap.get(id)!
    prior.rawRowText += '\n' + raw
    prior.oqRefs = [...new Set([...prior.oqRefs, ...questionRefs(raw)])]
    supplements.add(id)
  }

  const priorities = new Map<string, number>()
  const addFr = (entry: ParsedFrClause, priority: number) => {
    const existing = frMap.get(entry.id)
    const prevPriority = priorities.get(entry.id) ?? -1
    if (!existing) {
      frMap.set(entry.id, entry)
      frOrder.push(entry.id)
      priorities.set(entry.id, priority)
    } else {
      const supplement = /^(?:补充(?:\s|$)|的|与\s*FR-)/.test(entry.title)
      if (tables && !supplement && existing.sourceKind !== 'combinedTable' && entry.sourceKind !== 'combinedTable') {
        warnings.push({ kind: 'duplicateFr', clauseId: entry.id,
          line: priority > prevPriority ? existing.line : entry.line, message: entry.id + ' 有多处需求定义。' })
      }
      if (priority <= prevPriority) return
      frMap.set(entry.id, { ...entry, subClauseRefs: existing.subClauseRefs })
      priorities.set(entry.id, priority)
    }
  }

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

  // Detail tables are part of the condition. A following FR/AC table must be
  // parsed on its own, even if the author switches notation without a new heading.
  function definitionTable(index: number) {
    if (!tableStart(lines, index)) return false
    const cells = splitTableRow(lines[index + 2]?.trimmed ?? '') ?? []
    return cells.some(cell => {
      const value = cleanInlineMarkdown(cell)
      return AC_LABEL_RE.test(value) || FR_LABEL_RE.test(value) || COMBINED_CELL_RE.test(value)
    })
  }

  function collectBlock(start: number, listItem = false) {
    const parts = [lines[start]!.trimmed]
    const indent = lines[start]!.raw.search(/\S/)
    let next = start + 1
    while (next < lines.length) {
      const line = lines[next]!
      const text = line.trimmed
      if (/^#{1,6}\s/.test(text) || BOLD_PARAGRAPH_FR_RE.test(text) ||
          BOLD_AC_RE.test(text) || LIST_AC_RE.test(text) || definitionTable(next)) break
      if (listItem) {
        if (!text) {
          // Blank lines may separate indented Given/When/Then paragraphs.
          const following = lines[next + 1]
          if (!following || following.raw.search(/\S/) <= indent) break
        }
        if (text.startsWith('|') || (LIST_MARKER_RE.test(text) && line.raw.search(/\S/) <= indent)) break
      }
      if (text) {
        checkParagraph(text, line.lineNumber)
        captureSubClauses(text)
        parts.push(text)
      }
      next++
    }
    return { parts, next }
  }

  let idx = 0
  while (idx < lines.length) {
    const item = lines[idx]!
    const { lineNumber, trimmed } = item
    if (!trimmed) {
      idx++
      continue
    }

    // 1. Heading lines
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const depth = headingMatch[1]!.length
      const headingText = cleanInlineMarkdown(headingMatch[2]!)
      currentSection = headingText
      if (depth <= 2) currentH2 = headingText

      // A nested heading cannot end its parent's results section. Conversely, a rule
      // named "保留已验收历史" is a definition, not the beginning of a results section.
      if (inResultWritebackSection && depth <= writebackDepth) inResultWritebackSection = false
      if (inAcceptanceSection && depth <= acceptanceDepth) inAcceptanceSection = false
      if (activeFrHeadingId && depth <= activeFrHeadingDepth) activeFrHeadingId = null
      const frH = FR_LABEL_RE.exec(headingText)
      if (!inResultWritebackSection && !frH && RESULT_WRITEBACK_SECTION_RE.test(headingText)) {
        inResultWritebackSection = true
        writebackDepth = depth
      }
      if (inResultWritebackSection) {
        idx++
        continue
      }

      captureSubClauses(trimmed)
      if (frH) {
        const id = frH[1]!
        const title = frH[2] ?? ''
        addFr({
          id,
          title: title || id,
          summary: '',
          sourceKind: 'heading',
          line: lineNumber,
          sectionHeading: currentH2 || headingText,
          subClauseRefs: [],
        }, 3)
        activeFrHeadingId = id
        activeFrHeadingDepth = depth
        idx++
        continue
      }

      const acH = AC_LABEL_RE.exec(headingText)
      const suspect = !acH && suspectLabel(headingText)
      if (suspect) warnings.push(malformedLabel(suspect, lineNumber))
      if (!acH && !inAcceptanceSection && ACCEPTANCE_SECTION_RE.test(headingText)) {
        inAcceptanceSection = true
        acceptanceDepth = depth
      }

      if (acH && (inAcceptanceSection || depth >= 2)) {
        const id = acH[1]!
        const title = acH[2] ?? ''
        const { parts: bodyLines, next: look } = collectBlock(idx)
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
            rawFrRefText: [title, ...bodyLines.slice(1).filter(line => line.includes('FR-'))].join('、'),
            parentFrId: activeFrHeadingId,
            oqRefs: questionRefs(rawBlock),
          })
          acOrder.push(id)
          warnings.push({
            kind: 'nonTableAc',
            clauseId: id,
            line: lineNumber,
            message: `${id} 为非表格标题定义，已按兼容模式纳入并标注来源形态。`,
          })
        } else if (isSupplement(id, title)) {
          appendSupplement(id, rawBlock)
        } else if (clauseFingerprint(acMap.get(id)!.rawRowText) !== clauseFingerprint(rawBlock)) {
          warnings.push({ kind: 'duplicateAc', clauseId: id, line: lineNumber, message: id + ' 存在多处不同的定义。' })
        }
        idx = look
        continue
      }

      idx++
      continue
    }

    if (inResultWritebackSection) {
      idx++
      continue
    }
    captureSubClauses(trimmed)

    // 2. Markdown tables
    if (tableStart(lines, idx)) {
      const columns = splitTableRow(trimmed) ?? []
      const headers = columns.map(h => cleanInlineMarkdown(h))
      const compact = headers.map(h => h.replace(/\s/g, ''))
      const firstHeader = compact[0] ?? ''
      const acColIdx = Math.max(0, compact.findIndex(h => AC_COL_HEADER_RE.test(h)))
      const ruleColIdx = compact.findIndex((h, i) => i !== acColIdx && RULE_COL_HEADER_RE.test(h))
      const hasRuleColumn = ruleColIdx >= 0
      const numberedHeader = NUMBERED_RULE_HEADER_RE.test(compact[acColIdx] ?? '')
      const isNonRuleHeader = NON_FR_HEADER_RE.test(firstHeader)
      const skipTable = EXTERNAL_HEADER_RE.test(firstHeader) ||
        /实测结果|验证回写|完成记录|执行结果/.test(headers.join(' ')) ||
        (compact.includes('实际观察') && compact.includes('阶段'))
      const isNonRuleSection = NON_RULE_TABLE_SECTION_RE.test(currentH2) || NON_RULE_TABLE_SECTION_RE.test(currentSection)

      idx += 2 // skip header + separator
      while (idx < lines.length) {
        if (!lines[idx]!.trimmed) {
          while (idx < lines.length && !lines[idx]!.trimmed) idx++
          // Acceptance authors sometimes separate rows with a blank line without repeating the header.
          const nextCell = splitTableRow(lines[idx]?.trimmed ?? '')?.[acColIdx] ?? ''
          const nextLabel = cleanInlineMarkdown(nextCell)
          if (!inAcceptanceSection || !(AC_LABEL_RE.test(nextLabel) || suspectLabel(nextLabel))) break
        }
        const row = lines[idx]?.trimmed
        if (!row?.includes('|') || tableStart(lines, idx) || /^#{1,6}\s/.test(row)) break
        const rowItem = { ...lines[idx]! }
        // A continuation cell or an indented paragraph belongs to the same definition.
        while (idx + 1 < lines.length &&
          ((acColIdx === 0 && /^\|\s*\|/.test(lines[idx + 1]!.trimmed)) ||
            (!lines[idx + 1]!.trimmed.includes('|') && /^\s{2,}[^|\s*#-]/.test(lines[idx + 1]!.raw)))) {
          rowItem.trimmed += '\n' + lines[++idx]!.trimmed
        }
        const cells = splitTableRow(rowItem.trimmed)
        if (!cells?.length) { idx++; continue }
        if (skipTable) { idx++; continue }
        tables?.set(rowItem.lineNumber, { line: lineNumber, headers: columns, cells })
        captureSubClauses(rowItem.trimmed)
        const firstCell = cleanInlineMarkdown(cells[0] ?? '')
        const restSummary = cells.slice(1).map(c => cleanInlineMarkdown(c)).filter(Boolean).join(' · ')

        const acLabel = cleanInlineMarkdown(cells[acColIdx] ?? '')
        const acCell = AC_LABEL_RE.exec(acLabel)
        const combined = COMBINED_CELL_RE.exec(firstCell)
        const key = combined?.[2] ?? acCell?.[1]
        if (!tables && key && acMap.get(key)?.rawRowText === rowItem.trimmed) { idx++; continue }
        // 2a. Combined FR / AC row: "| FR-01 / AC-01 | 规则 | 验收 |"
        if (combined) {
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
          }, 2)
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
              oqRefs: questionRefs(rowItem.trimmed),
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
        if (acCell) {
          const acId = acCell[1]!
          const tail = (acCell[2] ?? '').trim()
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
          const ruleCell = hasRuleColumn ? cleanInlineMarkdown(cells[ruleColIdx] ?? '') : ''
          const warning = referenceWarning(ruleCell, acId, rowItem.lineNumber)
          if (warning) warnings.push(warning)
          const numberedRules = (hasRuleColumn || numberedHeader) && RULE_NUMBER_LIST_RE.test(ruleCell || tail)
          const rawFrRefText = ruleCell || (numberedRules || tail.includes('FR-') ? tail : inlineRuleRefs(cells) || tail)
          const oqRefs = questionRefs(cells[acColIdx] + ' ' + rawFrRefText)
          const summaryCols = cells
            .filter((_, colI) => colI !== acColIdx && colI !== ruleColIdx)
            .map(c => cleanInlineMarkdown(c))
            .filter(Boolean)
          const acSummary = summaryCols.join(' · ').slice(0, 300)
          const acTitle = (tail && !numberedRules && !/^[（(]?\s*FR-/i.test(tail) ? tail : summaryCols[0] ?? acId).slice(0, 120)
          acMap.set(acId, {
            id: acId,
            title: acTitle || acId,
            summary: acSummary || acTitle || acId,
            rawRowText: rowItem.trimmed, endLine: lines[idx]!.lineNumber,
            sourceKind: 'table',
            line: rowItem.lineNumber,
            sectionHeading: currentH2 || currentSection,
            rawFrRefText, numberedRules,
            parentFrId: hasRuleColumn ? null : activeFrHeadingId,
            oqRefs,
          })
          acOrder.push(acId)
          idx++
          continue
        }

        // 2c. FR table row (skip non-rule tables like review summary, decision tables, or writeback sections)
        const frCell = FR_LABEL_RE.exec(firstCell)
        if (acColIdx === 0 && !isNonRuleHeader && !isNonRuleSection) {
          const suspect = suspectCombinedAc(firstCell)
          if (suspect) warnings.push(malformedLabel(suspect, rowItem.lineNumber))
        }
        if (!frCell || acColIdx > 0) {
          const suspect = suspectLabel(acLabel)
          if (suspect && (/^FR/i.test(suspect)
            ? !isNonRuleHeader && !isNonRuleSection && !inAcceptanceSection
            : inAcceptanceSection || AC_COL_HEADER_RE.test(compact[acColIdx] ?? ''))) {
            warnings.push(malformedLabel(suspect, rowItem.lineNumber))
          }
        }
        if (frCell && !inAcceptanceSection && !isNonRuleHeader && !isNonRuleSection) {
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
          }, 2)
          activeFrHeadingId = null
          idx++
          continue
        }

        idx++
      }
      continue
    }

    // 3. Bold paragraph FR definition (e.g. "**FR-01　选择专项工程身份。** 正文...")
    const ruleList = RULE_SECTION_RE.test(currentSection) && !NON_RULE_TABLE_SECTION_RE.test(currentSection)
    const boldFr = BOLD_PARAGRAPH_FR_RE.exec(ruleList ? trimmed.replace(LIST_MARKER_RE, '') : trimmed)
    if (boldFr && !inAcceptanceSection && !NON_RULE_TABLE_SECTION_RE.test(currentH2)) {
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
      }, 2)
      activeFrHeadingId = null
      idx++
      continue
    }

    // 4. A list definition needs an acceptance section or FR parent. Checkboxes do not match the ID prefix.
    const boldAc = BOLD_AC_RE.exec(trimmed)
    if (!boldAc && !LIST_AC_RE.test(trimmed)) checkParagraph(trimmed, lineNumber)
    if (inAcceptanceSection || activeFrHeadingId || boldAc) {
      const listAc = boldAc ?? LIST_AC_RE.exec(trimmed)
      if (listAc) {
        const acId = listAc[1]!
        const supplement = !!boldAc && isSupplement(acId, cleanInlineMarkdown(boldAc[2] ?? ''), boldAc[3])
        const { parts, next } = collectBlock(idx, !supplement)
        idx = next - 1
        const rawBlock = parts.join('\n')
        // Clean the entire label before dropping the ID: emphasis can wrap both ID and title.
        const label = boldAc
          ? cleanInlineMarkdown([listAc[2], listAc[3]].filter(Boolean).join(' '))
          : LIST_AC_RE.exec(cleanInlineMarkdown(trimmed))?.[2] ?? listAc[2] ?? ''
        const body = parts.slice(1).map(cleanInlineMarkdown)
        const tail = [label, ...body].filter(Boolean).join(' ')
        if (!tail || /^(?:说明|已完成|实测结果|回写|复验结果)[：:]/.test(tail) || acMap.get(acId)?.rawRowText === rawBlock) { idx++; continue }
        if (supplement) {
          appendSupplement(acId, rawBlock)
        } else if (!acMap.has(acId)) {
          acMap.set(acId, {
            id: acId,
            title: (label || tail).slice(0, 120),
            summary: tail.slice(0, 280) || acId,
            rawRowText: rawBlock, endLine: lines[idx]!.lineNumber,
            sourceKind: boldAc ? 'boldParagraph' : 'list',
            line: lineNumber,
            sectionHeading: currentH2 || currentSection,
            // Don't carry FR shorthand into unrelated steps containing sample IDs like P1/D1/F2.
            rawFrRefText: [label, ...body.filter(line => line.includes('FR-'))].join('、'),
            parentFrId: activeFrHeadingId,
            oqRefs: questionRefs(rawBlock),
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

  // Bare numbers have meaning only in an explicit rule field with a single local numbering scheme.
  const numbering = new Map(frOrder.map(id => {
    const { prefix, digits } = endpoint(id)
    return [prefix + ':' + digits.length, { prefix, width: digits.length }] as const
  }))
  const firstRule = numbering.size === 1 ? numbering.values().next().value : undefined
  const acs: ParsedAcClause[] = acOrder.map(id => {
    const raw = acMap.get(id)!
    const references = raw.numberedRules && firstRule
      ? raw.rawFrRefText.replace(/^\d+/, n => firstRule.prefix + n.padStart(firstRule.width, '0'))
      : raw.rawFrRefText
    const expanded = expandClauseReferences(references, frOrder, [])
    if (!frOrder.length) {
      expanded.undefinedFrRefs = expanded.frIds
      expanded.frIds = []
    }
    if (raw.parentFrId && !expanded.frIds.length && !expanded.undefinedFrRefs.length && !expanded.invalidRanges.length &&
        !raw.numberedRules && !/未关联|不关联|无对应规则|不适用|独立验收/.test(references)) {
      expanded.frIds.push(raw.parentFrId)
    }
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
