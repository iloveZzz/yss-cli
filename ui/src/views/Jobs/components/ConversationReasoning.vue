<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { Brain, LoaderCircle } from '@lucide/vue'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle
} from '@/components/ui/trace'
import type { JobActivity } from '@/services/workbench-platform'

const props = defineProps<{ row: JobActivity; terminal: boolean }>()

const streaming = computed(() => !props.terminal && props.row.status === 'inProgress')
const open = shallowRef(streaming.value)
const manual = shallowRef(false)
const startedAt = shallowRef(props.row.createdAt ? new Date(props.row.createdAt).valueOf() : Date.now())
const now = shallowRef(Date.now())

const ticker = useIntervalFn(() => {
  now.value = Date.now()
}, 500, { immediate: false })

watch(streaming, (active, previous) => {
  if (active) {
    if (!Number.isFinite(startedAt.value)) startedAt.value = Date.now()
    now.value = Date.now()
    ticker.resume()
    if (!manual.value) open.value = true
  } else {
    ticker.pause()
    if (previous && !manual.value) open.value = false
  }
}, { immediate: true })

const durationMs = computed(() => {
  if (typeof props.row.durationMs === 'number' && Number.isFinite(props.row.durationMs) && props.row.durationMs >= 0) {
    return props.row.durationMs
  }
  if (streaming.value && Number.isFinite(startedAt.value)) {
    return Math.max(0, now.value - startedAt.value)
  }
  return undefined
})

function formatDuration(ms?: number): string {
  if (ms === undefined) return ''
  if (ms < 1000) return '不到 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分`
}

const title = computed(() => {
  const duration = formatDuration(durationMs.value)
  if (streaming.value) return duration ? `思考中 · ${duration}` : '思考中…'
  return duration ? `已思考 ${duration}` : '查看思考过程'
})

function toggle(next: boolean) {
  manual.value = true
  open.value = next
}
</script>

<template>
  <Trace class="conversation-reasoning">
    <TraceCollapsible :open="open" @update:open="toggle">
      <TraceCollapsibleTrigger class="reasoning-trigger">
        <TraceLine :status="streaming ? 'running' : undefined" class="reasoning-line">
          <TraceIcon>
            <LoaderCircle v-if="streaming" class="size-3.5 animate-spin" aria-hidden="true" />
            <Brain v-else class="size-3.5" aria-hidden="true" />
          </TraceIcon>
          <TraceTitle>{{ title }}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="reasoning-content">
        <div class="reasoning-body">{{ row.text.trim() || '正在整理思路…' }}</div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>

<style scoped>
.conversation-reasoning {
  font-size: 12px;
}
.reasoning-trigger {
  padding-block: 1px;
}
.reasoning-line {
  font-size: 12px;
  gap: 5px;
}
.reasoning-content {
  padding-top: 3px;
  padding-bottom: 2px;
}
.reasoning-body {
  margin-left: 6px;
  padding: 4px 10px;
  border-left: 2px solid var(--border);
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
