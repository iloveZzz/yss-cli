<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, Copy, KeyRound, QrCode, RefreshCw, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { dshWorkbenchView } from '@/services/workbench'
import {
  fetchMobileAdminStatus,
  fetchMobileAuditLog,
  generateMobilePairingCode,
  revokeMobileDevice,
  saveMobileHostConfig,
  sendMobileTestPush,
  setMobileDeviceHighPrivilege,
  type MobileAdminStatusSnapshot,
  type MobileAuditEventItem,
  type MobilePairedDeviceSummary,
  type MobilePairingCodeResult,
} from '@/services/workbench-mobile'

const props = defineProps<{ active: boolean }>()

const status = shallowRef<MobileAdminStatusSnapshot | null>(null)
const auditItems = shallowRef<MobileAuditEventItem[]>([])
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')

// Host config form state
const hostAlias = ref('')
const relayUrl = ref('')
const relayToken = ref('')
const directUrl = ref('')
const directListenEnabled = ref(false)
const wecomWebhookUrl = ref('')
const feishuWebhookUrl = ref('')
const apnsGatewayUrl = ref('')
const catWaitingInput = ref(true)
const catSuspended = ref(true)
const catFinished = ref(true)
const catInterrupted = ref(true)

// Pairing challenge state (120s single-use)
const pairing = shallowRef<MobilePairingCodeResult | null>(null)
const pairingSecondsLeft = shallowRef(0)
const copiedUri = shallowRef(false)
let countdownTimer: ReturnType<typeof setInterval> | undefined

// Revoke dialog state
const revokeTarget = shallowRef<MobilePairedDeviceSummary | null>(null)
const revokeStopInFlight = ref(false)
const revoking = shallowRef(false)
const togglingDeviceId = shallowRef('')

const isOwnerCapable = computed(() => !dshWorkbenchView.value)
const activeDevices = computed(() => (status.value?.devices ?? []).filter((d) => d.status === 'active'))
const atDeviceLimit = computed(() => {
  const s = status.value
  return Boolean(s && s.activeDeviceCount >= s.maxDevices)
})

function syncFormFromStatus(s: MobileAdminStatusSnapshot) {
  hostAlias.value = s.hostAlias
  relayUrl.value = s.relayUrl
  directUrl.value = s.directUrl
  directListenEnabled.value = s.directListenEnabled
  wecomWebhookUrl.value = s.pushBridge.wecomWebhookUrl
  feishuWebhookUrl.value = s.pushBridge.feishuWebhookUrl
  apnsGatewayUrl.value = s.pushBridge.apnsGatewayUrl
  catWaitingInput.value = s.pushBridge.enabledCategories.waitingInput !== false
  catSuspended.value = s.pushBridge.enabledCategories.suspended !== false
  catFinished.value = s.pushBridge.enabledCategories.finished !== false
  catInterrupted.value = s.pushBridge.enabledCategories.interrupted !== false
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = undefined
  }
}

function startCountdown(expiresAtIso: string) {
  stopCountdown()
  const tick = () => {
    const left = Math.max(0, Math.ceil((Date.parse(expiresAtIso) - Date.now()) / 1000))
    pairingSecondsLeft.value = left
    if (left <= 0) {
      stopCountdown()
      pairing.value = null
    }
  }
  tick()
  countdownTimer = setInterval(tick, 1000)
}

/** Deterministic offline visual matrix preview for the pairing URI (zero external CDN). */
const qrCells = computed(() => {
  const text = pairing.value?.pairingUri ?? ''
  if (!text) return [] as boolean[]
  const size = 21
  const grid = new Array<boolean>(size * size).fill(false)
  const setFinder = (ox: number, oy: number) => {
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const edge = x === 0 || x === 6 || y === 0 || y === 6
        const inner = x >= 2 && x <= 4 && y >= 2 && y <= 4
        grid[(oy + y) * size + (ox + x)] = edge || inner
      }
    }
  }
  setFinder(0, 0)
  setFinder(size - 7, 0)
  setFinder(0, size - 7)
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inFinder = (x < 8 && y < 8) || (x >= size - 8 && y < 8) || (x < 8 && y >= size - 8)
      if (inFinder) continue
      const idx = y * size + x
      const charCode = text.charCodeAt(idx % text.length)
      h ^= charCode + idx
      h = Math.imul(h, 16777619)
      grid[idx] = ((h >>> 0) & 1) === 1
    }
  }
  return grid
})

