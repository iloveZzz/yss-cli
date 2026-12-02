import MarkdownIt from 'markdown-it'
import { citationToken, installAssistantCitationRules, type AssistantCitationRenderState } from './assistant-citation-markdown'

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false })
type MarkdownOptions = {
  documentLinks?: boolean
  headingPrefix?: string
  hideSpecMetadata?: boolean
  assistantCitations?: AssistantCitationRenderState
  documentPreview?: boolean
  scrollTables?: boolean
  staticExternalLink?: (href: string) => string | undefined
}
type MarkdownEnvironment = MarkdownOptions & {
  headings: Map<string, number>
  documentHeadingIds: Set<string>
  tableSection?: string
}
installAssistantCitationRules(markdown, env => (env as MarkdownEnvironment).assistantCitations)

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
    return [{ id: headingId(title, env), title, line: token.map?.[0] ?? 0 }]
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

const staticMarkdown = new MarkdownIt({ html: false, linkify: false, typographer: false })
// Static output always filters destinations at render time. Parsing every destination preserves its label.
staticMarkdown.validateLink = () => true
Object.assign(staticMarkdown.renderer.rules, markdown.renderer.rules)
for (const type of ['code_block', 'fence']) {
  const renderCode = staticMarkdown.renderer.rules[type]
  if (renderCode) staticMarkdown.renderer.rules[type] = (tokens, index, options, env, renderer) =>
    `<div class="markdown-code-scroll" role="region" aria-label="代码块，可横向滚动" tabindex="0">${renderCode(tokens, index, options, env, renderer)}</div>`
}

export function renderMarkdown(text: string, options?: MarkdownOptions): string {
  const source = options?.hideSpecMetadata === false
    ? text
    : text.replace(/<!--\s*yss-spec\b[\s\S]*?-->/g, '')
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
