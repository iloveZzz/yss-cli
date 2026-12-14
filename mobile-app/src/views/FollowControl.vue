<script setup lang="ts">
import { computed, watch, nextTick } from 'vue'
import { Star } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import Control from '@/ui/Control.vue'
const props = withDefaults(defineProps<{ job?: string; matter?: string; presented?: boolean }>(), {presented:true})
const hub = useMobileHubStore(),
  { hostId: id, conversationId: conv } = hub.cockpit
const h = computed(() => hub.hosts[id])
const follow = computed(() =>
  h.value?.follows?.find(
    (f) =>
      f.conversationId === conv &&
      (props.matter ? f.matterId === props.matter : !f.matterId && f.jobId === props.job),
  ),
)
// Only opening this exact target counts. Rendering a chronological list never does.
watch(
  () => [follow.value, props.presented, hub.selected, hub.targetRound?.updatedAt, hub.activeMatter?.version],
  async () => {
    const f = follow.value
    if (!f || !hub.changed(h.value, f) || (props.job && hub.selected?.jobId !== props.job)) return
    await nextTick()
    if (follow.value === f && props.presented && h.value && !hub.appLocked && document.visibilityState === 'visible')
      hub.markViewed(h.value, f)
  },
  { immediate: true, flush: 'post' },
)
</script>
<template>
  <Control
    v-if="h?.capabilities?.personal === 1"
    variant="ghost"
    class="follow"
    :aria-pressed="!!follow"
    :disabled="!hub.available(id) || hub.inFlight.has('follow:' + id)"
    @click="hub.follow(id, conv, job || '', matter || '', !follow)"
  >
    <Star :fill="follow ? 'currentColor' : 'none'" />{{
      follow ? '已关注' : matter ? '关注此事项' : '关注本轮'
    }}
  </Control>
</template>
<style scoped>
.follow[data-slot] {
  justify-self: start;
  font-size: 0.85rem;
  padding: 4px 8px;
}
.follow[aria-pressed='true'] {
  color: var(--accent);
}
</style>
