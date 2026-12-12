<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { App } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { CircleAlert, LockKeyhole, RefreshCw, WifiOff, X, ChevronRight } from '@lucide/vue'
import { useMobileHubStore } from './stores/mobile-hub'
import { connection } from './stores/mobile-data'
import NavigationBar from './ui/NavigationBar.vue'
import Control from './ui/Control.vue'
import AppMark from './ui/AppMark.vue'
import { attachEdgeSpring } from './ui/edgeSpring'
import { setReducedMotion, enter } from './ui/motion'
import InboxView from './views/InboxView.vue'
import BotsDeliveryView from './views/BotsDeliveryView.vue'
import CockpitView from './views/CockpitView.vue'
import HostsSecurityView from './views/HostsSecurityView.vue'
const hub = useMobileHubStore()
const titles = ['收件箱', '助手与交付', '指挥舱', '主机与安全']
const tabs = ['inbox', 'bots', 'cockpit', 'hosts'] as const
const tab = computed(() => tabs.indexOf(hub.activeTab))
const chatting = computed(() => tab.value === 2 && !!hub.cockpit.conversationId)
const scope = computed(() => hub.hostList.findIndex((h) => h.profile.hostId === hub.selectedHostFilter) + 1)
const elevated = computed(() => hub.hostList.filter((h) => hub.l2RemainingSeconds(h.profile.hostId)))
const syncing = computed(() => hub.hostList.some((h) => h.syncing))
const scroll = ref<HTMLElement>()
const offsets = new Map<string, number>()
const locationKey = computed(() =>
  [
    tab.value,
    hub.selectedHostFilter,
    hub.engineering && tab.value === 1 ? 'delivery' : '',
    chatting.value ? hub.cockpit.conversationId : '',
  ].join('/'),
)
const dark = matchMedia('(prefers-color-scheme:dark)'),
  reduced = matchMedia('(prefers-reduced-motion:reduce)')
