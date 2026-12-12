<script setup lang="ts">
import {
  Bell,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  QrCode,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wifi,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import {
  activeHosts,
  anyActiveL2Host,
  formatCountdown,
  getHostL2Remaining,
  lockAllL2Windows,
  lockAppNow,
  lockHostL2Window,
  showToast,
  store,
  triggerZeroKnowledgePush,
  unpairHostFromMobile,
} from '@/data/prototype-store'

function toggleRoute(hostId: string) {
  const h = store.hosts.find((item) => item.id === hostId)
  if (!h) return
  h.routeMode = h.routeMode === 'relay_e2ee' ? 'lan_tailscale' : 'relay_e2ee'
  showToast(
    `已切换「${h.alias}」连接路由为：${h.routeMode === 'relay_e2ee' ? '自托管零知识 E2EE 中继' : '局域网 / Tailscale 直连'}（无缝延续游标）`,
    'info',
  )
}
</script>

<template>
  <div class="flex flex-col h-full bg-[#F5F5F6]">
    <div class="yss-glass-header sticky top-0 z-20 px-4 pt-3 pb-2.5 border-b border-[#E4E6EB] flex items-center justify-between gap-2">
      <h1 class="text-[18px] font-semibold tracking-tight text-[#171A20]">主机与安全</h1>
      <Button
        size="sm"
        class="h-9 px-3 rounded-lg bg-[#3E6AE1] hover:bg-[#335AC4] text-white text-[12px] gap-1.5"
        @click="store.showPairingDialog = true"
      >
        <QrCode class="w-4 h-4" />
        <span>扫码配对主机</span>
      </Button>
    </div>

    <div class="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5 mobile-scroll pb-6">
      <!-- Current Mobile Device Card -->
      <Card class="yss-glass-card py-0 gap-0">
        <CardContent class="p-3.5 space-y-2.5">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2.5">
              <div class="w-9 h-9 rounded-xl bg-[#3E6AE1]/10 text-[#3E6AE1] flex items-center justify-center">
                <Smartphone class="w-5 h-5" />
              </div>
              <div>
                <div class="text-[13px] font-semibold text-[#171A20]">{{ store.deviceName }}</div>
                <div class="text-[11px] font-mono text-[#62666C]">{{ store.deviceId }}</div>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              class="h-8 px-2.5 text-[11px] border-[#E4E6EB] gap-1"
              @click="lockAppNow"
            >
              <Lock class="w-3 h-3" />
              <span>立即锁屏</span>
            </Button>
          </div>

          <Separator class="bg-[#E4E6EB]" />

          <div class="grid grid-cols-2 gap-2 text-[11px]">
            <div class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2 space-y-0.5">
              <div class="text-[#62666C]">L2 提权窗（单机独立）</div>
              <div class="font-semibold text-[#171A20] flex items-center justify-between">
                <span>{{ anyActiveL2Host ? formatCountdown(anyActiveL2Host.sec) : '全部已锁定' }}</span>
                <Button
                  v-if="anyActiveL2Host"
                  variant="ghost"
                  size="sm"
                  class="h-5 px-1.5 text-[10px] text-amber-800"
                  @click="lockAllL2Windows()"
                >
                  全上锁
                </Button>
              </div>
            </div>
            <div class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2 space-y-0.5">
              <div class="text-[#62666C]">私钥托管</div>
              <div class="font-semibold text-[#171A20] flex items-center gap-1">
                <KeyRound class="w-3 h-3 text-emerald-600" />
                <span>系统硬件密钥链</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <!-- Paired Hosts List -->
      <section class="space-y-2">
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[12px] font-semibold text-[#171A20]">已配对工作台主机（{{ activeHosts.length }} 台活跃）</span>
          <span class="text-[11px] text-[#62666C]">单机上限 5 台</span>
        </div>

        <Card v-for="host in store.hosts" :key="host.id" class="yss-glass-card py-0 gap-0">
          <CardContent class="p-3.5 space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <Terminal v-if="host.runtimeKind === 'headless_daemon'" class="w-4 h-4 text-[#3E6AE1] shrink-0" />
                <Monitor v-else class="w-4 h-4 text-[#3E6AE1] shrink-0" />
                <div class="min-w-0">
                  <div class="text-[13px] font-semibold text-[#171A20] truncate">{{ host.alias }}</div>
                  <div class="text-[11px] text-[#62666C] flex items-center gap-1.5 mt-0.5">
                    <span>{{ host.runtimeKind === 'headless_daemon' ? '无头 Daemon (CLI 本机配对)' : host.desktopWindowHiddenToTray ? '桌面主窗隐藏保活' : '桌面托盘常驻' }}</span>
                    <span>·</span>
                    <span>{{ host.pairedCount }}/{{ host.maxPaired }} 台</span>
                  </div>
                </div>
              </div>
              <Badge
                variant="outline"
                class="text-[10px] shrink-0"
                :class="
                  store.deviceRevokedHostIds.includes(host.id) || host.status === 'fingerprint_mismatch'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : host.status === 'online'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                "
              >
                {{
                  store.deviceRevokedHostIds.includes(host.id)
                    ? '已吊销/解绑'
                    : host.status === 'fingerprint_mismatch'
                      ? '指纹突变阻断'
                      : host.status === 'online'
                        ? '在线'
                        : `离线 ${host.lastHeartbeat}`
                }}
              </Badge>
            </div>

            <div class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2.5 space-y-1.5 text-[11px]">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[#62666C] shrink-0">E2EE 公钥指纹</span>
                <span class="font-mono text-[#171A20] truncate">{{ host.fingerprint }}</span>
              </div>
              <div class="flex items-center justify-between">
                <span class="text-[#62666C]">当前加密路由</span>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 px-2 text-[11px] text-[#3E6AE1] hover:bg-blue-50 gap-1"
                  @click="toggleRoute(host.id)"
                >
                  <Radio v-if="host.routeMode === 'relay_e2ee'" class="w-3 h-3" />
                  <Wifi v-else class="w-3 h-3" />
                  {{ host.routeMode === 'relay_e2ee' ? '自托管 E2EE 中继' : '局域网 / Tailscale 直连' }}
                </Button>
              </div>
              <div class="flex items-center justify-between">
                <span class="text-[#62666C]">本设备 L3 高权</span>
                <Badge
                  variant="outline"
                  class="text-[10px] gap-1"
                  :class="host.deviceHighPrivilege ? 'bg-red-50 text-red-700 border-red-200' : 'bg-slate-100 text-slate-600 border-slate-200'"
                >
                  <ShieldCheck v-if="host.deviceHighPrivilege" class="w-3 h-3" />
                  <ShieldAlert v-else class="w-3 h-3" />
                  {{ host.deviceHighPrivilege ? '本机已显式授信' : '未授信（仅 L0–L2）' }}
                </Badge>
              </div>
              <div v-if="getHostL2Remaining(host.id) > 0" class="flex items-center justify-between pt-0.5">
                <span class="text-amber-800">本机 L2 提权窗剩余</span>
                <Button
                  size="sm"
                  variant="ghost"
                  class="h-6 px-2 text-[10px] text-amber-900 bg-amber-50 hover:bg-amber-100"
                  @click="lockHostL2Window(host.id)"
                >
                  {{ formatCountdown(getHostL2Remaining(host.id)) }} · 立即上锁
                </Button>
              </div>
            </div>

            <div class="flex items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1 text-[10px]">
                <Badge v-if="host.pushChannels.apns" variant="outline" class="bg-white border-[#E4E6EB] text-[#25272B] gap-1">
                  <Bell class="w-2.5 h-2.5 text-[#3E6AE1]" />
                  APNs 零明文
                </Badge>
                <Badge v-if="host.pushChannels.wecomBridge" variant="outline" class="bg-white border-[#E4E6EB] text-[#25272B]">
                  企微脱敏桥
                </Badge>
                <Badge v-if="host.pushChannels.feishuBridge" variant="outline" class="bg-white border-[#E4E6EB] text-[#25272B]">
                  飞书脱敏桥
                </Badge>
              </div>
              <Button
                v-if="!store.deviceRevokedHostIds.includes(host.id)"
                size="sm"
                variant="ghost"
                class="h-7 px-2 text-[11px] text-[#62666C] hover:text-red-700 hover:bg-red-50 gap-1 shrink-0"
                @click="unpairHostFromMobile(host.id)"
              >
                <LogOut class="w-3 h-3" />
                <span>主动解绑</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </section>

      <!-- Zero-Knowledge Push Simulation -->
      <Card class="yss-glass-card py-0 gap-0">
        <CardContent class="p-3.5 space-y-2">
          <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[#171A20]">
            <Bell class="w-4 h-4 text-[#3E6AE1]" />
            <span>零明文双通道推送验证（AC-14）</span>
          </div>
          <p class="text-[11px] text-[#62666C] leading-relaxed">
            所有推送渠道严禁外发源码、路径与业务正文，且锁屏通知栏无盲批按钮：
          </p>
          <div class="grid grid-cols-2 gap-2">
            <Button size="sm" variant="outline" class="h-10 text-[12px] bg-white border-[#E4E6EB]" @click="triggerZeroKnowledgePush('iOS APNs')">
              模拟 APNs 唤醒
            </Button>
            <Button size="sm" variant="outline" class="h-10 text-[12px] bg-white border-[#E4E6EB]" @click="triggerZeroKnowledgePush('企业微信脱敏提醒桥')">
              模拟企微脱敏卡片
            </Button>
          </div>
        </CardContent>
      </Card>

      <!-- Audit Log -->
      <Card class="yss-glass-card py-0 gap-0">
        <CardContent class="p-3.5 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-[12px] font-semibold text-[#171A20] flex items-center gap-1.5">
              <Fingerprint class="w-4 h-4 text-[#3E6AE1]" />
              <span>近期本设备审计</span>
            </span>
            <span class="text-[10px] text-[#62666C]">元配置仅本机管理面可改</span>
          </div>
          <div class="space-y-1.5 max-h-40 overflow-y-auto mobile-scroll">
            <div
              v-for="entry in store.auditLogs.slice(0, 6)"
              :key="entry.id"
              class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] px-2.5 py-1.5 text-[11px] space-y-0.5"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-[#171A20] truncate">{{ entry.action }}</span>
                <Badge variant="outline" class="text-[9px] h-4 px-1 shrink-0">{{ entry.level }}</Badge>
              </div>
              <div class="text-[10px] text-[#62666C] flex items-center justify-between">
                <span>{{ entry.hostName }} · {{ entry.result }}</span>
                <span>{{ entry.time }}</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  </div>
</template>
