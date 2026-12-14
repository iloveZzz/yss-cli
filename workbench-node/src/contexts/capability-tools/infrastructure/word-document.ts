import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname } from 'node:path'
import {
  buildZipArchive,
  decodeXmlEntities,
  encodeXmlText,
  isZipBuffer,
  MAX_OOXML_INPUT_BYTES,
  parseXmlAttr,
  readZipEntries,
} from './ooxml-zip.js'

const DEFAULT_INSPECT_MAX_CHARS = 16_000
const MAX_INSPECT_CHARS = 60_000
const MAX_MARKDOWN_WRITE_CHARS = 250_000

/** Detect whether a local file is a valid OOXML Word (.docx) document by extension or ZIP/XML magic bytes. */
export function detectWordFormat(filePath: string): 'docx' | null {
  try {
    const st = statSync(filePath)
    if (!st.isFile() || st.size === 0 || st.size > MAX_OOXML_INPUT_BYTES) return null
    const buf = readFileSync(filePath)
    if (!isZipBuffer(buf)) return null
    const entries = readZipEntries(buf)
    if (entries.has('word/document.xml')) return 'docx'
    return null
  } catch {
    return null
  }
}

function extractParagraphPlainText(paragraphXml: string): string {
  // Replace explicit breaks/tabs before extracting <w:t> and <w:delText> (skip deleted revision text)
  const cleaned = paragraphXml
    .replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<w:cr\b[^>]*\/>/g, '\n')
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
  const parts: string[] = []
  const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g
  let m: RegExpExecArray | null
  while ((m = tRegex.exec(cleaned)) !== null) {
    parts.push(decodeXmlEntities(m[1] ?? ''))
  }
  return parts.join('')
}

function detectHeadingLevel(pPrXml: string): number {
  if (!pPrXml) return 0
  const styleMatch = /<w:pStyle\b([^>]*)\/?>/.exec(pPrXml)
  if (styleMatch) {
    const val = (parseXmlAttr(styleMatch[1] ?? '', 'w:val') ?? '').trim()
    const numMatch = /^(?:heading|标题|title)\s*([1-6])$/i.exec(val)
    if (numMatch) return parseInt(numMatch[1]!, 10)
    if (/^(?:title|文档标题)$/i.test(val)) return 1
    if (/^(?:subtitle|副标题)$/i.test(val)) return 2
  }
  const outlineMatch = /<w:outlineLvl\b([^>]*)\/?>/.exec(pPrXml)
  if (outlineMatch) {
    const val = parseXmlAttr(outlineMatch[1] ?? '', 'w:val')
    if (val && /^[0-5]$/.test(val)) return parseInt(val, 10) + 1
  }
  return 0
}

function renderParagraphMarkdown(paragraphXml: string): { text: string; headingLevel: number; isList: boolean } {
  const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(paragraphXml)
  const pPr = pPrMatch?.[1] ?? ''
  const headingLevel = detectHeadingLevel(pPr)
  const isList = /<w:numPr\b/.test(pPr)
  const rawText = extractParagraphPlainText(paragraphXml)
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!rawText) return { text: '', headingLevel, isList }
  if (headingLevel >= 1 && headingLevel <= 6) {
    return { text: `${'#'.repeat(headingLevel)} ${rawText.replace(/\n+/g, ' ')}`, headingLevel, isList: false }
  }
  if (isList) {
    const ilvlMatch = /<w:ilvl\b([^>]*)\/?>/.exec(pPr)
    const ilvl = ilvlMatch ? Math.min(4, Math.max(0, parseInt(parseXmlAttr(ilvlMatch[1] ?? '', 'w:val') ?? '0', 10) || 0)) : 0
    return { text: `${'  '.repeat(ilvl)}- ${rawText.replace(/\n+/g, ' ')}`, headingLevel: 0, isList: true }
  }
  return { text: rawText, headingLevel: 0, isList: false }
}

