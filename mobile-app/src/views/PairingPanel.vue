<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Globe2, Link2, ScanLine, ShieldCheck, Wifi } from '@lucide/vue'
import type { PairingQrPayload, X25519IdentityKeyPair } from '@yss/mobile-e2ee'
import { currentDevicePlatform, scanPairing } from '@/native/capacitor-bridge'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { pathLabel } from '@/stores/host-connectivity'
import { useDeviceCode } from './useDeviceCode'
import Panel from '@/ui/Panel.vue'
import Control from '@/ui/Control.vue'

const hub = useMobileHubStore()
const panel = hub.pairing
const target = panel?.repairId
const stage = ref<'input' | 'reviewing' | 'confirm' | 'connecting'>('input')
const busy = computed(() => stage.value === 'connecting' || stage.value === 'reviewing')
const uri = ref(''),
  device = ref(''),
  error = ref('')
const preview = ref<PairingQrPayload>()
const linkOpen = ref(false)
const codeField = ref<HTMLInputElement>()
const {
  digits,
  status,
  services,
  review: words,
  approved,
  confirmed,
  remaining,
  reset,
  update,
  focusDigits,
  paste,
  local,
  choose,
  remote,
  confirm,
} = useDeviceCode(device, error, connect)
const requesting = computed(() => status.value === 'connecting')
const cellular = computed(() => hub.networkPath.kind === 'cellular')

function changeMode() {
  reset()
  error.value = uri.value = ''
  linkOpen.value = !linkOpen.value
  void nextTick(() => (linkOpen.value ? field.value : codeField.value)?.focus())
}
const label = target ? '修复连接' : '配对主机'
const fingerprint = ref<HTMLElement>()
const field = ref<HTMLTextAreaElement>()
const ios = currentDevicePlatform() === 'ios'
function displayPaths(p: { directUrl?: string; relayUrl?: string }) {
  function host(url: string) {
    try {
      return new URL(url).host
    } catch {
      return '地址不可用'
    }
  }
  return (
    [p.directUrl && '私网 ' + host(p.directUrl), p.relayUrl && '中继 ' + host(p.relayUrl)]
      .filter(Boolean)
      .join('、') || '暂无路径'
  )
}

async function review(scan = false) {
  if (busy.value) return
  reset()
  error.value = ''
  stage.value = 'reviewing'
  try {
    if (scan) {
      try {
        uri.value = (await scanPairing()).uri
      } catch {
        linkOpen.value = false
        throw Error('未完成扫码。可直接输入设备码，或粘贴工作台生成的链接。')
      }
    }
    preview.value = await hub.reviewPairing(uri.value.trim(), target)
    stage.value = 'confirm'
    await nextTick()
    fingerprint.value?.focus()
  } catch (cause) {
    stage.value = 'input'
    error.value =
      cause instanceof Error && !(cause instanceof TypeError) ? cause.message : '链接无效，请核对后再试。'
    await nextTick()
    if (linkOpen.value) field.value?.focus()
    else codeField.value?.focus()
  }
}

