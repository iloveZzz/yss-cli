import MarkdownIt from 'markdown-it'
import { AC_ID_BODY, EXTERNAL_HEADER_RE, FR_ID_BODY } from '@yss/protocol/spec-reader'
import { citationToken, installAssistantCitationRules, type AssistantCitationRenderState } from './assistant-citation-markdown'

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false })
type MarkdownOptions = {
  documentLinks?: boolean
  headingPrefix?: string
  markStandaloneStrong?: boolean
  hideSpecMetadata?: boolean
  assistantCitations?: AssistantCitationRenderState
  documentPreview?: boolean
  scrollTables?: boolean
  staticExternalLink?: (href: string) => string | undefined
  readingSource?: string
}
type MarkdownEnvironment = MarkdownOptions & {
  headings: Map<string, number>
  documentHeadingIds: Set<string>
  tableSection?: string
  seenClauseIds?: Set<string>
  inResultWriteback?: boolean
  writebackDepth?: number
  inAcceptanceSection?: boolean
  acceptanceDepth?: number
  inTableHead?: boolean
  externalReferences?: boolean
}
const idBoundary = '(?=$|[\\s·:：—–（(【-])'
const MD_FR_ID_RE = new RegExp('^' + FR_ID_BODY + idBoundary)
const MD_AC_ID_RE = new RegExp('^' + AC_ID_BODY + idBoundary)
const MD_COMBINED_RE = new RegExp('^(' + FR_ID_BODY + ')\\s*[/／]\\s*(' + AC_ID_BODY + ')' + idBoundary)
const MD_WRITEBACK_SECTION_RE = /(?:实测结果|实测回写|实测验证|实测记录|实测矩阵|闭环实测|补验[\s\S]*实测|验收结果回写|测试回写|运行实测|回写记录)/
const MD_ACCEPTANCE_SECTION_RE = /(?:验收|acceptance|\bAC\b)/i
function claimClauseId(env: MarkdownEnvironment, id: string): boolean {
  if (!env.seenClauseIds) env.seenClauseIds = new Set()
  if (env.seenClauseIds.has(id)) return false
  env.seenClauseIds.add(id)
  return true
}
function extractInlinePlain(token: { children?: Array<{ content?: string }> | null; content?: string } | undefined): string {
  if (!token) return ''
  if (Array.isArray(token.children) && token.children.length > 0) {
    return token.children.map(c => c.content ?? '').join('').trim()
  }
  return (token.content ?? '').trim()
}
installAssistantCitationRules(markdown, env => (env as MarkdownEnvironment).assistantCitations)

// Keep raw HTML disabled. Only plain break markers in documents are layout,
// never tags with attributes or characters inside code spans or fenced examples.
markdown.renderer.rules.text = (tokens, index, _options, rawEnv) => {
  const value = markdown.utils.escapeHtml(tokens[index]?.content ?? '')
  const env = rawEnv as MarkdownEnvironment
  return env.documentPreview || env.staticExternalLink ? value.replace(/&lt;br\s*\/?&gt;/gi, '<br>') : value
}

markdown.renderer.rules[citationToken] = (tokens, index, _options, rawEnv) => {
  const number = tokens[index]?.meta?.number
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || number > 12) return ''
  const rendered = (rawEnv as MarkdownEnvironment).assistantCitations?.rendered
  rendered?.set(number, (rendered.get(number) ?? 0) + 1)
  return `<button type="button" class="pi-inline-citation" data-assistant-citation="${number}" aria-label="查看来源 ${number}">[${number}]</button>`
}

