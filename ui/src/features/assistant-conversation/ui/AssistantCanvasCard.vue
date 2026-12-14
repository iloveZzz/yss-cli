<script setup lang="ts">
import { isBotReport, parseBotReport } from '@yss/protocol/openui/bot-report'
import { AlertTriangle, CheckCircle2, Code2, ExternalLink, LayoutPanelTop, Loader2, ShieldAlert } from '@lucide/vue'
import { computed, inject, ref } from 'vue'
import { Button } from '@/components/ui/button'
import type { BotCanvasSnapshot } from '@/services/workbench-bots'
import type { AssistantCanvasFenceMeta } from '../model/assistant-markdown'
import {
  extractCanvasCommentMeta,
  extractCanvasHtmlTitle,
  MAX_LIVE_CANVAS_HTML_BYTES,
  MAX_LIVE_CANVASES_PER_ROUND,
  sanitizeCanvasLogicalId,
  scanCanvasExternalResources,
} from '../model/assistant-ui-markdown'
import { assistantCanvasContextKey, assistantVisualHostKey } from '../model/assistant-visual-host'

const props = defineProps<{
  code: string
  meta: AssistantCanvasFenceMeta
}>()

const visualHost = inject(assistantVisualHostKey, null)
const canvasCtx = inject(assistantCanvasContextKey, null)
const showSnippet = ref(false)

const matchedPersisted = computed<BotCanvasSnapshot | null>(() => {
  const list = canvasCtx?.roundCanvases ?? []
  if (!list.length) return null
  const byIndex = list.find(item => item.indexInRound === props.meta.indexInRound)
  if (byIndex) return byIndex
  const explicit = sanitizeCanvasLogicalId(props.meta.id)
  if (explicit) {
    const byLogical = list.find(item => item.logicalId === explicit)
    if (byLogical) return byLogical
  }
  return null
})

const isStreamingOpen = computed(() => {
  if (matchedPersisted.value) return false
  const closed = props.meta.closed || (props.meta.closesAtEof && !canvasCtx?.streaming)
  return !closed && Boolean(canvasCtx?.streaming)
})

const liveValidated = computed<BotCanvasSnapshot | null>(() => {
  if (matchedPersisted.value || isStreamingOpen.value) return null
  const trimmed = props.code.trim()
  const report = isBotReport(trimmed)
  const roundId = canvasCtx?.roundId || 'live'
  const commentMeta = extractCanvasCommentMeta(trimmed)
  const explicitId = sanitizeCanvasLogicalId(props.meta.id ?? commentMeta.id)
  const logicalId = explicitId ?? `canvas-${roundId.slice(0, 8)}-${props.meta.indexInRound + 1}`
  const title = (props.meta.title ?? commentMeta.title ?? (report ? 'OpenUI 报告' : extractCanvasHtmlTitle(trimmed)) ?? '未命名画布').slice(0, 120)
  const summary = (props.meta.summary ?? commentMeta.summary ?? (report ? '交互式分析报告' : '自包含离线交互画布快照')).slice(0, 240)
  const closed = props.meta.closed || (props.meta.closesAtEof && !canvasCtx?.streaming)
  const byteSize = new TextEncoder().encode(props.code).byteLength

  let status: BotCanvasSnapshot['status'] = 'ready'
  let reason: string | null = null
  if (!closed) {
    status = 'incomplete'
    reason = '画布在流式输出完成前中断，未形成完整文档，不进入沙箱执行也不占用版本号。'
  } else if (!trimmed) {
    status = 'invalid'
    reason = '画布内容为空，无法渲染预览。'
  } else if (props.code.includes('\0')) {
    status = 'invalid'
    reason = '画布包含非法空字符，已拒绝进入沙箱执行。'
  } else if (byteSize > MAX_LIVE_CANVAS_HTML_BYTES) {
    status = 'invalid'
    reason = `画布体积（${Math.ceil(byteSize / 1024)} KB）超出安全上限（256 KB），已拒绝进入沙箱执行。`
  } else if (!report && !/<[a-zA-Z][\w:-]*(?:\s[^>]*)?>/u.test(trimmed)) {
    status = 'invalid'
    reason = '画布内容缺少有效 HTML 结构，已拒绝进入沙箱执行。'
  } else if (props.meta.indexInRound >= MAX_LIVE_CANVASES_PER_ROUND) {
    status = 'invalid'
    reason = `超出单轮有效画布数量上限（每轮最多 ${MAX_LIVE_CANVASES_PER_ROUND} 个），本项已拒绝进入沙箱执行。`
  } else if (report) {
    reason = parseBotReport(trimmed).error
    if (reason) status = 'invalid'
  }

  const scan = status === 'ready' && !report ? scanCanvasExternalResources(trimmed) : { blockedExternalCount: 0, blockedExternalReasons: [] }
  const currentMax = canvasCtx?.latestVersionByLogical[logicalId] ?? 0
  const version = status === 'ready' ? currentMax + 1 : null

  return {
    id: `live:${roundId}:${props.meta.indexInRound}`,
    conversationId: '',
    roundId,
    roundIndex: 0,
    indexInRound: props.meta.indexInRound,
    logicalId,
    explicitLogicalId: explicitId !== null,
    title,
    summary,
    version,
    status,
    reason,
    assistantId: '',
    assistantName: canvasCtx?.assistantName || '助手',
    createdAt: new Date().toISOString(),
    html: status === 'ready' && !report ? trimmed : null,
    report: status === 'ready' && report ? trimmed : null,
    previewSnippet: status === 'ready' ? null : (trimmed.slice(0, 1200) || null),
    byteSize,
    blockedExternalCount: scan.blockedExternalCount,
    blockedExternalReasons: scan.blockedExternalReasons,
    inheritedFromBranch: false,
    sourceConversationId: null,
    liveInFlight: true,
  }
})

