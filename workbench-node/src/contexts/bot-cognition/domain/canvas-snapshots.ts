import { isBotReport, parseBotReport } from '../../../protocol/openui/bot-report.js'

/**
 * Pure domain logic for Bot conversation visualization canvases (FR-01, FR-03, FR-06).
 * Zero-I/O, zero storage/runtime imports (`check:arch` R6 `DOMAIN_PURITY`).
 */

export const BOT_CANVAS_SNAPSHOT_KIND = 'botCanvasSnapshot'
export const MAX_CANVAS_HTML_BYTES = 256 * 1024
export const MAX_CANVASES_PER_ROUND = 4
export const MAX_CANVAS_LOGICAL_ID_CHARS = 64
export const MAX_CANVAS_TITLE_CHARS = 120
export const MAX_CANVAS_SUMMARY_CHARS = 240
export const MAX_CANVAS_PREVIEW_SNIPPET_CHARS = 1200

export type CanvasSnapshotStatus = 'ready' | 'incomplete' | 'invalid'

export interface StoredCanvasSnapshot {
  id: string
  conversationId: string
  roundId: string
  roundIndex: number
  indexInRound: number
  logicalId: string
  explicitLogicalId: boolean
  title: string
  summary: string
  /** Strictly sequential 1-based version within `(conversationId, logicalId)` for `ready` snapshots only. */
  version: number | null
  status: CanvasSnapshotStatus
  reason: string | null
  assistantId: string
  assistantName: string
  createdAt: string
  /** A ready snapshot carries exactly one payload. Older records only have html. */
  html: string | null
  report?: string | null
  /** Truncated safe raw preview snippet (present when `status !== 'ready'`). */
  previewSnippet: string | null
  byteSize: number
  blockedExternalCount: number
  blockedExternalReasons: string[]
  inheritedFromBranch: boolean
  sourceConversationId: string | null
}

export interface ParsedCanvasBlock {
  indexInRound: number
  fenceLang: string
  explicitLogicalId: string | null
  title: string | null
  summary: string | null
  rawHtml: string
  closed: boolean
}

export interface ExternalResourceScanResult {
  blockedExternalCount: number
  blockedExternalReasons: string[]
}

export interface ValidatedCanvasBlock {
  indexInRound: number
  logicalId: string
  explicitLogicalId: boolean
  title: string
  summary: string
  status: CanvasSnapshotStatus
  reason: string | null
  html: string | null
  report?: string | null
  previewSnippet: string | null
  byteSize: number
  blockedExternalCount: number
  blockedExternalReasons: string[]
}

const PLAIN_TEXT_ONLY_RE = /(?:只用纯文字|只要纯文字|仅纯文字|只输出纯文字|只要文字|只要纯文本|纯文字(?:回复|回答|说明|比较|输出|即可|就行)?|仅用文字|plain\s+text\s+only|text\s+only|no\s+cards?\s*(?:or|and)\s*canvas)/iu
const NO_CANVAS_ONLY_RE = /(?:不要画布|不用画布|别用画布|别做画布|别生成画布|不要生成画布|无需画布|不要预览画布|不要交互画布|no\s+canvas|without\s+canvas|skip\s+canvas)/iu
const EXPLICIT_CANVAS_REQUEST_RE = /(?:画布|看板|仪表盘|交互页|交互原型|可视化页|html\s*(?:看板|页面|画布|原型|演示|图表)|canvas|dashboard|interactive\s+(?:view|page|board|prototype))/iu

const CANVAS_PRIMARY_LANGS = new Set(['canvas', 'yss-canvas', 'html-canvas'])
const HTML_CANVAS_FLAG_RE = /(?:^|\s)(?:canvas|yss-canvas|preview)(?=\s|$)|(?:^|\s)(?:id|title|summary)\s*=/iu
const ATTR_PAIR_RE = /\b(id|title|summary)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/giu

/** True when the user explicitly requests plain text only (highest priority, suppresses both Layer-1 A2UI and Layer-2 Canvas). */
export function wantsPlainTextOnly(prompt: string): boolean {
  return PLAIN_TEXT_ONLY_RE.test(prompt)
}

/** True when Layer-2 Canvas should be suppressed for this round (either plain text only or explicit single-side "no canvas"). */
export function wantsNoCanvas(prompt: string): boolean {
  return wantsPlainTextOnly(prompt) || NO_CANVAS_ONLY_RE.test(prompt)
}

