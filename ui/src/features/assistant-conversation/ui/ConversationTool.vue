<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { confirmationTool } from '@yss/protocol/contracts/bot-process.js'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle
} from '@/components/ui/trace'
import type { LightboxImageItem } from '@/services/workbench-media'
import { piCommandExecutionLabels, type JobActivity } from '@/services/workbench-platform'
import { activityFailed, activityRunning, commandFailureResult, toolOperationLabel } from '../model/job'
import ActivityDetail from './ActivityDetail.vue'

export interface ToolScreenshotItem {
  id: string
  url: string
  downloadUrl?: string
  fileName: string
  alt: string
  badge: string
  badgeTone: 'info' | 'muted' | 'svg'
  lightboxItem: LightboxImageItem
}

const props = defineProps<{
  jobId: string
  row: JobActivity
  terminal: boolean
  screenshots?: readonly ToolScreenshotItem[]
  allRoundScreenshots?: readonly LightboxImageItem[]
  screenshotsCollapsedByDefault?: boolean
  screenshotsHiddenForReadonly?: boolean
}>()
const emit = defineEmits<{ manualToggle: [open: boolean] }>()

const expanded = shallowRef(false)
const diagnosticExpanded = shallowRef(false)
const stripExpanded = shallowRef(false)

const visibleScreenshots = computed(() => {
  const list = props.screenshots ?? []
  if (!list.length) return []
  if (props.screenshotsCollapsedByDefault && !stripExpanded.value) return []
  if (!stripExpanded.value && list.length > 3) return list.slice(0, 3)
  return list
})
const hiddenScreenshotCount = computed(() => {
  const total = props.screenshots?.length ?? 0
  return Math.max(0, total - visibleScreenshots.value.length)
})
const lightboxSequence = computed<LightboxImageItem[]>(() => {
  if (props.allRoundScreenshots?.length) return [...props.allRoundScreenshots]
  return (props.screenshots ?? []).map(item => item.lightboxItem)
})
function lightboxIndexFor(item: ToolScreenshotItem): number {
  const idx = lightboxSequence.value.findIndex(entry => entry.id === item.lightboxItem.id)
  return idx >= 0 ? idx : 0
}
const command = computed(() => props.row.kind === 'command')
const running = computed(() => activityRunning(props.row))
const state = computed(() => {
  if (props.row.status === 'waitingInput') return props.terminal ? '已中断' : '待你答复'
  if (running.value || props.row.status === 'pending')
    return props.terminal ? '已中断' : running.value ? '执行中' : '等待执行'
  if (['canceled', 'cancelled', 'stopped'].includes(props.row.status)) return '已停止'
  if (props.row.status === 'interrupted') return '已中断'
  return props.row.error || activityFailed(props.row) ? '失败' : '已完成'
})
const failureResult = computed(() => state.value === '失败' ? commandFailureResult(props.row) : undefined)
const label = computed(() =>
  props.row.commandExecution ? piCommandExecutionLabels[props.row.commandExecution]
    : command.value ? '执行命令' : toolOperationLabel(props.row) ?? (props.row.kind === 'tool' ? '工具操作' : '文件操作')
)
const toolSourceLabels: Readonly<Record<NonNullable<JobActivity['toolSource']>, string>> = {
  workbench: '工作台',
  builtin: '内置',
  extension: '扩展'
}
const sourceLabel = computed(() =>
  props.row.toolSource ? toolSourceLabels[props.row.toolSource] : undefined
)
const durationLabel = computed(() => {
  if (confirmationTool(props.row.operation) || running.value || typeof props.row.durationMs !== 'number' || !Number.isFinite(props.row.durationMs) || props.row.durationMs < 0)
    return undefined
  return props.row.durationMs < 1000
    ? `${Math.round(props.row.durationMs)}ms`
    : `${(props.row.durationMs / 1000).toFixed(1)}s`
})
const detail = computed(() => {
  const candidate = props.row.displayPath
    ?? props.row.path
    ?? (props.row.text && props.row.text !== props.row.error ? props.row.text : '')
  if (candidate === 'piTool') return ''
  return props.row.operation === 'channel_home' ? candidate.replace(/^(?:read|ls|list|search|grep|find|glob)\s*·\s*(?:path=)?/, '') : candidate
})
const diagnosticSummary = computed(() => {
  const primary = (props.row.error || props.row.hint || '').trim()
  if (!primary) return ''
  const firstLine = primary.split(/\r?\n/, 1)[0] ?? primary
  return firstLine.trim()
})
const hasExpandableDiagnostic = computed(() => {
  const err = (props.row.error || '').trim()
  const hint = (props.row.hint || '').trim()
  return err.length > 84 || err.includes('\n') || (Boolean(hint) && hint !== err)
})

