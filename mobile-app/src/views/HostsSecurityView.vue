<script setup lang="ts">
import {openNotificationSettings} from '@/native/capacitor-bridge'
const categories={waitingInput:'待答与审批',suspended:'授权挂起',finished:'完成',interrupted:'中断或失败'}
import { hapticsEnabled, setHaptics } from '@/native/feedback'
import { currentDevicePlatform } from '@/native/capacitor-bridge'
import { hasCredentials } from '@/stores/host-connectivity'
import { measureStack } from '@/ui/motion'
import { computed, ref, nextTick, watch } from 'vue'
import {
  CircleAlert,
  ChevronDown,
  Link2,
  LockKeyhole,
  Globe2,
  ScanLine,
  ArrowRight,
  Unplug,
  RefreshCw,
  WifiOff,
} from '@lucide/vue'
import { useMobileHubStore, type HostRuntimeView } from '@/stores/mobile-hub'
import { clock, connection, receiptTime, relayLabel } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
import Device from '@/ui/Device.vue'
import Panel from '@/ui/Panel.vue'
import AppMark from '@/ui/AppMark.vue'
const hub = useMobileHubStore()
const expanded = ref(hub.diagnosticHost || hub.hostList[0]?.profile.hostId || '')
watch(()=>hub.diagnosticHost, async id=>{
  if (!id) return
  expanded.value=id
  hub.diagnosticHost=''
  await nextTick()
  if (expanded.value===id) document.getElementById('diagnostic-'+id)?.scrollIntoView({block:'center'})
},{immediate:true})
const remove = ref('')
const busy = ref(false)
const pairedCount = computed(() => hub.hostList.filter((h) => !h.history.pairingPending).length)
const ios = currentDevicePlatform() === 'ios'
const target = computed(() => hub.hosts[remove.value])
function relayState(h: HostRuntimeView) {
  if (h.profile.relayUnavailable) return h.profile.relayUrl ? '已中断' : '跨网未启用'
  if (!h.profile.relayUrl) return '未配置'
  if (h.state !== 'online') return '待连接'
  if (h.relayOnline === false) return '已中断'
  return h.relayVerified ? '中继已通' : '待验证'
}
function showTasks(hostId: string) {
  hub.selectedHostFilter = hostId
  hub.activeTab = 'tasks'
}
async function confirm() {
  if (busy.value || !target.value) return
  busy.value = true
  try {
    await hub.voluntaryUnpairHost(remove.value)
    remove.value = ''
  } finally {
    busy.value = false
  }
}
watch(
  () => hub.hostList.map((h) => h.profile.hostId),
  (ids, old) => {
    const added = ids.find((id) => !old.includes(id))
    if (added) expanded.value = added
  },
)
const devices = ref<HTMLElement>()
watch(expanded, async () => {
  const finish = Array.from(devices.value?.querySelectorAll<HTMLElement>('.device') ?? [], (node) =>
    measureStack(node, ':scope > .details'),
  )
  await nextTick()
  for (const run of finish) run?.()
})
</script>
<template>
  <section ref="devices" class="hosts-section" v-if="hub.hostList.length">
    <div class="section row">
      <h3>
        已配对 <span>{{ pairedCount }}</span>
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
            >{{ h.profile.shortFingerprint }}<i />{{
              h.history.pairingPending ? '待核实' : h.profile.highPrivilege ? '已获 L3' : '普通权限'
            }}</span
          ></span
        >
        <span class="device-status" aria-live="polite"
          ><span
            :class="
              hub.available(h.profile.hostId)
                ? connection(h) === '仅私网可用'
                  ? 'limited'
                  : 'connected'
                : 'quiet'
            "
            ><WifiOff v-if="h.state !== 'online'" /><CircleAlert v-else-if="h.stalled" /><i
              class="dot"
              v-else
            />{{ connection(h) }}</span
          ><small>{{ clock(h.lastSeenAt) }}</small></span
        ><ChevronDown />
      </Control>
      <div v-if="expanded === h.profile.hostId" class="stack details">
        <small>上次同步 · {{ receiptTime(h.lastSeenAt) || '尚未取得主机状态' }}</small>
        <p v-if="h.state === 'fingerprint_mismatch'" class="hint">
          主机指纹已变化。期望 {{ h.profile.hostFingerprint }}，收到 {{ h.actualFingerprint }}。
          已停止连接，请回可信桌面核实身份。
        </p>
        <p v-else-if="!hasCredentials(h)">缺少原设备凭据。请在可信桌面处理原登记，再按新设备配对。</p>
        <p v-else-if="h.history.pairingPending">
          配对待核实 · 仅查询原设备登记，不会重复兑换。若无法核实，请回可信桌面检查设备列表。
        </p>
        <template v-else>
          <p v-if="h.stalled || h.state !== 'online'" class="hint">
            {{ h.statusMessage || '请确认 Mac 已唤醒、服务已启动，或切换至获准的网络。' }}
          </p>
          <div class="paths">
            <h4 class="row"><Globe2 />连接路径</h4>
            <div class="row">
              私网直连<b>{{ !h.profile.directUrl ? '未配置' : h.route === 'direct' ? '可用' : '待连接' }}</b>
            </div>
            <div class="row">
              {{ relayLabel(h.profile.relayUrl) }}<b>{{ relayState(h) }}</b>
            </div>
            <template v-if="h.profile.relayUrl || h.profile.relayUnavailable || h.history.external">
              <div class="row">
                跨网连接<b>{{
                  h.history.external?.valid && hub.available(h.profile.hostId)
                    ? '跨网已验证'
                    : h.history.external
                      ? '上次已验证'
                      : '跨网待实测'
                }}</b>
              </div>
              <p v-if="h.history.external">
                {{ receiptTime(h.history.external.at) }} · 蜂窝 ·
                {{ h.history.external.route === 'relay' ? '中继' : '私网直连' }}
              </p>
              <p v-if="h.profile.relayUnavailable">{{ h.profile.relayUnavailable }} 配对仍有效。</p>
              <p v-else-if="h.relayVerified && !h.history.external?.valid">
                中继可用。切换到蜂窝后自动实测。
              </p>
              <Control
                v-if="h.profile.relayUrl && h.route === 'direct'"
                variant="outline"
                :disabled="h.syncing || hub.connecting.has(h.profile.hostId)"
                @click="hub.reconnect(h.profile.hostId, 'relay')"
              >
                验证中继
              </Control>
            </template>
            <p v-else>只能在已选私网内连接。</p>
          </div>
          <template v-if="hub.available(h.profile.hostId)">
            <strong>现在能做什么</strong>
            <p>
              {{
                h.profile.hostMode === 'desktop'
                  ? '普通协作可用，退出桌面可能中断连接。'
                  : h.capabilities?.desktopPresent === false
                    ? '普通任务可继续。需要窗口的步骤请重开工作台。'
                    : '普通协作可用。需要窗口的步骤请保留桌面。'
              }}
            </p>
            <small v-if="h.capabilities?.collaboration !== 1"
              >基础模式 · 请升级主机以核实分工和审批范围。</small
            >
            <Control
              variant="ghost"
              @click="showTasks(h.profile.hostId)"
              >查看任务<ArrowRight
            /></Control>
          </template>
          <Control variant="outline" @click="hub.pairing = { repairId: h.profile.hostId }">
            <ScanLine />修复连接
          </Control>
        </template>
        <div v-if="ios && h.diagnostic?.mode" :id="'diagnostic-'+h.profile.hostId" class="stack">
          <strong>{{ h.diagnostic.mode==='official'?'官方隔离试点':h.diagnostic.mode==='self'?'自托管通知':'主机通知已关闭' }}</strong>
          <small>系统{{ h.diagnostic.permission==='allowed'?'允许':h.diagnostic.permission==='denied'?'拒绝':'未知' }} · 设备注册{{ h.diagnostic.registration==='registered'?'成功':h.diagnostic.registration==='failed'?'失败':'未知' }} · {{ h.pushBound?'已绑定':'未绑定' }}</small>
          <small>{{h.diagnostic.environment}} {{h.diagnostic.gateway}} · Apple {{h.diagnostic.apple}}
            {{h.diagnostic.at && new Date(String(h.diagnostic.at)).toLocaleString()}}</small>
          <small v-if="h.diagnostic.observedAt">上次核对 {{new Date(String(h.diagnostic.observedAt)).toLocaleString()}}</small>
          <Control variant="ghost" @click="openNotificationSettings">打开 iOS 通知设置</Control>
          <template v-if="h.pushBound">
            <small>{{h.diagnostic.focused?'普通结果仅提醒本机关注的事项或轮次。':'沿用原有类别偏好。'}}</small>
            <label v-for="(label,key) in categories" :key="key" class="row">
              <input type="checkbox" :checked="h.pushCategories?.[key]!==false" @change="hub.setPushCategory(h.profile.hostId,key,($event.target as HTMLInputElement).checked)">{{ label }}
            </label>
          </template>
          <small>本次测试打开 {{ h.diagnostic.openedAt ? new Date(String(h.diagnostic.openedAt)).toLocaleString() : '未知' }}</small>
        </div>
        <Control
          v-if="ios && hub.available(h.profile.hostId)"
          variant="outline"
          :disabled="!hub.available(h.profile.hostId) || hub.inFlight.has('push:' + h.profile.hostId)"
          @click="hub.togglePush(h.profile.hostId)"
          >{{ h.pushBound ? '关闭此主机通知' : '开启此主机通知' }}</Control
        >
        <Control
          variant="outline"
          v-if="hasCredentials(h) && h.state !== 'fingerprint_mismatch'"
          :disabled="h.syncing || hub.clientOffline || hub.connecting.has(h.profile.hostId)"
          @click="hub.reconnect(h.profile.hostId)"
          ><RefreshCw />{{
            h.history.pairingPending ? '查询原登记' : h.state === 'online' ? '刷新状态' : '重新连接'
          }}</Control
        >
        <Control
          v-if="hub.l2RemainingSeconds(h.profile.hostId)"
          variant="outline"
          @click="hub.lockHostL2Window(h.profile.hostId)"
          ><LockKeyhole />关闭本机 L2</Control
        >
        <details>
          <summary>完整主机指纹</summary>
          <p>{{ h.profile.hostFingerprint }}</p>
        </details>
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
    <h3>连接你的工作台</h3>
    <p>在 Mac 的「本机设置 → 移动设备」添加设备，再扫码或输入六位设备码。</p>
  </section>
  <Control @click="hub.pairing = {}"><Link2 />配对主机</Control>
  <label v-if="ios" class="row haptic-setting">
    <span class="grow">交互触感</span>
    <input type="checkbox" role="switch" :checked="hapticsEnabled" @change="setHaptics(!hapticsEnabled)" />
  </label>
  <Panel v-if="target" :busy="busy" protected title="解除配对" @close="remove = ''">
    <p>
      {{ hub.hostDisplayLabel(remove) }} 的本地私钥与草稿将被清除。{{
        target.state !== 'online' ? '请先回可信桌面核对设备列表并处理原登记。' : '再次连接需要重新配对。'
      }}
    </p>
    <Control variant="destructive" :disabled="busy" @click="confirm">{{
      busy ? '处理中…' : '确认解除配对'
    }}</Control>
  </Panel>
</template>

<style scoped>
.device-status .limited {
  color: var(--amber);
}
.device-status .limited .dot {
  background: var(--amber);
}
.paths {
  border-block: 1px solid var(--hair);
  padding-block: 8px 12px;
}
.paths h4.row {
  border: 0;
}
.paths p {
  color: var(--muted);
  font-size: 0.9rem;
}
.paths button {
  width: 100%;
  margin-top: 8px;
}
.details p,
.device-trigger strong {
  overflow-wrap: anywhere;
  white-space: normal;
}

.haptic-setting {
  min-height: 44px;
  padding-inline: 12px;
  font-size: 0.9375rem;
}
.haptic-setting input {
  width: 44px;
  height: 26px;
  appearance: none;
  background: var(--muted);
  border-radius: 18px;
  padding: 3px;
  border: none;
}
.haptic-setting input::before {
  display: block;
  content: '';
  border-radius: 50%;
  width: 20px;
  height: 20px;
  background: white;
  transition: transform 180ms var(--settle);
}
.haptic-setting input:checked {
  background: var(--success);
}
.haptic-setting input:checked::before {
  transform: translateX(18px);
}
</style>