const snapshot = computed(() => matchedPersisted.value ?? liveValidated.value)

const displayTitle = computed(() => {
  if (snapshot.value) return snapshot.value.title
  if (isBotReport(props.code)) return props.meta.title ?? '正在生成报告…'
  const commentMeta = extractCanvasCommentMeta(props.code)
  return props.meta.title ?? commentMeta.title ?? extractCanvasHtmlTitle(props.code) ?? '正在生成画布…'
})

const displayLogicalId = computed(() => {
  if (snapshot.value?.explicitLogicalId) return snapshot.value.logicalId
  return sanitizeCanvasLogicalId(props.meta.id)
})

const displaySummary = computed(() => {
  if (isStreamingOpen.value) return '正在接收画布，内容完整并通过校验后即可预览。'
  if (snapshot.value?.status === 'ready') return snapshot.value.summary || '自包含离线交互画布快照'
  return snapshot.value?.reason || '当前画布未完整生成，无法进入沙箱预览。'
})

const latestVersion = computed(() => {
  const snap = snapshot.value
  if (!snap || snap.status !== 'ready' || snap.version === null) return null
  const maxVer = canvasCtx?.latestVersionByLogical[snap.logicalId] ?? snap.version
  return Math.max(maxVer, snap.version)
})

const hasNewerVersion = computed(() => {
  const snap = snapshot.value
  return Boolean(snap && snap.status === 'ready' && snap.version !== null && latestVersion.value !== null && latestVersion.value > snap.version)
})

const statusTone = computed<'streaming' | 'ready' | 'superseded' | 'incomplete' | 'invalid'>(() => {
  if (isStreamingOpen.value) return 'streaming'
  if (snapshot.value?.status === 'ready') return hasNewerVersion.value ? 'superseded' : 'ready'
  if (snapshot.value?.status === 'incomplete') return 'incomplete'
  return 'invalid'
})

const statusText = computed(() => {
  if (statusTone.value === 'streaming') return '生成中'
  if (statusTone.value === 'superseded') return `已有新版 v${latestVersion.value}`
  if (statusTone.value === 'ready') return '已就绪'
  if (statusTone.value === 'incomplete') return '未完成'
  return '无法预览'
})

const rawSnippet = computed(() => snapshot.value?.previewSnippet ?? props.code.trim().slice(0, 1200))

function openCanvas(event: MouseEvent) {
  const snap = snapshot.value
  if (!visualHost || !snap || snap.status !== 'ready') return
  visualHost.openCanvas({
    snapshotId: snap.liveInFlight ? undefined : snap.id,
    logicalId: snap.logicalId,
    version: snap.version,
    liveSnapshot: snap.liveInFlight ? snap : undefined,
    triggerEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
  })
}
</script>

