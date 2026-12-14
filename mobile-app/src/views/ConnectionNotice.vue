<script setup lang="ts">
import { ScanLine } from '@lucide/vue'
import { useMobileHubStore, type HostRuntimeView } from '@/stores/mobile-hub'
import { connection, receiptTime } from '@/stores/mobile-data'
import { hasCredentials } from '@/stores/host-connectivity'
import Control from '@/ui/Control.vue'
defineProps<{ host: HostRuntimeView }>()
const hub = useMobileHubStore()
</script>
<template>
  <div class="box stack">
    <strong>{{ hub.hostDisplayLabel(host.profile.hostId) }} · {{ connection(host) }}</strong>
    <p v-if="host.history.blockedFingerprint" class="hint">
      主机指纹已变化。期望 {{ host.profile.hostFingerprint }}，收到 {{ host.history.blockedFingerprint }}。
      已停止连接，请回可信桌面核实身份。
    </p>
    <p v-else-if="!hasCredentials(host)">缺少原设备凭据。请在可信桌面处理原登记，再按新设备配对。</p>
    <p v-else-if="host.history.pairingPending">
      请在「主机」查询原登记。如仍无法核实，请回到可信桌面检查设备列表。
    </p>
    <template v-else>
      <p>{{ host.statusMessage || host.syncError || '请确认 Mac 已唤醒，工作台服务已启动。' }}</p>
      <small v-if="host.lastSeenAt"
        >上次同步 {{ receiptTime(host.lastSeenAt) }} · 恢复后只查原请求，不会重发。</small
      >
      <Control
        v-if="host.state === 'host_offline'"
        variant="outline"
        @click="hub.pairing = { repairId: host.profile.hostId }"
      >
        <ScanLine />修复连接
      </Control>
    </template>
  </div>
</template>