const notify = computed(() => hub.globalError || hub.revokedBanner || hub.globalToast)
function dismiss() {
  if (hub.globalError) hub.globalError = null
  else if (hub.revokedBanner) hub.revokedBanner = null
  else hub.globalToast = null
}
function updateAppearance() {
  document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'
  setReducedMotion(reduced.matches)
}
function refresh() {
  for (const h of hub.hostList) void hub.refreshHostData(h.profile.hostId)
}
function go(i: number) {
  if (i === tab.value) {
    scroll.value?.scrollTo({ top: 0 })
    return
  }
  if (chatting.value) hub.leaveCockpit()
  if (hub.delivery.state.host) hub.delivery.close()
  if (hub.mandates.state.target) hub.mandates.close()
  if (i === 2) void hub.resumeConversation()
  else hub.activeTab = tabs[i]
  hub.cancelLink()
}
function back() {
  const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
  if (dialog) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    return
  }
  if (!hub.appLocked) {
    if (chatting.value) {
      hub.leaveCockpit()
      return
    }
    if (tab.value === 1 && hub.delivery.state.host) {
      hub.delivery.close()
      return
    }
    if (tab.value === 1 && hub.engineering) {
      hub.engineering = false
      return
    }
    if (tab.value !== 0 && hub.hostList.length) {
      go(0)
      return
    }
  }
  void App.minimizeApp()
}
watch(scroll, (view, _, cleanup) => {
  if (!view) return
  const release = attachEdgeSpring(view)
  if (release) cleanup(release)
})
watch(locationKey, async (key, prev) => {
  if (scroll.value) offsets.set(prev, scroll.value.scrollTop)
  const returning = prev.startsWith('2/')
  await nextTick()
  if (scroll.value) {
    scroll.value.scrollTop = offsets.get(key) ?? 0
    if (returning) scroll.value.focus({ preventScroll: true })
    enter(scroll.value, 0, 9)
  }
})
function resize() {
  const vp = window.visualViewport
  if (!vp || vp.scale !== 1) return
  const height = vp.height
  document.documentElement.style.setProperty('--viewport', height + 'px')
  document.documentElement.classList.toggle('typing', innerHeight - height > 120)
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
    field.scrollIntoView({ block: 'nearest' })
}
let handler: PluginListenerHandle | undefined
updateAppearance()
onMounted(async () => {
  resize()
  window.visualViewport?.addEventListener('resize', resize)
  dark.addEventListener('change', updateAppearance)
  reduced.addEventListener('change', updateAppearance)
  if (Capacitor.getPlatform() === 'android') handler = await App.addListener('backButton', back)
  await hub.bootstrap()
})
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', resize)
  void handler?.remove()
  hub.dispose()
  dark.removeEventListener('change', updateAppearance)
  reduced.removeEventListener('change', updateAppearance)
})
</script>
<template>
  <div class="phone" :class="{ cockpit: chatting }">
    <div v-if="!hub.ready || hub.appLocked || !hub.storageOK" class="stack locked">
      <AppMark />
      <h2>YSS Bot</h2>
      <p v-if="!hub.ready">正在读取安全存储…</p>
      <p v-else-if="hub.globalError" role="alert">{{ hub.globalError }}</p>
      <Control v-if="hub.appLocked" :disabled="hub.inFlight.has('unlock')" @click="hub.unlockAppLock"
        ><LockKeyhole />解锁应用</Control
      >
    </div>
    <template v-else>
      <CockpitView v-if="chatting" :key="hub.cockpit.hostId + hub.cockpit.conversationId" />
      <template v-else>
        <header>
          <div class="row page-title">
            <h2 class="grow">{{ titles[tab] }}</h2>
            <Control
              variant="ghost"
              class="icon orb"
              v-if="hub.hostList.length"
              aria-label="锁定应用"
              @click="hub.lockApp"
              ><LockKeyhole
            /></Control>
            <Control
              variant="ghost"
              class="icon orb"
              v-if="hub.hostList.length"
              aria-label="刷新主机"
              :disabled="syncing"
              @click="refresh"
              ><RefreshCw :class="{ spin: syncing }"
            /></Control>
          </div>
          <div v-if="tab < 2 && hub.hostList.length" class="filter-wrap">
            <div
              class="seg machine-filter"
              role="group"
              aria-label="筛选主机"
              :style="{
                '--n': hub.hostList.length + 1,
                '--at': scope,
                minWidth: (hub.hostList.length + 1) * 86 + 'px',
              }"
            >
              <Control variant="ghost" :aria-pressed="!scope" @click="hub.selectedHostFilter = 'all'"
                >全部主机</Control
              >
              <Control
                v-for="h in hub.hostList"
                :key="h.profile.hostId"
                variant="ghost"
                :aria-pressed="h.profile.hostId === hub.selectedHostFilter"
                :aria-label="hub.hostDisplayLabel(h.profile.hostId) + ' ' + connection(h)"
                @click="hub.selectedHostFilter = h.profile.hostId"
              >
                <WifiOff v-if="h.state !== 'online'" /><CircleAlert v-else-if="h.stalled" /><i
                  v-else
                  class="dot"
                />{{ h.profile.shortFingerprint }}
              </Control>
            </div>
          </div>
          <div v-if="elevated.length" class="clocks">
            <Control
              v-for="h in elevated"
              :key="h.profile.hostId"
              class="amber"
              variant="ghost"
              @click="hub.lockHostL2Window(h.profile.hostId)"
              ><LockKeyhole />{{ h.profile.shortFingerprint }} · L2
              {{ hub.l2Countdown(h.profile.hostId) }} · 上锁</Control
            >
          </div>
        </header>
        <div class="scroll-window">
          <main ref="scroll" class="content stack" tabindex="-1">
            <Control v-if="hub.pendingDeepLinkPlaceholder" variant="outline" @click="hub.cancelLink"
              >{{ hub.pendingDeepLinkPlaceholder.hostLabel }} · {{ hub.pendingDeepLinkPlaceholder.message }} <X
            /></Control>
            <template v-if="tab < 2">
              <p
                v-for="h in hub.filteredHosts.filter((h) => h.syncError || h.state !== 'online')"
                :key="h.profile.hostId"
                class="hint"
              >
                {{ hub.hostDisplayLabel(h.profile.hostId) }} ·
                {{ h.syncError || connection(h) }}，请在主机与安全中检查连接。
              </p>
            </template>
            <InboxView v-if="tab === 0" />
            <BotsDeliveryView v-else-if="tab === 1" />
            <template v-else-if="tab === 2">
              <div class="section row">
                <h3>选择会话</h3>
                <small>全部主机</small>
              </div>
              <div class="group-list recent" v-for="h in hub.hostList" :key="h.profile.hostId">
                <Control
                  class="item"
                  variant="ghost"
                  v-for="c in h.botsCatalog?.conversations.filter((c) => !c.archived)"
                  :key="String(c.id)"
                  @click="hub.openConversation(h.profile.hostId, String(c.id))"
                >
                  <span class="grow clip">{{ c.title || '新会话' }}</span><small>{{
                    h.profile.shortFingerprint
                  }}</small
                  ><ChevronRight />
                </Control>
              </div>
              <Control
                variant="outline"
                @click="() => {
                  hub.engineering = false
                  go(1)
                }"
                >选择助手新建会话</Control
              >
            </template>
            <HostsSecurityView v-else />
          </main>
        </div>
      </template>
      <NavigationBar
        :items="titles"
        :tab="tab"
        :paired="!!hub.hostList.length"
        :count="hub.totalPendingCount"
        @go="go"
      />
      <button v-if="notify" class="feedback row" role="status" @click="dismiss">
        <span class="grow">{{ notify }}</span
        ><X aria-label="关闭提示" />
      </button>
    </template>
  </div>
</template>
