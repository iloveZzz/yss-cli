<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import FlowPlayback, { type FlowEvent } from './FlowPlayback.vue'

// A missing scope is intentionally unavailable. An empty one is still readable.
const props = defineProps<{
  number: number
  description: string
  events?: FlowEvent[]
  records?: FlowEvent[]
  pending?: boolean
  error?: string
}>()
defineEmits<{ close: [] }>()
const selected = ref<'events' | 'records'>()
const both = computed(() => props.events !== undefined && props.records !== undefined)
watch(() => props.pending, pending => {
  if (!pending && !selected.value) {
    selected.value = props.records && !props.events?.length && !props.error ? 'records' : 'events'
  }
}, { immediate: true })
const log = computed(() => both.value ? selected.value === 'records' : props.records !== undefined)
const active = computed(() => log.value ? props.records : props.events)
</script>

<template>
  <Dialog :open="true" @update:open="!$event && $emit('close')">
    <DialogContent class="process-dialog flex flex-col sm:max-w-[540px] gap-0 p-0" @escape-key-down.stop>
      <DialogHeader class="process-title">
        <DialogTitle>执行过程 · #{{ number }}</DialogTitle>
        <DialogDescription>{{ description }}</DialogDescription>
        <div v-if="both" role="group" aria-label="记录范围" class="process-choice">
          <button type="button" :aria-pressed="!log" @click="selected='events'">本版执行</button>
          <button type="button" :aria-pressed="log" @click="selected='records'">任务记录</button>
        </div>
        <FlowPlayback v-if="active && active.length > 1" :key="log ? 'log' : 'timeline'" :events="active"
          :title="log ? '任务记录回放' : '执行过程回放'" />
      </DialogHeader>
      <div :key="log ? 'log' : 'timeline'" class="process-content" tabindex="0">
        <slot v-if="log" name="records" />
        <p v-else-if="error || pending || !events?.length" class="empty" role="status">
          {{ error || (pending ? '正在读取执行过程…' : '本版暂无可核实的执行步骤。') }}
        </p>
        <slot v-else />
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.process-title { flex:none; min-width:0; padding:18px 44px 14px 20px; border-bottom:1px solid var(--border); text-align:start; overflow-wrap:anywhere; }
.process-title :deep([data-slot=dialog-description]) {
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}
.process-choice { display:inline-flex; width:fit-content; gap:2px; padding:3px; background:var(--muted); border-radius:8px; }
.process-choice button { min-height:28px; padding:3px 12px; font-size:13px; border-radius:6px; color:var(--muted-foreground); }
.process-choice button:hover { color:var(--foreground); }
.process-choice button[aria-pressed=true] { background:var(--background); color:var(--primary); font-weight:550; box-shadow:0 1px 3px #0001; }
.process-content { min-width:0; flex:1 1 auto; max-height:min(62dvh,580px); min-height:96px; overflow:auto; overscroll-behavior:contain; padding:16px 20px 20px; }
.process-content:focus-visible { outline-offset:-3px; }
@media (height < 500px) {
  .process-content { flex:none; overflow:visible; max-height:none; }
}
.empty { color:var(--muted-foreground); font-size:13px; }
@media (width < 720px), (pointer:coarse) {
  .process-choice button { min-height:40px; }
  .process-title { padding:14px 34px 12px 14px; }
  .process-content { padding:14px; }
}
</style>
