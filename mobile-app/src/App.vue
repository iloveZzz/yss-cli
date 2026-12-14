<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { App } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { CircleAlert, LockKeyhole, RefreshCw, WifiOff, X, ChevronRight } from '@lucide/vue'
import { useMobileHubStore } from './stores/mobile-hub'
import { connection } from './stores/mobile-data'
import NavigationBar from './ui/NavigationBar.vue'
import Control from './ui/Control.vue'
import AppMark from './ui/AppMark.vue'
import { attachEdgeSpring } from './ui/edgeSpring'
import { setReducedMotion } from './ui/motion'
import { useNavigationMotion } from './ui/useNavigationMotion'
import NotificationDetail from './views/NotificationDetail.vue'
import AppFeedback from './ui/AppFeedback.vue'
import ReceiptHistory from './views/ReceiptHistory.vue'
import TasksView from './views/TasksView.vue'
import InboxView from './views/InboxView.vue'
import BotsDeliveryView from './views/BotsDeliveryView.vue'
import CockpitView from './views/CockpitView.vue'
import HostsSecurityView from './views/HostsSecurityView.vue'
import ConnectionNotice from './views/ConnectionNotice.vue'
import PairingPanel from './views/PairingPanel.vue'
const hub = useMobileHubStore()
const ios = Capacitor.getPlatform() === 'ios'
const titles = ['收件箱', '会话', '任务', '主机']
const tabs = ['inbox', 'bots', 'tasks', 'hosts'] as const
const tab = computed(() => tabs.indexOf(hub.activeTab === 'cockpit' ? hub.origin : hub.activeTab))
const chatting = computed(() => hub.activeTab === 'cockpit' && !!hub.cockpit.conversationId)
watch(
  () => hub.selectedHostFilter,
  (scope) => {
    hub.clearAllL2Windows()
    if (scope !== 'all' && hub.pendingDeepLinkPlaceholder?.hostId !== scope) hub.cancelLink()
  },
  { flush: 'sync' },
)
const scope = computed(() => hub.hostList.findIndex((h) => h.profile.hostId === hub.selectedHostFilter) + 1)
const elevated = computed(() => hub.hostList.filter((h) => hub.l2RemainingSeconds(h.profile.hostId)))
const syncing = computed(() => hub.hostList.some((h) => h.syncing))
const scroll = ref<HTMLElement>()
const phone = ref<HTMLElement>()
const location = computed(() => ({
  tab: tab.value,
  scope: scope.value,
  list: JSON.stringify([tab.value, hub.selectedHostFilter, tab.value === 1 && hub.engineering]),
  detail: hub.notificationHistory
    ? 'notice'
    : chatting.value
      ? JSON.stringify([hub.cockpit.hostId, hub.cockpit.conversationId, hub.matterId])
      : '',
}))
const { capture, scrollToTop } = useNavigationMotion(
  phone,
  scroll,
  location,
  computed(() => hub.appLocked || !hub.ready || !hub.storageOK),
  ios,
  back,
)
const dark = matchMedia('(prefers-color-scheme:dark)'),
  reduced = matchMedia('(prefers-reduced-motion:reduce)')
