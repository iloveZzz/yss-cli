<script setup lang="ts">
import { computed } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  GitBranch,
  Lock,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  activeHosts,
  anyActiveL2Host,
  attentionCount,
  formatCountdown,
  getHost,
  lockAllL2Windows,
  openConversation,
  store,
  type ConversationItem,
} from '@/data/prototype-store'

const filteredConversations = computed(() =>
  store.conversations.filter((c) => {
    if (store.deviceRevokedHostIds.includes(c.hostId)) return false
    if (store.selectedHostFilter === 'all') return true
    return c.hostId === store.selectedHostFilter
  }),
)

const attentionList = computed(() =>
  filteredConversations.value.filter((c) => c.approval?.status === 'pending' || c.l1DraftCard?.status === 'draft'),
)

const runningList = computed(() =>
  filteredConversations.value.filter(
    (c) => c.roundStatus === 'running' && c.approval?.status !== 'pending',
  ),
)

const recentList = computed(() =>
  filteredConversations.value.filter(
    (c) =>
      c.approval?.status !== 'pending' &&
      c.l1DraftCard?.status !== 'draft' &&
      c.roundStatus !== 'running',
  ),
)

function approvalLevelStyle(conv: ConversationItem) {
  const lvl = conv.approval?.status === 'pending' ? conv.approval.level : 'L3'
  if (lvl === 'L3') return 'bg-red-50 text-red-700 border-red-200'
  if (lvl === 'L2') return 'bg-amber-50 text-amber-800 border-amber-200'
  return 'bg-blue-50 text-[#3E6AE1] border-blue-200'
}

function approvalKindLabel(conv: ConversationItem) {
  if (conv.approval?.status === 'pending') {
    const kind = conv.approval.kind
    if (kind === 'requestGui') return 'L3 · 切前台 GUI 审批'
    if (kind === 'requestWrite') return 'L2 · 本轮写入审批'
    if (kind === 'mandateSuspended') return 'L2 · Mandate 纯业务挂起'
    if (kind === 'mandateScopeUpgrade') return 'L3 · Mandate 越界升版'
    return 'L1 · 业务提问待答'
  }
  return 'L3 · 待签发 L1-Draft'
}
</script>

