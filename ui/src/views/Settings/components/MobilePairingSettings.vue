<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, shallowRef, watch } from 'vue'
import { Check, Copy, KeyRound, QrCode } from '@lucide/vue'
import QrcodeVue from 'qrcode.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import {
  decideMobilePairing,
  fetchMobilePairingStatus,
  generateMobilePairingCode,
  type MobileAdminStatusSnapshot,
  type MobilePairedDeviceSummary,
  type MobilePairingStatus,
} from '@/services/workbench-mobile'

const props = defineProps<{
  status: MobileAdminStatusSnapshot
  paths: string[]
  disabled: boolean
}>()
const emit = defineEmits<{ refresh: []; busy: [value: boolean] }>()
const active = shallowRef<MobilePairingStatus | null>(null)
const link = shallowRef('')
const error = shallowRef('')
const notice = shallowRef('')
const copied = shallowRef(false)
const busy = shallowRef(false)
const remaining = shallowRef(0)
const confirmed = shallowRef(false)
const qrBox = shallowRef<HTMLDivElement>()
const pending = computed(() => active.value?.pending)
const { displayed: shownRequest, release } = useDialogSnapshot(() => pending.value)
const repair = computed(() => props.status.devices.find((item) => item.deviceId === active.value?.repairDeviceId))
const full = computed(() => props.status.activeDeviceCount >= props.status.maxDevices)
const disabled = computed(() => props.disabled || busy.value || !props.paths.length)
const countdown = computed(() => {
  const value = remaining.value
  return [Math.floor(value / 60), value % 60].map((n) => String(n).padStart(2, '0')).join(':')
})
const routes = computed(() =>
  [active.value?.bonjourName && '同一 Wi-Fi', active.value?.remote && '公共中继'].filter(Boolean).join('、'),
)

let revision = 0
let polling = false
let timer: ReturnType<typeof setInterval> | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () => pending.value?.requestId,
  () => {
    confirmed.value = false
  },
  { flush: 'sync' },
)

function setBusy(value: boolean) {
  busy.value = value
  emit('busy', value)
}

function clear() {
  ++revision
  clearInterval(timer)
  clearTimeout(copyTimer)
  active.value = null
  link.value = ''
  copied.value = false
  confirmed.value = false
}

function invalidate() {
  const inviteId = active.value?.inviteId
  clear()
  if (inviteId) void decideMobilePairing({ inviteId, action: 'cancel' }).catch(() => {})
  setBusy(false)
}

onBeforeUnmount(invalidate)

function tick() {
  const invitation = active.value
  if (!invitation) return
  remaining.value = Math.max(0, Math.ceil((Date.parse(invitation.expiresAt) - Date.now()) / 1000))
  if (!remaining.value) {
    clear()
    setBusy(false)
    notice.value = '邀请已到期，请重新生成。'
    emit('refresh')
  }
}

// An older resident service exposes only the QR expiry in its regular status snapshot.
watch(
  () => props.status,
  (next, previous) => {
    const invite = active.value
    if (!invite || invite.inviteId) return
    const stale = invite.repairDeviceId
      ? previous?.directListeningUrl !== next.directListeningUrl ||
        previous?.relayUrl !== next.relayUrl ||
        !next.devices.some((device) => device.deviceId === invite.repairDeviceId && device.status === 'active')
      : next.activePairingCode?.expiresAt !== invite.expiresAt
    if (stale) {
      clear()
      notice.value = '二维码已失效，请核对下方设备列表。'
    }
  },
)

async function poll() {
  const invitation = active.value
  if (!invitation?.inviteId || polling || busy.value) return
  const version = revision
  polling = true
  try {
    const { activePairingCode } = await fetchMobilePairingStatus()
    if (version !== revision || busy.value) return
    if (activePairingCode?.inviteId !== invitation.inviteId) {
      clear()
      notice.value = '本次邀请已结束，请核对下方设备列表。'
      emit('refresh')
    } else {
      active.value = activePairingCode
      error.value = ''
    }
  } catch {
    if (version === revision && !busy.value) {
      invalidate()
      error.value = '无法核实邀请状态，请刷新后重新生成。'
    }
  } finally {
    polling = false
  }
}