<template>
  <aside
    class="assistant-canvas-card"
    :data-status="statusTone"
    :aria-label="`画布预览卡：${displayTitle}`"
  >
    <div class="canvas-card-main">
      <div class="canvas-card-icon" aria-hidden="true">
        <Loader2 v-if="statusTone === 'streaming'" :size="16" class="canvas-spin" />
        <LayoutPanelTop v-else :size="16" />
      </div>
      <div class="canvas-card-body">
        <div class="canvas-card-head">
          <strong class="canvas-card-title">{{ displayTitle }}</strong>
          <span
            v-if="snapshot?.status === 'ready' && snapshot.version !== null"
            class="canvas-version-badge tabular-nums"
          >
            v{{ snapshot.version }}
          </span>
          <span v-if="displayLogicalId" class="canvas-logical-tag">{{ displayLogicalId }}</span>
          <span v-if="snapshot?.assistantName" class="canvas-assistant-tag">{{ snapshot.assistantName }}</span>
          <span class="canvas-status-pill" :data-tone="statusTone">
            <Loader2 v-if="statusTone === 'streaming'" :size="12" class="canvas-spin" aria-hidden="true" />
            <CheckCircle2 v-else-if="statusTone === 'ready' || statusTone === 'superseded'" :size="12" aria-hidden="true" />
            <AlertTriangle v-else :size="12" aria-hidden="true" />
            {{ statusText }}
          </span>
        </div>
        <p class="canvas-card-summary">{{ displaySummary }}</p>
        <p
          v-if="snapshot?.status === 'ready' && snapshot.blockedExternalCount > 0"
          class="canvas-card-external-note"
        >
          <ShieldAlert :size="12" aria-hidden="true" />
          已检测到 {{ snapshot.blockedExternalCount }} 项外部引用，打开时将在离线沙箱中自动拦截。
        </p>
      </div>
      <div class="canvas-card-actions">
        <Button
          v-if="snapshot?.status === 'ready'"
          type="button"
          size="sm"
          variant="outline"
          class="canvas-open-btn"
          :disabled="!visualHost"
          :aria-label="`打开画布 ${displayTitle} v${snapshot.version ?? 1}`"
          @click="openCanvas"
        >
          <ExternalLink :size="13" aria-hidden="true" />
          打开画布
        </Button>
        <Button
          v-else-if="statusTone === 'streaming'"
          type="button"
          size="sm"
          variant="outline"
          disabled
        >
          生成中…
        </Button>
        <Button
          v-else-if="rawSnippet"
          type="button"
          size="sm"
          variant="ghost"
          @click="showSnippet = !showSnippet"
        >
          <Code2 :size="13" aria-hidden="true" />
          {{ showSnippet ? '收起原文' : '查看原文片段' }}
        </Button>
      </div>
    </div>
    <pre v-if="showSnippet && rawSnippet" class="canvas-card-snippet" tabindex="0"><code>{{ rawSnippet }}</code></pre>
  </aside>
</template>

<style scoped>
.assistant-canvas-card {
  container-type: inline-size;
  margin-block: 0.6em;
  --color-border: var(--workbench-border);
  --color-foreground: var(--workbench-text);
  --color-muted-foreground: var(--workbench-secondary);
  --color-background: var(--workbench-surface);
  --color-muted: var(--workbench-report-bg);
  --yss-colors-primary-bg: var(--workbench-selection);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg, 10px);
  background: var(--color-card, var(--color-background));
  overflow: hidden;
}
.assistant-canvas-card[data-status='incomplete'],
.assistant-canvas-card[data-status='invalid'] {
  border-color: #f59e0b66;
  background: #fffbeb;
}
.canvas-card-main {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
}
.canvas-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  inline-size: 28px;
  block-size: 28px;
  border-radius: 8px;
  background: var(--workbench-selection);
  color: var(--workbench-action);
  margin-block-start: 1px;
}
.canvas-card-body {
  flex: 1 1 auto;
  min-inline-size: 0;
}
.canvas-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  overflow-wrap: anywhere;
}
.canvas-card-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--color-foreground);
  line-height: 1.35;
}
.canvas-version-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  background: var(--color-muted);
  color: var(--color-foreground);
}
.canvas-logical-tag {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--color-muted-foreground);
  background: color-mix(in srgb, var(--color-muted) 65%, transparent);
  padding: 1px 5px;
  border-radius: 4px;
}
.canvas-assistant-tag {
  font-size: 11px;
  color: var(--color-muted-foreground);
}
.canvas-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.canvas-status-pill[data-tone='ready'] {
  color: #166534;
  background: #dcfce7;
}
.canvas-status-pill[data-tone='superseded'] {
  color: #1d4ed8;
  background: #dbeafe;
}
.canvas-status-pill[data-tone='streaming'] {
  color: #3f3f46;
  background: #f4f4f5;
}
.canvas-status-pill[data-tone='incomplete'],
.canvas-status-pill[data-tone='invalid'] {
  color: #92400e;
  background: #fef3c7;
}
.canvas-card-summary {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--color-muted-foreground);
  overflow-wrap: anywhere;
}
.canvas-card-external-note {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 5px 0 0;
  font-size: 11.5px;
  color: #92400e;
}
.canvas-card-actions {
  flex-shrink: 0;
  align-self: center;
}
.canvas-card-snippet {
  margin: 0;
  padding: 10px 12px;
  border-block-start: 1px solid var(--color-border);
  background: var(--color-background);
  font-size: 11.5px;
  line-height: 1.5;
  max-block-size: 180px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.canvas-spin {
  animation: canvas-card-spin 1s linear infinite;
}
@keyframes canvas-card-spin {
  to { transform: rotate(360deg); }
}
@container (width < 440px) {
  .canvas-card-main { display: grid; grid-template-columns: 28px minmax(0, 1fr); }
  .canvas-card-actions { grid-column: 2; }
}
@media (prefers-reduced-motion: reduce) {
  .canvas-spin { animation: none; }
}
</style>
