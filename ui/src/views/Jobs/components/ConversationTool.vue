<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Badge } from '@/components/ui/badge'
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
import { piCommandExecutionLabels, type JobActivity } from '@/services/workbench-platform'
import { activityFailed, activityRunning, commandFailureResult, toolOperationLabel } from '../schemas/job'
import ActivityDetail from './ActivityDetail.vue'

const props = defineProps<{ jobId: string; row: JobActivity; terminal: boolean }>()
const expanded = shallowRef(false)
const command = computed(() => props.row.kind === 'command')
const running = computed(() => activityRunning(props.row))
const state = computed(() => {
  if (running.value || props.row.status === 'pending')
    return props.terminal ? '已中断' : running.value ? '执行中' : '等待执行'
  if (props.row.status === 'canceled' || props.row.status === 'cancelled') return '已停止'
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
  if (running.value || typeof props.row.durationMs !== 'number' || !Number.isFinite(props.row.durationMs) || props.row.durationMs < 0)
    return undefined
  return props.row.durationMs < 1000
    ? `${Math.round(props.row.durationMs)}ms`
    : `${(props.row.durationMs / 1000).toFixed(1)}s`
})
const detail = computed(() => {
  const candidate = props.row.displayPath
    ?? props.row.path
    ?? (props.row.text && props.row.text !== props.row.error ? props.row.text : '')
  return candidate === 'piTool' ? '' : candidate
})
</script>

<template>
  <Trace class="conversation-tool" :data-failed="state === '失败' || undefined">
    <TraceCollapsible v-if="command" v-model:open="expanded">
      <TraceCollapsibleTrigger class="conversation-tool-trigger">
        <TraceLine class="tool-line">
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
      <TraceLine class="tool-line">
        <TraceIcon><span class="tool-mark" aria-hidden="true" /></TraceIcon>
        <TraceTitle>{{ label }}</TraceTitle>
        <Badge v-if="sourceLabel" variant="outline" class="tool-source">{{ sourceLabel }}</Badge>
        <Badge variant="secondary" class="tool-state">
          <LoadingIndicator :active="running && !terminal" />
          {{ state }}
        </Badge>
        <span v-if="durationLabel" class="tool-duration">{{ durationLabel }}</span>
        <code v-if="detail" class="tool-detail">{{ detail }}</code>
      </TraceLine>
      <div v-if="row.error || row.hint" class="tool-diagnostic" :data-error-code="row.errorCode">
        <p v-if="row.error" class="tool-error">{{ row.error }}</p>
        <p v-if="row.hint && row.hint !== row.error">{{ row.hint }}</p>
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
.command-diagnostics {
  list-style-type: disc;
  padding-inline-start: 36px;
}
.tool-output {
  max-width: 760px;
}
@media (pointer: coarse) {
  .conversation-tool-trigger {
    min-height: 44px;
  }
}
</style>
