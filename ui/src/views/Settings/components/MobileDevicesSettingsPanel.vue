<script setup lang="ts">
import MobileRelaySettings from './MobileRelaySettings.vue'
import MobileServiceSettings from './MobileServiceSettings.vue'
import MobilePairingSettings from './MobilePairingSettings.vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RefreshCw, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { dshWorkbenchView } from '@/services/workbench'
import {
  fetchMobileAdminStatus,
  fetchMobileAuditLog,
  revokeMobileDevice,
  saveMobileHostConfig,
  sendMobileTestPush,
  setMobileDeviceHighPrivilege,
  type MobileAdminStatusSnapshot,
  type MobileAuditEventItem,
  type MobilePairedDeviceSummary,
  type MobileRelayMode,
} from '@/services/workbench-mobile'

const props = defineProps<{ active: boolean }>()

const status = shallowRef<MobileAdminStatusSnapshot | null>(null)
const auditItems = shallowRef<MobileAuditEventItem[]>([])
const loading = shallowRef(false)
const saving = shallowRef(false)
const generating = shallowRef(false)
const paused = shallowRef(false)
const pairingPanel = shallowRef<InstanceType<typeof MobilePairingSettings>>()
let generation = 0
let checking = false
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
const pushMode=ref<'off'|'official'|'self'>('off')
const apnsGatewayUrl = ref('')
const catWaitingInput = ref(true)
const catSuspended = ref(true)
const catFinished = ref(true)
const catInterrupted = ref(true)

// Revoke dialog state
const revokeTarget = shallowRef<MobilePairedDeviceSummary | null>(null)
const { displayed: shownDevice, release } = useDialogSnapshot(() => revokeTarget.value)
const revokeStopInFlight = ref(false)
const revoking = shallowRef(false)
const togglingDeviceId = shallowRef('')

const isOwnerCapable = computed(() => !dshWorkbenchView.value)
const activeDevices = computed(() => (status.value?.devices ?? []).filter((d) => d.status === 'active'))
const paths = computed(() => {
  const s = status.value
  if (!s) return []
  const result: string[] = []
  if (s.directReady) result.push(s.privateNetworkId ? '当前私网' : 'Tailscale')
  if (s.relayConnected && !s.relayUnavailable) result.push(s.relayMode === 'public' ? 'YSS 公共中继' : '自定义中继')
  return result
})
const canIssue = computed(() => paths.value.length > 0 && !loading.value && !saving.value && !generating.value)

function syncFormFromStatus(s: MobileAdminStatusSnapshot) {
  hostAlias.value = s.hostAlias
  relayUrl.value = s.customRelayUrl ?? s.relayUrl
  directUrl.value = s.directUrl
  directListenEnabled.value = s.directListenEnabled
  wecomWebhookUrl.value = s.pushBridge.wecomWebhookUrl
  feishuWebhookUrl.value = s.pushBridge.feishuWebhookUrl
  pushMode.value=s.pushBridge.mode ?? (s.pushBridge.apnsGatewayUrl?'self':'off')
  apnsGatewayUrl.value = s.pushBridge.apnsGatewayUrl
  catWaitingInput.value = s.pushBridge.enabledCategories.waitingInput !== false
  catSuspended.value = s.pushBridge.enabledCategories.suspended !== false
  catFinished.value = s.pushBridge.enabledCategories.finished !== false
  catInterrupted.value = s.pushBridge.enabledCategories.interrupted !== false
}

// Only a recent, explicit opt-in can trigger a first invitation. Reconnects and app startup never do.
let firstInviteUntil = 0
watch(
  [status, saving, generating],
  () => {
    if (!firstInviteUntil) return
    const current = status.value
    if (generating.value || !props.active || Date.now() >= firstInviteUntil || current?.activePairingCode) {
      firstInviteUntil = 0
    } else if (canIssue.value && !current?.activeDeviceCount && current?.relayMode === 'public' && current.relayConnected) {
      firstInviteUntil = 0
      void pairingPanel.value?.generate()
    }
  },
  { flush: 'post' },
)

function clearInvite() {
  firstInviteUntil = 0
  pairingPanel.value?.invalidate()
}

