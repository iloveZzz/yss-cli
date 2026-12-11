import MarkdownIt from 'markdown-it'

const fenceParser = new MarkdownIt({ html: false })
const maybeAssistantUi = /(?:`{3,}|~{3,})[ \t]*a2ui(?=$|[ \t\r\n])/i
const maybeCanvasFence = /(?:`{3,}|~{3,})[ \t]*(?:canvas|yss-canvas|html-canvas|html[ \t]+[^\r\n]*(?:canvas|yss-canvas|preview|(?:id|title|summary)\s*=))/i

export const assistantUiUnavailable = '此回复未提供可阅读的界面内容。可继续请 Agent 用文字说明。'
export const canvasSuppressedUnavailable = '此回复包含已按纯文字要求隐藏的画布内容，未提供额外正文说明。可继续请助手用文字补充。'

const CANVAS_PRIMARY_LANGS = new Set(['canvas', 'yss-canvas', 'html-canvas'])
const HTML_CANVAS_FLAG_RE = /(?:^|\s)(?:canvas|yss-canvas|preview)(?=\s|$)|(?:^|\s)(?:id|title|summary)\s*=/iu
const ATTR_PAIR_RE = /\b(id|title|summary)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/giu

export const MAX_LIVE_CANVAS_HTML_BYTES = 256 * 1024
export const MAX_LIVE_CANVASES_PER_ROUND = 4

