<script setup lang="ts">
import type { BotAvatarChoice } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

defineProps<{ identity: string; name: string; avatar?: BotAvatarChoice; running: boolean }>()
</script>

<template>
  <header class="bot-round-heading bot-assistant-heading">
    <div class="bot-round-meta" :data-running="running || undefined">
      <BotAvatar :avatar="avatar" :identity="identity" :size="24" />
      <strong class="truncate" :title="name">{{ name }}</strong>
      <slot />
    </div>
    <slot name="actions" />
  </header>
</template>

<style scoped>
.bot-assistant-heading {
  container: round-heading / inline-size;
  min-height: 24px;
}
/* Match the touch target before the trace button mounts. */
@media (width < 720px) {
  .bot-assistant-heading { min-height: 44px; }
}
.bot-round-meta { min-width: 0; }
.bot-round-meta :slotted([role="status"]) { min-height: 22px; }
.bot-round-meta strong {
  flex: none;
  max-width: 38cqi;
}
.bot-round-meta[data-running] {
  flex-wrap: nowrap;
}
.bot-round-meta[data-running] :slotted([role="status"]) {
  display: flex;
  flex: none;
  align-items: center;
  white-space: nowrap;
}
@container round-heading (width < 480px) {
  .bot-assistant-heading :deep(.bot-live-trace span) { display: none; }
  .bot-round-meta strong { max-width: 32cqi; }
}
@container round-heading (width < 410px) {
  .bot-round-meta :deep(.bot-duration-prefix) { display: none; }
}
@container round-heading (width < 300px) {
  .bot-round-meta :deep(.bot-round-duration) { display: none; }
}
</style>
