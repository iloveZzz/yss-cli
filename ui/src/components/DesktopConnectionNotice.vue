<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

interface ConnectionNotice { message: string; pending: boolean }
interface ConnectionBridge {
  onConnectionState?: (listener: (value: ConnectionNotice) => void) => () => void
  connectionAction?: (action: 'retry' | 'diagnose') => void
}

const bridge = (window as Window & { yssDesktopNavigation?: ConnectionBridge }).yssDesktopNavigation
const notice = shallowRef<ConnectionNotice>()
let unsubscribe: (() => void) | undefined
onMounted(() => {
  unsubscribe = bridge?.onConnectionState?.(value => { notice.value = value })
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <Teleport to="body">
    <Alert v-if="notice?.message" class="connection-notice" role="status" aria-live="polite">
      <AlertDescription>{{ notice.message }}</AlertDescription>
      <template v-if="!notice.pending">
        <Button type="button" size="xs" variant="outline" @click="bridge?.connectionAction?.('retry')">重新连接</Button>
        <Button type="button" size="xs" variant="ghost" @click="bridge?.connectionAction?.('diagnose')">查看诊断</Button>
        <Button type="button" size="xs" variant="ghost" @click="notice = undefined">关闭</Button>
      </template>
    </Alert>
  </Teleport>
</template>

<style scoped>
.connection-notice {
  position: fixed;
  inset: 48px 12px auto auto;
  z-index: 90;
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  width: fit-content;
  max-width: min(560px, calc(100vw - 24px));
  background: var(--brand-color-bg-container);
  box-shadow: 0 4px 18px #19263e1a;
  -webkit-app-region: no-drag;
}
</style>