export function isWebLink(url: string): boolean {
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password } catch { return false }
}
export function isRelativeLink(url: string): boolean {
  return !!url && !/^[a-z][a-z\d+.-]*:/i.test(url) && !/^[\/\\]/.test(url) && !/[\u0000-\u001f\\?]/.test(url)
}
export function resolveDocumentLink(sourcePath: string, href: string): { path: string; fragment: string } {
  if (!isRelativeLink(href)) throw new Error('仅支持项目内相对路径或 http(s) 外部链接。')
  const separator = href.indexOf('#')
  const raw = separator < 0 ? href : href.slice(0, separator)
  const fragment = separator < 0 ? '' : decodeURIComponent(href.slice(separator + 1))
  if (!raw) return { path: sourcePath, fragment }
  const path = decodeURIComponent(raw)
  if (!isRelativeLink(path)) throw new Error('链接包含不支持的路径格式。')
  const parts = sourcePath.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!parts.length) throw new Error('链接超出当前项目，无法打开。'); parts.pop() }
    else parts.push(part)
  }
  return { path: parts.join('/'), fragment }
}
markdown.validateLink = url => isWebLink(url) || isRelativeLink(url)
markdown.renderer.rules.image = (tokens, index, options, rawEnv, renderer) => {
  const token = tokens[index]
  if ((rawEnv as MarkdownEnvironment).staticExternalLink) {
    const alt = renderer.renderInlineAsText(token?.children ?? [], options, rawEnv)
    return `<span class="muted">[图片${alt ? `：${markdown.utils.escapeHtml(alt)}` : ''}，未加载]</span>`
  }
  return `<span class="muted">[图片：${markdown.utils.escapeHtml(token?.content ?? '')}，未加载]</span>`
}
markdown.renderer.rules.link_open = (tokens, index, options, rawEnv, renderer) => {
  const token = tokens[index]
  if (token) {
    const href = String(token.attrGet('href') ?? '')
    const env = rawEnv as MarkdownEnvironment
    if (env.staticExternalLink) {
      if (env.readingSource && isRelativeLink(href)) {
        try {
          const { path } = resolveDocumentLink(env.readingSource, href)
          if (/\.(?:md|markdown|html?)$/i.test(path)) {
            token.attrs = [['href', '#document'], ['data-document-link', href]]
            return renderer.renderToken(tokens, index, options)
          }
        } catch { /* A path outside the project remains plain text. */ }
      }
      const externalHref = env.staticExternalLink(href)
      const canOpen = externalHref && isWebLink(externalHref)
      token.attrs = canOpen
        ? [['href', externalHref], ['target', '_blank'], ['rel', 'noopener noreferrer']]
        : null
      if (!canOpen) {
        token.tag = 'span'
        for (let i = index + 1; i < tokens.length; i++) {
          const end = tokens[i]
          if (end?.type !== 'link_close' || end.level !== token.level) continue
          end.tag = 'span'
          break
        }
      }
    } else if (isWebLink(href)) { token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer') }
    else if (env.documentLinks === false) {
      token.attrs = token.attrs?.filter(([name]) => name !== 'href') ?? null
    } else { token.attrSet('data-document-link', href); token.attrSet('href', '#document') }
  }
  return renderer.renderToken(tokens, index, options)
}
markdown.renderer.rules.heading_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  if (env.staticExternalLink) {
    const heading = tokens[index]
    if (heading) {
      heading.tag = `h${Math.min(6, 3 + Number(heading.tag.slice(1)))}`
      const end = tokens[index + 2]
      if (end?.type === 'heading_close') end.tag = heading.tag
    }
    return renderer.renderToken(tokens, index, options)
  }
  const title = tokens[index + 1]?.children?.map(t => t.content).join('') ?? ''
  const id = headingId(title, env)
  tokens[index]?.attrSet('id', (env.headingPrefix ?? '') + id)
  if (env.documentPreview) {
    const token = tokens[index]
    if (token?.map) token.attrSet('data-source-line', String(token.map[0] + 1))
    const depth = Number(tokens[index]?.tag.slice(1) ?? 2)
    if (env.inResultWriteback && env.writebackDepth !== undefined && depth <= env.writebackDepth) {
      env.inResultWriteback = false
    }
    if (MD_WRITEBACK_SECTION_RE.test(title)) {
      env.inResultWriteback = true
      env.writebackDepth = depth
      env.inAcceptanceSection = false
    } else {
      if (env.inAcceptanceSection && env.acceptanceDepth !== undefined && depth <= env.acceptanceDepth) {
        env.inAcceptanceSection = false
      }
      const cleanTitle = title.replace(/^[`*_]+/, '').trim()
      const frHeadingMatch = MD_FR_ID_RE.exec(cleanTitle)
      if (!frHeadingMatch && MD_ACCEPTANCE_SECTION_RE.test(title)) {
        env.inAcceptanceSection = true
        env.acceptanceDepth = depth
      }
      const clauseMatch = frHeadingMatch ?? (env.inAcceptanceSection || depth >= 3 ? MD_AC_ID_RE.exec(cleanTitle) : null)
      if (clauseMatch && claimClauseId(env, clauseMatch[0])) {
        tokens[index]?.attrSet('data-clause-id', clauseMatch[0])
      }
    }
  }
  return renderer.renderToken(tokens, index, options)
}

function headingId(title: string, env: MarkdownEnvironment): string {
  const slug = title.toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-')
  const base = slug || (env.documentPreview ? 'section' : '')
  let count = env.headings.get(base) ?? 0
  let id = count ? `${base}-${count}` : base
  if (env.documentPreview) {
    env.tableSection = title.trim()
    while (env.documentHeadingIds.has(id)) id = `${base}-${++count}`
    env.documentHeadingIds.add(id)
  }
  env.headings.set(base, count + 1)
  return id
}
export function documentHeadings(text: string) {
  const source = text.replace(/<!--\s*yss-spec\b[\s\S]*?-->/g, '')
  const env: MarkdownEnvironment = { documentPreview: true, headings: new Map(), documentHeadingIds: new Set() }
  const tokens = markdown.parse(source, env)
  const lines = source.split(/\r?\n/)
  const headings = tokens.flatMap((token, index) => {
    if (token.type !== 'heading_open') return []
    const title = tokens[index + 1]?.children?.map(child => child.content).join('') ?? ''
    return [{ id: headingId(title, env), title, level: Number(token.tag.slice(1)), line: token.map?.[0] ?? 0 }]
  })
  return headings.map((heading, index) => ({
    ...heading, text: lines.slice(heading.line, headings[index + 1]?.line).join('\n')
  }))
}
markdown.renderer.rules.table_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  if (env.documentPreview) {
    // Markdown-it opens the table, head, row, and first cell before its inline text.
    const firstHeader = tokens[index + 4]?.children?.map((child) => child.content).join('').trim() ?? ''
    env.externalReferences = EXTERNAL_HEADER_RE.test(firstHeader)
    if (/^(?:编号|序号|标识|(?:验收|需求|规则|场景|用例)编号|id|ac|fr)$/i.test(firstHeader)) {
      tokens[index]?.attrSet('class', 'document-table-identifiers')
    }
    const label = markdown.utils.escapeHtml(env.tableSection || '正文')
    return `<div class="document-table"><p class="document-table-hint" aria-hidden="true">↔ 横向滚动查看更多列</p><div class="document-table-scroll" role="region" aria-label="${label}的表格" tabindex="0">${renderer.renderToken(tokens, index, options)}`
  }
  const table = renderer.renderToken(tokens, index, options)
  if (env.staticExternalLink) {
    return `<div class="markdown-table-scroll" role="region" aria-label="描述表格，可横向滚动" tabindex="0">${table}`
  }
  if (!env.scrollTables) return table
  let columns = 0
  for (let i = index + 1; i < tokens.length; i++) {
    const type = tokens[i]?.type
    if (type === 'thead_close' || type === 'table_close') break
    if (type === 'th_open') columns++
  }
  const className = columns === 2 ? 'assistant-table-scroll assistant-simple-table' : 'assistant-table-scroll'
  return `<div class="${className}" role="region" aria-label="可横向滚动的数据表格" tabindex="0">${table}`
}
markdown.renderer.rules.table_close = (tokens, index, options, env, renderer) => {
  const table = renderer.renderToken(tokens, index, options)
  const mode = env as MarkdownEnvironment
  if (mode.documentPreview) return `${table}</div></div>`
  return mode.scrollTables || mode.staticExternalLink ? `${table}</div>` : table
}

markdown.renderer.rules.th_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  if (env.documentPreview || env.staticExternalLink) tokens[index]?.attrSet('scope', 'col')
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.thead_open = (tokens, index, options, rawEnv, renderer) => {
  (rawEnv as MarkdownEnvironment).inTableHead = true
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.thead_close = (tokens, index, options, rawEnv, renderer) => {
  (rawEnv as MarkdownEnvironment).inTableHead = false
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.tr_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  const token = tokens[index]
  if (env.documentPreview && token?.map) token.attrSet('data-source-line', String(token.map[0] + 1))
  if (env.documentPreview && !env.inTableHead && !env.inResultWriteback && !env.externalReferences) {
    // Look ahead to the first td's inline token
    let cellInline: string | undefined
    for (let i = index + 1; i < Math.min(tokens.length, index + 8); i++) {
      const t = tokens[i]
      if (!t || t.type === 'tr_close' || t.type === 'td_close') break
      if (t.type === 'inline') {
        cellInline = extractInlinePlain(t).replace(/^[`*_]+/, '').trim()
        break
      }
    }
    if (cellInline) {
      const combined = MD_COMBINED_RE.exec(cellInline)
      if (combined) {
        if (claimClauseId(env, combined[1]!)) tokens[index]?.attrSet('data-clause-id', combined[1]!)
        if (claimClauseId(env, combined[2]!)) tokens[index]?.attrSet('data-clause-alt-id', combined[2]!)
      } else {
        const acMatch = MD_AC_ID_RE.exec(cellInline)
        if (acMatch && claimClauseId(env, acMatch[0])) {
          tokens[index]?.attrSet('data-clause-id', acMatch[0])
        } else {
          const frMatch = MD_FR_ID_RE.exec(cellInline)
          if (frMatch && !env.inAcceptanceSection && claimClauseId(env, frMatch[0])) {
            tokens[index]?.attrSet('data-clause-id', frMatch[0])
          }
        }
      }
    }
  }
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.paragraph_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  const token = tokens[index]
  // An empty, named anchor immediately before a heading keeps old chapter
  // links usable after regrouping. Carry only its name, never arbitrary HTML.
  if (env.documentPreview && token?.level === 0) {
    const inline = tokens[index + 1]
    const end = tokens[index + 2]
    const next = tokens[index + 3]
    const alias = inline?.content.match(/^<a id="([\p{L}\p{N}_-]{1,160})"><\/a>$/u)?.[1]
    if (alias && end?.type === 'paragraph_close' && next?.type === 'heading_open') {
      next.attrSet('data-heading-alias', alias)
      inline.children = []
      end.hidden = true
      return ''
    }
  }
  if (env.documentPreview && token?.map) token.attrSet('data-source-line', String(token.map[0] + 1))
  if (env.markStandaloneStrong && tokens[index]?.level === 0) {
    // Plain trailing text is invisible to CSS :only-child, e.g. "**Result**: passed".
    const parts = tokens[index + 1]?.children?.filter(part => part.type !== 'text' || part.content.trim())
    if (parts?.[0]?.type === 'strong_open' && parts.findIndex(part => part.type === 'strong_close') === parts.length - 1) {
      tokens[index]?.attrSet('data-standalone-strong', '')
    }
  }
  if (env.documentPreview && !env.inResultWriteback && !env.inAcceptanceSection) {
    const inline = tokens[index + 1]
    const children = inline?.type === 'inline' ? (inline.children ?? []) : []
    const firstNonEmptyIdx = children.findIndex(c => c.type !== 'text' || c.content.trim().length > 0)
    if (firstNonEmptyIdx >= 0 && children[firstNonEmptyIdx]?.type === 'strong_open') {
      let strongText = ''
      for (let i = firstNonEmptyIdx + 1; i < children.length; i++) {
        const child = children[i]
        if (!child || child.type === 'strong_close') break
        if (child.type === 'text' || child.type === 'code_inline') strongText += child.content
      }
      const frMatch = MD_FR_ID_RE.exec(strongText.trim())
      if (frMatch && claimClauseId(env, frMatch[0])) {
        tokens[index]?.attrSet('data-clause-id', frMatch[0])
      }
    }
  }
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.list_item_open = (tokens, index, options, rawEnv, renderer) => {
  const env = rawEnv as MarkdownEnvironment
  const token = tokens[index]
  if (env.documentPreview && token?.map) token.attrSet('data-source-line', String(token.map[0] + 1))
  if (env.documentPreview && env.inAcceptanceSection && !env.inResultWriteback) {
    for (let i = index + 1; i < Math.min(tokens.length, index + 6); i++) {
      const t = tokens[i]
      if (!t || t.type === 'list_item_close') break
      if (t.type === 'inline') {
        const plain = extractInlinePlain(t)
        if (!/^\[[ xX]\]\s/.test(plain)) {
          const acMatch = MD_AC_ID_RE.exec(plain.replace(/^[`*_]+/, '').trim())
          if (acMatch && claimClauseId(env, acMatch[0])) {
            tokens[index]?.attrSet('data-clause-id', acMatch[0])
          }
        }
        break
      }
    }
  }
  return renderer.renderToken(tokens, index, options)
}

const staticMarkdown = new MarkdownIt({ html: false, linkify: false, typographer: false })
// Static output always filters destinations at render time. Parsing every destination preserves its label.
staticMarkdown.validateLink = () => true
Object.assign(staticMarkdown.renderer.rules, markdown.renderer.rules)
for (const type of ['code_block', 'fence']) {
  const renderCode = staticMarkdown.renderer.rules[type]
  if (renderCode) staticMarkdown.renderer.rules[type] = (tokens, index, options, env, renderer) =>
    `<div class="markdown-code-scroll" role="region" aria-label="代码块，可横向滚动" tabindex="0">${renderCode(tokens, index, options, env, renderer)}</div>`
}

/** Original character ranges of top-level prose, excluding lists, tables, quotes and fences. */
export function proseRanges(text: string) {
  const tokens: ReturnType<typeof markdown.parse> = []
  markdown.block.parse(text, markdown, {}, tokens)
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return tokens.flatMap(({ type, level, map }) =>
    type === 'paragraph_open' && level === 0 && map
      ? [{ start: starts[map[0]]!, end: starts[map[1]] ?? text.length }]
      : [])
}

export function renderMarkdown(text: string, options?: MarkdownOptions): string {
  const source = options?.hideSpecMetadata === false
    ? text
    : text.replace(/<!--\s*yss-spec\b[\s\S]*?-->/g, block =>
      options?.documentPreview ? block.replace(/[^\r\n]/g, '') : '')
  return (options?.staticExternalLink ? staticMarkdown : markdown).render(source, {
    ...options,
    headings: new Map<string, number>(),
    documentHeadingIds: new Set<string>()
  })
}

// Render both parts in the same environment so anchors and link references keep their original meaning.
export function renderDocumentParts(text: string) {
  const env: MarkdownEnvironment = { documentPreview: true, headings: new Map(), documentHeadingIds: new Set() }
  const tokens = markdown.parse(text.replace(/<!--\s*yss-spec\b[\s\S]*?-->/g, ''), env)
  const chapter = tokens.findIndex((token, index) =>
    index > 0 && token.level === 0 && token.type === 'heading_open' && token.tag !== 'h1')
  const paragraph = tokens.findIndex(token => token.level === 0 && token.type === 'paragraph_close') + 1
  const at = chapter > 0 ? chapter : paragraph
  return {
    intro: markdown.renderer.render(tokens.slice(0, at), markdown.options, env),
    body: markdown.renderer.render(tokens.slice(at), markdown.options, env)
  }
}

// A detached Spec row has no Markdown delimiter row. Only treat clause-shaped
// paragraphs as rows. Literal pipes, code spans and fences remain user content.
export function clauseCells(line: string): string[] | undefined {
  const text = line.trim()
  if (!/^\|\s*[*_\x60]*(?:FR-|AC-|AV-AC)/i.test(text)) return
  const cells: string[] = []
  let start = 1
  let code = 0
  for (let i = 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue }
    if (text[i] === '\x60') {
      let size = 1
      while (text[i + size] === '\x60') size++
      if (!code) code = size
      else if (size === code) code = 0
      i += size - 1
    } else if (!code && text[i] === '|') {
      cells.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  if (start < text.length) cells.push(text.slice(start).trim())
  return cells.length > 1 ? cells : undefined
}

// Summaries also appear inside labels, buttons and router links. Keep just
// formatted inline content, never interactive children or active destinations.
export function renderReadingSummary(source: string): string {
  const env = { staticExternalLink: () => undefined }
  const input = source.slice(0, 1024).trim()
  if (!input) return ''
  const parts: string[] = []
  let length = 0
  for (const token of staticMarkdown.parse(input, env)) {
    if (token.type === 'inline') {
      const cells = clauseCells(token.content)
      const value = (cells ? cells.join(' · ') : token.content).replace(/\s*\n\s*/g, ' ')
      parts.push(staticMarkdown.renderInline(value, env))
      length += value.length
    } else if (token.type === 'code_block' || token.type === 'fence') {
      parts.push('<code>' + staticMarkdown.utils.escapeHtml(token.content.trim()) + '</code>')
      length += token.content.length
    }
    if (length >= 180) break
  }
  return parts.join(' · ') || staticMarkdown.utils.escapeHtml(input)
}

export function renderReadingBody(source: string, allowLink: (href: string) => string | undefined, headers?: string[], readingSource?: string) {
  const env = { staticExternalLink: allowLink, readingSource }
  const tokens = staticMarkdown.parse(source, env)
  const render = (start: number, end?: number) =>
    staticMarkdown.renderer.render(tokens.slice(start, end), staticMarkdown.options, env)
  const inline = (cell: string) => staticMarkdown.renderInline(cell, env)
  let html = ''
  let start = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type !== 'paragraph_open' || token.level !== 0 || tokens[i + 1]?.type !== 'inline') continue
    const lines = tokens[i + 1]!.content.split('\n')
    const cells = clauseCells(lines[0]!)
    if (!cells) continue
    html += render(start, i)
    // Every piece of user-provided content goes through the same static renderer.
    // A missing/mismatched header must not relabel or truncate any cell.
    html += '<div class="markdown-table-scroll" role="region" aria-label="条款表格，可横向滚动" tabindex="0"><table>'
    if (headers?.length === cells.length) {
      html += '<thead><tr>' + headers.map(h => '<th scope="col">' + inline(h) + '</th>').join('') + '</tr></thead>'
    }
    html += '<tbody><tr>' + cells.map(cell => '<td>' + inline(cell) + '</td>').join('') + '</tr></tbody></table></div>'
    if (lines.length > 1) html += staticMarkdown.render(lines.slice(1).join('\n'), env)
    start = i + 3
    i += 2
  }
  return html + render(start)
}
