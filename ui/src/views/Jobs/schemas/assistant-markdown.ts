import { getMarkdown, parseMarkdownToStructure, type CodeBlockNode, type ParsedNode } from 'stream-markdown-parser'
import type { AssistantCitation } from '@/services/workbench-platform'
import {
  citationToken, installAssistantCitationRules, needsAssistantCitationRules,
  type AssistantCitationRenderState,
} from '../../SpecDetail/schemas/assistant-citation-markdown'
import { isRelativeLink, isWebLink } from '../../SpecDetail/schemas/markdown'
import { renderAssistantMarkdownFallback } from './assistant-markdown-fallback'
import { parseCanvasFenceInfo, withoutAssistantUi, withoutCanvasBlocks, type CanvasFenceInfo } from './assistant-ui-markdown'

export const assistantMarkdownScope = 'yss-assistant-markdown'
const richFenceOpening = /(?:^|[\r\n]) {0,3}(?:`{3,}|~{3,})[ \t]*(?:mermaid|chart|a2ui|canvas|yss-canvas|html-canvas|html[ \t]+[^\r\n]*(?:canvas|yss-canvas|preview|(?:id|title|summary)\s*=))(?=$|[ \t\r\n])/i

export type AssistantMarkdownResult = { sources: AssistantCitation[] } & (
  { nodes: ParsedNode[]; html?: never } | { nodes?: never; html: string }
)

export interface AssistantCanvasFenceMeta extends CanvasFenceInfo {
  indexInRound: number
  closesAtEof: boolean
  closed: boolean
}

export interface AssistantFenceNode extends CodeBlockNode {
  closedRichFence?: 'mermaid' | 'chart' | 'a2ui' | 'canvas'
  assistantUiClosesAtEof?: boolean
  canvasFence?: AssistantCanvasFenceMeta
}

export function citationNumber(node: { type: string; meta?: unknown }): number | undefined {
  if (node.type !== citationToken || typeof node.meta !== 'object' || node.meta === null) return
  const number = 'number' in node.meta ? node.meta.number : undefined
  if (typeof number === 'number' && Number.isInteger(number) && number >= 1 && number <= 12) return number
}

function shownCitations(nodes: readonly unknown[], counts = new Map<number, number>()): Map<number, number> {
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || !('type' in node) || typeof node.type !== 'string') continue
    if (node.type === 'link' || node.type === 'image' || node.type === 'inline_code' || node.type === 'code_block' ||
      node.type === 'html_inline' || node.type === 'html_block') continue
    const number = citationNumber({ type: node.type, meta: 'meta' in node ? node.meta : undefined })
    if (number !== undefined) counts.set(number, (counts.get(number) ?? 0) + 1)
    for (const key of ['children', 'items', 'rows', 'cells'] as const) {
      if (key in node) {
        const children = (node as Partial<Record<typeof key, unknown>>)[key]
        if (Array.isArray(children)) shownCitations(children, counts)
      }
    }
    if ('header' in node && node.header) shownCitations([node.header], counts)
    if ('term' in node && Array.isArray(node.term)) shownCitations(node.term, counts)
    if ('definition' in node && Array.isArray(node.definition)) shownCitations(node.definition, counts)
  }
  return counts
}

function hasClosedFence(node: CodeBlockNode, lines: string[], streaming: boolean): boolean {
  const range = node.sourceMap
  if (!range || range.endLine < range.startLine + 2 || (streaming && range.endLine >= lines.length)) return false
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(lines[range.startLine] ?? '')?.[1]
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[range.endLine - 1] ?? '')?.[1]
  return !!opening && !!closing && opening[0] === closing[0] && closing.length >= opening.length
}

function isControlledAssistantImageUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('yss-media://') || trimmed.startsWith('home-member://')) return true
  return isRelativeLink(trimmed)
}

export function createAssistantMarkdown(id: string) {
  const parserOptions = {
    markdownItOptions: { html: false, linkify: false, typographer: false },
    enableMath: true,
    enableContainers: false,
  }
  let plain: ReturnType<typeof getMarkdown> | undefined
  let withCitations: ReturnType<typeof getMarkdown> | undefined
  let citationState: AssistantCitationRenderState | undefined
  const closedFences = new WeakMap<ParsedNode, AssistantFenceNode>()

  function createParser(withRules: boolean) {
    const md = getMarkdown(withRules ? `${id}-citations` : id, {
      ...parserOptions,
      apply: withRules ? [parser => installAssistantCitationRules(parser, () => citationState)] : undefined,
    })
    // Only the application’s verified citation rule may turn a reference into a button.
    md.inline.ruler.disable('reference')
    return md
  }

  return (
    text: string,
    streaming: boolean,
    pending: boolean,
    candidates: AssistantCitation[],
    allowAssistantUi = false,
    allowCanvas = false,
  ): AssistantMarkdownResult => {
    if (!text) return { nodes: [], sources: [] }
    const useCitationRules = candidates.length > 0 || needsAssistantCitationRules(text, pending)
    const includeSourceMap = richFenceOpening.test(text)
    const sanitizeFallbackText = (raw: string) => {
      let next = allowAssistantUi ? withoutAssistantUi(raw, streaming) : raw
      if (allowCanvas) next = withoutCanvasBlocks(next, streaming)
      return next
    }

    try {
      citationState = useCitationRules ? { pending, verified: new Map(candidates.map(item => [item.marker, item.number])) } : undefined
      const md = useCitationRules ? (withCitations ??= createParser(true)) : (plain ??= createParser(false))
      const parsed = parseMarkdownToStructure(text, md, {
        final: !streaming, streamParse: useCitationRules ? false : 'auto',
        includeSourceMap, reuseStableTopLevelNodes: streaming && !useCitationRules && !includeSourceMap,
        validateLink: (url: string) => isWebLink(url) || isControlledAssistantImageUrl(url),
      })
      const visible = candidates.length ? shownCitations(parsed) : undefined
      if (visible) {
        const counts = new Map<number, number>()
        const fallback = renderAssistantMarkdownFallback(id, sanitizeFallbackText(text), pending, candidates, counts)
        if (visible.size !== counts.size || [...counts].some(([number, count]) => visible.get(number) !== count)) return fallback
      }

      let lines: string[] | undefined
      let canvasIndex = 0
      const nodes = includeSourceMap ? parsed.map((node) => {
        if (node.type !== 'code_block') return node
        const fence = node as CodeBlockNode
        const language = fence.language.trim().split(/\s+/, 1)[0]?.toLowerCase()
        if (allowAssistantUi && fence.language.trim().toLowerCase() === 'a2ui') {
          lines ??= text.split(/\r\n?|\n/)
          const closesAtEof = hasClosedFence(fence, lines, false)
          const closed = closesAtEof && (!streaming || (fence.sourceMap?.endLine ?? lines.length) < lines.length)
          const assistantUiFence: AssistantFenceNode = closed
            ? { ...fence, closedRichFence: 'a2ui' }
            : { ...fence, loading: streaming, assistantUiClosesAtEof: closesAtEof }
          return assistantUiFence
        }
        if (allowCanvas) {
          lines ??= text.split(/\r\n?|\n/)
          const startLine = fence.sourceMap?.startLine
          const openingLine = startLine !== undefined ? (lines[startLine] ?? '') : ''
          const rawInfoFromOpening = openingLine.replace(/^ {0,3}(?:`{3,}|~{3,})/, '').trim()
          const canvasInfo = parseCanvasFenceInfo(rawInfoFromOpening || fence.language)
          if (canvasInfo) {
            const closesAtEof = hasClosedFence(fence, lines, false)
            const closed = closesAtEof && (!streaming || (fence.sourceMap?.endLine ?? lines.length) < lines.length)
            const canvasNode: AssistantFenceNode = {
              ...fence,
              ...(closed ? { closedRichFence: 'canvas' as const } : { loading: streaming }),
              canvasFence: {
                ...canvasInfo,
                indexInRound: canvasIndex++,
                closesAtEof,
                closed,
              },
            }
            return canvasNode
          }
        }
        if (language !== 'mermaid' && language !== 'chart') return node
        if (!hasClosedFence(fence, lines ??= text.split(/\r\n?|\n/), streaming)) return node
        let closed = closedFences.get(node)
        if (!closed) {
          closed = { ...fence, closedRichFence: language }
          closedFences.set(node, closed)
        }
        return closed
      }) : parsed
      return { nodes, sources: visible ? candidates.filter(source => visible.has(source.number)) : [] }
    } catch {
      return renderAssistantMarkdownFallback(id, sanitizeFallbackText(text), pending, candidates)
    } finally {
      citationState = undefined
    }
  }
}
