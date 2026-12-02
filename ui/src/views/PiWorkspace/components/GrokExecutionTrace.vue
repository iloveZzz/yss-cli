<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import type { JobActivity } from '@/services/workbench-platform'
import ConversationTool from '@/views/Jobs/components/ConversationTool.vue'
import { activityFailed, type JobExecutionFeedback } from '@/views/Jobs/schemas/job'
import PiExecutionStatus from './PiExecutionStatus.vue'

const props = defineProps<{
  jobId: string
  hostLabel?: string
  label: string
  startedAt?: string
  connection?: string
  stage?: JobExecutionFeedback['stage']
  terminal: boolean
  activities: JobActivity[]
  hasOlder: boolean
  loadingHistory: boolean
}>()
const emit = defineEmits<{ older: [] }>()
const failed = computed(() => props.activities.filter(activityFailed).length)
const trace = useTemplateRef<HTMLElement>('trace')
watch(() => props.hasOlder, async (hasOlder) => {
  if (hasOlder || document.activeElement !== trace.value?.querySelector('[data-grok-older]')) return
  await nextTick()
  trace.value?.querySelector<HTMLElement>('.grok-trace-trigger')?.focus({ preventScroll: true })
})
</script>

<template>
  <div ref="trace" class="grok-execution-trace">
    <span class="sr-only" role="status">{{ connection ? connection + ' · 最近已知：' + label : label }}</span>
    <Collapsible>
      <CollapsibleTrigger class="grok-trace-trigger" :title="label" :disabled="!activities.length && !hasOlder">
        <PiExecutionStatus inline :job-id="jobId" :label="label" :started-at="startedAt" :connection="connection" :stage="stage" />
        <span v-if="failed" class="grok-trace-failures">{{ failed }} 项失败</span>
        <span v-if="activities.length || hasOlder" class="grok-trace-count">
          <span v-if="activities.length"><span class="sr-only">已读取轨迹，</span>{{ activities.length }} 项</span>
          <span v-else>执行轨迹</span>
          <ChevronRight :size="14" aria-hidden="true" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <Button v-if="hasOlder" data-grok-older type="button" variant="ghost" size="sm" :aria-disabled="loadingHistory"
          @click="!loadingHistory && emit('older')">
          <LoadingIndicator :active="loadingHistory" /> 加载本轮更早活动
        </Button>
        <ol v-if="activities.length" class="grok-trace-steps" role="list" :aria-label="(hostLabel || 'Grok Build') + ' 执行轨迹'">
          <li v-for="row in activities" :key="row.id">
            <ConversationTool :job-id="jobId" :row="row" :terminal="terminal"
              :data-pi-tool-activity="row.id" />
          </li>
        </ol>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>

<style scoped>
.grok-execution-trace { min-width: 0; }
.grok-trace-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  text-align: start;
}
.grok-trace-trigger:not(:disabled) { cursor: pointer; }
.grok-trace-trigger:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.grok-trace-trigger :deep(.pi-execution-status) { flex: 1; min-width: 0; }
.grok-trace-trigger :deep(.pi-execution-change) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grok-trace-count, .grok-trace-failures { flex: none; font-size: 11px; color: var(--quiet); }
.grok-trace-count { display: inline-flex; align-items: center; gap: 3px; }
.grok-trace-failures { color: var(--brand-color-error-active); }
.grok-trace-trigger[data-state='open'] .grok-trace-count svg { rotate: 90deg; }
.grok-trace-steps { margin: 6px 0 0; padding: 0 10px; list-style: none; }
@media (prefers-reduced-motion: no-preference) {
  .grok-trace-count svg { transition: rotate var(--workbench-motion-fast) var(--workbench-motion-ease); }
}
@media (pointer: coarse) { .grok-trace-trigger { min-height: 44px; } }
</style>