/** True when the user explicitly asks to create or update a canvas (used to lift manual-close auto-open suppression per RQ-VIZ-02). */
export function explicitlyRequestsCanvas(prompt: string): boolean {
  if (wantsNoCanvas(prompt)) return false
  return EXPLICIT_CANVAS_REQUEST_RE.test(prompt)
}

export function sanitizeLogicalId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_CANVAS_LOGICAL_ID_CHARS)
  return normalized.length > 0 ? normalized : null
}

function parseInfoAttributes(rest: string): { id: string | null, title: string | null, summary: string | null } {
  let id: string | null = null
  let title: string | null = null
  let summary: string | null = null
  ATTR_PAIR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTR_PAIR_RE.exec(rest)) !== null) {
    const key = match[1].toLowerCase()
    const value = (match[2] ?? match[3] ?? match[4] ?? '').trim()
    if (!value) continue
    if (key === 'id') id = value
    else if (key === 'title') title = value
    else if (key === 'summary') summary = value
  }
  return { id, title, summary }
}

function parseLeadingCommentMeta(html: string): { id: string | null, title: string | null, summary: string | null } {
  const head = html.slice(0, 1024)
  const match = head.match(/<!--\s*yss-canvas\s*:\s*(\{[\s\S]*?\})\s*-->/iu)
  if (!match) return { id: null, title: null, summary: null }
  try {
    const parsed = JSON.parse(match[1]) as Record<string, unknown>
    return {
      id: typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : null,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : null,
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : null,
    }
  } catch {
    return { id: null, title: null, summary: null }
  }
}

function extractHtmlTitle(html: string): string | null {
  const titleMatch = html.match(/<title[^>]*>([^<]{1,160})<\/title>/iu)
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim()
  const h1Match = html.match(/<h1[^>]*>([^<]{1,160})<\/h1>/iu)
  if (h1Match?.[1]?.trim()) return h1Match[1].trim()
  return null
}

function extractHtmlSummary(html: string, fallbackTitle: string): string {
  const metaDesc = html.match(/<meta\s+[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']{1,240})["'][^>]*>/iu)
    ?? html.match(/<meta\s+[^>]*content\s*=\s*["']([^"']{1,240})["'][^>]*name\s*=\s*["']description["'][^>]*>/iu)
  if (metaDesc?.[1]?.trim()) return metaDesc[1].trim().slice(0, MAX_CANVAS_SUMMARY_CHARS)
  const subtitle = html.match(/<(?:p|h2)[^>]*>([^<]{4,200})<\/(?:p|h2)>/iu)
  if (subtitle?.[1]?.trim()) {
    const clean = subtitle[1].replace(/\s+/g, ' ').trim()
    if (clean && clean !== fallbackTitle) return clean.slice(0, MAX_CANVAS_SUMMARY_CHARS)
  }
  return '自包含离线交互画布快照'
}

export function matchCanvasFenceOpening(line: string): {
  char: '`' | '~'
  length: number
  lang: string
  id: string | null
  title: string | null
  summary: string | null
} | null {
  const trimmed = line.replace(/\r$/, '')
  const match = trimmed.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/)
  if (!match) return null
  const fence = match[1]
  const char = fence[0] as '`' | '~'
  const info = match[2].trim()
  if (!info) return null
  if (char === '`' && info.includes('`')) return null
  const firstSpace = info.search(/\s/)
  const lang = (firstSpace >= 0 ? info.slice(0, firstSpace) : info).toLowerCase()
  const rest = firstSpace >= 0 ? info.slice(firstSpace + 1).trim() : ''
  const isPrimary = CANVAS_PRIMARY_LANGS.has(lang)
  const isAnnotatedHtml = lang === 'html' && HTML_CANVAS_FLAG_RE.test(rest)
  if (!isPrimary && !isAnnotatedHtml) return null
  const attrs = parseInfoAttributes(rest)
  return { char, length: fence.length, lang, ...attrs }
}

function isClosingFence(line: string, char: '`' | '~', minLength: number): boolean {
  const trimmed = line.replace(/\r$/, '')
  const match = trimmed.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
  return Boolean(match && match[1][0] === char && match[1].length >= minLength)
}

/** Extract all fenced canvas blocks (closed or trailing unclosed) from Markdown reply text. */
export function extractCanvasBlocks(markdown: string): ParsedCanvasBlock[] {
  const lines = markdown.split('\n')
  const blocks: ParsedCanvasBlock[] = []
  let activeFence: { char: '`' | '~', length: number, isCanvas: boolean } | null = null
  let currentMeta: { lang: string, id: string | null, title: string | null, summary: string | null } | null = null
  let bodyLines: string[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!activeFence) {
      const canvasOpen = matchCanvasFenceOpening(line)
      if (canvasOpen) {
        activeFence = { char: canvasOpen.char, length: canvasOpen.length, isCanvas: true }
        currentMeta = { lang: canvasOpen.lang, id: canvasOpen.id, title: canvasOpen.title, summary: canvasOpen.summary }
        bodyLines = []
        continue
      }
      // Track ordinary non-canvas fenced blocks so nested ```canvas inside code examples are NOT falsely extracted.
      const anyFence = line.replace(/\r$/, '').match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/)
      if (anyFence) {
        const ch = anyFence[1][0] as '`' | '~'
        if (!(ch === '`' && anyFence[2].includes('`'))) {
          activeFence = { char: ch, length: anyFence[1].length, isCanvas: false }
        }
      }
      continue
    }

    if (isClosingFence(line, activeFence.char, activeFence.length)) {
      if (activeFence.isCanvas && currentMeta) {
        const rawHtml = bodyLines.join('\n')
        const commentMeta = parseLeadingCommentMeta(rawHtml)
        blocks.push({
          indexInRound: blocks.length,
          fenceLang: currentMeta.lang,
          explicitLogicalId: currentMeta.id ?? commentMeta.id,
          title: currentMeta.title ?? commentMeta.title,
          summary: currentMeta.summary ?? commentMeta.summary,
          rawHtml,
          closed: true,
        })
      }
      activeFence = null
      currentMeta = null
      bodyLines = []
      continue
    }

    if (activeFence.isCanvas) {
      bodyLines.push(line)
    }
  }

  if (activeFence?.isCanvas && currentMeta) {
    const rawHtml = bodyLines.join('\n')
    const commentMeta = parseLeadingCommentMeta(rawHtml)
    blocks.push({
      indexInRound: blocks.length,
      fenceLang: currentMeta.lang,
      explicitLogicalId: currentMeta.id ?? commentMeta.id,
      title: currentMeta.title ?? commentMeta.title,
      summary: currentMeta.summary ?? commentMeta.summary,
      rawHtml,
      closed: false,
    })
  }

  return blocks
}