function stripNegatedPlainText(prompt: string): string {
  return prompt
    .replace(/(?:不要|别|不用|不能|勿|无需)\s*(?:只|仅)?(?:用|要|以)?\s*(?:纯)?(?:文字|文本)(?:回答|说明|回复)?/gu, '')
    .replace(/\b(?:not|avoid|don't use|do not use)\s+(?:only\s+)?(?:plain[ -]text|text[ -]only)\b/giu, '')
}

/** True when the user explicitly requests plain text only (highest priority; suppresses both Layer-1 A2UI and Layer-2 Canvas). */
export function wantsPlainTextOnly(prompt?: string | null): boolean {
  if (!prompt) return false
  const request = stripNegatedPlainText(prompt)
  return /(?:用|要|只|请|输出|回复|提供|返回|显示|展示)\s*纯(?:文字|文本)|纯(?:文字|文本)(?:回答|说明|回复|格式|比较|总结|概括)|(?:只|仅)(?:用|要|需|限)?(?:文字|文本)|(?:用|以)(?:文字|文本)(?:回答|说明|回复)|\b(?:plain[ -]text(?: only)?|text[ -]only|only(?: use)? text)\b/iu.test(request)
    || /^纯(?:文字|文本)(?:比较|总结|概括|[。！!\s]|$)/u.test(request.trim())
    || /(?:不要|不用|别用)(?:任何)?(?:交互)?卡片\s*(?:和|与|或|、)\s*画布/iu.test(request)
    || /\bno\s+cards?\s*(?:or|and)\s*canvas\b/iu.test(request)
}

/** True when Layer-1 A2UI cards should be hidden (plain text only OR single-side "no cards"). */
export function wantsPlainAssistantReply(prompt?: string | null): boolean {
  if (!prompt) return false
  if (wantsPlainTextOnly(prompt)) return true
  const request = stripNegatedPlainText(prompt)
  return /(?:不要|别用|不使用|不用|别生成|无需)(?:任何)?(?:交互)?卡片|\bno\s+(?:ui|cards?)\b/iu.test(request)
}

/** True when Layer-2 Canvas should be hidden (plain text only OR single-side "no canvas"). */
export function wantsNoCanvasReply(prompt?: string | null): boolean {
  if (!prompt) return false
  if (wantsPlainTextOnly(prompt)) return true
  return /(?:不要|别用|不使用|不用|别做|别生成|不要生成|无需)(?:任何)?(?:预览|交互)?画布|\b(?:no|without|skip)\s+canvas\b/iu.test(prompt)
}

/** True when the user explicitly asks to create/update a canvas (resets manual-close auto-open suppression per RQ-VIZ-02). */
export function explicitlyRequestsCanvas(prompt?: string | null): boolean {
  if (!prompt || wantsNoCanvasReply(prompt)) return false
  return /(?:画布|看板|仪表盘|交互页|交互原型|可视化页|html\s*(?:看板|页面|画布|原型|演示|图表)|canvas|dashboard|interactive\s+(?:view|page|board|prototype))/iu.test(prompt)
}

export interface CanvasFenceInfo {
  lang: string
  id: string | null
  title: string | null
  summary: string | null
}

export function parseCanvasFenceInfo(rawInfo: string): CanvasFenceInfo | null {
  const info = rawInfo.trim()
  if (!info) return null
  const firstSpace = info.search(/\s/)
  const lang = (firstSpace >= 0 ? info.slice(0, firstSpace) : info).toLowerCase()
  const rest = firstSpace >= 0 ? info.slice(firstSpace + 1).trim() : ''
  const isPrimary = CANVAS_PRIMARY_LANGS.has(lang)
  const isAnnotatedHtml = lang === 'html' && HTML_CANVAS_FLAG_RE.test(rest)
  if (!isPrimary && !isAnnotatedHtml) return null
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
  return { lang, id, title, summary }
}

export function sanitizeCanvasLogicalId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return normalized.length > 0 ? normalized : null
}

export function extractCanvasCommentMeta(html: string): { id: string | null; title: string | null; summary: string | null } {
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

export function extractCanvasHtmlTitle(html: string): string | null {
  const titleMatch = html.match(/<title[^>]*>([^<]{1,160})<\/title>/iu)
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim()
  const h1Match = html.match(/<h1[^>]*>([^<]{1,160})<\/h1>/iu)
  if (h1Match?.[1]?.trim()) return h1Match[1].trim()
  return null
}

export function scanCanvasExternalResources(html: string): { blockedExternalCount: number; blockedExternalReasons: string[] } {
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
  return { blockedExternalCount: count, blockedExternalReasons: [...reasons] }
}

// Suppress protocol text in the plain view and during the lazy Markdown renderer's fallback.
export function withoutAssistantUi(text: string, streaming: boolean) {
  if (!maybeAssistantUi.test(text)) return text
  const lines = text.split(/\r\n?|\n/)
  let end = 0
  const readable: string[] = []
  for (const token of fenceParser.parse(text, {})) {
    if (token.type !== 'fence' || !/^a2ui(?:\s|$)/i.test(token.info.trim()) || !token.map) continue
    readable.push(lines.slice(end, token.map[0]).join('\n'))
    end = token.map[1]
  }
  if (!end) return text
  readable.push(lines.slice(end).join('\n'))
  return readable.join('\n\n').trim() || (streaming ? '' : assistantUiUnavailable)
}

/** Suppress canvas fences when plain-text or "no canvas" is requested; returns readable fallback when empty (AC-03). */
export function withoutCanvasBlocks(text: string, streaming: boolean) {
  if (!maybeCanvasFence.test(text)) return text
  const lines = text.split(/\r\n?|\n/)
  let end = 0
  const readable: string[] = []
  for (const token of fenceParser.parse(text, {})) {
    if (token.type !== 'fence' || !parseCanvasFenceInfo(token.info) || !token.map) continue
    readable.push(lines.slice(end, token.map[0]).join('\n'))
    end = token.map[1]
  }
  if (!end) return text
  readable.push(lines.slice(end).join('\n'))
  return readable.join('\n\n').trim() || (streaming ? '' : canvasSuppressedUnavailable)
}

export function plainAssistantUiContent(text: string) {
  // A completed reply containing just one fenced card can still supply readable labels and evidence.
  const block = /^(?:[ \t]*\r?\n)* {0,3}(`{3,}|~{3,})[ \t]*a2ui[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}(`{3,}|~{3,})[ \t\r\n]*$/i.exec(text)
  if (!block || block[1][0] !== block[3][0] || block[1].length > block[3].length) return
  return block[2]
}
