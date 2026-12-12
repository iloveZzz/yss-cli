<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import {
  AlertTriangle,
  Bell,
  Bot,
  Fingerprint,
  Inbox,
  Lock,
  MessageSquareCode,
  Monitor,
  OctagonX,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
  X,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import BotsTab from '@/components/mobile/BotsTab.vue'
import ChatCockpit from '@/components/mobile/ChatCockpit.vue'
import HostsSecurityTab from '@/components/mobile/HostsSecurityTab.vue'
import InboxTab from '@/components/mobile/InboxTab.vue'
import OverlaysAndDrawers from '@/components/mobile/OverlaysAndDrawers.vue'
import {
  activeHosts,
  applyScenario,
  attentionCount,
  emergencyStopConversation,
  getHost,
  openConversation,
  SCENARIOS,
  showToast,
  simulateDesktopPreemptApproval,
  simulateOppositeConflict,
  store,
  triggerZeroKnowledgePush,
  type TabKey,
} from '@/data/prototype-store'

const mbpHost = computed(() => getHost('host-mbp'))
const linuxHost = computed(() => getHost('host-linux'))
const allHostsRevoked = computed(() => activeHosts.value.length === 0)

function syncFromHash() {
  const raw = window.location.hash.replace(/^#\/?/, '').trim()
  if (!raw) {
    applyScenario('inbox-overview')
    return
  }
  applyScenario(raw)
}

function selectScenario(key: string) {
  window.location.hash = `#${key}`
  applyScenario(key)
}

function handleTapPushBanner() {
  const banner = store.activePushBanner
  if (!banner) return
  store.activePushBanner = null
  store.activeConversationId = banner.conversationId
  store.activeTab = 'chat'
  showToast('已通过 Deep Link 定位目标审批卡，请先完成 App Lock 生物识别解锁。', 'info')
}

function unlockApp() {
  store.appLocked = false
  showToast('Face ID 已解锁（注意：解锁 App Lock 绝不自动激活 L2 提权窗）。', 'success')
}

function toggleMbpHighPrivilege() {
  const h = mbpHost.value
  if (!h) return
  h.deviceHighPrivilege = !h.deviceHighPrivilege
  showToast(
    h.deviceHighPrivilege
      ? '已模拟桌面端为本手机勾选「授予桌面高权（L3）」。'
      : '已模拟桌面端取消本手机 L3 授信（隧道与 L0–L2 连接保持不断，终态复核即刻生效）。',
    h.deviceHighPrivilege ? 'warning' : 'info',
  )
}

function toggleLinuxOnline() {
  const h = linuxHost.value
  if (!h) return
  h.status = h.status === 'offline' ? 'online' : 'offline'
  h.lastHeartbeat = h.status === 'online' ? '刚刚' : '18:20'
  showToast(
    h.status === 'online'
      ? '内网构建机已重新上线！离线本地草稿已保留，须手动核对发送（AC-15）。'
      : '内网构建机已切换为离线休眠态。',
    h.status === 'online' ? 'success' : 'warning',
  )
}

function toggleMbpStalled() {
  const h = mbpHost.value
  if (!h) return
  h.stalled = !h.stalled
  showToast(
    h.stalled
      ? '已模拟主机停滞态（stalled）：拒绝新写、审批与 interrupt，但 L0 急停与委派中止放行（AC-19）。'
      : '已恢复主机正常服务态。',
    h.stalled ? 'danger' : 'success',
  )
}

function toggleFingerprintMismatch() {
  const h = mbpHost.value
  if (!h) return
  h.status = h.status === 'fingerprint_mismatch' ? 'online' : 'fingerprint_mismatch'
  if (h.status === 'fingerprint_mismatch') {
    openConversation('conv-pi-order')
    showToast('检测到目标主机公钥指纹突变，已 Fail-Closed 阻断隧道，严禁静默覆盖（E-12）。', 'danger')
  } else {
    showToast('已恢复正常主机指纹信任态。', 'success')
  }
}

function toggleClientOffline() {
  store.clientOffline = !store.clientOffline
  showToast(
    store.clientOffline
      ? '已模拟手机自身断网（client_offline）：绝不误标在线主机为「主机离线」（E-10）。'
      : '手机网络已恢复，按最后事件游标无损续传。',
    store.clientOffline ? 'warning' : 'success',
  )
}

const navTabs: Array<{ key: TabKey; label: string }> = [
  { key: 'inbox', label: '收件箱' },
  { key: 'bots', label: '助手·交付' },
  { key: 'chat', label: '指挥舱' },
  { key: 'hosts', label: '主机安全' },
]

onMounted(() => {
  syncFromHash()
  window.addEventListener('hashchange', syncFromHash)
})

onUnmounted(() => {
  window.removeEventListener('hashchange', syncFromHash)
})
</script>

<template>
  <div class="min-h-screen bg-[#E9ECF2] text-[#25272B] flex flex-col lg:flex-row items-center lg:items-start justify-center gap-6 p-4 lg:p-6">
    <!-- Unknown Scenario Hash Guard -->
    <div v-if="store.unknownHashError" class="max-w-md w-full my-12">
      <Alert class="bg-white border-red-300 shadow-md p-5">
        <AlertTriangle class="w-5 h-5 text-red-600" />
        <AlertTitle class="text-[15px] font-semibold text-red-800">未知原型场景标识</AlertTitle>
        <AlertDescription class="text-[13px] text-[#62666C] mt-1.5 space-y-3">
          <p>
            未找到名为 <code class="font-mono bg-red-50 px-1.5 py-0.5 rounded text-red-700">#{{ store.unknownHashError }}</code> 的场景，原型拒绝静默回退正常场景。
          </p>
          <Button class="bg-[#3E6AE1] hover:bg-[#335AC4] text-white" @click="selectScenario('inbox-overview')">
            返回默认场景（多主机聚合总览）
          </Button>
        </AlertDescription>
      </Alert>
    </div>

    <template v-else>
      <!-- Left / Center: High-Fidelity Mobile Device Frame (390x820 Viewport) -->
      <div class="shrink-0 flex flex-col items-center">
        <div
          class="w-[390px] h-[820px] max-h-[calc(100vh-32px)] rounded-[46px] bg-[#171A20] p-[11px] shadow-[0_24px_64px_rgba(23,26,32,0.22)] ring-1 ring-black/10 flex flex-col relative"
        >
          <div class="flex-1 rounded-[36px] bg-[#F5F5F6] overflow-hidden flex flex-col relative">
            <!-- Status Bar -->
            <div class="h-11 px-6 pt-2 flex items-center justify-between bg-[#F3F5FA] text-[12px] font-semibold text-[#171A20] shrink-0 select-none">
              <span>20:45</span>
              <div class="w-[100px] h-[26px] rounded-full bg-[#171A20] flex items-center justify-center gap-1.5">
                <span class="w-1.5 h-1.5 rounded-full" :class="store.clientOffline ? 'bg-amber-400' : 'bg-emerald-400'" />
                <span class="text-[9px] text-white/90 font-medium">{{ store.clientOffline ? '无网络' : 'E2EE' }}</span>
              </div>
              <div class="flex items-center gap-1 text-[11px]">
                <WifiOff v-if="store.clientOffline" class="w-3.5 h-3.5 text-amber-600" />
                <Wifi v-else class="w-3.5 h-3.5" />
                <span>{{ store.clientOffline ? '离线' : '5G' }}</span>
              </div>
            </div>

            <!-- Client Offline Global Banner (M-03 · distinct from host_offline) -->
            <div
              v-if="store.clientOffline"
              class="bg-amber-500 text-white px-3 py-1.5 text-[11px] font-medium flex items-center justify-between shrink-0"
            >
              <span class="inline-flex items-center gap-1.5">
                <WifiOff class="w-3.5 h-3.5" />
                当前手机无网络连接（不误标在线主机为离线）
              </span>
            </div>

            <!-- Per-Host Isolated Revoke Dismissible Notice Banner (B-05) -->
            <div
              v-if="store.revokedBannerNotice"
              class="bg-red-600 text-white px-3 py-2 text-[11px] flex items-start justify-between gap-2 shrink-0"
            >
              <span class="leading-snug">{{ store.revokedBannerNotice }}</span>
              <Button variant="ghost" size="icon" class="h-6 w-6 text-white hover:bg-white/15 shrink-0" aria-label="关闭吊销提示" @click="store.revokedBannerNotice = ''">
                <X class="w-3.5 h-3.5" />
              </Button>
            </div>

            <!-- Zero-Knowledge Push Banner -->
            <div
              v-if="store.activePushBanner"
              class="absolute top-12 left-3 right-3 z-50 rounded-2xl bg-white/95 backdrop-blur-md border border-[#E4E6EB] shadow-xl p-3 cursor-pointer"
              @click="handleTapPushBanner"
            >
              <div class="flex items-start gap-2.5">
                <div class="w-9 h-9 rounded-xl bg-[#3E6AE1] text-white flex items-center justify-center shrink-0">
                  <Bell class="w-4 h-4" />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px] font-semibold text-[#3E6AE1]">{{ store.activePushBanner.channel }}</span>
                    <span class="text-[10px] text-[#62666C]">{{ store.activePushBanner.time }}</span>
                  </div>
                  <div class="text-[13px] font-semibold text-[#171A20] truncate">{{ store.activePushBanner.title }}</div>
                  <p class="text-[11px] text-[#62666C] mt-0.5 leading-snug">{{ store.activePushBanner.body }}</p>
                  <div class="text-[10px] text-emerald-700 mt-1 font-medium">
                    零代码明文 · 无通知栏盲批按钮 · 点击 Deep Link 解锁
                  </div>
                </div>
              </div>
            </div>

            <!-- Floating Toast -->
            <div
              v-if="store.toastMessage"
              class="absolute top-13 left-3 right-3 z-40 rounded-xl px-3 py-2 text-[12px] shadow-lg border"
              :class="
                store.toastTone === 'danger'
                  ? 'bg-red-600 text-white border-red-700'
                  : store.toastTone === 'warning'
                    ? 'bg-amber-50 text-amber-950 border-amber-300'
                    : store.toastTone === 'success'
                      ? 'bg-emerald-600 text-white border-emerald-700'
                      : 'bg-[#171A20] text-white border-slate-700'
              "
            >
              {{ store.toastMessage }}
            </div>

            <!-- Only full-screen unpaired view when ALL hosts revoked/unpaired (B-05) -->
            <div v-if="allHostsRevoked" class="flex-1 bg-white p-6 flex flex-col items-center justify-center text-center gap-4">
              <div class="w-14 h-14 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center">
                <ShieldAlert class="w-7 h-7" />
              </div>
              <div class="space-y-1.5">
                <h2 class="text-[17px] font-semibold text-[#171A20]">当前无已配对工作台主机</h2>
                <p class="text-[12px] text-[#62666C] leading-relaxed">
                  所有主机连接均已吊销或解绑，本地缓存与配对私钥已清空。请前往目标主机本机管理面重新扫码配对。
                </p>
              </div>
              <Button class="w-full h-11 bg-[#3E6AE1] hover:bg-[#335AC4] text-white" @click="store.showPairingDialog = true">
                重新扫码配对主机
              </Button>
            </div>

            <!-- Active Tab -->
            <div v-else class="flex-1 min-h-0 overflow-hidden">
              <InboxTab v-if="store.activeTab === 'inbox'" />
              <BotsTab v-else-if="store.activeTab === 'bots'" />
              <ChatCockpit v-else-if="store.activeTab === 'chat'" />
              <HostsSecurityTab v-else />
            </div>

            <!-- Bottom Navigation -->
            <nav aria-label="主底部导航" class="h-[68px] pb-3 px-2 bg-white/95 backdrop-blur-md border-t border-[#E4E6EB] grid grid-cols-4 gap-1 shrink-0">
              <Button
                v-for="tab in navTabs"
                :key="tab.key"
                variant="ghost"
                class="h-12 flex-col gap-0.5 rounded-xl px-1 relative"
                :class="store.activeTab === tab.key ? 'text-[#3E6AE1] bg-blue-50/70 font-semibold' : 'text-[#62666C] font-normal'"
                @click="store.activeTab = tab.key"
              >
                <Inbox v-if="tab.key === 'inbox'" class="w-5 h-5" />
                <Bot v-else-if="tab.key === 'bots'" class="w-5 h-5" />
                <MessageSquareCode v-else-if="tab.key === 'chat'" class="w-5 h-5" />
                <Server v-else class="w-5 h-5" />
                <span class="text-[10px]">{{ tab.label }}</span>
                <span
                  v-if="tab.key === 'inbox' && attentionCount > 0"
                  class="min-w-4 h-4 px-1 rounded-full bg-[#DC2626] text-white text-[9px] font-semibold flex items-center justify-center absolute top-1 right-3.5"
                >
                  {{ attentionCount }}
                </span>
              </Button>
            </nav>

            <!-- App Lock Overlay -->
            <div
              v-if="store.appLocked"
              class="absolute inset-0 z-40 bg-white/92 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center gap-5"
            >
              <div class="w-16 h-16 rounded-2xl bg-[#3E6AE1]/10 text-[#3E6AE1] flex items-center justify-center">
                <Lock class="w-8 h-8" />
              </div>
              <div class="space-y-1">
                <div class="text-[17px] font-semibold text-[#171A20]">YSS Bot 移动端已锁定</div>
                <p class="text-[12px] text-[#62666C]">
                  为保护本地源码与高权控制台，查看内容前须验证身份；解锁 App Lock 绝不自动激活 L2 提权窗。
                </p>
              </div>
              <Button class="w-full max-w-[240px] h-12 rounded-xl bg-[#3E6AE1] hover:bg-[#335AC4] text-white gap-2 text-[14px]" @click="unlockApp">
                <Fingerprint class="w-5 h-5" />
                <span>使用 Face ID 解锁</span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      <!-- Right Panel: 9 Scenarios + Host/Edge Simulator -->
      <aside class="w-full max-w-[460px] space-y-4">
        <Card class="bg-white/95 border-[#E4E6EB] shadow-sm py-0 gap-0">
          <CardHeader class="px-4 pt-4 pb-3 border-b border-[#E4E6EB]">
            <div class="flex items-center justify-between gap-2">
              <div>
                <Badge variant="outline" class="bg-blue-50 text-[#3E6AE1] border-blue-200 text-[10px] mb-1">
                  高保真可操作原型 · 2026-12-12-yss-bot-mobile
                </Badge>
                <CardTitle class="text-[16px] text-[#171A20]">9 大验收场景与主机协同模拟面板</CardTitle>
              </div>
              <Button size="sm" variant="outline" class="h-8 px-2.5 text-[11px] border-[#E4E6EB] gap-1" @click="selectScenario(store.activeScenario)">
                <RotateCcw class="w-3.5 h-3.5" />
                重置
              </Button>
            </div>
          </CardHeader>

          <CardContent class="p-4 space-y-4">
            <div class="space-y-2">
              <div class="text-[12px] font-semibold text-[#171A20]">核心验收场景（同步 URL Hash，未知 Hash 显式报错）</div>
              <div class="grid grid-cols-3 gap-1.5">
                <Button
                  v-for="sc in SCENARIOS"
                  :key="sc.key"
                  size="sm"
                  variant="outline"
                  class="h-auto py-2 px-2 flex-col items-start text-left whitespace-normal rounded-lg"
                  :class="store.activeScenario === sc.key ? 'bg-blue-50 border-[#3E6AE1] text-[#171A20]' : 'bg-[#F8F9FB] border-[#E4E6EB] text-[#25272B] hover:bg-white'"
                  @click="selectScenario(sc.key)"
                >
                  <span class="text-[11px] font-semibold leading-tight">{{ sc.shortLabel }}</span>
                  <span class="text-[9px] text-[#62666C] mt-0.5">{{ sc.acRef }}</span>
                </Button>
              </div>
              <div class="rounded-lg bg-[#F5F5F6] border border-[#E4E6EB] p-2.5 text-[11px] text-[#25272B] leading-relaxed">
                <strong>当前演练要点：</strong>
                {{ SCENARIOS.find((s) => s.key === store.activeScenario)?.description }}
              </div>
            </div>

            <Separator class="bg-[#E4E6EB]" />

            <div class="space-y-2">
              <span class="text-[12px] font-semibold text-[#171A20] flex items-center gap-1.5">
                <Monitor class="w-3.5 h-3.5 text-[#3E6AE1]" />
                主机本机事件与高风险反例模拟器
              </span>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="toggleMbpHighPrivilege">
                  <ShieldCheck v-if="mbpHost?.deviceHighPrivilege" class="w-3.5 h-3.5 text-red-600 shrink-0" />
                  <ShieldAlert v-else class="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span class="truncate">{{ mbpHost?.deviceHighPrivilege ? '本机取消 L3 高权授信' : '本机勾选 L3 高权授信' }}</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="simulateDesktopPreemptApproval">
                  <Smartphone class="w-3.5 h-3.5 text-[#3E6AE1] shrink-0" />
                  <span class="truncate">桌面抢先批准（同结论幂等）</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-red-200 text-red-700 hover:bg-red-50 gap-1.5" @click="simulateOppositeConflict">
                  <AlertTriangle class="w-3.5 h-3.5 shrink-0" />
                  <span class="truncate">相反结论并发（桌批手拒）</span>
                </Button>

                <Button
                  size="sm"
                  variant="outline"
                  class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5"
                  @click="
                    () => {
                      const c = store.conversations.find((x) => x.id === 'conv-pi-order')
                      if (c) {
                        openConversation(c.id)
                        emergencyStopConversation(c)
                      }
                    }
                  "
                >
                  <OctagonX class="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <span class="truncate">急停使未读 Steer 前置退回</span>
                </Button>

                <Button
                  size="sm"
                  variant="outline"
                  class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5"
                  @click="
                    () => {
                      store.simulateInterruptPhase2Fail = !store.simulateInterruptPhase2Fail
                      showToast(store.simulateInterruptPhase2Fail ? '已开启：下次 interrupt 将模拟阶段 2 派发失败并保留草稿（E-06）。' : '已关闭 interrupt 阶段 2 失败模拟。', 'info')
                    }
                  "
                >
                  <AlertTriangle class="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span class="truncate">{{ store.simulateInterruptPhase2Fail ? '关闭 interrupt 部分失败' : '模拟 interrupt 阶段 2 失败' }}</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="toggleClientOffline">
                  <WifiOff class="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span class="truncate">{{ store.clientOffline ? '恢复手机网络' : '模拟手机无网 (client_offline)' }}</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="toggleLinuxOnline">
                  <Wifi class="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span class="truncate">{{ linuxHost?.status === 'online' ? '模拟 Linux 机休眠离线' : '模拟 Linux 机唤醒上线' }}</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="toggleFingerprintMismatch">
                  <ShieldAlert class="w-3.5 h-3.5 text-red-600 shrink-0" />
                  <span class="truncate">{{ mbpHost?.status === 'fingerprint_mismatch' ? '恢复指纹信任' : '模拟指纹突变 Fail-Closed' }}</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5" @click="triggerZeroKnowledgePush('iOS APNs')">
                  <Bell class="w-3.5 h-3.5 text-[#3E6AE1] shrink-0" />
                  <span class="truncate">模拟零明文 APNs 推送</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-red-200 text-red-700 hover:bg-red-50 gap-1.5" @click="store.showRevokeSimDialog = true">
                  <ShieldAlert class="w-3.5 h-3.5 shrink-0" />
                  <span class="truncate">按主机隔离吊销本手机</span>
                </Button>

                <Button size="sm" variant="outline" class="h-9 justify-start text-[11px] bg-white border-[#E4E6EB] gap-1.5 sm:col-span-2" @click="toggleMbpStalled">
                  <AlertTriangle class="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>{{ mbpHost?.stalled ? '解除 MacBook Pro 停滞态（stalled）' : '模拟 MacBook Pro 进入停滞态（拒新写与 interrupt / 放急停）' }}</span>
                </Button>
              </div>
            </div>

            <Separator class="bg-[#E4E6EB]" />

            <div class="text-[11px] text-[#62666C] leading-relaxed space-y-1">
              <div class="font-medium text-[#171A20]">模拟边界声明</div>
              <p>
                本原型基于 Vue 3 + TypeScript + 锁定版 shadcn-vue（reka-ui）构建，延续工作台浅色毛玻璃视觉基线（#F5F5F6 / #3E6AE1 / 44px 触控热区）。所有 E2EE 握手、生物识别、APNs/企微推送与宿主运行均为前端交互模拟，不代表生产 API 契约。
              </p>
            </div>
          </CardContent>
        </Card>
      </aside>
    </template>

    <OverlaysAndDrawers />
  </div>
</template>