async function refresh() {
  if (!isOwnerCapable.value) return
  loading.value = true
  error.value = ''
  try {
    const [s, audit] = await Promise.all([fetchMobileAdminStatus(), fetchMobileAuditLog(50)])
    status.value = s
    auditItems.value = audit.items
    syncFormFromStatus(s)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function handleSaveConfig() {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const next = await saveMobileHostConfig({
      hostAlias: hostAlias.value.trim(),
      relayUrl: relayUrl.value.trim(),
      ...(relayToken.value.trim() ? { relayToken: relayToken.value.trim() } : {}),
      directUrl: directUrl.value.trim(),
      directListenEnabled: directListenEnabled.value,
      pushBridge: {
        apnsGatewayUrl: apnsGatewayUrl.value.trim(),
        wecomWebhookUrl: wecomWebhookUrl.value.trim(),
        feishuWebhookUrl: feishuWebhookUrl.value.trim(),
        enabledCategories: {
          waitingInput: catWaitingInput.value,
          suspended: catSuspended.value,
          finished: catFinished.value,
          interrupted: catInterrupted.value,
        },
      },
    })
    status.value = next
    relayToken.value = ''
    syncFormFromStatus(next)
    notice.value = '移动端远程连接与零明文推送配置已保存。'
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

async function handleGeneratePairing() {
  error.value = ''
  notice.value = ''
  try {
    const res = await generateMobilePairingCode(120)
    pairing.value = res
    copiedUri.value = false
    startCountdown(res.expiresAt)
    notice.value = '已生成新的 120 秒一次性配对码（此前未使用的旧配对码已立即作废）。'
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function copyPairingUri() {
  if (!pairing.value?.pairingUri) return
  try {
    await navigator.clipboard.writeText(pairing.value.pairingUri)
    copiedUri.value = true
    setTimeout(() => {
      copiedUri.value = false
    }, 2000)
  } catch {
    copiedUri.value = false
  }
}

async function toggleL3Grant(device: MobilePairedDeviceSummary) {
  togglingDeviceId.value = device.deviceId
  error.value = ''
  notice.value = ''
  try {
    await setMobileDeviceHighPrivilege(device.deviceId, !device.highPrivilege)
    await refresh()
    notice.value = !device.highPrivilege
      ? `已为「${device.deviceName}」授予桌面高权（L3），移动端每笔高权操作仍强制单次生物识别核验。`
      : `已取消「${device.deviceName}」的桌面高权（L3）授信（L0–L2 连接保持不断）。`
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    togglingDeviceId.value = ''
  }
}

function openRevokeDialog(device: MobilePairedDeviceSummary) {
  revokeTarget.value = device
  // FR-02.3: default UNCHECKED to keep in-flight rounds running unless explicitly checked.
  revokeStopInFlight.value = false
}

async function confirmRevoke() {
  const target = revokeTarget.value
  if (!target) return
  revoking.value = true
  error.value = ''
  notice.value = ''
  try {
    const out = await revokeMobileDevice(target.deviceId, {
      stopInFlightRounds: revokeStopInFlight.value,
    })
    revokeTarget.value = null
    await refresh()
    notice.value = out.stoppedInFlightRounds
      ? `已吊销「${target.deviceName}」、清空推送令牌并同步急停其发起的在途轮次。`
      : `已吊销「${target.deviceName}」并清空推送令牌，原有在途轮次继续在本机完成。`
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    revoking.value = false
  }
}

async function handleTestPush() {
  error.value = ''
  notice.value = ''
  try {
    const res = await sendMobileTestPush()
    if (res.errors.length > 0) {
      error.value = `零明文测试推送部分失败：${res.errors.join('；')}`
    } else {
      notice.value = `零明文脱敏测试推送已发送（设备 ${res.deliveredDevices} 台，企微 ${res.deliveredWecom ? '成功' : '未配置'}，飞书 ${res.deliveredFeishu ? '成功' : '未配置'}）。`
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

watch(
  () => props.active,
  (isActive) => {
    if (isActive && !status.value && isOwnerCapable.value) {
      void refresh()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopCountdown()
})
</script>

<template>
  <div class="mobile-settings-stack">
    <Alert v-if="!isOwnerCapable" variant="destructive">
      移动设备配对、L3 高权授信开关、吊销设备及远程中继配置仅限本机桌面高权管理面（owner）或无头主机本机终端操作。
    </Alert>

    <template v-else>
      <Alert v-if="error" variant="destructive" role="alert">{{ error }}</Alert>
      <Alert v-if="notice">{{ notice }}</Alert>

      <Card class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <div class="heading-left">
            <Smartphone class="size-4" aria-hidden="true" />
            <h2>本机主机身份与端到端加密（E2EE）</h2>
          </div>
          <div class="heading-actions">
            <Badge v-if="status" variant="outline">
              短指纹 {{ status.shortFingerprint }}
            </Badge>
            <Badge v-if="status" :variant="status.relayConnected ? 'secondary' : 'outline'">
              {{ status.relayConnected ? '中继已在线' : (status.relayUrl ? '中继重连中' : '未配中继') }}
            </Badge>
            <Button size="sm" variant="outline" :disabled="loading" @click="refresh">
              <RefreshCw class="size-3.5" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        <p class="muted section-desc">
          工作台核心始终仅监听本机回环地址（<code>127.0.0.1</code>），绝不开放公网入站端口；关闭主窗口将隐藏至系统托盘保活在途轮次与内置受控浏览器。
        </p>

        <div v-if="status" class="identity-grid">
          <div class="identity-row">
            <span class="identity-label">主机公钥指纹（X25519）</span>
            <code class="fingerprint-code">{{ status.hostFingerprint }}</code>
          </div>
          <div class="identity-row">
            <span class="identity-label">运行形态与能力</span>
            <span>
              {{ status.hostMode === 'daemon' ? '无头常驻 daemon' : '桌面托盘保活' }} ·
              {{ status.platform }}/{{ status.arch }} ·
              {{ status.canDeliver ? '支持受控 Spec 工程交付' : '仅普通远程指挥（非 darwin/arm64）' }}
            </span>
          </div>
        </div>

        <div class="config-grid">
          <Field>
            <FieldLabel for="mob-host-alias">主机配对别名</FieldLabel>
            <Input id="mob-host-alias" v-model="hostAlias" placeholder="例如：办公室 Mac mini" />
          </Field>
          <Field>
            <FieldLabel for="mob-relay-url">自托管零知识 E2EE 中继地址（WSS）</FieldLabel>
            <Input id="mob-relay-url" v-model="relayUrl" placeholder="wss://relay.company.internal/relay/host" />
          </Field>
          <Field>
            <FieldLabel for="mob-relay-token">中继接入访问口令（可选，仅防滥用不解密密文）</FieldLabel>
            <Input
              id="mob-relay-token"
              v-model="relayToken"
              type="password"
              :placeholder="status?.hasRelayToken ? '已配置（留空保持不变）' : '留空表示无口令'"
            />
          </Field>
          <Field>
            <FieldLabel for="mob-direct-url">局域网 / Tailscale 直连 E2EE 地址（可选）</FieldLabel>
            <Input id="mob-direct-url" v-model="directUrl" placeholder="ws://100.x.y.z:9480/direct" />
          </Field>
        </div>

        <div class="toggle-line">
          <label class="checkbox-label">
            <input v-model="directListenEnabled" type="checkbox" />
            <span>启用本机 E2EE 直连监听通道（仅受理加密帧，不暴露明文 HTTP API）</span>
          </label>
        </div>

        <div class="push-section">
          <h3>零明文双通道后台推送（严禁含代码/路径/Diff/问题正文）</h3>
          <div class="config-grid">
            <Field>
              <FieldLabel for="mob-wecom">企业微信脱敏提醒 Webhook（可选）</FieldLabel>
              <Input id="mob-wecom" v-model="wecomWebhookUrl" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." />
            </Field>
            <Field>
              <FieldLabel for="mob-feishu">飞书脱敏提醒 Webhook（可选）</FieldLabel>
              <Input id="mob-feishu" v-model="feishuWebhookUrl" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." />
            </Field>
            <Field>
              <FieldLabel for="mob-apns">自托管 APNs 推送网关（可选）</FieldLabel>
              <Input id="mob-apns" v-model="apnsGatewayUrl" placeholder="https://push.company.internal/apns" />
            </Field>
          </div>
          <div class="category-row">
            <label class="checkbox-label"><input v-model="catWaitingInput" type="checkbox" /> 待答复 / 审批</label>
            <label class="checkbox-label"><input v-model="catSuspended" type="checkbox" /> Mandate 挂起</label>
            <label class="checkbox-label"><input v-model="catFinished" type="checkbox" /> 轮次完成</label>
            <label class="checkbox-label"><input v-model="catInterrupted" type="checkbox" /> 异常中断</label>
          </div>
        </div>

        <div class="form-footer">
          <Button :disabled="saving" @click="handleSaveConfig">
            {{ saving ? '保存中…' : '保存远程与推送配置' }}
          </Button>
          <Button variant="outline" :disabled="saving" @click="handleTestPush">
            发送脱敏测试提醒
          </Button>
        </div>
      </Card>

      <Card class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <div class="heading-left">
            <QrCode class="size-4" aria-hidden="true" />
            <h2>一次性扫码配对（120 秒有效）</h2>
          </div>
          <Badge :variant="atDeviceLimit ? 'destructive' : 'secondary'">
            已配对 {{ status?.activeDeviceCount ?? 0 }} / {{ status?.maxDevices ?? 5 }} 台
          </Badge>
        </div>

        <p class="muted section-desc">
          单台主机最多允许 5 台活跃移动设备；每次生成新码立即作废此前未使用的旧码，新配对设备默认关闭 L3 桌面高权。
        </p>

        <div class="pairing-controls">
          <Button :disabled="atDeviceLimit || loading" @click="handleGeneratePairing">
            <KeyRound class="size-4" aria-hidden="true" />
            {{ atDeviceLimit ? '已满 5 台上限，请先吊销闲置设备' : '生成 120 秒一次性配对码' }}
          </Button>
        </div>

        <div v-if="pairing && pairingSecondsLeft > 0" class="pairing-box">
          <div class="qr-matrix" role="img" aria-label="一次性配对可视化矩阵">
            <span
              v-for="(filled, idx) in qrCells"
              :key="idx"
              class="qr-cell"
              :class="{ filled }"
            />
          </div>
          <div class="pairing-meta">
            <div class="countdown-line">
              <Badge variant="outline">剩余 {{ pairingSecondsLeft }} 秒</Badge>
              <span class="muted">一次性有效，扫码完成即自动失效</span>
            </div>
            <code class="pairing-uri">{{ pairing.pairingUri }}</code>
            <div class="pairing-actions">
              <Button size="sm" variant="outline" @click="copyPairingUri">
                <Check v-if="copiedUri" class="size-3.5" aria-hidden="true" />
                <Copy v-else class="size-3.5" aria-hidden="true" />
                {{ copiedUri ? '已复制配对口令' : '复制一次性配对口令' }}
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <Card class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <div class="heading-left">
            <ShieldCheck class="size-4" aria-hidden="true" />
            <h2>已配对移动设备与 L3 高权授信</h2>
          </div>
        </div>

        <div v-if="activeDevices.length === 0" class="empty-note muted">
          当前尚未配对任何移动设备。点击上方「生成 120 秒一次性配对码」完成绑定。
        </div>

        <Table v-else class="spec-table">
          <TableCaption class="sr-only">已配对移动设备列表</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>设备</TableHead>
              <TableHead>公钥指纹</TableHead>
              <TableHead>在途轮次</TableHead>
              <TableHead>桌面高权（L3）</TableHead>
              <TableHead>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="dev in activeDevices" :key="dev.deviceId">
              <TableCell>
                <div class="device-name">{{ dev.deviceName }}</div>
                <div class="muted device-sub">
                  {{ dev.devicePlatform.toUpperCase() }} · ID {{ dev.deviceId.slice(0, 12) }} ·
                  {{ dev.hasPushToken ? `已订阅 ${dev.pushChannel.toUpperCase()}` : '未订阅原生推送' }}
                </div>
              </TableCell>
              <TableCell>
                <code class="fp-mini">{{ dev.deviceFingerprint.slice(0, 19) }}</code>
              </TableCell>
              <TableCell>
                <Badge :variant="dev.inFlightJobIds.length > 0 ? 'secondary' : 'outline'">
                  {{ dev.inFlightJobIds.length }} 轮
                </Badge>
              </TableCell>
              <TableCell>
                <Button
                  size="sm"
                  :variant="dev.highPrivilege ? 'default' : 'outline'"
                  :disabled="togglingDeviceId === dev.deviceId"
                  @click="toggleL3Grant(dev)"
                >
                  <ShieldAlert v-if="dev.highPrivilege" class="size-3.5" aria-hidden="true" />
                  <ShieldCheck v-else class="size-3.5" aria-hidden="true" />
                  {{ dev.highPrivilege ? '已授 L3 高权（点此关闭）' : '未授 L3（点此开启）' }}
                </Button>
              </TableCell>
              <TableCell>
                <Button size="sm" variant="destructive" @click="openRevokeDialog(dev)">
                  <Trash2 class="size-3.5" aria-hidden="true" />
                  立即吊销
                </Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>

        <Collapsible v-if="auditItems.length > 0" class="audit-collapsible">
          <CollapsibleTrigger>移动端安全操作审计（最近 {{ auditItems.length }} 条）</CollapsibleTrigger>
          <CollapsibleContent>
            <Table class="spec-table">
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>设备</TableHead>
                  <TableHead>等级</TableHead>
                  <TableHead>动作</TableHead>
                  <TableHead>结果</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="item in auditItems" :key="item.id">
                  <TableCell>{{ item.createdAt.slice(11, 19) }}</TableCell>
                  <TableCell>{{ item.deviceName }}</TableCell>
                  <TableCell><Badge variant="outline">{{ item.level }}</Badge></TableCell>
                  <TableCell><code>{{ item.action }}</code></TableCell>
                  <TableCell>
                    <Badge :variant="item.outcome === 'allowed' ? 'secondary' : 'destructive'">
                      {{ item.outcome }}
                    </Badge>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <Dialog :open="Boolean(revokeTarget)" @update:open="(v) => { if (!v) revokeTarget = null }">
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认立即吊销「{{ revokeTarget?.deviceName }}」？</DialogTitle>
            <DialogDescription>
              吊销仅作用于当前主机：将立刻踢断该设备的加密隧道、清除其推送令牌并拒绝全部在途请求，不影响手机上配对的其他主机。
            </DialogDescription>
          </DialogHeader>
          <div class="revoke-body">
            <p v-if="(revokeTarget?.inFlightJobIds.length ?? 0) > 0" class="muted">
              检测到该设备发起的 {{ revokeTarget?.inFlightJobIds.length }} 个在途轮次正在运行。默认保留这些轮次继续在本机完成。
            </p>
            <p v-else class="muted">该设备当前无运行中轮次。</p>
            <label class="checkbox-label">
              <input v-model="revokeStopInFlight" type="checkbox" />
              <span>同步急停该设备发起的全部在途轮次（默认不勾选）</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" :disabled="revoking" @click="revokeTarget = null">取消</Button>
            <Button variant="destructive" :disabled="revoking" @click="confirmRevoke">
              {{ revoking ? '吊销中…' : '确认吊销' }}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </template>
  </div>
</template>

<style scoped>
.mobile-settings-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
  --primary: #365fd5;
  --ring: #426ee4;
  --border: #dfe5ef;
  --muted-foreground: #556279;
}
.mobile-settings-stack .platform-section {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 2px 4px #18315306, 0 7px 20px -12px #18315319;
}
.heading-left > svg { color: #365fd5; }
.heading-left,
.heading-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.section-desc {
  margin: 0 0 14px;
  font-size: 13px;
}
.identity-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  background: #f4f7fd;
  margin-bottom: 14px;
}
.identity-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 13px;
}
.identity-label {
  color: var(--yss-colors-text-secondary);
  min-width: 160px;
}
.fingerprint-code,
.fp-mini {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}
.config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.toggle-line,
.category-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 18px;
  margin-bottom: 14px;
}
.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}
.push-section {
  border-top: 1px solid var(--yss-colors-border);
  padding-top: 14px;
  margin-top: 8px;
}
.push-section h3 {
  font-size: 14px;
  font-weight: 600;
  margin: 0 0 10px;
}
.form-footer {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 6px;
}
.pairing-controls {
  margin-bottom: 14px;
}
.pairing-box {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 14px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 10px;
  background: var(--brand-color-bg-layout);
}
.qr-matrix {
  display: grid;
  grid-template-columns: repeat(21, 7px);
  grid-template-rows: repeat(21, 7px);
  padding: 8px;
  background: #ffffff;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  width: fit-content;
  height: fit-content;
}
.qr-cell {
  width: 7px;
  height: 7px;
  background: #ffffff;
}
.qr-cell.filled {
  background: #171a20;
}
.pairing-meta {
  flex: 1 1 280px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.countdown-line {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pairing-uri {
  display: block;
  padding: 8px 10px;
  border-radius: 6px;
  background: #ffffff;
  border: 1px solid var(--yss-colors-border);
  font-size: 11px;
  word-break: break-all;
}
.device-name {
  font-weight: 600;
}
.device-sub {
  font-size: 12px;
}
.empty-note {
  padding: 16px 0;
  font-size: 13px;
}
.audit-collapsible {
  margin-top: 16px;
  border-top: 1px solid var(--yss-colors-border);
  padding-top: 10px;
}
.revoke-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 0;
}
</style>
