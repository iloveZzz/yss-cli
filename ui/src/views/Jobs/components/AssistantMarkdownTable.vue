<script setup lang="ts">
import { ArrowLeftRight, CheckCircle2, CircleDot, XCircle } from '@lucide/vue'
import { useResizeObserver } from '@vueuse/core'
import { MarkdownRender } from 'markstream-vue'
import type { ParsedNode, TableNode } from 'stream-markdown-parser'
import { computed, shallowRef, useTemplateRef } from 'vue'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { assistantMarkdownScope } from '../schemas/assistant-markdown'

type ComparisonMarker = 'yes' | 'no' | 'partial'

const props = defineProps<{ node: TableNode }>()

const viewport = useTemplateRef<HTMLDivElement>('viewport')
const table = computed(() => viewport.value?.querySelector('table') ?? null)
const overflows = shallowRef(false)
const canScrollLeft = shallowRef(false)
const canScrollRight = shallowRef(false)

function extractPlainText(nodes: readonly ParsedNode[] | undefined): string {
  if (!Array.isArray(nodes)) return ''
  let out = ''
  for (const item of nodes) {
    if (!item || typeof item !== 'object') continue
    if ('content' in item && typeof item.content === 'string') out += item.content
    else if ('text' in item && typeof item.text === 'string') out += item.text
    if ('children' in item && Array.isArray(item.children)) {
      out += extractPlainText(item.children as ParsedNode[])
    }
  }
  return out
}

