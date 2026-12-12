<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  CircleAlert,
  ChevronDown,
  Link2,
  LockKeyhole,
  Fingerprint,
  Unplug,
  RefreshCw,
  WifiOff,
} from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { clock, connection } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
import Device from '@/ui/Device.vue'
import Panel from '@/ui/Panel.vue'
import AppMark from '@/ui/AppMark.vue'
const hub = useMobileHubStore()
const expanded = ref(''),
  pairing = ref(false),
  remove = ref(''),
  busy = ref(false),
  error = ref(''),
  uri = ref(''),
  token = ref(''),
  device = ref('')
const target = computed(() => hub.hosts[remove.value])
function close() {
  pairing.value = false
  remove.value = uri.value = token.value = error.value = ''
}
async function confirm() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (pairing.value) await hub.pairHostWithUri(uri.value.trim(), device.value, token.value)
    else if (target.value) await hub.voluntaryUnpairHost(remove.value)
    close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败，请重新核对。'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="hosts-section" v-if="hub.hostList.length">
    <div class="section row">
      <h3>
        已配对 <span>{{ hub.hostList.length }}</span>
      </h3>
      <small>{{ hub.hostList.filter((h) => h.state === 'online').length }} 台在线</small>
    </div>
    <div v-for="(h, index) in hub.hostList" class="box device" :key="h.profile.hostId">
      <Control
        variant="ghost"
        class="device-trigger"
        :aria-expanded="expanded === h.profile.hostId"
        @click="expanded = expanded === h.profile.hostId ? '' : h.profile.hostId"
      >
        <Device :server="h.platform === 'linux'" :alternate="index % 2 === 1" />
        <span class="grow"
          ><strong>{{ h.profile.hostAlias }}</strong
          ><span class="device-meta"
            >{{ h.profile.shortFingerprint }}<i />{{ h.profile.highPrivilege ? '已获 L3' : '普通权限' }}</span
          ></span
        >
        <span class="device-status"
          ><span :class="hub.available(h.profile.hostId) ? 'connected' : 'quiet'"
            ><WifiOff v-if="h.state !== 'online'" /><CircleAlert v-else-if="h.stalled" /><i
              class="dot"
              v-else
            />{{ connection(h) }}</span
          ><small>{{ clock(h.lastSeenAt) }}</small></span
        ><ChevronDown />
      </Control>
      <div v-if="expanded === h.profile.hostId" class="stack details">
        <small
          ><Fingerprint />{{ h.route === 'direct' ? '直连' : h.route === 'relay' ? '中继' : '等待连接' }} ·
          {{ h.profile.hostFingerprint }}</small
        >
        <p v-if="h.state === 'fingerprint_mismatch'">
          主机指纹已改变，已停止连接。请在桌面核对，再解除并重新配对。
        </p>
        <p v-else-if="h.stalled || h.state !== 'online'">
          {{ h.statusMessage || '检查主机工作台与网络后重新连接。' }}
        </p>
        <p v-else-if="!h.profile.highPrivilege">需要桌面控制或派发时，请在主机为此设备开启 L3。</p>
        <Control
          variant="outline"
          v-if="h.state !== 'fingerprint_mismatch'"
          :disabled="h.syncing || hub.clientOffline"
          @click="hub.reconnect(h.profile.hostId)"
          ><RefreshCw />{{ h.state === 'online' ? '刷新状态' : '重新连接' }}</Control
        >
        <Control
          v-if="hub.l2RemainingSeconds(h.profile.hostId)"
          variant="outline"
          @click="hub.lockHostL2Window(h.profile.hostId)"
          ><LockKeyhole />关闭本机 L2</Control
        >
        <details v-if="h.recentAudit.length">
          <summary>最近操作</summary>
          <small v-for="(line, i) in h.recentAudit" :key="i"
            >{{ clock(line.createdAt) }} · {{ line.level }} · {{ line.action }} · {{ line.outcome }}</small
          >
        </details>
        <Control variant="ghost" @click="remove = h.profile.hostId"><Unplug />解除配对</Control>
      </div>
    </div>
  </section>
  <section v-else class="box stack center-state">
    <AppMark />
    <h3>连接第一台工作台</h3>
    <p>在主机的「移动设备」中生成一次性配对码。</p>
  </section>
  <Control @click="pairing = true"><Link2 />配对主机</Control>
  <Panel v-if="pairing || target" :title="pairing ? '配对主机' : '解除配对'" @close="!busy && close()">
    <template v-if="pairing">
      <label class="field">设备名称<input v-model="device" placeholder="我的手机" maxlength="64" /></label>
      <label class="field"
        >一次性配对链接<textarea
          v-model="uri"
          rows="3"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="粘贴工作台生成的链接"
        />
      </label>
      <label class="field">中继口令（可选）<input v-model="token" type="password" autocomplete="off" /></label>
    </template>
    <p v-else>
      {{ hub.hostDisplayLabel(remove) }} 的本地私钥与草稿将被清除。{{
        target?.state !== 'online' ? '主机当前离线，请回到桌面释放配额。' : '再次连接需要重新配对。'
      }}
    </p>
    <p v-if="error" role="alert" class="hint">{{ error }}</p>
    <Control
      :variant="pairing ? 'default' : 'destructive'"
      :disabled="busy || (pairing && !uri.trim())"
      @click="confirm"
      >{{ busy ? '处理中…' : pairing ? '配对并连接' : '确认解除配对' }}</Control
    >
  </Panel>
</template>
