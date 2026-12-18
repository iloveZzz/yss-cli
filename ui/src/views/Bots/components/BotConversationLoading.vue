<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { Skeleton } from '@/components/ui/skeleton'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'

defineProps<{ layout: 'assistant' | 'channel' | 'history'; showComposer: boolean }>()

const visible = useDelayedBusy(() => true, () => 160)
const feedback = useTemplateRef<HTMLElement>('feedback')
const playing = useWorkbenchWaitMotion(visible, () => feedback.value)
</script>

<template>
  <span class="sr-only" role="status">{{ visible ? '正在读取话题' : '' }}</span>
  <div class="bot-conversation-loading" role="region" aria-label="会话" aria-busy="true">
    <div ref="feedback" class="bot-loading-feedback" :data-visible="visible"
      :data-workbench-wait-motion="playing || undefined" aria-hidden="true">
      <div class="skeleton-layout bot-loading-layout">
        <div v-if="layout === 'history'" class="bot-loading-history">
          <Skeleton class="h-9 w-[42%] self-end rounded-xl" />
          <Skeleton class="h-4 w-[68%]" />
          <Skeleton class="h-4 w-[48%]" />
        </div>
        <div v-else class="bot-start" :class="{ 'channel-start': layout === 'channel' }">
          <Skeleton v-if="layout === 'assistant'" class="size-[60px] rounded-2xl" />
          <Skeleton class="h-7 w-56 max-w-full" />
          <Skeleton class="h-3 w-36 max-w-full" />
        </div>
      </div>
      <p class="bot-loading-status">正在读取话题</p>
      <div v-if="showComposer" class="bot-composer">
        <Skeleton class="h-20 rounded-xl" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.bot-conversation-loading, .bot-loading-feedback, .bot-loading-layout {
  display: flex;
  flex: 1;
  min-block-size: 0;
  flex-direction: column;
}
.bot-loading-feedback {
  opacity: 0;
  transition: opacity 140ms ease-out;
}
.bot-loading-feedback[data-visible='true'] { opacity: 1; }
.bot-loading-history {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: var(--bot-width);
  margin: auto auto 16px;
}
.bot-loading-status {
  margin: 8px auto;
  color: var(--muted-foreground);
  font-size: 12px;
}
[data-slot='skeleton'] { background: color-mix(in srgb, var(--foreground) 12%, transparent); }
@media (prefers-reduced-motion: reduce) {
  .bot-loading-feedback { transition: none; }
}
@media (forced-colors: active) {
  [data-slot='skeleton'] { border: 1px solid GrayText; }
}
</style>