function renderTableMarkdown(tableXml: string): string {
  const rows: string[][] = []
  const trRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g
  let trMatch: RegExpExecArray | null
  while ((trMatch = trRegex.exec(tableXml)) !== null) {
    const trBody = trMatch[1] ?? ''
    const cells: string[] = []
    const tcRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g
    let tcMatch: RegExpExecArray | null
    while ((tcMatch = tcRegex.exec(trBody)) !== null) {
      const tcBody = tcMatch[1] ?? ''
      const paraTexts: string[] = []
      const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g
      let pMatch: RegExpExecArray | null
      while ((pMatch = pRegex.exec(tcBody)) !== null) {
        const pt = extractParagraphPlainText(pMatch[0]).replace(/\s+/g, ' ').trim()
        if (pt) paraTexts.push(pt)
      }
      cells.push(paraTexts.join(' / ').replace(/\|/g, '\\|'))
    }
    if (cells.length > 0) rows.push(cells)
  }
  if (rows.length === 0) return ''
  const colCount = Math.max(...rows.map(r => r.length))
  const pad = (r: string[]) => {
    const padded = [...r]
    while (padded.length < colCount) padded.push('')
    return `| ${padded.join(' | ')} |`
  }
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  return [pad(rows[0]!), sep, ...rows.slice(1).map(pad)].join('\n')
}

interface TopLevelBodyBlock {
  kind: 'p' | 'tbl'
  xml: string
}

/** Extract direct top-level <w:p> and <w:tbl> blocks from <w:body> preserving document order without duplicating nested table paragraphs. */
function extractTopLevelBodyBlocks(documentXml: string): TopLevelBodyBlock[] {
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(documentXml)
  if (!bodyMatch) return []
  const body = bodyMatch[1] ?? ''
  const blocks: TopLevelBodyBlock[] = []
  let pos = 0
  while (pos < body.length) {
    const nextStart = body.indexOf('<w:', pos)
    if (nextStart < 0) break
    if (body.startsWith('<w:tbl', nextStart) && /[\s>/]/.test(body[nextStart + 6] ?? '')) {
      // Find matching </w:tbl> accounting for nested tables
      let depth = 0
      let scan = nextStart
      let endIdx = -1
      const tokenRe = /<(\/?)w:tbl\b[^>]*>/g
      tokenRe.lastIndex = scan
      let tm: RegExpExecArray | null
      while ((tm = tokenRe.exec(body)) !== null) {
        const isClose = tm[1] === '/'
        const isSelfClose = tm[0].endsWith('/>')
        if (!isClose && !isSelfClose) depth += 1
        else if (isClose) depth -= 1
        if (depth === 0) {
          endIdx = tm.index + tm[0].length
          break
        }
      }
      if (endIdx < 0) break
      blocks.push({ kind: 'tbl', xml: body.slice(nextStart, endIdx) })
      pos = endIdx
      continue
    }
    if (body.startsWith('<w:p', nextStart) && /[\s>/]/.test(body[nextStart + 4] ?? '')) {
      const openEnd = body.indexOf('>', nextStart)
      if (openEnd < 0) break
      if (body[openEnd - 1] === '/') {
        pos = openEnd + 1
        continue
      }
      const closeIdx = body.indexOf('</w:p>', openEnd)
      if (closeIdx < 0) break
      const endIdx = closeIdx + '</w:p>'.length
      blocks.push({ kind: 'p', xml: body.slice(nextStart, endIdx) })
      pos = endIdx
      continue
    }
    pos = nextStart + 3
  }
  return blocks
}

function parseCoreMetadata(entries: Map<string, Buffer>): { title?: string; author?: string; modified?: string } {
  const coreBuf = entries.get('docProps/core.xml')
  if (!coreBuf) return {}
  const xml = coreBuf.toString('utf8')
  const pick = (tag: string) => {
    const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(xml)
    return m ? decodeXmlEntities(m[1] ?? '').trim() || undefined : undefined
  }
  return {
    title: pick('dc:title'),
    author: pick('dc:creator'),
    modified: pick('dcterms:modified'),
  }
}