const YES_EXACT_RE = /^(?:✓|✔|✅|支持|具备|完整支持|原生支持|完全支持|已支持|推荐|是|有|yes|supported|full)$/iu
const YES_PREFIX_RE = /^(?:✓|✔|✅|支持|原生支持|完整支持|推荐)(?:[：:（(\s·—-]|$)/u
const NO_EXACT_RE = /^(?:✗|✘|✕|❌|不支持|不具备|无|暂无|未支持|缺失|不推荐|否|no|unsupported|none)$/iu
const NO_PREFIX_RE = /^(?:✗|✘|✕|❌|不支持|未支持|无支持|不推荐)(?:[：:（(\s·—-]|$)/u
const PARTIAL_EXACT_RE = /^(?:△|▲|⚠|⚠️|◐|部分|部分支持|有限|有限支持|受限|需配置|待定|可选|partial|limited)$/iu
const PARTIAL_PREFIX_RE = /^(?:△|▲|⚠|⚠️|◐|部分支持|有限支持|受限|需配置|有条件)(?:[：:（(\s·—-]|$)/u

const HEADER_COMPARISON_CUE_RE = /(?:方案|对比|比较|竞品|维度|特性|能力|优劣|选项|候选|模型|策略|模式|option|plan|approach|compare|comparison|feature|criteria)/iu

function classifyComparisonCell(raw: string): ComparisonMarker | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 140) return null
  // Guard: never misclassify plain numbers, dates, versions, or IDs.
  if (/^[-+]?\d+(?:[.,]\d+)?%?(?:\s*(?:ms|s|kb|mb|gb|元|项|条|个|次))?$/iu.test(trimmed)) return null
  if (NO_EXACT_RE.test(trimmed) || NO_PREFIX_RE.test(trimmed)) return 'no'
  if (PARTIAL_EXACT_RE.test(trimmed) || PARTIAL_PREFIX_RE.test(trimmed)) return 'partial'
  if (YES_EXACT_RE.test(trimmed) || YES_PREFIX_RE.test(trimmed)) return 'yes'
  return null
}

/**
 * Only treat as a structured comparison table when there are >= 3 columns, >= 2 rows, and
 * genuine comparison semantics (comparison header cues + marker cells, or >= 2 distinct marker cells).
 * Ordinary numeric/list tables remain completely unaltered (FR-02.2 / AC-04).
 */
const comparisonAnalysis = computed(() => {
  const headers = props.node.header.cells.map(cell => extractPlainText(cell.children).trim())
  const rows = props.node.rows
  if (headers.length < 3 || rows.length < 2) {
    return { isComparison: false, markers: [] as Array<Array<ComparisonMarker | null>> }
  }
  const hasHeaderCue = headers.some(h => HEADER_COMPARISON_CUE_RE.test(h))
  let markerCount = 0
  const distinctKinds = new Set<ComparisonMarker>()
  const markers = rows.map(row =>
    row.cells.map((cell, colIndex) => {
      if (colIndex === 0) return null
      const kind = classifyComparisonCell(extractPlainText(cell.children))
      if (kind) {
        markerCount += 1
        distinctKinds.add(kind)
      }
      return kind
    }),
  )
  const isComparison = (hasHeaderCue && markerCount >= 2) || (markerCount >= 3 && distinctKinds.size >= 2)
  return {
    isComparison,
    markers: isComparison ? markers : [],
  }
})

function markerLabel(marker: ComparisonMarker): string {
  if (marker === 'yes') return '支持'
  if (marker === 'no') return '不支持'
  return '部分支持'
}

function updateScrollHints() {
  const element = viewport.value
  if (!element) {
    overflows.value = false
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  const hasOverflow = element.scrollWidth > element.clientWidth + 1
  overflows.value = hasOverflow
  canScrollLeft.value = hasOverflow && element.scrollLeft > 2
  canScrollRight.value = hasOverflow && (element.scrollLeft + element.clientWidth) < (element.scrollWidth - 2)
}

function onKeydown(event: KeyboardEvent) {
  const element = viewport.value
  if (!element || !overflows.value) return
  if (event.key === 'ArrowRight') {
    element.scrollBy({ left: 120, behavior: 'auto' })
    event.preventDefault()
  } else if (event.key === 'ArrowLeft') {
    element.scrollBy({ left: -120, behavior: 'auto' })
    event.preventDefault()
  }
}

useResizeObserver([viewport, table], updateScrollHints)
</script>

<template>
  <div class="assistant-markdown-table" :class="{ 'is-comparison-table': comparisonAnalysis.isComparison }">
    <div v-if="overflows" class="assistant-table-hint" aria-hidden="true">
      <ArrowLeftRight :size="13" />
      横向滚动查看更多（聚焦后可用左右方向键）
    </div>
    <div
      class="assistant-table-frame"
      :class="{ 'can-scroll-left': canScrollLeft, 'can-scroll-right': canScrollRight }"
    >
      <div
        ref="viewport"
        data-slot="table-container"
        class="assistant-table-scroll"
        :class="{ 'assistant-simple-table': node.header.cells.length === 2 }"
        :role="overflows ? 'region' : undefined"
        :aria-label="overflows ? (comparisonAnalysis.isComparison ? '可横向滚动的方案对比表' : '可横向滚动的数据表格') : undefined"
        :tabindex="overflows ? 0 : undefined"
        @scroll="updateScrollHints"
        @keydown="onKeydown"
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                v-for="(cell, column) in node.header.cells"
                :key="column"
                scope="col"
                :class="{ 'comparison-dimension-head': comparisonAnalysis.isComparison && column === 0 }"
              >
                <MarkdownRender
                  :nodes="cell.children"
                  :custom-id="assistantMarkdownScope"
                  html-policy="escape"
                  render-as-fragment
                  dom-mode="minimal"
                  :typewriter="false"
                />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="(row, rowIndex) in node.rows" :key="rowIndex">
              <TableCell
                v-for="(cell, column) in row.cells"
                :key="column"
                class="align-top whitespace-normal"
                :class="{ 'comparison-dimension-cell': comparisonAnalysis.isComparison && column === 0 }"
              >
                <div
                  v-if="comparisonAnalysis.isComparison && comparisonAnalysis.markers[rowIndex]?.[column]"
                  class="comparison-cell-semantic"
                  :data-marker="comparisonAnalysis.markers[rowIndex]?.[column]"
                >
                  <span
                    class="comparison-badge"
                    :class="`marker-${comparisonAnalysis.markers[rowIndex]?.[column]}`"
                    :aria-label="markerLabel(comparisonAnalysis.markers[rowIndex]![column]!)"
                  >
                    <CheckCircle2 v-if="comparisonAnalysis.markers[rowIndex]?.[column] === 'yes'" :size="13" aria-hidden="true" />
                    <XCircle v-else-if="comparisonAnalysis.markers[rowIndex]?.[column] === 'no'" :size="13" aria-hidden="true" />
                    <CircleDot v-else :size="13" aria-hidden="true" />
                  </span>
                  <div class="comparison-cell-text">
                    <MarkdownRender
                      :nodes="cell.children"
                      :custom-id="assistantMarkdownScope"
                      html-policy="escape"
                      render-as-fragment
                      dom-mode="minimal"
                      :typewriter="false"
                    />
                  </div>
                </div>
                <MarkdownRender
                  v-else
                  :nodes="cell.children"
                  :custom-id="assistantMarkdownScope"
                  html-policy="escape"
                  render-as-fragment
                  dom-mode="minimal"
                  :typewriter="false"
                />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assistant-markdown-table { min-inline-size: 0; }
.assistant-table-hint {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  margin-block-end: 5px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  line-height: 1.4;
}
.assistant-table-frame {
  position: relative;
  min-inline-size: 0;
}
.assistant-table-frame.can-scroll-left::before,
.assistant-table-frame.can-scroll-right::after {
  content: '';
  position: absolute;
  inset-block: 1px;
  inline-size: 20px;
  pointer-events: none;
  z-index: 2;
}
.assistant-table-frame.can-scroll-left::before {
  inset-inline-start: 1px;
  border-start-start-radius: 7px;
  border-end-start-radius: 7px;
  background: linear-gradient(to right, rgba(24, 24, 27, 0.08), transparent);
}
.assistant-table-frame.can-scroll-right::after {
  inset-inline-end: 1px;
  border-start-end-radius: 7px;
  border-end-end-radius: 7px;
  background: linear-gradient(to left, rgba(24, 24, 27, 0.08), transparent);
}
@media (prefers-reduced-transparency: reduce) {
  .assistant-table-frame.can-scroll-left::before {
    inline-size: 4px;
    background: var(--color-border);
  }
  .assistant-table-frame.can-scroll-right::after {
    inline-size: 4px;
    background: var(--color-border);
  }
}
.comparison-dimension-head,
.comparison-dimension-cell {
  font-weight: 600;
  color: var(--color-foreground);
  background: color-mix(in srgb, var(--color-muted) 42%, var(--color-background));
}
.comparison-cell-semantic {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-inline-size: 0;
}
.comparison-cell-text {
  min-inline-size: 0;
  flex: 1 1 auto;
}
.comparison-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-block-start: 3px;
  inline-size: 18px;
  block-size: 18px;
  border-radius: 999px;
}
.comparison-badge.marker-yes {
  color: #166534;
  background: #dcfce7;
}
.comparison-badge.marker-no {
  color: #9f1239;
  background: #ffe4e6;
}
.comparison-badge.marker-partial {
  color: #92400e;
  background: #fef3c7;
}
</style>
