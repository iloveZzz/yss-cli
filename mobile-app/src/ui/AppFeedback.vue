<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, Info, X } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import Control from './Control.vue'

const hub = useMobileHubStore()
const message = computed(() => hub.globalError || hub.revokedBanner || hub.globalToast)
const warning = computed(() => !!(hub.globalError || hub.revokedBanner))
function dismiss() {
  if (hub.globalError) hub.globalError = null
  else if (hub.revokedBanner) hub.revokedBanner = null
  else hub.globalToast = null
}
</script>
<template>
  <div v-if="message" :key="message" class="app-feedback" :class="{ warning }">
    <CircleAlert v-if="warning" /><Info v-else />
    <p :role="warning ? 'alert' : 'status'">{{ message }}</p>
    <Control variant="ghost" class="icon" aria-label="关闭提示" @click="dismiss"><X /></Control>
  </div>
</template>
<style scoped>
.app-feedback {
  animation: feedback-in 200ms var(--ease);
  flex: none;
  display: flex;
  gap: 9px;
  align-items: center;
  margin: 4px var(--space) 6px;
  padding: 0 0 0 13px;
  background: var(--wash);
  color: var(--accent);
  border-radius: 15px;
}
.warning {
  color: var(--amber);
  background: var(--caution);
}
.app-feedback > svg {
  width: 18px;
  height: 18px;
  flex: none;
}
.app-feedback p {
  flex: 1;
  min-width: 0;
  font-size: 0.875rem;
  font-weight: 500;
  max-height: 20vh;
  overflow: auto;
  padding: 9px 0;
}
.app-feedback .icon[data-slot] {
  color: inherit;
  flex: none;
}
.app-feedback .icon svg.lucide {
  width: 17px;
  height: 17px;
}
@keyframes feedback-in {
  from {
    opacity: 0.3;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
</style>
