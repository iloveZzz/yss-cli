interface TextPart {
  node: Text
  offset: number
}

interface TextRun {
  text: string
  parts: TextPart[]
  preserveWhitespace: boolean
  label?: string
}

interface ReaderHit {
  range: Range
  label?: string
}

const contentSelector = '[data-reader-find-content]'
const blockSelector = 'p,h1,h2,h3,h4,h5,h6,li,td,th,pre,blockquote,div,[data-reader-find-row]'
const skipSelector = '[hidden],[aria-hidden="true"],[data-reader-find-ignore],script,style,svg'
const rowLabels: Record<string, string> = { add: '新增行', remove: '删除行', context: '上下文行' }

export function readerText(scope: HTMLElement): TextRun[] {
  const runs: TextRun[] = []
  for (const content of scope.querySelectorAll<HTMLElement>(contentSelector)) {
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (!(node instanceof Element) || node.tagName === 'BR') return NodeFilter.FILTER_ACCEPT
        return node.matches(skipSelector) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
      },
    })
    let block: Element | null = null
    let run: TextRun | undefined
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!(node instanceof Text)) {
        run = undefined
        continue
      }
      const parent = node.parentElement
      if (!parent) continue
      const nextBlock = parent.closest(blockSelector) ?? content
      if (!run || block !== nextBlock) {
        const row = parent.closest<HTMLElement>('[data-reader-find-row]')
        const kind = row?.dataset.kind
        run = {
          text: '',
          parts: [],
          preserveWhitespace: !!parent.closest('pre,[data-reader-find-row]'),
          label: (kind && rowLabels[kind]) || content.dataset.readerFindContent || undefined,
        }
        runs.push(run)
        block = nextBlock
      }
      run.parts.push({ node, offset: run.text.length })
      run.text += node.data
    }
  }
  return runs
}

export function readerHits(runs: TextRun[], query: string): ReaderHit[] {
  if (!query.trim()) return []
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const exact = new RegExp(literal, 'giu')
  // HTML collapses ASCII whitespace within prose, while source and diff views keep it.
  const prose = new RegExp(literal.trim().replace(/[ \t\r\n\f]+/g, '[ \\t\\r\\n\\f]+'), 'giu')
  const hits: ReaderHit[] = []
  for (const { text, parts, label, preserveWhitespace } of runs) {
    let startPart = 0
    let endPart = 0
    for (const match of text.matchAll(preserveWhitespace ? exact : prose)) {
      const start = match.index
      const end = start + match[0].length
      while (parts[startPart + 1]?.offset <= start) startPart++
      endPart = Math.max(startPart, endPart)
      while (parts[endPart + 1]?.offset < end) endPart++
      const range = new Range()
      range.setStart(parts[startPart].node, start - parts[startPart].offset)
      range.setEnd(parts[endPart].node, end - parts[endPart].offset)
      hits.push({ range, label })
    }
  }
  return hits
}

function scrollports(range: Range, clipping = false) {
  const ports: { element: Element; x: boolean; y: boolean }[] = []
  const overflow = clipping ? /^(auto|scroll|hidden|clip)$/ : /^(auto|scroll)$/
  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    if (element === document.scrollingElement || element === document.body) continue
    const { overflowX, overflowY } = getComputedStyle(element)
    const x = overflow.test(overflowX) && (clipping || element.scrollWidth > element.clientWidth)
    const y = overflow.test(overflowY) && (clipping || element.scrollHeight > element.clientHeight)
    if (x || y) ports.push({ element, x, y })
  }
  if (document.scrollingElement) ports.push({ element: document.scrollingElement, x: true, y: true })
  return ports
}

function portBounds(element: Element, range: Range) {
  if (element === document.scrollingElement) {
    return new DOMRect(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight)
  }
  const rect = element.getBoundingClientRect()
  let left = rect.left + element.clientLeft
  let top = rect.top + element.clientTop
  let right = left + element.clientWidth
  const bottom = top + element.clientHeight
  if (element.matches('.document-table-scroll')) {
    const cell = range.startContainer.parentElement?.closest<HTMLTableCellElement>('th,td')
    const table = cell?.closest('table')
    const header = table?.tHead?.rows[0]?.cells[0]
    if (cell && !cell.closest('thead') && header && getComputedStyle(header).position === 'sticky') {
      top = Math.min(bottom, Math.max(top, header.getBoundingClientRect().bottom))
    }
    const leading = cell?.parentElement?.firstElementChild
    if (cell && leading && leading !== cell && table?.classList.contains('document-table-identifiers')) {
      const style = getComputedStyle(leading)
      if (style.position === 'sticky' && style.insetInlineStart !== 'auto') {
        const pinned = leading.getBoundingClientRect()
        if (style.direction === 'rtl') right = Math.max(left, Math.min(right, pinned.left))
        else left = Math.min(right, Math.max(left, pinned.right))
      }
    }
  }
  return new DOMRect(left, top, right - left, bottom - top)
}

export function revealReaderHit(range: Range) {
  for (const { element, x, y } of scrollports(range)) {
    const hit = range.getClientRects()[0]
    if (!hit) return
    const bounds = portBounds(element, range)
    const dx = x && (hit.left < bounds.left || hit.right > bounds.right)
      ? (hit.left + hit.right - bounds.left - bounds.right) / 2
      : 0
    const dy = y && (hit.top < bounds.top + 12 || hit.bottom > bounds.bottom - 12)
      ? (hit.top + hit.bottom - bounds.top - bounds.bottom) / 2
      : 0
    if (dx || dy) element.scrollBy({ left: dx, top: dy, behavior: 'instant' })
  }
}

// Used by webviews without CSS Highlights. Clip the overlay to the same scrollports as the text.
export function visibleHitRects(range: Range): DOMRect[] {
  const width = document.documentElement.clientWidth
  const height = document.documentElement.clientHeight
  const rects = Array.from(range.getClientRects())
    .filter((rect) => rect.bottom > 0 && rect.top < height && rect.right > 0 && rect.left < width)
  if (!rects.length) return []
  const clips = scrollports(range, true).map(({ element, x, y }) => ({ bounds: portBounds(element, range), x, y }))
  return rects.flatMap((rect) => {
    let { left, top, right, bottom } = rect
    for (const { bounds, x, y } of clips) {
      if (x) {
        left = Math.max(left, bounds.left)
        right = Math.min(right, bounds.right)
      }
      if (y) {
        top = Math.max(top, bounds.top)
        bottom = Math.min(bottom, bounds.bottom)
      }
    }
    return right > left && bottom > top ? [new DOMRect(left, top, right - left, bottom - top)] : []
  })
}
