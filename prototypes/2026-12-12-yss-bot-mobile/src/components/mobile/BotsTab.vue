<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ChevronRight,
  Hash,
  Info,
  Layers,
  Monitor,
  Plus,
  Search,
  Shield,
  WifiOff,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { activeHosts, openConversation, store, type PermissionMode } from '@/data/prototype-store'

const query = ref('')

const groupedByHost = computed(() => {
  const q = query.value.trim().toLowerCase()
  return activeHosts.value
    .map((host) => {
      const items = store.conversations.filter((c) => {
        if (c.hostId !== host.id) return false
        if (!q) return true
        return (
          c.botName.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q) ||
          c.projectName.toLowerCase().includes(q)
        )
      })
      return { host, items }
    })
    .filter((g) => g.items.length > 0 || !q)
})

function permBadge(mode: PermissionMode) {
  if (mode === 'fullAccess') return { label: 'L3 完全访问', cls: 'bg-red-50 text-red-700 border-red-200' }
  if (mode === 'requestEdit') return { label: '先询问写入', cls: 'bg-amber-50 text-amber-800 border-amber-200' }
  return { label: '默认只读', cls: 'bg-[#F5F5F6] text-[#62666C] border-[#E4E6EB]' }
}
</script>

<template>
  <div class="flex flex-col h-full bg-[#F5F5F6]">
    <div class="yss-glass-header sticky top-0 z-20 px-4 pt-3 pb-3 border-b border-[#E4E6EB] space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <h1 class="text-[18px] font-semibold tracking-tight text-[#171A20]">助手与交付</h1>
        <div class="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            class="h-9 px-2.5 rounded-lg bg-white border-purple-200 text-purple-800 hover:bg-purple-50 text-[11px] gap-1"
            @click="store.showNewSpecDeliverySheet = true"
          >
            <Layers class="w-3.5 h-3.5" />
            <span>Spec 交付 L3</span>
          </Button>
          <Button
            size="sm"
            class="h-9 px-2.5 rounded-lg bg-[#3E6AE1] hover:bg-[#335AC4] text-white text-[12px] gap-1"
            @click="store.showNewSessionSheet = true"
          >
            <Plus class="w-4 h-4" />
            <span>新会话</span>
          </Button>
        </div>
      </div>
      <div class="relative">
        <Search class="w-4 h-4 text-[#62666C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          v-model="query"
          placeholder="搜索助手、频道、工程或 Spec 交付…"
          class="pl-9 h-10 bg-white border-[#E4E6EB] text-[15px] rounded-lg"
        />
      </div>
    </div>

    <div class="flex-1 overflow-y-auto px-3.5 py-3 space-y-4 mobile-scroll">
      <section v-for="group in groupedByHost" :key="group.host.id" class="space-y-2">
        <div class="flex items-center justify-between px-0.5">
          <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[#171A20]">
            <Monitor class="w-3.5 h-3.5 text-[#3E6AE1]" />
            <span>{{ group.host.alias }}</span>
            <Badge
              variant="outline"
              class="text-[10px] h-4 px-1.5"
              :class="group.host.status === 'online' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'"
            >
              {{ group.host.status === 'online' ? (group.host.runtimeKind === 'headless_daemon' ? 'Daemon 在线' : group.host.desktopWindowHiddenToTray ? '主窗隐藏保活' : '托盘常驻') : `离线 ${group.host.lastHeartbeat}` }}
            </Badge>
          </div>
          <span class="text-[11px] text-[#62666C]">{{ group.items.length }} 项</span>
        </div>

        <Card
          v-for="conv in group.items"
          :key="conv.id"
          class="yss-glass-card cursor-pointer py-0 gap-0 hover:border-[#3E6AE1]/40"
          @click="openConversation(conv.id)"
        >
          <CardContent class="p-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <div
                  class="w-9 h-9 rounded-lg flex items-center justify-center text-white text-[13px] font-semibold shrink-0"
                  :style="{ backgroundColor: conv.botAvatarColor }"
                >
                  <Hash v-if="conv.isChannel" class="w-4 h-4" />
                  <span v-else>{{ conv.botInitials }}</span>
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[13px] font-semibold text-[#171A20] truncate">{{ conv.botName }}</span>
                    <Badge v-if="conv.approval?.status === 'pending' || conv.l1DraftCard?.status === 'draft'" class="bg-[#DC2626] text-white h-4 px-1.5 text-[10px]">
                      待处理
                    </Badge>
                  </div>
                  <p class="text-[12px] text-[#62666C] truncate mt-0.5">{{ conv.title }}</p>
                </div>
              </div>
              <ChevronRight class="w-4 h-4 text-[#62666C] shrink-0" />
            </div>

            <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Badge variant="outline" class="text-[10px] px-1.5 py-0 h-5 bg-[#F5F5F6] border-[#E4E6EB] text-[#25272B]">
                {{ conv.hostKind.toUpperCase() }} {{ conv.hostVersion }}
              </Badge>
              <Badge variant="outline" class="text-[10px] px-1.5 py-0 h-5 bg-white border-[#E4E6EB] text-[#62666C]">
                {{ conv.modelName }}
              </Badge>
              <Badge variant="outline" class="text-[10px] px-1.5 py-0 h-5 gap-1" :class="permBadge(conv.permissionMode).cls">
                <Shield class="w-2.5 h-2.5" />
                {{ permBadge(conv.permissionMode).label }}
              </Badge>
              <Badge v-if="group.host.status === 'offline'" variant="outline" class="text-[10px] px-1.5 py-0 h-5 bg-slate-100 text-slate-600 border-slate-200 gap-1">
                <WifiOff class="w-2.5 h-2.5" />
                离线缓存
              </Badge>
            </div>
          </CardContent>
        </Card>
      </section>

      <div class="rounded-xl border border-dashed border-[#D1D5DB] bg-white/70 p-3 flex items-start gap-2 text-[11px] text-[#62666C] mb-4">
        <Info class="w-4 h-4 text-[#3E6AE1] shrink-0 mt-0.5" />
        <p class="leading-relaxed">
          移动端支持在既有助手/频道下新开会话（非 L3 设备遇默认 fullAccess 助手自动降档为「先询问」）、空闲态切换模型与权限，以及 L3 发起 Spec 工程交付；<strong class="text-[#171A20]">新建或删除 Bot 与频道请前往桌面端</strong>（MOB-13 / MOB-16 / MOB-18）。
        </p>
      </div>
    </div>
  </div>
</template>