function toggleCommand(next: boolean) {
  expanded.value = next
  emit('manualToggle', next)
}

function toggleDiagnostic() {
  diagnosticExpanded.value = !diagnosticExpanded.value
  emit('manualToggle', diagnosticExpanded.value)
}
</script>

<template>
  <Trace
    class="conversation-tool"
    :data-failed="state === '失败' || undefined"
    :data-running="(running && !terminal) || undefined"
  >
    <TraceCollapsible v-if="command" :open="expanded" @update:open="toggleCommand">
      <TraceCollapsibleTrigger class="conversation-tool-trigger">
        <TraceLine :status="running && !terminal ? 'running' : undefined" class="tool-line">
          <TraceIcon><span class="tool-mark" aria-hidden="true" /></TraceIcon>
          <TraceTitle>{{ label }}</TraceTitle>
          <Badge variant="secondary" class="tool-state"><LoadingIndicator :active="running && !terminal" />{{ state }}</Badge>
          <span v-if="failureResult" class="tool-error">{{ failureResult }}</span>
          <code class="tool-detail">{{ detail }}</code>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <ul v-if="!expanded && row.commandDiagnostics?.length" class="tool-diagnostic command-diagnostics">
        <li v-for="diagnostic in row.commandDiagnostics" :key="diagnostic.code">{{ diagnostic.message }}</li>
      </ul>
      <TraceCollapsibleContent v-if="expanded" class="tool-output">
        <ActivityDetail :job-id="jobId" :row="row" :terminal="terminal" command-output />
      </TraceCollapsibleContent>
    </TraceCollapsible>
    <div v-else class="tool-item">
      <TraceLine :status="running && !terminal ? 'running' : undefined" class="tool-line">
        <TraceIcon><span class="tool-mark" aria-hidden="true" /></TraceIcon>
        <TraceTitle>{{ label }}</TraceTitle>
        <Badge v-if="sourceLabel" variant="outline" class="tool-source">{{ sourceLabel }}</Badge>
        <Badge variant="secondary" class="tool-state">
          <LoadingIndicator :active="running && !terminal" />
          {{ state }}
        </Badge>
        <span v-if="durationLabel" class="tool-duration tabular-nums">{{ durationLabel }}</span>
        <code v-if="detail" class="tool-detail">{{ detail }}</code>
      </TraceLine>
      <div v-if="row.error || row.hint" class="tool-diagnostic-compact" :data-error-code="row.errorCode">
        <button
          v-if="hasExpandableDiagnostic"
          type="button"
          class="tool-diagnostic-toggle"
          :aria-expanded="diagnosticExpanded"
          @click="toggleDiagnostic"
        >
          <ChevronDown v-if="diagnosticExpanded" class="size-3 shrink-0" aria-hidden="true" />
          <ChevronRight v-else class="size-3 shrink-0" aria-hidden="true" />
          <span v-if="diagnosticExpanded" class="tool-diagnostic-label">收起错误详情</span>
          <span v-else class="tool-error tool-error-clamped">{{ diagnosticSummary }}</span>
        </button>
        <p v-else class="tool-error tool-diagnostic-inline">{{ diagnosticSummary }}</p>
        <div v-if="diagnosticExpanded && hasExpandableDiagnostic" class="tool-diagnostic-expanded">
          <p v-if="row.error" class="tool-error">{{ row.error }}</p>
          <p v-if="row.hint && row.hint !== row.error" class="tool-hint">{{ row.hint }}</p>
        </div>
      </div>
      <div v-if="screenshotsHiddenForReadonly" class="tool-screenshots-readonly" role="note">
        只读模式已隐藏桌面与浏览器截图
      </div>
      <div v-else-if="screenshots?.length" class="tool-screenshots-wrap">
        <div v-if="visibleScreenshots.length" class="tool-screenshots-strip">
          <AuthenticatedMediaImage
            v-for="shot in visibleScreenshots"
            :key="shot.id"
            :url="shot.url"
            :download-url="shot.downloadUrl"
            :alt="shot.alt"
            :download-name="shot.fileName"
            :badge="shot.badge"
            :badge-tone="shot.badgeTone"
            :lightbox-item="shot.lightboxItem"
            :lightbox-sequence="lightboxSequence"
            :lightbox-index="lightboxIndexFor(shot)"
            compact
          />
        </div>
        <button
          v-if="hiddenScreenshotCount > 0"
          type="button"
          class="tool-screenshots-toggle"
          @click="stripExpanded = true"
        >
          {{ visibleScreenshots.length ? `展开其余 ${hiddenScreenshotCount} 帧` : `查看截图（${screenshots.length} 帧）` }}
        </button>
        <button
          v-else-if="stripExpanded && (screenshotsCollapsedByDefault || screenshots.length > 3)"
          type="button"
          class="tool-screenshots-toggle"
          @click="stripExpanded = false"
        >
          收起截图
        </button>
      </div>
    </div>
  </Trace>
