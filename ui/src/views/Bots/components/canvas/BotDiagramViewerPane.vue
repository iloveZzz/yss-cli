<script setup lang="ts">
import { Check, Code2, Copy, Eye, Maximize2, Minimize2, RotateCcw, Table2, X, ZoomIn, ZoomOut } from '@lucide/vue'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { renderMermaid } from '@/lib/renderMermaid'
import { parseAssistantChart } from '@/views/Jobs/components/assistantChartData'
import type { DiagramInspectTarget } from '@/views/Jobs/schemas/assistant-visual-host'

const AssistantChartPlot = defineAsyncComponent({
  loader: () => import('@/views/Jobs/components/AssistantChartPlot.vue'),
  timeout: 15_000,
})

const props = defineProps<{
  target: DiagramInspectTarget
  fullscreen: boolean
  drawerMode?: boolean
  returnLabel?: string
}>()

const emit = defineEmits<{
  'toggle-fullscreen': []
  close: []
}>()

const mode = ref<'visual' | 'data'>('visual')
const zoom = ref(1)
const svg = shallowRef('')
const mermaidError = shallowRef(false)
const copied = shallowRef(false)
const closeButtonRef = useTemplateRef<{ $el?: HTMLElement }>('closeButtonRef')
let copyTimer: ReturnType<typeof setTimeout> | undefined

const parsedChart = computed(() => props.target.kind === 'chart' ? parseAssistantChart(props.target.code) : null)

watch(
  () => [props.target.kind, props.target.code] as const,
  async ([kind, code], _prev, onCleanup) => {
    mode.value = 'visual'
    zoom.value = 1
    svg.value = ''
    mermaidError.value = false
    if (kind !== 'mermaid') return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const rendered = await renderMermaid(code, controller.signal, { allowEmbeddedResources: false })
      if (!controller.signal.aborted) svg.value = rendered
    } catch {
      if (!controller.signal.aborted) mermaidError.value = true
    }
  },
  { immediate: true },
)

function zoomIn() {
  zoom.value = Math.min(2.5, Math.round((zoom.value + 0.25) * 100) / 100)
}
function zoomOut() {
  zoom.value = Math.max(0.5, Math.round((zoom.value - 0.25) * 100) / 100)
}
function resetZoom() {
  zoom.value = 1
}

async function copySource() {
  try {
    await navigator.clipboard.writeText(props.target.code)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied.value = false }, 2000)
  } catch {
    // Ignore clipboard unavailability.
  }
}

function focusHeader() {
  closeButtonRef.value?.$el?.focus({ preventScroll: true })
}

onBeforeUnmount(() => clearTimeout(copyTimer))
defineExpose({ focusHeader })
</script>

