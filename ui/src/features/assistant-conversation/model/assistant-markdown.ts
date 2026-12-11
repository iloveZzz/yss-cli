import { getMarkdown, parseMarkdownToStructure, type CodeBlockNode, type ParsedNode } from 'stream-markdown-parser'
import type { AssistantCitation } from '@/services/workbench-platform'
import {
  citationToken, installAssistantCitationRules, needsAssistantCitationRules,
  type AssistantCitationRenderState,
} from '@/domains/markdown'
import { isRelativeLink, isWebLink } from '@/domains/markdown'
import { renderAssistantMarkdownFallback } from './assistant-markdown-fallback'
import { parseCanvasFenceInfo, withoutAssistantUi, withoutCanvasBlocks, type CanvasFenceInfo } from './assistant-ui-markdown'

export const assistantMarkdownScope = 'yss-assistant-markdown'
const richFenceOpening = /(?:^|[\r\n]) {0,3}(?:`{3,}|~{3,})[ \t]*(?:mermaid|chart|a2ui|canvas|yss-canvas|html-canvas|html[ \t]+[^\r\n]*(?:canvas|yss-canvas|preview|(?:id|title|summary)\s*=))(?=$|[ \t\r\n])/i
const docWideSyntaxPattern = /^ {0,3}(?:\$\$|\\\[)|\[\^|^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m
const fenceOpenPattern = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/
const blankLinePattern = /^[ \t]*$/
const continuationLinePattern = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|\|)/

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

/**
 * Find the latest blank-line boundary where all prior blocks (including fenced
 * code/mermaid/canvas/a2ui blocks) are cleanly closed. Inspired by T3 Code's
 * `splitMarkdownBlocks`: freezing completed blocks avoids O(N^2) re-parsing
 * during long streaming replies even when rich fences are present.
 */
function findSafeStablePrefixSplit(text: string): { offset: number; lineOffset: number } | null {
  if (text.length < 240 || text.includes('\r') || docWideSyntaxPattern.test(text)) return null
  const lines = text.split('\n')
  if (lines.length < 4) return null

  let fenceChar = ''
  let fenceLen = 0
  let afterBlank = false
  let charOffset = 0
  let lastSafeOffset = -1
  let lastSafeLine = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const nextCharOffset = charOffset + line.length + (i < lines.length - 1 ? 1 : 0)

    if (fenceLen > 0) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (closeMatch?.[1] && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
      charOffset = nextCharOffset
      afterBlank = false
      continue
    }

    if (blankLinePattern.test(line)) {
      afterBlank = true
      charOffset = nextCharOffset
      continue
    }

    if (afterBlank && !continuationLinePattern.test(line) && i < lines.length - 1) {
      lastSafeOffset = charOffset
      lastSafeLine = i
    }
    afterBlank = false

    const openMatch = fenceOpenPattern.exec(line)
    if (openMatch?.[1]) {
      fenceChar = openMatch[1][0]!
      fenceLen = openMatch[1].length
    }
    charOffset = nextCharOffset
  }

  if (lastSafeOffset <= 0 || lastSafeOffset >= text.length) return null
  return { offset: lastSafeOffset, lineOffset: lastSafeLine }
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

  // Streaming stable prefix cache so only the active tail block re-parses per frame.
  let stableCache: {
    prefix: string
    allowAssistantUi: boolean
    allowCanvas: boolean
    nodes: ParsedNode[]
    canvasCount: number
  } | undefined

  function createParser(withRules: boolean) {
    const md = getMarkdown(withRules ? `${id}-citations` : id, {
      ...parserOptions,
      apply: withRules ? [parser => installAssistantCitationRules(parser, () => citationState)] : undefined,
    })
    // Only the application’s verified citation rule may turn a reference into a button.
    md.inline.ruler.disable('reference')
    return md
  }

  function decorateRichFences(
    parsed: ParsedNode[],
    sourceText: string,
    streaming: boolean,
    allowAssistantUi: boolean,
    allowCanvas: boolean,
    startCanvasIndex: number,
    lineOffset = 0,
  ): { nodes: ParsedNode[]; nextCanvasIndex: number } {
    let lines: string[] | undefined
    let canvasIndex = startCanvasIndex
    const nodes = parsed.map((node) => {
      if (node.type !== 'code_block') return node
      const fence = node as CodeBlockNode
      const language = fence.language.trim().split(/\s+/, 1)[0]?.toLowerCase()
      if (allowAssistantUi && fence.language.trim().toLowerCase() === 'a2ui') {
        lines ??= sourceText.split(/\r\n?|\n/)
        const closesAtEof = hasClosedFence(fence, lines, false)
        const closed = closesAtEof && (!streaming || (fence.sourceMap?.endLine ?? lines.length) < lines.length)
        const shiftedSourceMap = fence.sourceMap && lineOffset > 0
          ? { startLine: fence.sourceMap.startLine + lineOffset, endLine: fence.sourceMap.endLine + lineOffset }
          : fence.sourceMap
        const assistantUiFence: AssistantFenceNode = closed
          ? { ...fence, sourceMap: shiftedSourceMap, closedRichFence: 'a2ui' }
          : { ...fence, sourceMap: shiftedSourceMap, loading: streaming, assistantUiClosesAtEof: closesAtEof }
        return assistantUiFence
      }
      if (allowCanvas) {
        lines ??= sourceText.split(/\r\n?|\n/)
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
      if (!hasClosedFence(fence, lines ??= sourceText.split(/\r\n?|\n/), streaming)) return node
      let closed = closedFences.get(node)
      if (!closed) {
        closed = { ...fence, closedRichFence: language }
        closedFences.set(node, closed)
      }
      return closed
    })
    return { nodes, nextCanvasIndex: canvasIndex }
  }

  return (
    text: string,
    streaming: boolean,
    pending: boolean,
    candidates: AssistantCitation[],
    allowAssistantUi = false,
    allowCanvas = false,
  ): AssistantMarkdownResult => {
    if (!text) {
      stableCache = undefined
      return { nodes: [], sources: [] }
    }
    const useCitationRules = candidates.length > 0 || needsAssistantCitationRules(text, pending)
    const sanitizeFallbackText = (raw: string) => {
      let next = allowAssistantUi ? withoutAssistantUi(raw, streaming) : raw
      if (allowCanvas) next = withoutCanvasBlocks(next, streaming)
      return next
    }

    try {
      citationState = useCitationRules ? { pending, verified: new Map(candidates.map(item => [item.marker, item.number])) } : undefined
      const md = useCitationRules ? (withCitations ??= createParser(true)) : (plain ??= createParser(false))

      // Fast incremental path while streaming without document-wide citation rules:
      // cache completed prefix blocks and only re-parse the active tail block.
      if (streaming && !useCitationRules) {
        const split = findSafeStablePrefixSplit(text)
        if (split) {
          const prefix = text.slice(0, split.offset)
          const tail = text.slice(split.offset)
          if (
            !stableCache
            || stableCache.prefix !== prefix
            || stableCache.allowAssistantUi !== allowAssistantUi
            || stableCache.allowCanvas !== allowCanvas
          ) {
            const prefixHasRich = richFenceOpening.test(prefix)
            const parsedPrefix = parseMarkdownToStructure(prefix, md, {
              final: true,
              streamParse: 'auto',
              includeSourceMap: prefixHasRich,
              reuseStableTopLevelNodes: false,
              validateLink: (url: string) => isWebLink(url) || isControlledAssistantImageUrl(url),
            })
            const decoratedPrefix = prefixHasRich
              ? decorateRichFences(parsedPrefix, prefix, false, allowAssistantUi, allowCanvas, 0, 0)
              : { nodes: parsedPrefix, nextCanvasIndex: 0 }
            stableCache = {
              prefix,
              allowAssistantUi,
              allowCanvas,
              nodes: decoratedPrefix.nodes,
              canvasCount: decoratedPrefix.nextCanvasIndex,
            }
          }

          const tailHasRich = richFenceOpening.test(tail)
          const parsedTail = parseMarkdownToStructure(tail, md, {
            final: false,
            streamParse: 'auto',
            includeSourceMap: tailHasRich,
            reuseStableTopLevelNodes: !tailHasRich,
            validateLink: (url: string) => isWebLink(url) || isControlledAssistantImageUrl(url),
          })
          const decoratedTail = tailHasRich
            ? decorateRichFences(parsedTail, tail, true, allowAssistantUi, allowCanvas, stableCache.canvasCount, split.lineOffset)
            : { nodes: parsedTail, nextCanvasIndex: stableCache.canvasCount }
          return {
            nodes: [...stableCache.nodes, ...decoratedTail.nodes],
            sources: [],
          }
        }
      } else {
        stableCache = undefined
      }

      const includeSourceMap = richFenceOpening.test(text)
      const parsed = parseMarkdownToStructure(text, md, {
        final: !streaming,
        streamParse: useCitationRules ? false : 'auto',
        includeSourceMap,
        reuseStableTopLevelNodes: streaming && !useCitationRules && !includeSourceMap,
        validateLink: (url: string) => isWebLink(url) || isControlledAssistantImageUrl(url),
      })
      const visible = candidates.length ? shownCitations(parsed) : undefined
      if (visible) {
        const counts = new Map<number, number>()
        const fallback = renderAssistantMarkdownFallback(id, sanitizeFallbackText(text), pending, candidates, counts)
        if (visible.size !== counts.size || [...counts].some(([number, count]) => visible.get(number) !== count)) return fallback
      }

      const nodes = includeSourceMap
        ? decorateRichFences(parsed, text, streaming, allowAssistantUi, allowCanvas, 0, 0).nodes
        : parsed
      return { nodes, sources: visible ? candidates.filter(source => visible.has(source.number)) : [] }
    } catch {
      return renderAssistantMarkdownFallback(id, sanitizeFallbackText(text), pending, candidates)
    } finally {
      citationState = undefined
    }
  }
}