function parseComments(entries: Map<string, Buffer>): Array<{ id: string; author: string; date: string; text: string }> {
  const buf = entries.get('word/comments.xml')
  if (!buf) return []
  const xml = buf.toString('utf8')
  const out: Array<{ id: string; author: string; date: string; text: string }> = []
  const re = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1] ?? ''
    const body = m[2] ?? ''
    const text = extractParagraphPlainText(body).replace(/\s+/g, ' ').trim()
    if (!text) continue
    out.push({
      id: parseXmlAttr(attrs, 'w:id') ?? String(out.length + 1),
      author: parseXmlAttr(attrs, 'w:author') ?? '未知作者',
      date: parseXmlAttr(attrs, 'w:date') ?? '',
      text,
    })
  }
  return out
}

function parseHeadersFooters(entries: Map<string, Buffer>): { headers: string[]; footers: string[] } {
  const headers: string[] = []
  const footers: string[] = []
  const names = [...entries.keys()].sort()
  for (const name of names) {
    if (/^word\/header\d+\.xml$/i.test(name)) {
      const text = extractParagraphPlainText(entries.get(name)!.toString('utf8')).replace(/\s+/g, ' ').trim()
      if (text) headers.push(text)
    } else if (/^word\/footer\d+\.xml$/i.test(name)) {
      const text = extractParagraphPlainText(entries.get(name)!.toString('utf8')).replace(/\s+/g, ' ').trim()
      if (text) footers.push(text)
    }
  }
  return { headers, footers }
}

function detectPlaceholders(text: string): string[] {
  const found = new Set<string>()
  const re = /\{\{[^{}\r\n]{1,64}\}\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    found.add(m[0])
    if (found.size >= 40) break
  }
  return [...found]
}

export interface WordInspectResult {
  filePath: string
  format: 'docx'
  title?: string
  author?: string
  paragraphCount: number
  tableCount: number
  commentCount: number
  placeholders: string[]
  truncated: boolean
  summaryText: string
}

export function inspectWordDocument(
  filePath: string,
  opts?: { maxChars?: number; includeHeadersFooters?: boolean; includeComments?: boolean; onRead?: (buf: Buffer) => void },
): WordInspectResult {
  const st = statSync(filePath)
  if (!st.isFile()) throw new Error(`目标不是常规文件：${basename(filePath)}`)
  if (st.size > MAX_OOXML_INPUT_BYTES) {
    throw new Error(`Word 文件过大（${st.size} bytes > ${MAX_OOXML_INPUT_BYTES} bytes）。`)
  }
  const buf = readFileSync(filePath)
  opts?.onRead?.(buf)
  if (!isZipBuffer(buf)) {
    const ext = extname(filePath).toLowerCase()
    if (ext === '.doc') {
      throw new Error('检测到旧版二进制 .doc（Word 97–2003）格式；当前仅支持标准 .docx（OOXML），请先另存为 .docx 后重试。')
    }
    throw new Error(`文件不是有效的 .docx（OOXML）文档：${basename(filePath)}`)
  }
  const entries = readZipEntries(buf)
  const docBuf = entries.get('word/document.xml')
  if (!docBuf) {
    throw new Error(`压缩包中缺少 word/document.xml，不是有效的 Word .docx 文档：${basename(filePath)}`)
  }

  const docXml = docBuf.toString('utf8')
  const meta = parseCoreMetadata(entries)
  const blocks = extractTopLevelBodyBlocks(docXml)
  const mdChunks: string[] = []
  let paragraphCount = 0
  let tableCount = 0

  for (const block of blocks) {
    if (block.kind === 'p') {
      const rendered = renderParagraphMarkdown(block.xml)
      if (rendered.text) {
        paragraphCount += 1
        mdChunks.push(rendered.text)
      }
    } else {
      const rendered = renderTableMarkdown(block.xml)
      if (rendered) {
        tableCount += 1
        mdChunks.push(rendered)
      }
    }
  }

  const hf = opts?.includeHeadersFooters !== false ? parseHeadersFooters(entries) : { headers: [], footers: [] }
  const comments = opts?.includeComments !== false ? parseComments(entries) : []

  const allTextForPlaceholders = [
    ...hf.headers,
    ...mdChunks,
    ...hf.footers,
  ].join('\n')
  const placeholders = detectPlaceholders(allTextForPlaceholders)

  const metaParts = [
    `File: ${basename(filePath)} (docx)`,
    meta.title ? `title="${meta.title}"` : null,
    meta.author ? `author="${meta.author}"` : null,
    `paragraphs=${paragraphCount}`,
    `tables=${tableCount}`,
    comments.length > 0 ? `comments=${comments.length}` : null,
  ].filter(Boolean)

  const sections: string[] = [metaParts.join(' | ')]
  if (placeholders.length > 0) {
    sections.push(`Placeholders (${placeholders.length}): ${placeholders.join(', ')}`)
  }
  if (hf.headers.length > 0) {
    sections.push(`【页眉】${hf.headers.join(' / ')}`)
  }
  sections.push(mdChunks.join('\n\n') || '(正文为空)')
  if (hf.footers.length > 0) {
    sections.push(`【页脚】${hf.footers.join(' / ')}`)
  }
  if (comments.length > 0) {
    sections.push(
      '【批注】\n' + comments.map(c => `- [#${c.id} ${c.author}${c.date ? ` ${c.date.slice(0, 10)}` : ''}] ${c.text}`).join('\n'),
    )
  }

  const maxChars = Math.min(MAX_INSPECT_CHARS, Math.max(1000, opts?.maxChars ?? DEFAULT_INSPECT_MAX_CHARS))
  let fullText = sections.join('\n\n')
  let truncated = false
  if (fullText.length > maxChars) {
    truncated = true
    fullText = `${fullText.slice(0, maxChars)}\n\n... (内容已按 ${maxChars} 字符上限截断，原长 ${fullText.length} 字符；如需查看更多可调大 max_chars)`
  }

  return {
    filePath,
    format: 'docx',
    title: meta.title,
    author: meta.author,
    paragraphCount,
    tableCount,
    commentCount: comments.length,
    placeholders,
    truncated,
    summaryText: fullText,
  }
}