watch(tab, () => {
  hub.globalToast = null
})
function returnToInbox() {
  hub.notificationHistory = null
  hub.activeTab = 'inbox'
}
function updateAppearance() {
  document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'
  setReducedMotion(reduced.matches)
}
function refresh() {
  for (const h of hub.hostList) void hub.reconnect(h.profile.hostId)
}
function go(i: number) {
  if (i === tab.value) {
    scrollToTop()
    return
  }
  if (chatting.value) hub.leaveCockpit()
  if (hub.delivery.state.host) hub.delivery.close()
  if (hub.mandates.state.target) hub.mandates.close()
  hub.activeTab = tabs[i]
  hub.cancelLink()
}
function back() {
  const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
  if (dialog) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    return
  }
  if (!hub.appLocked) {
    if (hub.notificationHistory) return returnToInbox()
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
function resize() {
  const vp = window.visualViewport
  if (!vp || vp.scale !== 1) return
  const height = vp.height
  document.documentElement.style.setProperty('--viewport', height + 'px')
  document.documentElement.classList.toggle('typing', innerHeight - height > 120)
  revealField()
}
let revealFrame = 0
function revealField() {
  cancelAnimationFrame(revealFrame)
  const field = document.activeElement
  if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) return
  revealFrame = requestAnimationFrame(() => {
    if (document.activeElement !== field || document.hidden) return
    const view = field.closest<HTMLElement>('main, dialog')
    if (!view) return
    const rect = field.getBoundingClientRect(),
      bounds = view.getBoundingClientRect()
    const top = bounds.top + (view.querySelector('.heading')?.clientHeight ?? 0) + 8
    const bottom = bounds.bottom - 12
    if (rect.bottom > bottom && rect.height < bottom - top) view.scrollTop += rect.bottom - bottom
    else if (rect.top < top) view.scrollTop += rect.top - top
  })
}
let handler: PluginListenerHandle | undefined
updateAppearance()
onMounted(async () => {
  resize()
  document.addEventListener('focusin', revealField)
  window.visualViewport?.addEventListener('resize', resize)
  dark.addEventListener('change', updateAppearance)
  reduced.addEventListener('change', updateAppearance)
  if (Capacitor.getPlatform() === 'android') handler = await App.addListener('backButton', back)
  await hub.bootstrap()
})
onBeforeUnmount(() => {
  cancelAnimationFrame(revealFrame)
  document.removeEventListener('focusin', revealField)
  window.visualViewport?.removeEventListener('resize', resize)
  void handler?.remove()
  hub.dispose()
  dark.removeEventListener('change', updateAppearance)
  reduced.removeEventListener('change', updateAppearance)
})
</script>
<template>
  <div ref="phone" class="phone" @click.capture="capture" :class="{ cockpit: chatting, ios }">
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
      <NotificationDetail
        v-if="hub.notificationHistory"
        :notice="hub.notificationHistory"
        :host="hub.hostDisplayLabel(hub.notificationHistory.hostId)"
        @back="returnToInbox"
      >
        <AppFeedback />
      </NotificationDetail>
      <CockpitView v-else-if="chatting" :key="hub.cockpit.hostId + hub.composerKey">
        <AppFeedback />
        <Control v-if="hub.pendingDeepLinkPlaceholder" variant="outline" @click="hub.cancelLink">
          {{ hub.pendingDeepLinkPlaceholder.hostLabel }} · {{ hub.pendingDeepLinkPlaceholder.message }} · 取消等待
        </Control>
      </CockpitView>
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
          <div v-if="tab < 3 && hub.hostList.length" class="filter-wrap">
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
                /><span class="clip">{{ hub.hostDisplayLabel(h.profile.hostId) }}</span>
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
              ><LockKeyhole />{{ h.profile.shortFingerprint }} · L2 {{ hub.l2Countdown(h.profile.hostId) }} ·
              上锁</Control
            >
          </div>
        </header>
        <AppFeedback />
        <div class="scroll-window">
          <main ref="scroll" class="content stack" tabindex="-1">
            <Control v-if="hub.pendingDeepLinkPlaceholder" variant="outline" @click="hub.cancelLink"
              >{{ hub.pendingDeepLinkPlaceholder.hostLabel }} · {{ hub.pendingDeepLinkPlaceholder.message }}
              <X
            /></Control>
            <template v-if="tab < 3">
              <ConnectionNotice
                v-for="h in hub.filteredHosts.filter((h) => h.syncError || h.state !== 'online')"
                :key="h.profile.hostId"
                :host="h"
              />
            </template>
            <ReceiptHistory v-if="tab < 3" />
            <InboxView v-if="tab === 0" />
            <BotsDeliveryView v-else-if="tab === 1" />
            <TasksView v-else-if="tab === 2" />
            <HostsSecurityView v-else />
          </main>
        </div>
      </template>
      <PairingPanel v-if="hub.pairing" />
      <NavigationBar
        v-if="!chatting && !hub.notificationHistory"
        :items="titles"
        :tab="tab"
        :paired="!!hub.hostList.length"
        :count="hub.totalPendingCount"
        @go="go"
      />
    </template>
  </div>
</template>