/** Static scan of external resources, external links, and host API network probes inside a canvas HTML snapshot (FR-03.3 / AC-05). */
export function scanCanvasExternalResources(html: string): ExternalResourceScanResult {
  const reasons = new Set<string>()
  let count = 0

  const externalAttrRe = /<(script|link|img|iframe|video|audio|source|embed|object)\b[^>]*\b(?:src|href|data)\s*=\s*["']\s*((?:https?:)?\/\/[^"'\s>]+)["']/giu
  let match: RegExpExecArray | null
  while ((match = externalAttrRe.exec(html)) !== null) {
    count += 1
    const tag = match[1].toLowerCase()
    if (tag === 'script') reasons.add('外部脚本（script）')
    else if (tag === 'link') reasons.add('外部样式/资源（link）')
    else if (tag === 'img') reasons.add('外链图片（img）')
    else if (tag === 'iframe') reasons.add('外部嵌套页（iframe）')
    else reasons.add(`外部资源（${tag}）`)
  }

  const cssExternalRe = /(?:@import\s+(?:url\s*\(\s*)?["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\/)/giu
  while (cssExternalRe.exec(html) !== null) {
    count += 1
    reasons.add('外部样式或字体引用（CSS url/@import）')
  }

  const apiOrNetworkRe = /\b(?:fetch\s*\(|new\s+XMLHttpRequest\s*\(|new\s+WebSocket\s*\(|new\s+EventSource\s*\(|navigator\.sendBeacon\s*\()/gu
  while (apiOrNetworkRe.exec(html) !== null) {
    count += 1
    reasons.add('网络或工作台接口请求（fetch/XHR/WebSocket）')
  }

  const externalFormRe = /<form\b[^>]*\baction\s*=\s*["']\s*(?:https?:\/\/|\/\/|\/api\/)/giu
  while (externalFormRe.exec(html) !== null) {
    count += 1
    reasons.add('外部或接口表单提交（form action）')
  }

  return {
    blockedExternalCount: count,
    blockedExternalReasons: [...reasons],
  }
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

export function validateCanvasBlock(
  block: ParsedCanvasBlock,
  context: { roundId: string },
): ValidatedCanvasBlock {
  const trimmedHtml = block.rawHtml.trim()
  const byteSize = utf8ByteLength(block.rawHtml)
  const sanitizedExplicit = sanitizeLogicalId(block.explicitLogicalId)
  const logicalId = sanitizedExplicit ?? `canvas-${context.roundId.slice(0, 8)}-${block.indexInRound + 1}`
  const explicitLogicalId = sanitizedExplicit !== null
  const report = isBotReport(trimmedHtml)
  const resolvedTitle = (block.title?.trim() || (report ? 'OpenUI 报告' : extractHtmlTitle(trimmedHtml)) || '未命名画布').slice(0, MAX_CANVAS_TITLE_CHARS)
  const resolvedSummary = (block.summary?.trim() || (report ? '交互式分析报告' : extractHtmlSummary(trimmedHtml, resolvedTitle))).slice(0, MAX_CANVAS_SUMMARY_CHARS)
  const snippet = trimmedHtml.slice(0, MAX_CANVAS_PREVIEW_SNIPPET_CHARS) || null

  if (!block.closed) {
    return {
      indexInRound: block.indexInRound,
      logicalId,
      explicitLogicalId,
      title: resolvedTitle,
      summary: resolvedSummary,
      status: 'incomplete',
      reason: '画布在流式输出完成前中断，未形成完整文档，不进入沙箱执行也不占用版本号。',
      html: null,
      previewSnippet: snippet,
      byteSize,
      blockedExternalCount: 0,
      blockedExternalReasons: [],
    }
  }

  if (!trimmedHtml) {
    return {
      indexInRound: block.indexInRound,
      logicalId,
      explicitLogicalId,
      title: resolvedTitle,
      summary: resolvedSummary,
      status: 'invalid',
      reason: '画布内容为空，无法渲染预览。',
      html: null,
      previewSnippet: null,
      byteSize,
      blockedExternalCount: 0,
      blockedExternalReasons: [],
    }
  }

  if (block.rawHtml.includes('\0')) {
    return {
      indexInRound: block.indexInRound,
      logicalId,
      explicitLogicalId,
      title: resolvedTitle,
      summary: resolvedSummary,
      status: 'invalid',
      reason: '画布包含非法空字符，已拒绝进入沙箱执行。',
      html: null,
      previewSnippet: snippet,
      byteSize,
      blockedExternalCount: 0,
      blockedExternalReasons: [],
    }
  }

  if (byteSize > MAX_CANVAS_HTML_BYTES) {
    const kb = Math.ceil(byteSize / 1024)
    const limitKb = Math.floor(MAX_CANVAS_HTML_BYTES / 1024)
    return {
      indexInRound: block.indexInRound,
      logicalId,
      explicitLogicalId,
      title: resolvedTitle,
      summary: resolvedSummary,
      status: 'invalid',
      reason: `画布体积（${kb} KB）超出安全上限（${limitKb} KB），已拒绝进入沙箱执行。`,
      html: null,
      previewSnippet: snippet,
      byteSize,
      blockedExternalCount: 0,
      blockedExternalReasons: [],
    }
  }

  if (report) {
    const { error } = parseBotReport(trimmedHtml)
    return {
      indexInRound: block.indexInRound, logicalId, explicitLogicalId,
      title: resolvedTitle, summary: resolvedSummary,
      status: error ? 'invalid' : 'ready', reason: error,
      html: null, report: error ? null : trimmedHtml,
      previewSnippet: error ? snippet : null, byteSize,
      blockedExternalCount: 0, blockedExternalReasons: [],
    }
  }

  if (!/<[a-zA-Z][\w:-]*(?:\s[^>]*)?>/u.test(trimmedHtml)) {
    return {
      indexInRound: block.indexInRound,
      logicalId,
      explicitLogicalId,
      title: resolvedTitle,
      summary: resolvedSummary,
      status: 'invalid',
      reason: '画布内容缺少有效 HTML 结构，已拒绝进入沙箱执行。',
      html: null,
      previewSnippet: snippet,
      byteSize,
      blockedExternalCount: 0,
      blockedExternalReasons: [],
    }
  }

  const scan = scanCanvasExternalResources(trimmedHtml)

  return {
    indexInRound: block.indexInRound,
    logicalId,
    explicitLogicalId,
    title: resolvedTitle,
    summary: resolvedSummary,
    status: 'ready',
    reason: null,
    html: trimmedHtml,
    previewSnippet: null,
    byteSize,
    blockedExternalCount: scan.blockedExternalCount,
    blockedExternalReasons: scan.blockedExternalReasons,
  }
}

// Also available to resumed sessions that predate the structured report format.
export const BOT_REPORT_GUIDANCE = [
  '右侧画布：需要独立交互报告、看板或演示时，使用顶层代码围栏，起始行 ```canvas id="稳定英文短标识" title="标题" summary="一句摘要"，结尾另起一行 ```。迭代沿用 id，单轮最多 4 个有效画布，每个不超过 256 KB。',
  '   - 数据、架构、进度、风险报告默认用工作台紧凑 OpenUI。画布内首行 root = Report([...])，每行一个组件，全量输出。先给结论、风险与建议，再给指标和证据。示例：',
  'root = Report([brief,stats,views])',
  'brief = Summary({"title":"核心结论","text":"结论与建议"})',
  'stats = MetricGrid([{"label":"模块","value":6,"detail":"已审查"}])',
  'views = Tabs(["模块","风险"],[modules,risks])',
  'modules = Grid([{"title":"模块名","meta":"范围","badge":"进度","progress":60,"items":["依据"]}])',
  'risks = DataTable({"title":"风险清单","columns":["级别","风险"],"rows":[["P0","风险描述"]],"filterable":true})',
  '   - 仅用示例语法，标识以英文字母开头，每项只引用一次。最多 120 项、8 层。另支持 Stack([引用])、Section("标题",[引用])、Segmented 同 Tabs、ComparisonTable 同 DataTable、Callout 同 Summary、Steps/Timeline/Accordion 接收 Summary 对象数组。Summary、指标和卡片可带 tone 为 info/success/warning/danger，progress 为 0–100。BarChart/LineChart/DonutChart({"title":"标题","unit":"单位","data":[{"label":"分类","value":1}]})，最多 60 点，折线至少两点，环图最多八类。Mermaid("图源码")。Action({"label":"讨论","text":"摘录"}) 只填入草稿。数据用严格 JSON，不写脚本、样式或表达式。',
].join('\n')

/**
 * Concise Tier-1 prompt guidance for Bot visualization output (FR-01, FR-02, FR-03).
 * Instructs the assistant on Layer-1 (A2UI 1.0, comparison tables, chart, mermaid) and
 * Layer-2 (OpenUI reports or offline HTML canvases), honoring plain-text preferences.
 */
export const BOT_VISUALIZATION_GUIDANCE = [
  '# 对话可视化与离线沙箱画布约定',
  '1. 普通简单问答直接以正文清晰作答；若用户要求「纯文字」「只要文字」「不要卡片」或「不要画布」，必须严格遵守。',
  '2. 第 1 层（正文原生可视化）：',
  '   - 当需要非阻塞需求澄清或多方案对比选型时，可在正文概要后附顶层 ```a2ui 代码块，内含单个 JSON 数组（每条消息 `version: "1.0"`，首条 `createSurface` 使用 `catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"`，根组件 ID 为 `root`，组件 ID 以英文字母或下划线开头，后续只用英文字母、数字或下划线，增量更新沿用原 ID。支持 `Card`/`Column`/`Row`/`Divider`/`Text`/`Button`；`Button.action.event` 仅支持 `name: "select"` 带 `context: { label, text }` 选中回填草稿，或 `name: "details"` 带 `context: { text }` 展开依据）。',
  '   - 非阻塞多字段建议可在 Column 内放 YssForm，示例 {"id":"draft","component":"YssForm","fields":[{"id":"plan","label":"方案","type":"select","options":["甲","乙"],"required":true},{"id":"day","label":"日期","type":"date","visibleWhen":{"field":"plan","equals":"甲"}}]}。最多六项，类型 text/textarea/date/select/multi/object，选择项提供 options 字符串数组，可用 section 分区、previousValue 对照。不得索取敏感凭据。只能由用户填入下一轮草稿。正式答复走 ask_structured_input 等待原轮答复。',
  '   - 多方案横评优先使用清晰 Markdown 对比表；数值趋势与占比使用 `chart` JSON 块；流程、架构与状态机使用 `mermaid` 块。',
  '3. 第 2 层 · ' + BOT_REPORT_GUIDANCE,
  '   - 仅在自定义交互原型等组件无法表达时，改用完整自包含 HTML 单文档。使用内联样式和脚本，复用 .yss-report、.yss-metrics、.yss-grid、.yss-card 和 .yss-tabs，选中按钮同步 aria-pressed。',
  '   - 严禁加载外部 CDN、外部脚本/样式/字体/图片或请求网络与 `/api/` 接口；可直接引用宿主注入的 CSS 变量（`--yss-bg`、`--yss-surface`、`--yss-border`、`--yss-text`、`--yss-muted`、`--yss-accent`、`--yss-success`、`--yss-warning`、`--yss-danger`、`--yss-chart-1`..`--yss-chart-5`），并可在用户显式点击按钮时调用 `window.yssCanvas?.discuss({ label, text })` 将讨论摘录带回草稿。',
].join('\n')