</template>

<style scoped>
.conversation-tool {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.tool-line {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 8px;
  align-items: baseline;
  min-width: 0;
  padding-block: 3px;
}
.tool-mark {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-top: 2px;
  border-radius: 50%;
  background: currentColor;
  transition: transform 180ms ease, background-color 180ms ease, opacity 180ms ease;
}
.conversation-tool[data-running="true"] .tool-mark {
  background: var(--primary);
  animation: tool-dot-pulse 1.2s ease-in-out infinite;
}
.tool-detail {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
.tool-state {
  font-size: 11px;
  padding-inline: 6px;
  border-radius: 5px;
  background: var(--brand-color-bg-layout);
  transition: color 180ms ease, background-color 180ms ease;
}
.tool-source {
  font-size: 10px;
  padding-inline: 5px;
  border-radius: 5px;
  color: var(--brand-color-text-tertiary);
}
.tool-duration {
  font-size: 11px;
  color: var(--brand-color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.conversation-tool[data-failed] .tool-state, .tool-error {
  color: var(--brand-color-error-active);
}
.conversation-tool > .tool-item {
  display: grid;
  width: 100%;
}
.tool-diagnostic {
  padding: 2px 0 2px 24px;
  overflow-wrap: anywhere;
}
.tool-diagnostic-compact {
  margin-left: 14px;
  margin-block: 1px 2px;
  padding-left: 8px;
  border-left: 2px solid color-mix(in srgb, var(--brand-color-error-active) 35%, transparent);
  min-width: 0;
}
.tool-diagnostic-toggle {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 1px 0;
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  text-align: left;
  cursor: pointer;
  color: var(--brand-color-error-active);
  font-size: 11.5px;
  line-height: 1.45;
  opacity: 0.9;
  transition: opacity 160ms ease;
}
.tool-diagnostic-toggle:hover {
  opacity: 1;
}
.tool-diagnostic-label {
  font-weight: 500;
}
.tool-error-clamped {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-diagnostic-inline {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.tool-diagnostic-expanded {
  margin-top: 3px;
  padding: 5px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--brand-color-error-active) 5%, var(--brand-color-bg-layout));
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.tool-hint {
  margin-top: 3px;
  color: var(--muted-foreground);
}
.command-diagnostics {
  list-style-type: disc;
  padding-inline-start: 36px;
}
.tool-output {
  max-width: 760px;
}
.tool-screenshots-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 4px 0 4px 20px;
}
.tool-screenshots-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.tool-screenshots-toggle {
  appearance: none;
  border: 1px solid var(--brand-color-border-secondary);
  background: var(--brand-color-bg-container);
  color: var(--brand-color-text-secondary);
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}
.tool-screenshots-toggle:hover {
  border-color: var(--brand-color-primary);
  color: var(--brand-color-text);
}
.tool-screenshots-readonly {
  padding: 3px 0 3px 20px;
  font-size: 11px;
  color: var(--brand-color-text-tertiary);
}
@keyframes tool-dot-pulse {
  0%, 100% {
    opacity: 0.45;
    transform: scale(0.9);
  }
  50% {
    opacity: 1;
    transform: scale(1.25);
  }
}
@media (prefers-reduced-motion: reduce) {
  .tool-mark,
  .tool-state,
  .tool-diagnostic-toggle {
    transition: none;
    animation: none;
  }
}
@media (pointer: coarse) {
  .conversation-tool-trigger {
    min-height: 44px;
  }
}
</style>
