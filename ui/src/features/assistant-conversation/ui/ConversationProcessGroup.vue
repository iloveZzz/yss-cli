<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { AlertCircle, CheckCircle2, ChevronRight, LoaderCircle, Sparkles } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { LightboxImageItem } from '@/services/workbench-media'
import type { JobActivity } from '@/services/workbench-platform'
import { groupProcessDetails, summarizeProcessRows } from '../model/process-group'
import type { RoundProcess } from '@yss/protocol/contracts/bot-process.js'
import ConversationReasoning from './ConversationReasoning.vue'
import ConversationTool, { type ToolScreenshotItem } from './ConversationTool.vue'
import GrokProgress from './GrokProgress.vue'

const props = defineProps<{
  manualOnly?: boolean
  process?: RoundProcess
  incomplete?: boolean
  hasOlder?: boolean
  jobId: string
  rows: readonly JobActivity[]
  terminal: boolean
  /** True when formal assistant prose follows this process block. */
  settledByFollowingContent?: boolean
  screenshotsForRow?: (row: JobActivity) => ToolScreenshotItem[] | undefined
  allRoundScreenshots?: readonly LightboxImageItem[]
  screenshotsCollapsedByDefault?: boolean
  isRowScreenshotsReadonly?: (row: JobActivity) => boolean
}>()

const metrics = computed(() => summarizeProcessRows(props.rows, props.terminal))
const chronological = shallowRef(false)
const failed = computed(() => props.process?.failed ?? metrics.value.failedCount)
const groups = computed(() => props.manualOnly && !chronological.value
  ? groupProcessDetails(props.rows)
  : [{ key: 'ordered', kind: 'ordered', label: '', rows: props.rows }])
const breakdown = computed(() => {
  const totals = props.process?.categories
  if (!totals || props.incomplete) return ''
  const labels = { write: '写入', command: '命令', read: '读取', list: '列目录', search: '搜索', other: '其他' }
  return (Object.keys(labels) as (keyof typeof labels)[]).filter(k => totals[k]).map(k => labels[k] + ' ' + totals[k]).join(' · ')
})
const hasVisualScreenshots = computed(() => {
  if (!props.screenshotsForRow) return false
  return props.rows.some(row => (props.screenshotsForRow?.(row)?.length ?? 0) > 0)
})

const isSettled = computed(() =>
  (props.terminal || Boolean(props.settledByFollowingContent))
  && metrics.value.runningCount === 0,
)

// Bot conversations keep a single summary until the user opens it.
const open = shallowRef(!props.manualOnly && (!isSettled.value || hasVisualScreenshots.value))
const manual = shallowRef(false)

watch(isSettled, (settled, previous) => {
  if (props.manualOnly) return
  if (!settled) {
    if (!manual.value) open.value = true
  } else if (previous === false && !manual.value && !hasVisualScreenshots.value) {
    open.value = false
  }
}, { immediate: true })

function formatReasoningDuration(ms: number): string {
  if (ms <= 0) return ''
  if (ms < 1000) return '不到 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分`
}

const summaryText = computed(() => {
  const m = metrics.value
  if (props.manualOnly && !m.reasoningCount) {
    if (props.incomplete) return '已加载部分记录'
    const operations = props.process?.operations ?? m.toolCount
    const confirmations = props.process?.confirmations.length
    return [operations && operations + ' 次工具操作', confirmations && confirmations + ' 次确认'].filter(Boolean).join(' · ') || '执行记录'
  }
  if (props.manualOnly && m.stepCount === 1 && m.reasoningCount === 1) {
    if (m.hasRunningReasoning) return '思考中…'
    const duration = formatReasoningDuration(m.totalReasoningMs)
    return duration ? `已思考 ${duration}` : '查看思考过程'
  }
  const parts: string[] = []
  if (m.runningCount > 0) {
    parts.push(`正在执行过程 · 第 ${m.stepCount} 步`)
  } else if (m.toolCount > 0) {
    parts.push(`已完成 ${m.toolCount} 项工具调用`)
  } else {
    parts.push(`已完成 ${m.stepCount} 项思考步骤`)
  }
  const thought = formatReasoningDuration(m.totalReasoningMs)
  if (thought) {
    parts.push(`共思考 ${thought}`)
  } else if (m.reasoningCount > 0 && m.runningCount === 0) {
    parts.push(`${m.reasoningCount} 段思考`)
  }
  return parts.join(' · ')
})

function onToggleGroup(next: boolean) {
  manual.value = true
  open.value = next
}

function onChildManualToggle(childOpened: boolean) {
  if (childOpened) {
    manual.value = true
  }
}
</script>