function buildParagraphXml(text: string, opts?: { headingLevel?: number; bullet?: boolean }): string {
  const pPrParts: string[] = []
  if (opts?.headingLevel && opts.headingLevel >= 1 && opts.headingLevel <= 6) {
    pPrParts.push(`<w:pStyle w:val="Heading${opts.headingLevel}"/>`)
  }
  const pPr = pPrParts.length > 0 ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : ''
  const prefix = opts?.bullet ? '• ' : ''
  const lines = `${prefix}${text}`.split('\n')
  const runBody = lines
    .map((line, idx) => {
      const br = idx > 0 ? '<w:br/>' : ''
      return `${br}<w:t xml:space="preserve">${encodeXmlText(line)}</w:t>`
    })
    .join('')
  return `<w:p>${pPr}<w:r>${runBody}</w:r></w:p>`
}

function buildTableXml(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const colCount = Math.max(...rows.map(r => r.length))
  const tblPr =
    `<w:tblPr>`
    + `<w:tblW w:w="0" w:type="auto"/>`
    + `<w:tblBorders>`
    + `<w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>`
    + `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>`
    + `</w:tblBorders>`
    + `</w:tblPr>`

  const trXml = rows
    .map((row, rowIdx) => {
      const padded = [...row]
      while (padded.length < colCount) padded.push('')
      const cells = padded
        .map(cell => {
          const isHeader = rowIdx === 0
          const tcPr = isHeader ? '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F2F4F7"/></w:tcPr>' : ''
          const rPr = isHeader ? '<w:rPr><w:b/></w:rPr>' : ''
          return `<w:tc>${tcPr}<w:p><w:r>${rPr}<w:t xml:space="preserve">${encodeXmlText(cell)}</w:t></w:r></w:p></w:tc>`
        })
        .join('')
      return `<w:tr>${cells}</w:tr>`
    })
    .join('')

  return `<w:tbl>${tblPr}${trXml}</w:tbl>`
}

function parseMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim())
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed)
}