<template>
  <section
    class="bot-diagram-pane"
    :class="{ 'is-fullscreen': fullscreen, 'is-drawer': drawerMode }"
    aria-label="图表与图解大图检视器"
  >
    <header class="bot-diagram-header">
      <div class="bot-diagram-title-group">
        <span class="bot-diagram-kind">{{ target.kind === 'chart' ? '图表' : 'Mermaid 图解' }}</span>
        <h2 class="bot-diagram-title truncate" :title="target.title">{{ target.title }}</h2>
      </div>
      <div class="bot-diagram-controls">
        <div v-if="mode === 'visual'" class="bot-diagram-zoom" role="group" aria-label="缩放控制">
          <Button type="button" size="sm" variant="ghost" class="h-7 px-1.5" aria-label="缩小" @click="zoomOut">
            <ZoomOut :size="14" aria-hidden="true" />
          </Button>
          <span class="bot-diagram-zoom-val tabular-nums">{{ Math.round(zoom * 100) }}%</span>
          <Button type="button" size="sm" variant="ghost" class="h-7 px-1.5" aria-label="放大" @click="zoomIn">
            <ZoomIn :size="14" aria-hidden="true" />
          </Button>
          <Button type="button" size="sm" variant="ghost" class="h-7 px-1.5" aria-label="重置适应" title="恢复 100%" @click="resetZoom">
            <RotateCcw :size="13" aria-hidden="true" />
          </Button>
        </div>

        <div class="bot-diagram-segmented" role="tablist" aria-label="检视视图切换">
          <button type="button" role="tab" :aria-selected="mode === 'visual'" :data-active="mode === 'visual' || undefined" @click="mode = 'visual'">
            <Eye :size="13" aria-hidden="true" />
            <span>视图</span>
          </button>
          <button type="button" role="tab" :aria-selected="mode === 'data'" :data-active="mode === 'data' || undefined" @click="mode = 'data'">
            <Table2 v-if="target.kind === 'chart'" :size="13" aria-hidden="true" />
            <Code2 v-else :size="13" aria-hidden="true" />
            <span>{{ target.kind === 'chart' ? '数据表' : '源码' }}</span>
          </button>
        </div>

        <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" @click="copySource">
          <Check v-if="copied" :size="13" aria-hidden="true" />
          <Copy v-else :size="13" aria-hidden="true" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </Button>

        <Button
          v-if="!drawerMode"
          type="button"
          size="sm"
          variant="ghost"
          :aria-label="fullscreen ? '退出全屏' : '全屏检视'"
          @click="emit('toggle-fullscreen')"
        >
          <Minimize2 v-if="fullscreen" :size="14" aria-hidden="true" />
          <Maximize2 v-else :size="14" aria-hidden="true" />
          <span v-if="fullscreen">退出全屏</span>
        </Button>

        <Button
          ref="closeButtonRef"
          type="button"
          size="sm"
          variant="ghost"
          :aria-label="returnLabel || '关闭大图检视'"
          @click="emit('close')"
        >
          <X :size="15" aria-hidden="true" />
          <span v-if="returnLabel">{{ returnLabel }}</span>
        </Button>
      </div>
    </header>

    <div v-if="mode === 'visual'" class="bot-diagram-stage" tabindex="0" role="region" aria-label="放大视图内容">
      <div
        v-if="target.kind === 'chart' && parsedChart"
        class="bot-diagram-scaled-chart"
        :style="{ transform: `scale(${zoom})`, transformOrigin: 'top left', width: `${100 / zoom}%` }"
      >
        <AssistantChartPlot :chart="parsedChart" />
      </div>
      <div
        v-else-if="target.kind === 'mermaid' && svg"
        class="bot-diagram-scaled-mermaid"
        :style="{ transform: `scale(${zoom})`, transformOrigin: 'top left' }"
        v-html="svg"
      />
      <p v-else-if="mermaidError" class="bot-diagram-notice" role="alert">
        Mermaid 图解语法解析失败或包含受限外部资源，请切至「源码」视图查看原文。
      </p>
      <p v-else class="bot-diagram-notice" role="status">正在渲染大图…</p>
    </div>

    <div v-else class="bot-diagram-data-stage" tabindex="0">
      <Table v-if="target.kind === 'chart' && parsedChart" scrollable :scroll-label="`${parsedChart.title}数据表`">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">项目</TableHead>
            <TableHead scope="col" class="text-right">数值<span v-if="parsedChart.unit">（{{ parsedChart.unit }}）</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="(point, idx) in parsedChart.data" :key="idx">
            <TableCell>{{ point.label }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ point.value }}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <pre v-else class="bot-diagram-source"><code>{{ target.code }}</code></pre>
    </div>
  </section>
</template>

<style scoped>
.bot-diagram-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--color-background, #ffffff);
  border-inline-start: 1px solid var(--color-border, #e4e4e7);
}
.bot-diagram-pane.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 60;
  border: 0;
}
.bot-diagram-pane.is-drawer {
  border-inline-start: 0;
}
.bot-diagram-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-block-end: 1px solid var(--color-border, #e4e4e7);
  background: var(--color-background, #ffffff);
}
.bot-diagram-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-inline-size: 0;
  flex: 1 1 160px;
}
.bot-diagram-kind {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--color-muted, #f4f4f5);
  color: var(--color-muted-foreground, #52525b);
  font-size: 11px;
  font-weight: 600;
}
.bot-diagram-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  color: var(--color-foreground, #18181b);
}
.bot-diagram-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bot-diagram-zoom {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: 1px solid var(--color-border, #e4e4e7);
  border-radius: 8px;
  padding: 1px 2px;
}
.bot-diagram-zoom-val {
  min-inline-size: 38px;
  text-align: center;
  font-size: 11.5px;
  color: var(--color-muted-foreground, #52525b);
}
.bot-diagram-segmented {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--color-muted, #f4f4f5);
  border: 1px solid var(--color-border, #e4e4e7);
}
.bot-diagram-segmented button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-muted-foreground, #52525b);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.bot-diagram-segmented button[data-active='true'] {
  background: var(--color-background, #ffffff);
  color: var(--color-foreground, #18181b);
  font-weight: 600;
}
.bot-diagram-stage {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  padding: 20px;
  background: #f8f9fb;
}
.bot-diagram-scaled-chart {
  --assistant-chart-plot-height: 340px;
  min-height: 340px;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--color-border, #e4e4e7);
  background: #ffffff;
}
.bot-diagram-scaled-mermaid {
  display: inline-block;
  min-width: 100%;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--color-border, #e4e4e7);
  background: #ffffff;
}
.bot-diagram-scaled-mermaid :deep(svg) {
  display: block;
  max-width: none;
  height: auto;
}
.bot-diagram-data-stage {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  background: #ffffff;
}
.bot-diagram-source {
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  background: var(--color-muted, #f4f4f5);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
  overflow: auto;
}
.bot-diagram-notice {
  font-size: 13px;
  color: var(--color-muted-foreground, #52525b);
}
</style>