async function generate(device?: MobilePairedDeviceSummary) {
  if (disabled.value || (!device && full.value)) return
  invalidate()
  const version = revision
  setBusy(true)
  error.value = notice.value = ''
  try {
    const result = await generateMobilePairingCode(120, device?.deviceId)
    if (version !== revision) {
      if (result.inviteId) void decideMobilePairing({ inviteId: result.inviteId, action: 'cancel' }).catch(() => {})
      return
    }
    active.value = { ...result, repairDeviceId: device?.deviceId }
    link.value = result.pairingUri
    tick()
    if (!active.value) return
    timer = setInterval(() => {
      tick()
      void poll()
    }, 900)
    await nextTick()
    qrBox.value?.focus()
  } catch (err) {
    if (version === revision) error.value = err instanceof Error ? err.message : '未能生成邀请，请刷新后重试。'
  } finally {
    if (version === revision) setBusy(false)
  }
}

async function decide(action: 'approve' | 'reject' | 'cancel') {
  const invite = active.value
  if (!invite || busy.value || (action === 'approve' && !confirmed.value)) return
  const version = ++revision
  setBusy(true)
  error.value = notice.value = ''
  try {
    await decideMobilePairing({
      inviteId: invite.inviteId,
      requestId: invite.pending?.requestId,
      action,
      ...(action === 'approve' ? { wordsConfirmed: true } : {}),
    })
    if (version !== revision) return
    active.value = { ...invite, pending: undefined, approved: action === 'approve' }
    if (action === 'cancel') {
      clear()
      notice.value = '已取消邀请，原二维码、链接及设备码均已失效。'
    } else if (action === 'reject') {
      notice.value = '已拒绝本次申请。'
    } else {
      link.value = ''
    }
  } catch (err) {
    if (version === revision) error.value = err instanceof Error ? err.message : '无法确认结果，请重新核对。'
  } finally {
    if (version === revision || !active.value) setBusy(false)
    void poll()
  }
}

async function copy() {
  const version = revision
  try {
    await navigator.clipboard.writeText(link.value)
    if (version !== revision) return
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 2000)
  } catch {
    if (version === revision) notice.value = '无法写入剪贴板，请扫码或输入设备码。'
  }
}

defineExpose({ generate, invalidate })
</script>