/** Convert compact Markdown (headings, lists, paragraphs, GFM tables) to WordprocessingML body nodes. */
export function markdownToWordBodyXml(markdown: string): { xml: string; paragraphCount: number; tableCount: number } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const parts: string[] = []
  let paragraphCount = 0
  let tableCount = 0
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (!trimmed) {
      i += 1
      continue
    }

    // Markdown table block
    if (trimmed.includes('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1]!)) {
      const tableRows: string[][] = [parseMarkdownTableRow(rawLine)]
      i += 2
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        tableRows.push(parseMarkdownTableRow(lines[i]!))
        i += 1
      }
      parts.push(buildTableXml(tableRows))
      tableCount += 1
      continue
    }

    // Heading (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      parts.push(buildParagraphXml(headingMatch[2]!.trim(), { headingLevel: headingMatch[1]!.length }))
      paragraphCount += 1
      i += 1
      continue
    }

    // Unordered list item
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed)
    if (bulletMatch) {
      parts.push(buildParagraphXml(bulletMatch[1]!.trim(), { bullet: true }))
      paragraphCount += 1
      i += 1
      continue
    }

    // Ordered list or plain paragraph
    parts.push(buildParagraphXml(trimmed))
    paragraphCount += 1
    i += 1
  }

  return { xml: parts.join(''), paragraphCount, tableCount }
}

/**
 * Replace placeholders in WordprocessingML XML even when Word splits placeholder text across multiple <w:r> runs.
 * Preserves <w:pPr> and first <w:rPr> style of each modified paragraph.
 */
function replacePlaceholdersInWordXml(
  xml: string,
  replacements: ReadonlyArray<readonly [string, string]>,
): { xml: string; hitCount: number } {
  if (replacements.length === 0) return { xml, hitCount: 0 }
  let hitCount = 0
  const updated = xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (paraXml) => {
    const plain = extractParagraphPlainText(paraXml)
    if (!plain) return paraXml
    let nextPlain = plain
    let matched = false
    for (const [needle, value] of replacements) {
      if (!needle) continue
      if (nextPlain.includes(needle)) {
        const occurrences = nextPlain.split(needle).length - 1
        hitCount += occurrences
        nextPlain = nextPlain.split(needle).join(value)
        matched = true
      }
    }
    if (!matched) return paraXml
    const pOpenMatch = /^<w:p\b[^>]*>/.exec(paraXml)
    const pOpen = pOpenMatch?.[0] ?? '<w:p>'
    const pPrMatch = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/.exec(paraXml)
    const pPr = pPrMatch?.[0] ?? ''
    const rPrMatch = /<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/.exec(paraXml)
    const rPr = rPrMatch?.[0] ?? ''
    const lines = nextPlain.split('\n')
    const runBody = lines
      .map((line, idx) => `${idx > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${encodeXmlText(line)}</w:t>`)
      .join('')
    return `${pOpen}${pPr}<w:r>${rPr}${runBody}</w:r></w:p>`
  })
  return { xml: updated, hitCount }
}

function buildMinimalDocx(bodyXml: string, title?: string): Buffer {
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>`
    + `</w:document>`

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="200" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/><w:spacing w:before="160" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>`
    + `</w:styles>`

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
    + `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `</Types>`

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `</Relationships>`

  const documentRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + `</Relationships>`

  const nowIso = new Date().toISOString()
  const coreXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${encodeXmlText(title?.trim() || 'Document')}</dc:title>`
    + `<dc:creator>YSS Workbench</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>`
    + `</cp:coreProperties>`

  return buildZipArchive([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels, 'utf8') },
    { name: 'docProps/core.xml', data: Buffer.from(coreXml, 'utf8') },
  ])
}

export function sanitizeWordOutputName(rawName: string): string {
  const base = basename(String(rawName ?? '').trim()).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
  const stripped = base.replace(/^\.+/, '') || 'document.docx'
  return extname(stripped).toLowerCase() === '.docx' ? stripped : `${stripped}.docx`
}

export interface WordWriteRequest {
  outputPath: string
  templatePath?: string
  replacements?: Readonly<Record<string, string>>
  contentMarkdown?: string
  appendMarkdown?: string
  title?: string
}

export interface WordWriteResult {
  outputPath: string
  format: 'docx'
  replacedCount: number
  appendedParagraphs: number
  appendedTables: number
  bytes: number
}

export function writeWordDocument(req: WordWriteRequest): WordWriteResult {
  const { data, ...result } = renderWordDocument(req)
  mkdirSync(dirname(req.outputPath), { recursive: true, mode: 0o700 })
  writeFileSync(req.outputPath, data, { mode: 0o600 })
  return result
}