async function connect(link: string, keys?: X25519IdentityKeyPair) {
  if (busy.value || !link) return
  stage.value = 'connecting'
  try {
    await hub.pairHostWithUri(link, device.value, target, keys)
    if (hub.pairing === panel) hub.pairing = undefined
  } catch (cause) {
    error.value =
      cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message
        : '暂时无法确认，请在可信桌面核对设备列表。'
    stage.value = 'input'
    preview.value = undefined
  }
}
</script>
<template>
  <Panel
    :title="preview ? '核对主机身份' : words ? '核对四个提示词' : label"
    :busy="busy"
    :protected="!!uri || !!digits || !!words"
    @close="hub.pairing = undefined"
  >
    <template v-if="words">
      <section class="identity box stack" aria-live="polite">
        <ShieldCheck />
        <b>{{ words.hostAlias }} · {{ words.shortFingerprint }}</b>
        <div class="words">
          <strong v-for="(word, i) in words.words" :key="i">{{ word }}</strong>
        </div>
        <p>请按顺序核对 Mac 上的四个词。全部一致时，在 Mac 上允许本次申请。</p>
        <small aria-live="off">{{ approved ? 'Mac 已允许' : '等待 Mac 允许' }} · 剩余 {{ remaining }} 秒</small>
        <small v-if="target">修复只更新连接，保留原授权、草稿和回执。</small>
      </section>
      <Control :disabled="confirmed" @click="confirm">
        {{ confirmed ? '已核对，等待工作台允许…' : '四个词一致' }}
      </Control>
      <Control variant="outline" @click="reset()">不一致，取消申请</Control>
    </template>
    <template v-else-if="preview">
      <section class="identity box stack">
        <ShieldCheck />
        <p>请与 Mac 上显示的指纹逐字核对。</p>
        <b>{{ preview.hostAlias }}</b>
        <strong ref="fingerprint" tabindex="-1">{{ preview.shortFingerprint }}</strong>
        <small>{{ preview.hostFingerprint.split(':').join(' ') }}</small>
        <p v-if="target">
          原设备 · {{ displayPaths(hub.hosts[target].profile) }}<br />→ {{ displayPaths(preview) }}
        </p>
        <p v-else>{{ pathLabel(preview) }} · 普通设备</p>
        <small v-if="preview.relayUnavailable">跨网未启用 · {{ preview.relayUnavailable }}</small>
        <small v-if="target">保留原授权、草稿和待核实回执。临时核验将失效。</small>
      </section>
      <Control :disabled="busy || hub.clientOffline" @click="connect(uri.trim())">
        {{ busy ? '正在核实主机和设备…' : target ? '核实并修复' : '确认配对' }}
      </Control>
    </template>
    <p v-else-if="stage === 'connecting'" role="status">正在核实工作台和设备授权…</p>
    <template v-else>
      <p v-if="target">请在可信 Mac 为这台 iPhone 生成修复邀请。无需新增设备。</p>
      <label v-else class="field">
        设备名称
        <input v-model="device" :disabled="busy || requesting" placeholder="我的手机" maxlength="64" />
      </label>
      <Control v-if="ios" :disabled="busy || requesting" @click="review(true)">
        <ScanLine />{{ target ? '扫码修复连接' : '扫描工作台二维码' }}
      </Control>
      <template v-if="!linkOpen">
        <label class="digits-field">
          {{ target ? '输入六位修复码' : '输入六位设备码' }}
          <span class="digits">
            <input
              ref="codeField"
              :value="digits"
              inputmode="numeric"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              :disabled="busy || requesting"
              @focus="focusDigits"
              @click="focusDigits"
              @keydown.backspace="focusDigits"
              @paste="paste"
              @input="update"
            />
            <span v-for="i in 6" :key="i" :class="{ next: i === digits.length + 1 }" aria-hidden="true">
              {{ digits[i - 1] }}
            </span>
          </span>
        </label>
        <template v-if="services.length">
          <p role="status">找到多个工作台。选择 Mac 上显示的临时标识。</p>
          <Control v-for="service in services" :key="service.name" variant="outline" @click="choose(service)">
            {{ service.name }}
          </Control>
        </template>
        <p v-if="requesting" role="status">正在与工作台建立加密连接…</p>
        <template v-else>
          <small v-if="cellular">当前使用蜂窝网络。如已在 Mac 开启公共中继，可选择远程查找。</small>
          <Control
            :variant="cellular ? 'ghost' : 'outline'"
            :disabled="busy || digits.length !== 6 || status === 'discovering'"
            @click="local"
          >
            <Wifi />{{ status === 'discovering' ? '正在同一 Wi-Fi 查找…' : '在同一 Wi-Fi 查找' }}
          </Control>
          <Control
            :variant="cellular ? 'default' : 'outline'"
            :disabled="busy || digits.length !== 6 || hub.clientOffline"
            @click="remote"
          >
            <Globe2 />通过远程中继查找
          </Control>
        </template>
      </template>
      <template v-else>
        <label class="field">
          {{ target ? '原设备修复链接' : '一次性配对链接' }}
          <textarea
            v-model="uri"
            ref="field"
            :disabled="busy"
            rows="3"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="粘贴工作台生成的完整链接"
          />
        </label>
        <Control variant="outline" :disabled="busy || !uri.trim()" @click="review()">
          {{ busy ? '正在核对…' : '核对主机身份' }}
        </Control>
      </template>
      <Control v-if="!requesting" variant="ghost" :disabled="busy" @click="changeMode">
        <Link2 v-if="!linkOpen" />{{ linkOpen ? '使用设备码' : '粘贴完整配对链接' }}
      </Control>
    </template>
    <p v-if="hub.clientOffline" role="status" class="hint">手机无网络，请恢复网络后继续。</p>
    <p v-if="error" role="alert" class="hint">{{ error }}</p>
    <Control v-if="!words" variant="ghost" :disabled="busy" @click="hub.pairing = undefined">取消</Control>
  </Panel>
</template>
<style scoped>
.identity {
  text-align: center;
  align-items: center;
  gap: 12px;
  padding: 20px;
}
.identity p {
  overflow-wrap: anywhere;
}
.identity svg {
  width: 36px;
  height: 36px;
  color: var(--accent);
}
.identity strong {
  font:
    650 1.25rem/1.45 ui-monospace,
    monospace;
  color: var(--accent);
  overflow-wrap: anywhere;
}
.digits-field {
  display: grid;
  gap: 8px;
  font-size: 0.875rem;
  font-weight: 550;
}
.digits {
  position: relative;
  display: flex;
  gap: 6px;
}
.digits input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  font-size: 1rem;
}
.digits span {
  flex: 1;
  text-align: center;
  font:
    600 1.5rem/50px ui-monospace,
    monospace;
  height: 52px;
  border-radius: 12px;
  border: 1px solid var(--hair);
  background: var(--subtle);
}
.digits span:nth-of-type(4) {
  margin-left: 8px;
}
.digits:focus-within .next,
.digits:focus-within span:last-child:not(:empty) {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--wash);
}
.words {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  width: 100%;
}
.words strong {
  background: var(--wash);
  border-radius: 12px;
  padding: 8px 2px;
}
</style>