<template>
  <Card class="platform-section block gap-0 py-0 shadow-none">
    <div class="section-heading">
      <div class="flex items-center gap-2">
        <QrCode class="size-4 text-primary" aria-hidden="true" />
        <h2>{{ repair ? '修复原设备连接' : '添加设备' }}</h2>
      </div>
      <Badge :variant="full ? 'outline' : 'secondary'"
        >已配对 {{ status.activeDeviceCount }} / {{ status.maxDevices }} 台</Badge
      >
    </div>
    <p class="muted mb-3 text-[13px]">
      {{
        paths.length ? '可通过 ' + paths.join('、') + ' 连接。跨网需在 iPhone 上另行实测。' : '请先开启当前私网或远程连接。'
      }}
      {{ full ? '可从下方设备列表修复原连接。' : '新设备默认关闭 L3 高权。' }}
    </p>
    <Alert v-if="error" variant="destructive" role="alert">{{ error }}</Alert>
    <p v-if="notice" role="status" class="mb-2 text-sm">{{ notice }}</p>
    <Button v-if="!active" size="sm" :disabled="disabled || full" @click="generate()">
      <KeyRound class="size-4" aria-hidden="true" />{{ busy ? '生成中…' : '生成 120 秒一次性邀请' }}
    </Button>
    <div v-else ref="qrBox" tabindex="-1" class="invitation">
      <QrcodeVue
        v-if="!active.approved"
        class="qr-matrix"
        render-as="svg"
        :value="link"
        :size="244"
        level="M"
        :margin="4"
        role="img"
        :aria-label="repair ? '原设备修复码' : '一次性设备配对码'"
      />
      <div class="details">
        <div class="flex flex-wrap items-center gap-3">
          <strong>{{ status.hostAlias }} · {{ status.shortFingerprint }}</strong>
          <Badge variant="outline">剩余 {{ countdown }}</Badge>
        </div>
        <p v-if="repair">请在「{{ repair.deviceName }}」上选择修复原主机，仅更新连接路径。</p>
        <p v-if="active.approved" role="status">
          已允许，请在 iPhone 上完成{{ repair ? '修复' : '登记' }}。原二维码和设备码已失效。
        </p>
        <template v-else>
          <div v-if="active.deviceCode">
            <p class="muted">设备码 · {{ routes }}</p>
            <div class="digits">{{ active.deviceCode.slice(0, 3) }} {{ active.deviceCode.slice(3) }}</div>
            <p v-if="active.bonjourName">
              同网发现标识 <strong>{{ active.bonjourName }}</strong>
            </p>
            <p>输入设备码后，请核对两端的四个词，再在本机允许。</p>
          </div>
          <p v-if="active.localError" role="status">{{ active.localError }}</p>
          <p v-if="!active.remote && status.relayMode === 'public'" role="status">
            公共中继设备码暂不可用，可扫码或粘贴链接。
          </p>
          <p class="muted">扫码或粘贴链接后，请在手机核实指纹。邀请仅限本人使用。</p>
        </template>
        <div class="flex flex-wrap gap-2">
          <Button v-if="!active.approved" size="sm" variant="outline" @click="copy">
            <Check v-if="copied" aria-hidden="true" /><Copy v-else aria-hidden="true" />
            {{ copied ? '已复制' : '复制链接' }}
          </Button>
          <Button size="sm" variant="outline" :disabled="disabled" @click="generate(repair)">重新生成</Button>
          <Button v-if="active.inviteId" size="sm" variant="ghost" :disabled="busy" @click="decide('cancel')"
            >取消邀请</Button
          >
        </div>
      </div>
    </div>
    <Dialog
      v-if="shownRequest"
      :key="shownRequest.requestId"
      :open="!!pending"
      @update:open="
        (open) => {
          if (!open) void decide('reject')
        }
      "
    >
      <DialogContent @close-auto-focus="release">
        <DialogHeader>
          <DialogTitle>{{ repair ? '允许修复原设备连接？' : '允许这部手机加入？' }}</DialogTitle>
          <DialogDescription
            >「{{ shownRequest.deviceName }}」发起了设备码申请。请按顺序核对手机上的四个词，剩余
            {{ countdown }}。</DialogDescription
          >
        </DialogHeader>
        <ol class="words">
          <li v-for="(word, index) in shownRequest.words" :key="index">{{ word }}</li>
        </ol>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="confirmed" type="checkbox" :disabled="busy" />
          我已确认两端的四个词完全一致
        </label>
        <p v-if="error" role="alert">{{ error }}</p>
        <DialogFooter>
          <Button variant="outline" :disabled="busy" @click="decide('reject')">拒绝</Button>
          <Button :disabled="busy || !confirmed" @click="decide('approve')">允许</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
</template>

<style scoped>
.invitation {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  padding: 12px;
  background: var(--brand-color-bg-layout);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.qr-matrix {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  background: white;
}
.details {
  display: flex;
  flex-direction: column;
  flex: 1 1 260px;
  gap: 10px;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.digits {
  font:
    600 30px/1.5 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
  letter-spacing: 0.12em;
  color: var(--primary);
  user-select: all;
}
.words {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
  gap: 8px;
  text-align: center;
}
.words li {
  font-size: 16px;
  font-weight: 600;
  padding-block: 12px;
  background: var(--muted);
  border-radius: 6px;
}
</style>