async function changeRelay(mode: MobileRelayMode) {
  if (!status.value || loading.value || saving.value || generating.value) return
  if (mode === status.value.relayMode) return
  const version = ++generation
  clearInvite()
  saving.value = true
  notice.value = error.value = ''
  try {
    const next = await saveMobileHostConfig({ relayMode: mode })
    if (version !== generation) return
    status.value = next
    if (mode === 'public' && !next.activeDeviceCount) firstInviteUntil = Date.now() + 15_000
    notice.value = mode === 'off' ? '已关闭远程连接，保留原配对和自定义中继配置。' : ''
  } catch (err) {
    if (version === generation) {
      error.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    saving.value = false
  }
}

async function checkRoutes() {
  if (
    !isOwnerCapable.value ||
    checking ||
    loading.value ||
    saving.value ||
    generating.value ||
    !props.active ||
    !status.value ||
    paused.value
  )
    return
  const version = generation
  checking = true
  try {
    const next = await fetchMobileAdminStatus()
    if (version !== generation || loading.value || saving.value || generating.value) return
    status.value = next
  } catch {
    // A separate owner-only poll checks the short-lived invitation.
  } finally {
    checking = false
  }
}

async function refresh() {
  if (!isOwnerCapable.value || paused.value || !props.active) return
  const version = ++generation
  loading.value = true
  error.value = ''
  try {
    const [s, audit] = await Promise.all([fetchMobileAdminStatus(), fetchMobileAuditLog(50)])
    if (version !== generation) return
    status.value = s
    auditItems.value = audit.items
    syncFormFromStatus(s)
  } catch (err) {
    if (version !== generation) return
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (version === generation) loading.value = false
  }
}

async function selectPrivateNetwork(id: string) {
  const version = ++generation
  clearInvite()
  saving.value = true
  error.value = notice.value = ''
  try {
    const next = await saveMobileHostConfig({ privateNetworkId: id, directListenEnabled: Boolean(id) })
    if (version !== generation) return
    status.value = next
    directUrl.value = next.directUrl
    directListenEnabled.value = next.directListenEnabled
    notice.value = !id ? '已关闭私网直连。' : next.directReady ? '仅已选私网开启直连，可生成配对邀请。' : next.directError
  } catch (err) {
    if (version === generation) error.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

async function handleSaveConfig() {
  if (!status.value?.privateNetworkId && directListenEnabled.value && !directUrl.value.trim()) {
    error.value = '请填写本机 Tailscale 地址，或取消勾选并在上方选择当前私网。'
    return
  }
  const version = ++generation
  clearInvite()
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const next = await saveMobileHostConfig({
      hostAlias: hostAlias.value.trim(),
      ...(status.value?.relayMode ? { relayMode: status.value.relayMode } : {}),
      relayUrl: relayUrl.value.trim(),
      ...(relayToken.value.trim() ? { relayToken: relayToken.value.trim() } : {}),
      ...(!status.value?.privateNetworkId
        ? {
            directUrl: directUrl.value.trim(),
            directListenEnabled: directListenEnabled.value,
          }
        : {}),
      pushBridge: {
        mode:pushMode.value,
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
    if (generation !== version) return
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

function pilotRegistration(publicKey: string) {
  const host = status.value
  return host ? JSON.stringify({ [host.hostId]: { key: host.hostPubKey, devices: [publicKey] } }) : ''
}
const testing = ref('')
async function handleTestPush(deviceId:string) {
  if(testing.value) return
  testing.value=deviceId
  error.value = ''
  notice.value = ''
  try {
    const res = await sendMobileTestPush(deviceId)
    if (res.deliveredDevices!==1) error.value = res.errors.join('、') || '零台受理，请检查目标设备订阅。'
    status.value=await fetchMobileAdminStatus()
    const diagnostic = status.value.devices.find(d=>d.deviceId===deviceId)?.diagnostic
    if (res.deliveredDevices===1) notice.value=diagnostic?.environment==='mock'
      ? '模拟网关已受理，未调用 Apple，手机不会收到系统通知。'
      : '网关已受理本次测试，请在目标手机打开提醒后核对。'
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {testing.value=''}
}

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) {
      generation++
      loading.value = false
      clearInvite()
    } else if (!status.value && isOwnerCapable.value) void refresh()
    else void checkRoutes()
  },
  { immediate: true },
)

function serviceModeChanged(event: Event) {
  const mode = (event as CustomEvent<string>).detail
  generation++
  paused.value = mode === 'stopped' || mode === 'unknown'
  loading.value = false
  clearInvite()
  status.value = null
  revokeTarget.value = null
  error.value = notice.value = relayToken.value = ''
  if (!paused.value && props.active) void refresh()
}

let routeTimer: ReturnType<typeof setInterval>
onMounted(() => {
  window.addEventListener('yss:service-mode', serviceModeChanged)
  routeTimer = setInterval(() => void checkRoutes(), 3000)
})
onBeforeUnmount(() => {
  window.removeEventListener('yss:service-mode', serviceModeChanged)
  clearInterval(routeTimer)
  generation++
  clearInvite()
})
</script>

<template>
  <div class="mobile-settings-stack">
    <Alert v-if="!isOwnerCapable" variant="destructive">
      移动设备配对、L3 高权授信开关、吊销设备及远程中继配置仅限本机桌面高权管理面（owner）或无头主机本机终端操作。
    </Alert>

    <template v-else>
      <MobileServiceSettings />
      <template v-if="!paused">
        <Alert v-if="error" variant="destructive" role="alert">{{ error }}</Alert>
        <Alert v-if="notice">{{ notice }}</Alert>

        <Card class="platform-section block gap-0 py-0 shadow-none">
          <div class="section-heading">
            <div class="heading-left">
              <Smartphone class="size-4" aria-hidden="true" />
              <h2>iPhone 连接 · {{ status?.hostAlias || '本机' }}</h2>
            </div>
            <div class="heading-actions">
              <Badge v-if="status" variant="outline"> 短指纹 {{ status.shortFingerprint }} </Badge>
              <Badge v-if="status" :variant="status.relayConnected ? 'secondary' : 'outline'">
                {{
                  status.relayConnected
                    ? status.relayUnavailable
                      ? '中继需升级'
                      : '主机已接入中继'
                    : status.relayUrl
                      ? '中继重连中'
                      : '远程已关闭'
                }}
              </Badge>
              <Button size="sm" variant="outline" :disabled="loading || saving || generating" @click="refresh">
                <RefreshCw class="size-3.5" aria-hidden="true" />
                刷新
              </Button>
            </div>
          </div>

          <p class="muted section-desc">仅限本机管理。扫码或粘贴链接时请核对短指纹，使用设备码时请核对四个词。</p>

          <div v-if="status" class="identity-grid">
            <div class="identity-row">
              <span class="identity-label">主机公钥指纹（X25519）</span>
              <code class="fingerprint-code">{{ status.hostFingerprint }}</code>
            </div>
            <div class="identity-row">
              <span class="identity-label">运行形态与能力</span>
              <span>
                {{ status.hostMode === 'daemon' ? '无头常驻 daemon' : '桌面托盘保活' }} · {{ status.platform }}/{{
                  status.arch
                }}
                ·
                {{ status.canDeliver ? '支持受控 Spec 工程交付' : '仅普通远程指挥（非 darwin/arm64）' }}
              </span>
            </div>
          </div>

          <div v-if="status" class="push-section">
            <h3>仅当前私网 · {{ status.privateNetworkId ? (status.directReady ? '已开启' : '已暂停') : '未开启' }}</h3>
            <p class="muted section-desc">
              让 iPhone 接入同一网络。开启后仅接受所选子网内的加密连接，网络变化会暂停直连。选择私网将替换原直连方式。
            </p>
            <div v-for="net in status.privateNetworks" :key="net.id" class="network-option">
              <span>{{ net.name }} · {{ net.address }}/{{ net.prefix }}</span>
              <Badge v-if="status.privateNetworkId === net.id && status.directReady" variant="secondary">已选用</Badge>
              <Button
                v-else
                size="sm"
                variant="outline"
                :disabled="loading || saving || generating"
                :aria-label="'仅开启 ' + net.name + ' ' + net.address"
                @click="selectPrivateNetwork(net.id)"
                >仅开启此网络</Button
              >
            </div>
            <p v-if="!status.privateNetworks?.length" class="muted section-desc">
              没有可核实的私网。请连接可信 Wi-Fi 后刷新，或开启远程连接。
            </p>
            <p v-if="status.directError" role="status" class="section-desc">{{ status.directError }}</p>
            <Button
              v-if="status.privateNetworkId"
              size="sm"
              variant="outline"
              :disabled="loading || saving || generating"
              @click="selectPrivateNetwork('')"
              >关闭私网直连</Button
            >
          </div>

          <MobileRelaySettings
            v-if="status?.relayMode"
            :status="status"
            :disabled="saving || loading || generating"
            @change="changeRelay"
          />
          <p v-else-if="status" class="muted section-desc">当前主机服务仅支持旧版扫码，请升级服务以使用公共中继和设备码。</p>
          <Collapsible v-if="status" class="push-section">
            <CollapsibleTrigger class="config-trigger">主机别名、自定义中继、Tailscale 和推送设置</CollapsibleTrigger>
            <CollapsibleContent>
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
                  <FieldLabel for="mob-relay-token">中继共享口令（仅限主机，更换中继需重新填写）</FieldLabel>
                  <Input
                    id="mob-relay-token"
                    v-model="relayToken"
                    type="password"
                    :placeholder="status?.hasRelayToken ? '已配置（留空保持不变）' : '留空表示无口令'"
                  />
                </Field>
                <Field v-if="!status?.privateNetworkId">
                  <FieldLabel for="mob-direct-url">本机 Tailscale 直连地址</FieldLabel>
                  <Input id="mob-direct-url" v-model="directUrl" placeholder="ws://100.x.y.z:9480/direct" />
                </Field>
              </div>

              <div v-if="!status?.privateNetworkId" class="toggle-line">
                <label class="checkbox-label">
                  <input v-model="directListenEnabled" type="checkbox" />
                  <span>启用以上 Tailscale 地址直连</span>
                </label>
              </div>

              <div class="push-section">
                <h3>零明文双通道后台推送（严禁含代码/路径/Diff/问题正文）</h3>
                <div class="config-grid">
                  <Field>
                    <FieldLabel for="mob-wecom">企业微信脱敏提醒 Webhook（可选）</FieldLabel>
                    <Input
                      id="mob-wecom"
                      v-model="wecomWebhookUrl"
                      placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                    />
                  </Field>
                  <Field>
                    <FieldLabel for="mob-feishu">飞书脱敏提醒 Webhook（可选）</FieldLabel>
                    <Input
                      id="mob-feishu"
                      v-model="feishuWebhookUrl"
                      placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                    />
                  </Field>
                  <Field>
                    <FieldLabel for="mob-push-mode">iPhone 通知通道</FieldLabel>
                    <select id="mob-push-mode" v-model="pushMode" class="rounded border px-2 py-1 text-sm">
                      <option value="off">关闭</option><option value="official">官方隔离试点</option><option value="self">自托管</option>
                    </select>
                    <small class="muted">切换服务后须在手机重新订阅。企业提醒独立配置。</small>
                    <FieldLabel v-if="pushMode==='self'" for="mob-apns">自托管 APNs 推送网关（可选）</FieldLabel>
                    <Input v-if="pushMode==='self'" id="mob-apns" v-model="apnsGatewayUrl" placeholder="https://push.company.internal/apns" />
                  </Field>
                </div>
                <div class="category-row">
                  <label class="checkbox-label"><input v-model="catWaitingInput" type="checkbox" /> 待答复 / 审批</label>
                  <label class="checkbox-label"><input v-model="catSuspended" type="checkbox" /> 授权挂起</label>
                  <label class="checkbox-label"><input v-model="catFinished" type="checkbox" /> 轮次完成</label>
                  <label class="checkbox-label"><input v-model="catInterrupted" type="checkbox" /> 异常中断</label>
                </div>
              </div>

              <div class="form-footer">
                <Button :disabled="saving || loading || generating" @click="handleSaveConfig">
                  {{ saving ? '保存中…' : '保存远程与推送配置' }}
                </Button>

              </div>
            </CollapsibleContent>
          </Collapsible>
        </Card>

        <MobilePairingSettings
          v-if="status && active"
          ref="pairingPanel"
          :status="status"
          :paths="paths"
          :disabled="saving || loading"
          @busy="generating = $event"
          @refresh="checkRoutes"
        />

        <Card v-if="status" class="platform-section block gap-0 py-0 shadow-none">
          <div class="section-heading">
            <div class="heading-left">
              <ShieldCheck class="size-4" aria-hidden="true" />
              <h2>已配对移动设备与 L3 高权授信</h2>
            </div>
          </div>

          <div v-if="activeDevices.length === 0" class="empty-note muted">
            当前尚未配对任何移动设备。点击上方「生成 120 秒一次性邀请」完成绑定。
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
                  <div v-if="dev.diagnostic" class="muted device-sub" style="white-space:normal;max-width:23em">
                    系统{{ dev.diagnostic.permission==='allowed'?'允许':dev.diagnostic.permission==='denied'?'拒绝':'未知' }} · 注册{{ dev.diagnostic.registration==='registered'?'成功':dev.diagnostic.registration==='failed'?'失败':'未知' }}
                    {{ dev.diagnostic.observedAt && new Date(dev.diagnostic.observedAt).toLocaleString() }}
                    <br>{{ dev.diagnostic.environment }} {{ dev.diagnostic.gateway }} · Apple {{ dev.diagnostic.apple }}
                    {{ dev.diagnostic.at && new Date(dev.diagnostic.at).toLocaleString() }}
                    <br>测试打开 {{ dev.diagnostic.openedAt ? new Date(dev.diagnostic.openedAt).toLocaleString() : '未知' }}
                  </div>
                  <Button size="sm" variant="outline" :disabled="!!testing || saving" @click="handleTestPush(dev.deviceId)">仅测试此设备</Button>
                  <div class="muted device-sub">
                    {{ dev.devicePlatform.toUpperCase() }} · ID {{ dev.deviceId.slice(0, 12) }} ·
                    {{ dev.hasPushToken ? `已订阅 ${dev.pushChannel.toUpperCase()}` : '未订阅原生推送' }}
                  </div>
                </TableCell>
                <TableCell>
                  <code class="fp-mini">{{ dev.deviceFingerprint.slice(0, 19) }}</code>
                  <details v-if="dev.pilotPublicKey && status" style="max-width:18em;white-space:normal">
                    <summary>试点登记公钥</summary>
                    <code style="overflow-wrap:anywhere;user-select:all">{{ pilotRegistration(dev.pilotPublicKey) }}</code>
                  </details>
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
                  <Button size="sm" variant="outline" class="mr-2" :disabled="!canIssue" @click="pairingPanel?.generate(dev)"
                    >生成修复码</Button
                  >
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
                    <TableCell
                      ><Badge variant="outline">{{ item.level }}</Badge></TableCell
                    >
                    <TableCell
                      ><code>{{ item.action }}</code></TableCell
                    >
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

        <Dialog
          :open="Boolean(revokeTarget)"
          @update:open="
            (v) => {
              if (!v) revokeTarget = null
            }
          "
        >
          <DialogContent @close-auto-focus="release">
            <DialogHeader>
              <DialogTitle>确认立即吊销「{{ shownDevice?.deviceName }}」？</DialogTitle>
              <DialogDescription>
                吊销仅作用于当前主机：将立刻踢断该设备的加密隧道、清除其推送令牌并拒绝全部在途请求，不影响手机上配对的其他主机。
              </DialogDescription>
            </DialogHeader>
            <div class="revoke-body">
              <p v-if="(shownDevice?.inFlightJobIds.length ?? 0) > 0" class="muted">
                检测到该设备发起的
                {{ shownDevice?.inFlightJobIds.length }} 个在途轮次正在运行。默认保留这些轮次继续在本机完成。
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
  box-shadow:
    0 2px 4px #18315306,
    0 7px 20px -12px #18315319;
}
.heading-left > svg {
  color: #365fd5;
}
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
.network-option {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 13px;
  margin-bottom: 12px;
}
.config-trigger {
  font-size: 13px;
  cursor: pointer;
  margin-bottom: 12px;
}
.config-trigger::after {
  content: ' ▾';
}
.config-trigger[data-state='open']::after {
  content: ' ▴';
}
.fingerprint-code {
  overflow-wrap: anywhere;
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
