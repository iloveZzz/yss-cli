<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { MobileAdminStatusSnapshot, MobileRelayMode } from '@/services/workbench-mobile'

const props = defineProps<{ status: MobileAdminStatusSnapshot; disabled: boolean }>()
const emit = defineEmits<{ change: [mode: MobileRelayMode] }>()
const selected = shallowRef<Exclude<MobileRelayMode, 'off'>>('public')
const preferred = computed(() => (props.status.relayMode === 'off' ? selected.value : props.status.relayMode))
watch(
  () => [props.status.relayMode, props.status.customRelayUrl],
  () => {
    if (props.status.relayMode !== 'off') selected.value = props.status.relayMode
    else if (!props.status.customRelayUrl) selected.value = 'public'
  },
  { immediate: true },
)

function select(mode: Exclude<MobileRelayMode, 'off'>) {
  if (props.status.relayMode === 'off') selected.value = mode
  else emit('change', mode)
}
</script>

<template>
  <div class="push-section">
    <div class="network-option">
      <h3 class="remote-title">允许远程连接</h3>
      <button
        type="button"
        class="remote-switch"
        role="switch"
        aria-label="允许远程连接"
        :aria-checked="status.relayMode !== 'off'"
        :disabled="disabled"
        @click="emit('change', status.relayMode === 'off' ? preferred : 'off')"
      >
        <span />
      </button>
      <span>{{ status.relayMode === 'off' ? '已关闭' : status.relayConnected ? '已连接' : '未连接' }}</span>
    </div>
    <div class="network-option" role="group" aria-label="远程路径">
      <label v-for="mode in ['public', 'custom'] as const" :key="mode" class="checkbox-label">
        <input
          type="radio"
          name="remote-path"
          :checked="preferred === mode"
          :disabled="disabled || (mode === 'custom' && !status.customRelayUrl)"
          @change="select(mode)"
        />
        {{ mode === 'public' ? 'YSS 公共中继' : '自定义中继' }}
      </label>
      <span v-if="!status.customRelayUrl" class="muted">可在下方配置自定义中继</span>
    </div>
    <p class="muted section-desc">
      {{
        preferred === 'public'
          ? '开启后本机会主动连接 124.222.97.51，支持跨网扫码和设备码。业务内容端到端加密，无需账号。'
          : '使用已保存的自定义中继。跨网可扫码或粘贴链接，设备码仅限已开启的当前私网。'
      }}
    </p>
    <p v-if="status.relayUnavailable" role="status" class="section-desc">
      {{ status.relayUnavailable }}{{ status.directReady ? '可先用直连。' : '' }}
    </p>
  </div>
</template>

<style scoped>
.push-section {
  border-top: 1px solid var(--yss-colors-border);
  padding-top: 14px;
  margin-top: 8px;
}
.section-desc {
  margin: 0 0 14px;
  font-size: 13px;
}
.checkbox-label {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  cursor: pointer;
  gap: 6px;
}
.push-section h3.remote-title {
  font-size: 14px;
  font-weight: 600;
  margin: 0;
}
.remote-switch {
  display: inline-flex;
  width: 32px;
  height: 19px;
  border-radius: 999px;
  padding: 3px;
  background: var(--muted-foreground);
  cursor: pointer;
}
.remote-switch span {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: white;
}
.remote-switch[aria-checked='true'] {
  background: var(--primary);
}
.remote-switch[aria-checked='true'] span {
  transform: translateX(13px);
}
.remote-switch:disabled {
  opacity: 0.55;
  cursor: wait;
}
.network-option {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 13px;
  margin-bottom: 12px;
}
</style>