<template>
  <section
    class="process-group"
    :data-manual-only="manualOnly || undefined"
    :data-open="open || undefined"
    :data-running="(metrics.runningCount > 0 && !terminal) || undefined"
    :data-settled="isSettled || undefined"
    aria-label="执行过程"
  >
    <Collapsible :open="open" @update:open="onToggleGroup">
      <CollapsibleTrigger as-child>
        <button type="button" class="process-group-trigger" :aria-expanded="open">
          <span class="process-group-icon" aria-hidden="true">
            <LoaderCircle v-if="metrics.runningCount > 0 && !terminal" class="size-3.5 animate-spin text-primary" />
            <CheckCircle2 v-else-if="!failed && !incomplete && isSettled" class="size-3.5 text-emerald-600/85 dark:text-emerald-400/85" />
            <Sparkles v-else class="size-3.5 text-muted-foreground" />
          </span>
          <span class="process-group-title tabular-nums" :class="{ 'process-group-shimmer': metrics.runningCount > 0 && !terminal }">
            {{ summaryText }}
          </span>
          <span v-if="failed > 0" class="process-group-fail-badge tabular-nums">
            <AlertCircle class="size-3 shrink-0" aria-hidden="true" />
            <span>{{ failed }} 项失败</span>
          </span>
          <ChevronRight class="process-group-chevron" :class="{ 'rotate-90': open }" aria-hidden="true" />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent class="process-group-content duration-200 overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <div class="process-group-timeline">
          <div v-if="manualOnly" class="process-overview">
            <span v-if="breakdown">{{ breakdown }}</span>
            <button v-if="rows.length > 1" type="button" @click="chronological = !chronological">
              {{ chronological ? '按动作分组' : '按时间查看' }}
            </button>
            <slot name="actions" />
          </div>
          <slot name="decisions" />
          <small v-if="hasOlder" class="text-muted-foreground">下方仅列已加载明细，可查看本轮早期消息。</small>
          <component :is="group.label ? 'details' : 'div'" v-for="group in groups" :key="group.key"
            class="process-detail" :open="group.kind === 'failure' || group.kind === 'write' || undefined">
          <summary v-if="group.label">{{ group.label }} · {{ group.rows.length }} 条</summary>
          <div
            v-for="row in group.rows"
            :id="'bot-message-' + row.id"
            :key="row.id"
            tabindex="-1"
            class="process-group-step"
          >
            <ConversationReasoning
              v-if="row.kind === 'reasoning'"
              :row="row"
              :terminal="terminal"
              :manual-only="manualOnly"
              :single-in-group="manualOnly && rows.length === 1"
              @manual-toggle="onChildManualToggle"
            />
            <ConversationTool
              v-else-if="row.kind === 'tool' || row.kind === 'command' || row.kind === 'files'"
              :job-id="jobId"
              :row="row"
              :terminal="terminal"
              :screenshots="screenshotsForRow?.(row)"
              :all-round-screenshots="allRoundScreenshots"
              :screenshots-collapsed-by-default="screenshotsCollapsedByDefault"
              :screenshots-hidden-for-readonly="isRowScreenshotsReadonly?.(row)"
              @manual-toggle="onChildManualToggle"
            />
            <GrokProgress v-else-if="row.kind === 'progress'" :row="row" :terminal="terminal" />
          </div>
          </component>
        </div>
      </CollapsibleContent>
    </Collapsible>
  </section>
</template>

<style scoped>
.process-overview, .process-detail summary {
  font-size: 12px;
  line-height: 1.7;
  color: var(--muted-foreground);
  overflow-wrap: anywhere;
}
.process-overview { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; }
.process-overview button, .process-detail summary { padding-block: 4px; cursor: pointer; }
.process-overview button { color: var(--workbench-action, var(--primary)); }
.process-detail summary:hover { color: var(--foreground); }
.process-detail[open] .process-group-step { margin-inline-start: 12px; }
.process-group {
  min-width: 0;
  border-radius: 10px;
  transition: background-color 180ms ease;
}

.process-group-trigger {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 26px;
  padding: 3px 8px 3px 6px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted-foreground);
  cursor: pointer;
  text-align: left;
}

.process-group[data-settled="true"]:not([data-open="true"]) .process-group-trigger {
  background: color-mix(in srgb, var(--muted) 48%, transparent);
  border-color: color-mix(in srgb, var(--border) 65%, transparent);
}

.process-group-trigger:hover {
  background: color-mix(in srgb, var(--muted) 72%, transparent);
  color: var(--foreground);
}

.process-group-trigger:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.process-group-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.process-group-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.process-group-shimmer {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--foreground) 58%, var(--muted-foreground)) 0%,
    var(--foreground) 48%,
    color-mix(in srgb, var(--foreground) 58%, var(--muted-foreground)) 100%
  );
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: process-group-shimmer 2s linear infinite;
}

.process-group-fail-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: var(--brand-color-error-active);
  background: color-mix(in srgb, var(--brand-color-error-active) 10%, transparent);
}

.process-group-chevron {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  opacity: 0.9;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
}

.process-group-trigger:hover .process-group-chevron {
  opacity: 1;
}

.process-group-content {
  overflow: hidden;
}

.process-group-timeline {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-left: 11px;
  margin-top: 3px;
  padding-left: 12px;
  padding-block: 2px 4px;
  border-left: 1.5px solid color-mix(in srgb, var(--border) 78%, transparent);
}

.process-group[data-manual-only] .process-group-trigger {
  display: flex;
  min-height: 28px;
  flex-wrap: wrap;
}

.process-group[data-manual-only] .process-group-fail-badge {
  flex-shrink: 0;
  white-space: nowrap;
}

.process-group[data-manual-only] .process-group-timeline {
  max-height: min(360px, 50vh);
  overflow-y: auto;
  scrollbar-width: thin;
}

.process-group-step {
  min-width: 0;
  animation: process-step-enter 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes process-group-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}

@keyframes process-step-enter {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .process-group,
  .process-group-trigger,
  .process-group-chevron,
  .process-group-shimmer,
  .process-group-step,
  .process-group-content[data-state="open"],
  .process-group-content[data-state="closed"] {
    transition: none;
    animation: none;
  }
  .process-group-shimmer {
    color: var(--foreground);
    background: none;
    -webkit-background-clip: border-box;
    background-clip: border-box;
  }
}
</style>