<template>
  <div class="flex flex-col h-full bg-[#F5F5F6]">
    <!-- Top Glass Bar -->
    <div class="yss-glass-header sticky top-0 z-20 px-4 pt-3 pb-2.5 border-b border-[#E4E6EB]">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <h1 class="text-[18px] font-semibold tracking-tight text-[#171A20] truncate">
            待你处理
          </h1>
          <Badge
            v-if="attentionCount > 0"
            class="bg-[#DC2626] text-white hover:bg-[#DC2626] rounded-full px-2 py-0.5 text-[11px] font-semibold"
          >
            {{ attentionCount }}
          </Badge>
        </div>

        <Button
          v-if="anyActiveL2Host"
          size="sm"
          variant="outline"
          class="h-8 px-2.5 rounded-full bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100 text-[11px] font-medium gap-1.5"
          @click="lockAllL2Windows()"
        >
          <ShieldCheck class="w-3.5 h-3.5 text-amber-700" />
          <span>{{ anyActiveL2Host.host.shortFingerprint }} L2 {{ formatCountdown(anyActiveL2Host.sec) }}</span>
          <Lock class="w-3 h-3 opacity-75" />
        </Button>
        <Badge
          v-else
          variant="outline"
          class="bg-white/80 border-[#E4E6EB] text-[#62666C] rounded-full px-2.5 py-1 text-[11px] font-normal gap-1"
        >
          <Lock class="w-3 h-3" />
          <span>高危已锁定</span>
        </Badge>
      </div>

      <!-- Multi-Host Filter Strip with Short-Fingerprint Disambiguation (AC-02) -->
      <div class="flex items-center gap-1.5 mt-2.5 overflow-x-auto pb-0.5 mobile-scroll">
        <Button
          size="sm"
          :variant="store.selectedHostFilter === 'all' ? 'default' : 'outline'"
          class="h-8 rounded-full px-3 text-[12px] shrink-0"
          :class="store.selectedHostFilter === 'all' ? 'bg-[#3E6AE1] hover:bg-[#335AC4] text-white' : 'bg-white/85 text-[#25272B] border-[#E4E6EB]'"
          @click="store.selectedHostFilter = 'all'"
        >
          全部主机 ({{ activeHosts.length }})
        </Button>
        <Button
          v-for="host in activeHosts"
          :key="host.id"
          size="sm"
          :variant="store.selectedHostFilter === host.id ? 'default' : 'outline'"
          class="h-8 rounded-full px-3 text-[12px] shrink-0 gap-1.5"
          :class="[
            store.selectedHostFilter === host.id
              ? 'bg-[#3E6AE1] hover:bg-[#335AC4] text-white'
              : host.status === 'offline'
                ? 'bg-[#EEF0F4] text-[#62666C] border-[#E4E6EB]'
                : 'bg-white/85 text-[#25272B] border-[#E4E6EB]',
          ]"
          @click="store.selectedHostFilter = host.id"
        >
          <span
            class="w-2 h-2 rounded-full"
            :class="
              host.status === 'fingerprint_mismatch'
                ? 'bg-red-500'
                : host.status === 'online'
                  ? 'bg-emerald-500'
                  : 'bg-slate-400'
            "
          />
          <span>{{ host.alias }}</span>
          <span v-if="host.status === 'offline'" class="text-[10px] opacity-80">离线 {{ host.lastHeartbeat }}</span>
        </Button>
      </div>
    </div>

    <!-- Scrollable Body -->
    <div class="flex-1 overflow-y-auto px-3.5 py-3 space-y-4 mobile-scroll">
      <section class="space-y-2.5">
        <div class="flex items-center justify-between px-0.5">
          <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[#171A20]">
            <ShieldAlert class="w-3.5 h-3.5 text-[#DC2626]" />
            <span>待你处理 · 跨主机聚合</span>
          </div>
          <span class="text-[11px] text-[#62666C]">同名主机已附短指纹消歧</span>
        </div>

        <Card
          v-for="conv in attentionList"
          :key="conv.id"
          class="yss-glass-card cursor-pointer transition-colors hover:border-[#3E6AE1]/40 active:scale-[0.995] py-0 gap-0"
          @click="openConversation(conv.id)"
        >
          <CardContent class="p-3.5 space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <div
                  class="w-8 h-8 rounded-lg flex items-center justify-center text-white text-[13px] font-semibold shrink-0 shadow-xs"
                  :style="{ backgroundColor: conv.botAvatarColor }"
                >
                  {{ conv.botInitials }}
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[13px] font-semibold text-[#171A20] truncate">{{ conv.botName }}</span>
                    <Badge variant="outline" class="text-[10px] px-1.5 py-0 h-4 bg-[#F5F5F6] border-[#E4E6EB] text-[#62666C] shrink-0">
                      {{ conv.hostKind.toUpperCase() }}
                    </Badge>
                  </div>
                  <div class="flex items-center gap-1.5 text-[11px] text-[#62666C] mt-0.5">
                    <Monitor class="w-3 h-3 shrink-0" />
                    <span class="truncate">{{ getHost(conv.hostId)?.alias }}</span>
                    <span>·</span>
                    <span class="truncate">{{ conv.projectName }}</span>
                  </div>
                </div>
              </div>
              <span class="text-[11px] text-[#62666C] shrink-0">{{ conv.approval?.createdAt ?? conv.updatedAt }}</span>
            </div>

            <div class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2.5 space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <Badge variant="outline" class="text-[11px] font-medium px-2 py-0.5 rounded-md" :class="approvalLevelStyle(conv)">
                  {{ approvalKindLabel(conv) }}
                </Badge>
                <span
                  v-if="(conv.approval?.level === 'L3' || conv.l1DraftCard?.status === 'draft') && !getHost(conv.hostId)?.deviceHighPrivilege"
                  class="text-[10px] text-red-600 font-medium"
                >
                  未授 L3 高权
                </span>
              </div>
              <p class="text-[13px] font-medium text-[#171A20] leading-snug">
                {{ conv.approval?.status === 'pending' ? conv.approval.title : conv.l1DraftCard?.title }}
              </p>
              <p class="text-[12px] text-[#62666C] leading-relaxed line-clamp-2">
                {{ conv.approval?.status === 'pending' ? conv.approval.summary : conv.l1DraftCard?.summary }}
              </p>
            </div>

            <div class="flex items-center justify-between pt-0.5">
              <div class="flex items-center gap-2 text-[11px] text-[#62666C]">
                <span v-if="conv.delegations.length > 0" class="inline-flex items-center gap-1 text-[#3E6AE1] font-medium">
                  <GitBranch class="w-3 h-3" />
                  委派 {{ conv.delegations.filter((d) => d.status === 'running').length }} 运行中
                </span>
                <span v-else-if="conv.projection.available" class="inline-flex items-center gap-1 text-teal-700 font-medium">
                  含白名单检查点帧
                </span>
                <span v-else>禁止通知栏盲批</span>
              </div>
              <span class="inline-flex items-center gap-0.5 text-[12px] font-medium text-[#3E6AE1]">
                打开原卡核对
                <ChevronRight class="w-3.5 h-3.5" />
              </span>
            </div>
          </CardContent>
        </Card>

        <div
          v-if="attentionList.length === 0"
          class="yss-glass-card p-4 text-center text-[12px] text-[#62666C]"
        >
          <CheckCircle2 class="w-5 h-5 text-emerald-600 mx-auto mb-1" />
          当前筛选主机下无待处理阻塞事项
        </div>
      </section>

      <section v-if="runningList.length > 0" class="space-y-2">
        <div class="flex items-center gap-1.5 px-0.5 text-[12px] font-semibold text-[#171A20]">
          <Cpu class="w-3.5 h-3.5 text-[#3E6AE1]" />
          <span>进行中 · 可实时引导（Steer）</span>
        </div>
        <Card
          v-for="conv in runningList"
          :key="conv.id"
          class="yss-glass-card cursor-pointer py-0 gap-0 hover:border-[#3E6AE1]/40"
          @click="openConversation(conv.id)"
        >
          <CardContent class="p-3 flex items-center justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg flex items-center justify-center text-white text-[13px] font-semibold shrink-0"
                :style="{ backgroundColor: conv.botAvatarColor }"
              >
                {{ conv.botInitials }}
              </div>
              <div class="min-w-0">
                <div class="text-[13px] font-semibold text-[#171A20] truncate">{{ conv.title }}</div>
                <div class="text-[11px] text-[#62666C] flex items-center gap-1.5 mt-0.5">
                  <span class="w-1.5 h-1.5 rounded-full bg-[#3E6AE1] animate-pulse" />
                  <span>{{ getHost(conv.hostId)?.alias }}</span>
                  <span>·</span>
                  <span>{{ conv.hostKind.toUpperCase() }}</span>
                </div>
              </div>
            </div>
            <ChevronRight class="w-4 h-4 text-[#62666C] shrink-0" />
          </CardContent>
        </Card>
      </section>

      <section class="space-y-2 pb-4">
        <div class="flex items-center gap-1.5 px-0.5 text-[12px] font-semibold text-[#62666C]">
          <Clock class="w-3.5 h-3.5" />
          <span>近期结果、存量高权会话与离线缓存</span>
        </div>
        <Card
          v-for="conv in recentList"
          :key="conv.id"
          class="yss-glass-card cursor-pointer py-0 gap-0 hover:border-[#3E6AE1]/30"
          @click="openConversation(conv.id)"
        >
          <CardContent class="p-3 flex items-center justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg flex items-center justify-center text-white text-[13px] font-semibold shrink-0 opacity-90"
                :style="{ backgroundColor: conv.botAvatarColor }"
              >
                {{ conv.botInitials }}
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="text-[13px] font-medium text-[#171A20] truncate">{{ conv.title }}</span>
                  <Badge
                    v-if="conv.permissionMode === 'fullAccess'"
                    variant="outline"
                    class="text-[9px] h-4 px-1 bg-red-50 text-red-700 border-red-200 shrink-0"
                  >
                    L3 fullAccess
                  </Badge>
                </div>
                <div class="text-[11px] text-[#62666C] flex items-center gap-1.5 mt-0.5">
                  <WifiOff v-if="getHost(conv.hostId)?.status === 'offline'" class="w-3 h-3 text-slate-500 shrink-0" />
                  <AlertTriangle v-else-if="conv.roundStatus === 'stopped'" class="w-3 h-3 text-amber-600 shrink-0" />
                  <CheckCircle2 v-else class="w-3 h-3 text-emerald-600 shrink-0" />
                  <span class="truncate">{{ getHost(conv.hostId)?.alias }}</span>
                  <span>·</span>
                  <span v-if="getHost(conv.hostId)?.status === 'offline'">主机离线（本地草稿已保）</span>
                  <span v-else>{{ conv.roundStatus === 'stopped' ? '已中止' : conv.roundStatus === 'idle' ? '空闲待命' : '已完成' }}</span>
                </div>
              </div>
            </div>
            <ChevronRight class="w-4 h-4 text-[#62666C] shrink-0" />
          </CardContent>
        </Card>
      </section>
    </div>
  </div>
</template>