/** Generate bytes without touching the destination. The caller owns the write transaction. */
export function renderWordDocument(req: WordWriteRequest, onReadTemplate?: (buf: Buffer) => void): WordWriteResult & { data: Buffer } {
  const contentMd = req.contentMarkdown?.trim() ?? ''
  const appendMd = req.appendMarkdown?.trim() ?? ''
  if (contentMd.length + appendMd.length > MAX_MARKDOWN_WRITE_CHARS) {
    throw new Error(`写入正文超出字符上限（${MAX_MARKDOWN_WRITE_CHARS} 字符）。`)
  }
  const replacementEntries: Array<[string, string]> = Object.entries(req.replacements ?? {})
    .filter(([k]) => k.length > 0)
    .map(([k, v]) => [k, String(v ?? '')])

  if (req.templatePath) {
    if (!existsSync(req.templatePath)) {
      throw new Error(`Word 模板文件不存在：${req.templatePath}`)
    }
    if (statSync(req.templatePath).size > MAX_OOXML_INPUT_BYTES) throw new Error('Word 模板文件过大。')
    const buf = readFileSync(req.templatePath)
    onReadTemplate?.(buf)
    if (!isZipBuffer(buf)) {
      throw new Error(`模板文件不是有效的 .docx 文档：${basename(req.templatePath)}`)
    }
    const entries = readZipEntries(buf)
    const docBuf = entries.get('word/document.xml')
    if (!docBuf) {
      throw new Error(`模板中缺少 word/document.xml：${basename(req.templatePath)}`)
    }

    let totalReplaced = 0
    if (replacementEntries.length > 0) {
      for (const [name, data] of entries.entries()) {
        if (name === 'word/document.xml' || /^word\/(?:header|footer)\d+\.xml$/i.test(name)) {
          const res = replacePlaceholdersInWordXml(data.toString('utf8'), replacementEntries)
          totalReplaced += res.hitCount
          if (res.hitCount > 0) {
            entries.set(name, Buffer.from(res.xml, 'utf8'))
          }
        }
      }
    }

    let appendedParagraphs = 0
    let appendedTables = 0
    const extraMd = appendMd || contentMd
    if (extraMd) {
      const rendered = markdownToWordBodyXml(extraMd)
      appendedParagraphs = rendered.paragraphCount
      appendedTables = rendered.tableCount
      let docXml = entries.get('word/document.xml')!.toString('utf8')
      const sectIdx = docXml.lastIndexOf('<w:sectPr')
      if (sectIdx >= 0) {
        docXml = docXml.slice(0, sectIdx) + rendered.xml + docXml.slice(sectIdx)
      } else {
        const bodyCloseIdx = docXml.lastIndexOf('</w:body>')
        if (bodyCloseIdx < 0) throw new Error('模板 word/document.xml 缺少 </w:body> 节点。')
        docXml = docXml.slice(0, bodyCloseIdx) + rendered.xml + docXml.slice(bodyCloseIdx)
      }
      entries.set('word/document.xml', Buffer.from(docXml, 'utf8'))
    }

    const outZip = buildZipArchive([...entries.entries()].map(([name, data]) => ({ name, data })))
    return {
      data: outZip,
      outputPath: req.outputPath,
      format: 'docx',
      replacedCount: totalReplaced,
      appendedParagraphs,
      appendedTables,
      bytes: outZip.length,
    }
  }

  // Create from scratch
  const combinedMd = [contentMd, appendMd].filter(Boolean).join('\n\n')
  if (!combinedMd) {
    throw new Error('未提供 template_path 时，必须提供 content_markdown 或 append_markdown。')
  }
  const rendered = markdownToWordBodyXml(combinedMd)
  const outZip = buildMinimalDocx(rendered.xml, req.title)
  return {
    data: outZip,
    outputPath: req.outputPath,
    format: 'docx',
    replacedCount: 0,
    appendedParagraphs: rendered.paragraphCount,
    appendedTables: rendered.tableCount,
    bytes: outZip.length,
  }
}
