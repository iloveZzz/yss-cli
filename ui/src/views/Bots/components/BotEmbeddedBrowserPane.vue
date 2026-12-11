<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  ExternalLink,
  Globe,
  Maximize2,
  MoreHorizontal,
  PauseCircle,
  Plus,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  ShieldPlus,
  Trash2,
  X,
} from '@lucide/vue'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  allowIdleEmbeddedBrowserOrigin,
  getDesktopBrowserBridge,
  getEmbeddedBrowserProjection,
  isEmbeddedBrowserCarrier,
  pauseRoundGuiHandoff,
  type EmbeddedBrowserConversationState,
  type EmbeddedBrowserProjection,
  type EmbeddedBrowserTab,
} from '@/services/desktop-browser'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { BotGuiApproval } from '@/services/workbench-bots'
import {
  clearCuaIsolatedProfile,
  guiMediaAssetUrl,
  type BotGuiControlLevel,
  type GuiBrowserProfileMode,
} from '@/services/workbench-cua'
import { useDesktopWindow } from '@/services/desktop-window'

const props = defineProps<{
  conversationId: string
  fullscreen: boolean
  drawerMode?: boolean
  splitterDragging?: boolean
  guiLevel: BotGuiControlLevel
  browserMode: GuiBrowserProfileMode
  allowedOrigins: readonly string[]
  isChannel?: boolean
  channelMembers?: readonly { id: string; name: string }[]
  activeHandoffApproval?: BotGuiApproval | null
  activeRoundJobId?: string | null
  busy?: boolean
  stalled?: boolean
}>()

const emit = defineEmits<{
  toggleFullscreen: []
  close: []
  handoffDecide: [choice: 'allow' | 'deny']
  whitelistUpdated: []
}>()

const bridge = getDesktopBrowserBridge()
const isDesktopNative = computed(() => Boolean(bridge))
const { isDesktopElectron, desktopPlatform, windowState, triggerTitleBarDoubleClick } = useDesktopWindow()

const showFullscreenMacInset = computed(
  () => props.fullscreen && isDesktopElectron && desktopPlatform === 'darwin' && !windowState.value.fullScreen,
)
const showFullscreenWinInset = computed(
  () => props.fullscreen && isDesktopElectron && desktopPlatform === 'win32' && !windowState.value.fullScreen,
)
const isFullscreenDesktopHeader = computed(() => props.fullscreen && isDesktopElectron)
const degradedNoticeTitle = computed(() =>
  isDesktopElectron
    ? '当前桌面客户端尚未加载新版内置浏览器宿主，请重新打包或重启新版 YSS 桌面端'
    : '完整实时内置浏览器需在 YSS 桌面客户端中使用',
)

function onFullscreenHeaderDoubleClick(event: MouseEvent) {
  if (!isFullscreenDesktopHeader.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button, a, input, [role="tab"], [role="button"]')) return
  void triggerTitleBarDoubleClick()
}

const hostSlotRef = shallowRef<HTMLElement | null>(null)
const state = shallowRef<EmbeddedBrowserConversationState | null>(null)
const projection = shallowRef<EmbeddedBrowserProjection | null>(null)
const urlDraft = shallowRef('')
const urlEditing = shallowRef(false)
const actionError = shallowRef('')
const actionNotice = shallowRef('')
const pauseBusy = shallowRef(false)
const originAllowBusy = shallowRef(false)
const clearBusy = shallowRef(false)
const occluded = shallowRef(false)
const occlusionSnapshot = shallowRef<string | null>(null)
const occlusionMasked = shallowRef(false)
const inputBlockedToast = shallowRef('')
const confirmOriginModal = shallowRef<{ origin: string; assistantId: string; assistantName: string; message: string } | null>(null)
const confirmClearModal = shallowRef(false)
const selectedChannelAssistantId = shallowRef('')

let toastTimer: ReturnType<typeof setTimeout> | undefined
let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null
let occlusionCheckRaf = 0
let loadSeq = 0
let unsubs: Array<() => void> = []

const activeTab = computed<EmbeddedBrowserTab | null>(() => {
  const s = state.value
  if (!s || !s.activeTabId) return null
  return s.tabs.find(t => t.tabId === s.activeTabId) ?? null
})

const effectiveControlState = computed(() => {
  if (props.activeHandoffApproval && isEmbeddedBrowserCarrier(props.activeHandoffApproval.executionCarrier) &&
      (props.activeHandoffApproval.status === 'pending' || props.activeHandoffApproval.status === 'checking')) {
    return 'human_handoff' as const
  }
  return state.value?.controlState ?? 'idle'
})

const isControlledTabActive = computed(() => {
  const banner = state.value?.controlBanner
  if (!banner?.controlledTabId || !activeTab.value) return false
  return banner.controlledTabId === activeTab.value.tabId
})

const isLockedByBotDriving = computed(() =>
  effectiveControlState.value === 'bot_driving' && isControlledTabActive.value,
)

function isOriginCovered(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === 'about:blank') return false
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const origin = parsed.origin.toLowerCase()
    for (const pat of props.allowedOrigins) {
      const norm = pat.trim().toLowerCase()
      if (!norm) continue
      if (norm === origin) return true
      const m = norm.match(/^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):\*$/)
      if (m) {
        const host = parsed.hostname.toLowerCase()
        if (parsed.protocol === `${m[1]}:` && (host === '::1' ? '[::1]' : host) === m[2]) return true
      }
    }
    return false
  } catch {
    return false
  }
}

const currentTabOrigin = computed(() => {
  const u = activeTab.value?.url ?? ''
  if (!u || u === 'about:blank') return ''
  try {
    const p = new URL(u)
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.origin : ''
  } catch {
    return ''
  }
})

// 4-state whitelist & carrier badge (FR-03.2 / B-02)
const badgeInfo = computed<{ label: string; tone: 'green' | 'gray'; tooltip: string }>(() => {
  if (props.guiLevel === 'G0' || props.guiLevel === 'G1') {
    return {
      label: '仅人工浏览 · 当前未开启 Bot 控制',
      tone: 'gray',
      tooltip: '当前会话未开启 G2/G3 浏览器控制，Bot 无法读取或操作本页面。',
    }
  }
  if (props.browserMode === 'attach_chrome') {
    return {
      label: '仅人工浏览 · 当前 Bot 绑定本机 Chrome',
      tone: 'gray',
      tooltip: '当前会话配置为附着本机运行中的 Chrome，Bot 不会操控工作台内置浏览器。',
    }
  }
  const tab = activeTab.value
  if (tab && !tab.historicalEphemeral && isOriginCovered(tab.url)) {
    return {
      label: 'Bot 可操作',
      tone: 'green',
      tooltip: '当前页面已命中生效 Origin 白名单，Bot 在 G2/G3 轮次下可观测与操作。',
    }
  }
  return {
    label: '仅人工浏览 · 非白名单',
    tone: 'gray',
    tooltip: '当前页面不在生效白名单内或属历史/异分区标签，Bot 无法读取或操作本标签页。',
  }
})

const canAddCurrentOrigin = computed(() => {
  if (!isDesktopNative.value || props.stalled || props.busy) return false
  if (props.guiLevel !== 'G2' && props.guiLevel !== 'G3') return false
  if (effectiveControlState.value !== 'idle') return false
  if (!currentTabOrigin.value) return false
  return !isOriginCovered(activeTab.value?.url ?? '')
})

const canClearCurrentProfile = computed(() => {
  if (!isDesktopNative.value || props.stalled || props.busy) return false
  if (effectiveControlState.value !== 'idle') return false
  const tab = activeTab.value
  if (!tab) return Boolean(projection.value?.profileKey)
  return tab.persistenceKind === 'persistent' && Boolean(projection.value?.profileKey)
})

const nowMs = shallowRef(Date.now())
let countdownTimer: ReturnType<typeof setInterval> | undefined

const handoffExpiresAt = computed(() =>
  props.activeHandoffApproval?.expiresAt ?? state.value?.controlBanner?.handoffExpiresAt ?? '',
)

const countdownLabel = computed(() => {
  if (effectiveControlState.value !== 'human_handoff' || !handoffExpiresAt.value) return ''
  const end = Date.parse(handoffExpiresAt.value)
  if (!Number.isFinite(end)) return ''
  const sec = Math.ceil((end - nowMs.value) / 1000)
  if (sec <= 0) return '即将超时…'
  return `剩余 ${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
})

const handoffReasonText = computed(() =>
  props.activeHandoffApproval?.reason ?? state.value?.controlBanner?.handoffReason ?? '等待你在内置浏览器中完成登录或操作。',
)

const handoffRecheckNotice = computed(() =>
  props.activeHandoffApproval?.recheckNotice ?? state.value?.controlBanner?.recheckNotice ?? '',
)

const devToolsConflictText = computed(() =>
  state.value?.controlBanner?.devToolsConflictMessage ?? '',
)

const degradedScreenshotUrl = computed(() => {
  if (dshReadOnlyView.value || !projection.value?.screenshotMediaFile || !projection.value?.jobId) return ''
  return guiMediaAssetUrl(props.conversationId, projection.value.jobId, projection.value.screenshotMediaFile)
})

function syncBoundsToDesktop() {
  if (!bridge || !hostSlotRef.value) return
  const rect = hostSlotRef.value.getBoundingClientRect()
  const visible = rect.width > 10 && rect.height > 10 && Boolean(state.value?.activeTabId)
  void bridge.setViewport({
    conversationId: props.conversationId,
    visible,
    fullscreen: props.fullscreen,
    bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
  })
}

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)
}

function detectGeometricOcclusion(): boolean {
  if (props.splitterDragging || confirmOriginModal.value || confirmClearModal.value) return true
  const slot = hostSlotRef.value
  if (!slot) return false
  const hostRect = slot.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) return false
  // Fullscreen modals / sheets / alertdialogs
  const modals = document.querySelectorAll('[role="dialog"]:not(.bot-visual-mobile-drawer), [role="alertdialog"]')
  for (const el of modals) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && rectsIntersect(hostRect, r)) return true
  }
  // Reka popovers / dropdowns / HelpTip poppers intersecting host rect ONLY (FR-06.1)
  const poppers = document.querySelectorAll('[data-reka-popper-content-wrapper]')
  for (const el of poppers) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && rectsIntersect(hostRect, r)) return true
  }
  return false
}

async function refreshOcclusion() {
  if (!bridge) return
  const next = detectGeometricOcclusion()
  if (next === occluded.value) return
  occluded.value = next
  const res = await bridge.setOcclusion({ occluded: next, conversationId: props.conversationId })
  if (next) {
    occlusionSnapshot.value = res.snapshotDataUrl
    occlusionMasked.value = res.masked
  } else {
    occlusionSnapshot.value = null
    occlusionMasked.value = false
    syncBoundsToDesktop()
  }
}

function scheduleOcclusionCheck() {
  if (occlusionCheckRaf) cancelAnimationFrame(occlusionCheckRaf)
  occlusionCheckRaf = requestAnimationFrame(() => {
    occlusionCheckRaf = 0
    void refreshOcclusion()
  })
}

async function loadStateAndProjection() {
  const reqSeq = ++loadSeq
  const convId = props.conversationId
  actionError.value = ''
  try {
    const nextProj = await getEmbeddedBrowserProjection(convId)
    if (reqSeq !== loadSeq || convId !== props.conversationId) return
    projection.value = nextProj
    if (nextProj.defaultAssistantId && !selectedChannelAssistantId.value) {
      selectedChannelAssistantId.value = nextProj.defaultAssistantId
    }
  } catch {
    if (reqSeq !== loadSeq || convId !== props.conversationId) return
    projection.value = null
  }
  if (bridge) {
    const nextState = await bridge.getState(convId)
    if (reqSeq !== loadSeq || convId !== props.conversationId) return
    state.value = nextState
    syncBoundsToDesktop()
  }
}

async function handleOpenTab(initialUrl?: string) {
  if (!bridge) return
  actionError.value = ''
  const proj = projection.value
  const partitionKey = proj?.partitionKey || `manual-${props.conversationId}`
  const persistenceKind = props.browserMode === 'isolated_new' ? 'ephemeral' : 'persistent'
  const res = await bridge.openTab({
    conversationId: props.conversationId,
    partitionKey,
    persistenceKind,
    assistantId: proj?.defaultAssistantId,
    assistantName: proj?.defaultAssistantName,
    url: initialUrl ?? 'about:blank',
    activate: true,
  })
  if (!res.ok) {
    actionError.value = res.error
    return
  }
  state.value = res.state
  syncBoundsToDesktop()
}

async function handleActivateTab(tabId: string) {
  if (!bridge) return
  actionError.value = ''
  const res = await bridge.activateTab(props.conversationId, tabId)
  if (!res.ok) {
    actionError.value = res.error
    return
  }
  state.value = res.state
  syncBoundsToDesktop()
}

async function handleCloseTab(tabId: string) {
  if (!bridge) return
  actionError.value = ''
  const res = await bridge.closeTab(props.conversationId, tabId)
  if (!res.ok && res.error) actionError.value = res.error
  state.value = res.state
  syncBoundsToDesktop()
}

async function handleSubmitUrl() {
  if (!bridge || isLockedByBotDriving.value) return
  urlEditing.value = false
  actionError.value = ''
  const targetUrl = urlDraft.value.trim()
  if (!targetUrl) return
  if (!activeTab.value) {
    await handleOpenTab(targetUrl)
    return
  }
  const res = await bridge.navigate(props.conversationId, activeTab.value.tabId, targetUrl)
  if (!res.ok && res.error) actionError.value = res.error
  state.value = res.state
}

async function handleNavCommand(cmd: 'back' | 'forward' | 'reload' | 'stop' | 'toggle_devtools') {
  if (!bridge || !activeTab.value) return
  const next = await bridge.navCommand(props.conversationId, activeTab.value.tabId, cmd)
  if (next) state.value = next
}

function handleOpenExternal() {
  const target = isDesktopNative.value ? activeTab.value?.url : projection.value?.displayUrl
  if (!target || !/^https?:\/\//i.test(target)) return
  if (bridge) bridge.openExternalUrl(target)
  else window.open(target, '_blank', 'noopener,noreferrer')
}

async function handlePauseAndHandoff(action: 'pause' | 'cancel' = 'pause') {
  const jid = state.value?.controlBanner?.jobId ?? props.activeRoundJobId
  if (!jid || pauseBusy.value) return
  pauseBusy.value = true
  actionError.value = ''
  try {
    const res = await pauseRoundGuiHandoff(props.conversationId, jid, action)
    actionNotice.value = res.message
  } catch (err) {
    actionError.value = errorMessage(err)
  } finally {
    pauseBusy.value = false
  }
}

function handleRequestAddOrigin() {
  const origin = currentTabOrigin.value
  if (!origin || originAllowBusy.value) return
  if (props.isChannel && props.channelMembers?.length) {
    const defId = selectedChannelAssistantId.value || projection.value?.defaultAssistantId || props.channelMembers[0]?.id || ''
    const defName = props.channelMembers.find(m => m.id === defId)?.name ?? projection.value?.defaultAssistantName ?? '当前助手'
    confirmOriginModal.value = {
      origin,
      assistantId: defId,
      assistantName: defName,
      message: `将 ${origin} 加入当前频道会话白名单（若超出所选助手上限将同步确认扩充）。`,
    }
    scheduleOcclusionCheck()
    return
  }
  void handleAllowOrigin(false)
}

async function handleAllowOrigin(confirmAssistant = false) {
  const origin = confirmOriginModal.value?.origin ?? currentTabOrigin.value
  if (!origin || originAllowBusy.value) return
  originAllowBusy.value = true
  actionError.value = ''
  actionNotice.value = ''
  try {
    const targetAssistantId = props.isChannel
      ? (confirmOriginModal.value?.assistantId || selectedChannelAssistantId.value || projection.value?.defaultAssistantId)
      : undefined
    const res = await allowIdleEmbeddedBrowserOrigin(props.conversationId, {
      origin,
      targetAssistantId,
      confirmAssistantUpdate: confirmAssistant,
    })
    confirmOriginModal.value = null
    actionNotice.value = res.alreadyCovered
      ? `${res.origin} 已在生效白名单内。`
      : res.scope === 'assistant_and_session'
        ? `已将 ${res.origin} 加入助手「${res.assistantName}」与当前会话白名单（下一轮生效，未自动发起新轮）。`
        : `已将 ${res.origin} 加入当前会话白名单（下一轮生效）。`
    emit('whitelistUpdated')
  } catch (err) {
    if (err instanceof ApiError && err.context?.code === 'CONFIRM_ASSISTANT_ORIGIN_WIDENING') {
      const details = (err.context.details ?? {}) as Record<string, string>
      confirmOriginModal.value = {
        origin,
        assistantId: details.assistantId ?? selectedChannelAssistantId.value ?? '',
        assistantName: details.assistantName ?? projection.value?.defaultAssistantName ?? '当前助手',
        message: err.message,
      }
    } else {
      actionError.value = errorMessage(err)
    }
  } finally {
    originAllowBusy.value = false
    scheduleOcclusionCheck()
  }
}

async function handleConfirmClearProfile() {
  const pk = projection.value?.profileKey
  if (!pk || clearBusy.value) return
  clearBusy.value = true
  actionError.value = ''
  try {
    await clearCuaIsolatedProfile(pk)
    confirmClearModal.value = false
    actionNotice.value = '已清空当前持久化档案登录态并递增代次。'
    await loadStateAndProjection()
  } catch (err) {
    actionError.value = errorMessage(err)
  } finally {
    clearBusy.value = false
    scheduleOcclusionCheck()
  }
}

async function handleResetEphemeralTab() {
  if (!bridge || !activeTab.value) return
  const oldId = activeTab.value.tabId
  await handleCloseTab(oldId)
  await handleOpenTab('about:blank')
}

watch(
  () => activeTab.value?.url,
  (nextUrl) => {
    if (!urlEditing.value) urlDraft.value = nextUrl === 'about:blank' ? '' : (nextUrl ?? '')
  },
  { immediate: true },
)

watch(() => props.conversationId, (nextId, prevId) => {
  if (bridge && prevId && occluded.value) {
    void bridge.setOcclusion({ occluded: false, conversationId: prevId })
  }
  occluded.value = false
  occlusionSnapshot.value = null
  occlusionMasked.value = false
  selectedChannelAssistantId.value = ''
  actionError.value = ''
  actionNotice.value = ''
  confirmOriginModal.value = null
  confirmClearModal.value = false
  if (nextId) void loadStateAndProjection()
})

watch([() => props.fullscreen, () => props.splitterDragging, confirmOriginModal, confirmClearModal], () => {
  requestAnimationFrame(() => {
    syncBoundsToDesktop()
    scheduleOcclusionCheck()
  })
})

watch(
  () => effectiveControlState.value === 'human_handoff' && Boolean(handoffExpiresAt.value),
  (active) => {
    if (countdownTimer) clearInterval(countdownTimer)
    countdownTimer = undefined
    if (active) {
      nowMs.value = Date.now()
      countdownTimer = setInterval(() => { nowMs.value = Date.now() }, 1000)
    }
  },
  { immediate: true },
)

onMounted(() => {
  void loadStateAndProjection()
  if (bridge) {
    unsubs.push(
      bridge.onStateChanged(({ conversationId, state: next }) => {
        if (conversationId === props.conversationId) {
          state.value = next
          syncBoundsToDesktop()
        }
      }),
      bridge.onManualInputBlocked(({ conversationId, message }) => {
        if (conversationId !== props.conversationId) return
        inputBlockedToast.value = message
        clearTimeout(toastTimer)
        toastTimer = setTimeout(() => { inputBlockedToast.value = '' }, 3200)
      }),
    )
    if (hostSlotRef.value) {
      resizeObserver = new ResizeObserver(() => {
        syncBoundsToDesktop()
        scheduleOcclusionCheck()
      })
      resizeObserver.observe(hostSlotRef.value)
    }
    mutationObserver = new MutationObserver(() => scheduleOcclusionCheck())
    mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'open', 'style', 'class'] })
    window.addEventListener('resize', syncBoundsToDesktop)
  }
})

onBeforeUnmount(() => {
  if (countdownTimer) clearInterval(countdownTimer)
  clearTimeout(toastTimer)
  if (occlusionCheckRaf) cancelAnimationFrame(occlusionCheckRaf)
  resizeObserver?.disconnect()
  mutationObserver?.disconnect()
  window.removeEventListener('resize', syncBoundsToDesktop)
  for (const off of unsubs) off()
  unsubs = []
  if (bridge) {
    void bridge.setOcclusion({ occluded: false, conversationId: props.conversationId })
    void bridge.setViewport({ conversationId: props.conversationId, visible: false })
  }
})
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col bg-background"
    :class="fullscreen ? 'fixed inset-0 z-[60]' : ''"
    aria-label="工作台内置受控浏览器"
  >
    <!-- Row 1: Tab bar (desktop native) or Degraded Header (Web / DSH) -->
    <header
      class="bot-browser-pane-header flex shrink-0 items-center gap-1 border-b border-border bg-muted/30 px-2"
      :data-fullscreen="fullscreen || undefined"
      :data-fullscreen-desktop="isFullscreenDesktopHeader || undefined"
      :data-mac-inset="showFullscreenMacInset || undefined"
      :data-win-inset="showFullscreenWinInset || undefined"
      @dblclick="onFullscreenHeaderDoubleClick"
    >
      <template v-if="isDesktopNative">
        <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <div
            v-for="tab in state?.tabs ?? []"
            :key="tab.tabId"
            role="tab"
            :aria-selected="tab.tabId === state?.activeTabId"
            :title="[
              tab.title,
              isChannel && tab.assistantName ? `所属助手分区：${tab.assistantName}` : '',
              tab.state === 'discarded' ? '已休眠省内存 · 点击恢复' : '',
            ].filter(Boolean).join('\n')"
            class="group flex h-7 max-w-[168px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors"
            :class="[
              tab.tabId === state?.activeTabId
                ? 'border-border bg-background text-foreground shadow-xs'
                : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              tab.state === 'discarded' ? 'opacity-65' : '',
            ]"
            @click="handleActivateTab(tab.tabId)"
          >
            <span
              v-if="tab.protectedReason === 'bot_driving'"
              class="size-1.5 shrink-0 rounded-full bg-blue-500 animate-pulse"
              aria-label="Bot 操控中"
            />
            <span
              v-else-if="tab.protectedReason === 'human_handoff'"
              class="size-1.5 shrink-0 rounded-full bg-amber-500 animate-pulse"
              aria-label="等待人工接管"
            />
            <img v-else-if="tab.favicon" :src="tab.favicon" alt="" class="size-3.5 shrink-0 rounded-xs" />
            <Globe v-else :size="12" class="shrink-0 opacity-70" aria-hidden="true" />
            <span class="min-w-0 truncate">{{ tab.title }}</span>
            <button
              type="button"
              class="ml-0.5 rounded p-0.5 opacity-60 hover:bg-muted hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-25"
              :disabled="effectiveControlState === 'bot_driving' && state?.controlBanner?.controlledTabId === tab.tabId"
              :title="effectiveControlState === 'bot_driving' && state?.controlBanner?.controlledTabId === tab.tabId ? 'Bot 正在操控此页，请先暂停并接管' : '关闭标签'"
              aria-label="关闭标签"
              @click.stop="handleCloseTab(tab.tabId)"
            >
              <X :size="11" aria-hidden="true" />
            </button>
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            class="h-7 w-7 shrink-0"
            :disabled="state ? !state.canOpenNewTab : false"
            :title="state?.openTabDisabledReason || '新建标签页'"
            aria-label="新建标签页"
            @click="handleOpenTab()"
          >
            <Plus :size="13" aria-hidden="true" />
          </Button>
        </div>
      </template>
      <template v-else>
        <div class="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-foreground">
          <Globe :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="truncate">内置浏览器预览（降级模式）</span>
        </div>
      </template>

      <div class="flex shrink-0 items-center gap-1">
        <Button
          v-if="!drawerMode"
          type="button"
          size="sm"
          :variant="fullscreen ? 'outline' : 'ghost'"
          class="h-7 gap-1 px-2 text-xs"
          :title="fullscreen ? '返回聊天分栏' : '全屏展开浏览器'"
          @click="emit('toggleFullscreen')"
        >
          <ArrowLeft v-if="fullscreen" :size="13" aria-hidden="true" />
          <Maximize2 v-else :size="13" aria-hidden="true" />
          <span v-if="fullscreen">返回聊天</span>
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="h-7 w-7"
          title="收起浏览器面板（保持页面存活）"
          aria-label="收起浏览器面板"
          @click="emit('close')"
        >
          <X :size="14" aria-hidden="true" />
        </Button>
      </div>
    </header>

    <!-- Row 2: Navigation & URL bar (desktop native only) -->
    <div v-if="isDesktopNative" class="flex shrink-0 items-center gap-1.5 border-b border-border bg-background px-2 py-1.5">
      <div class="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="h-7 w-7"
          :disabled="!activeTab?.canGoBack || isLockedByBotDriving"
          title="后退"
          aria-label="后退"
          @click="handleNavCommand('back')"
        >
          <ArrowLeft :size="13" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="h-7 w-7"
          :disabled="!activeTab?.canGoForward || isLockedByBotDriving"
          title="前进"
          aria-label="前进"
          @click="handleNavCommand('forward')"
        >
          <ArrowRight :size="13" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="h-7 w-7"
          :disabled="!activeTab || isLockedByBotDriving"
          :title="activeTab?.loading ? '停止加载' : '刷新'"
          :aria-label="activeTab?.loading ? '停止加载' : '刷新'"
          @click="handleNavCommand(activeTab?.loading ? 'stop' : 'reload')"
        >
          <X v-if="activeTab?.loading" :size="13" aria-hidden="true" />
          <RotateCw v-else :size="13" aria-hidden="true" />
        </Button>
      </div>

      <div class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-0.5 focus-within:border-primary/60">
        <Badge
          :variant="badgeInfo.tone === 'green' ? 'default' : 'secondary'"
          class="h-5 shrink-0 gap-1 px-1.5 text-[10px] font-medium"
          :class="badgeInfo.tone === 'green' ? 'bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300' : 'text-muted-foreground'"
          :title="badgeInfo.tooltip"
        >
          <ShieldCheck v-if="badgeInfo.tone === 'green'" :size="11" aria-hidden="true" />
          <ShieldAlert v-else :size="11" aria-hidden="true" />
          <span>{{ badgeInfo.label }}</span>
        </Badge>
        <Input
          v-model="urlDraft"
          type="text"
          spellcheck="false"
          :disabled="isLockedByBotDriving"
          :placeholder="isLockedByBotDriving ? 'Bot 正在操控此页，请先暂停并接管…' : '输入 http:// 或 https:// 网址回车访问…'"
          class="h-6 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
          @focus="urlEditing = true"
          @blur="urlEditing = false"
          @keydown.enter.prevent="handleSubmitUrl"
        />
      </div>

      <div class="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="icon-sm"
          :variant="activeTab?.devToolsOpen ? 'secondary' : 'ghost'"
          class="h-7 w-7"
          :disabled="!activeTab"
          title="打开 / 关闭 DevTools 开发者工具"
          aria-label="开关 DevTools"
          @click="handleNavCommand('toggle_devtools')"
        >
          <Code2 :size="13" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="h-7 w-7"
          :disabled="!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)"
          title="在系统默认浏览器中打开"
          aria-label="在系统默认浏览器中打开"
          @click="handleOpenExternal"
        >
          <ExternalLink :size="13" aria-hidden="true" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button type="button" size="icon-sm" variant="ghost" class="h-7 w-7" title="更多操作" aria-label="更多操作">
              <MoreHorizontal :size="14" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-60">
            <DropdownMenuItem
              :disabled="!canAddCurrentOrigin || originAllowBusy"
              @select="handleRequestAddOrigin()"
            >
              <ShieldPlus :size="13" class="mr-2 shrink-0" />
              <span class="truncate">
                {{ currentTabOrigin ? `将 ${currentTabOrigin} 加入白名单` : '将当前 Origin 加入白名单' }}
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              v-if="activeTab?.persistenceKind === 'ephemeral'"
              :disabled="effectiveControlState !== 'idle'"
              @select="handleResetEphemeralTab"
            >
              <RotateCw :size="13" class="mr-2 shrink-0" />
              <span>重置无痕页</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              v-else
              :disabled="!canClearCurrentProfile || clearBusy"
              @select="confirmClearModal = true"
            >
              <Trash2 :size="13" class="mr-2 shrink-0" />
              <span>清理当前档案登录态</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>

    <!-- Row 3: Dual-track Control & Handoff Status Bar (embedded carrier only) -->
    <div
      v-if="isDesktopNative && effectiveControlState === 'bot_driving'"
      class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-900 dark:text-blue-200"
      role="status"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span class="size-2 shrink-0 rounded-full bg-blue-500 animate-pulse" />
        <span class="truncate font-medium">
          Bot 正在操控当前页面
          <template v-if="state?.controlBanner?.actionSummary"> · {{ state.controlBanner.actionSummary }}</template>
          <template v-if="state?.controlBanner?.persistenceLabel">（{{ state.controlBanner.persistenceLabel }}）</template>
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button
          v-if="!isControlledTabActive && state?.controlBanner?.controlledTabId"
          type="button"
          size="sm"
          variant="outline"
          class="h-6 px-2 text-[11px]"
          @click="handleActivateTab(state.controlBanner.controlledTabId)"
        >
          切回 Bot 操控标签
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          class="h-6 gap-1 px-2 text-[11px]"
          :disabled="pauseBusy || Boolean(stalled)"
          @click="handlePauseAndHandoff('pause')"
        >
          <PauseCircle :size="12" aria-hidden="true" />
          <span>{{ pauseBusy ? '暂停中…' : '暂停并接管' }}</span>
        </Button>
      </div>
    </div>

    <div
      v-else-if="isDesktopNative && effectiveControlState === 'human_handoff'"
      class="shrink-0 space-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-950 dark:text-amber-200"
      role="status"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="flex flex-wrap items-center gap-1.5 font-medium">
            <span>等待你完成登录或操作</span>
            <Badge v-if="countdownLabel" variant="outline" class="h-4 px-1.5 text-[10px] tabular-nums">{{ countdownLabel }}</Badge>
          </div>
          <p class="m-0 text-[11px] opacity-90 whitespace-pre-wrap break-words">{{ handoffReasonText }}</p>
          <p class="m-0 text-[11px] opacity-75">接管期间 Agent 已完全暂停且零截屏；完成登录并回到授权业务页后点击继续。</p>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
          <template v-if="activeHandoffApproval">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              class="h-7 px-2 text-xs"
              :disabled="Boolean(busy) || Boolean(stalled)"
              @click="emit('handoffDecide', 'deny')"
            >
              放弃接管
            </Button>
            <Button
              type="button"
              size="sm"
              class="h-7 px-2.5 text-xs"
              :disabled="Boolean(busy) || Boolean(stalled) || activeHandoffApproval.status === 'checking'"
              @click="emit('handoffDecide', 'allow')"
            >
              {{ activeHandoffApproval.status === 'checking' ? '复检中…' : '我已完成，继续执行' }}
            </Button>
          </template>
          <Button
            v-else
            type="button"
            size="sm"
            variant="secondary"
            class="h-7 px-2.5 text-xs"
            :disabled="pauseBusy || Boolean(stalled)"
            @click="handlePauseAndHandoff('cancel')"
          >
            {{ pauseBusy ? '恢复中…' : '取消暂停，交回控制权' }}
          </Button>
        </div>
      </div>
      <p v-if="handoffRecheckNotice" class="m-0 rounded border border-amber-600/30 bg-amber-500/15 px-2 py-1 text-[11px]" role="alert">
        {{ handoffRecheckNotice }}
      </p>
      <p v-if="devToolsConflictText" class="m-0 rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-[11px] text-destructive" role="alert">
        {{ devToolsConflictText }}
      </p>
    </div>

    <!-- Inline feedback banners -->
    <p v-if="inputBlockedToast" class="m-0 shrink-0 border-b border-border bg-muted/60 px-3 py-1 text-[11px] text-foreground" role="status">
      {{ inputBlockedToast }}
    </p>
    <p v-if="actionError" class="m-0 shrink-0 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive" role="alert">
      {{ actionError }}
    </p>
    <p v-else-if="actionNotice" class="m-0 shrink-0 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground" role="status">
      {{ actionNotice }}
    </p>

    <!-- Row 4: Viewport Host Area -->
    <div ref="hostSlotRef" class="relative min-h-0 flex-1 overflow-hidden bg-muted/15">
      <!-- Electron Desktop Native Host -->
      <template v-if="isDesktopNative">
        <!-- Empty state when conversation has no tabs yet -->
        <div
          v-if="!activeTab"
          class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
        >
          <Globe :size="28" class="text-muted-foreground/60" aria-hidden="true" />
          <div class="space-y-1">
            <div class="text-sm font-medium text-foreground">工作台内置受控浏览器</div>
            <p class="m-0 max-w-sm text-xs text-muted-foreground">
              可随时手动打开页面查看或预先登录；开启 G2/G3 后 Bot 将直接在此视图中执行验收并在轮末保持页面存活。
            </p>
          </div>
          <div class="flex flex-wrap justify-center gap-2">
            <Button type="button" size="sm" @click="handleOpenTab()">
              <Plus :size="13" class="mr-1" />
              新建空白标签页
            </Button>
            <Button
              v-for="origin in allowedOrigins.slice(0, 3)"
              :key="origin"
              type="button"
              size="sm"
              variant="outline"
              @click="handleOpenTab(origin.replace(':*', ''))"
            >
              打开 {{ origin }}
            </Button>
          </div>
        </div>

        <!-- Discarded tab restoring placeholder -->
        <div
          v-else-if="activeTab.state === 'discarded'"
          class="flex h-full flex-col items-center justify-center gap-3 p-4 text-center"
        >
          <img
            v-if="activeTab.discardThumbnailDataUrl"
            :src="activeTab.discardThumbnailDataUrl"
            alt="休眠前页面预览"
            class="max-h-64 rounded-md border border-border opacity-80 shadow-xs"
          />
          <p class="m-0 text-xs text-muted-foreground">标签已休眠省内存，正在按原分区恢复页面…</p>
        </div>

        <!-- Occlusion replacement layer (FR-06.2: memory-only snapshot or zero-screenshot privacy mask) -->
        <div
          v-if="occluded && activeTab?.state === 'active'"
          class="absolute inset-0 z-10 flex items-center justify-center bg-background"
        >
          <img
            v-if="!occlusionMasked && occlusionSnapshot"
            :src="occlusionSnapshot"
            alt=""
            class="h-full w-full object-contain"
          />
          <div v-else class="flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
            <ShieldAlert :size="20" aria-hidden="true" />
            <span>浮层覆盖中 · 关闭后恢复当前页面</span>
          </div>
        </div>
      </template>

      <!-- Degraded Preview Mode for Pure Web (local), DSH, or outdated Electron shell without yssDesktopBrowser -->
      <div v-else class="flex h-full flex-col overflow-y-auto p-4 text-xs">
        <div class="flex flex-col gap-3" :class="fullscreen ? 'mx-auto w-full max-w-3xl py-2' : ''">
          <div class="rounded-md border border-border bg-muted/30 p-3 space-y-1.5">
            <div class="font-medium text-foreground">
              {{ degradedNoticeTitle }}
            </div>
            <p class="m-0 text-muted-foreground">
              当前连接模式：{{ projection?.browserModeLabel || '隔离浏览器' }}
              <template v-if="projection?.executionCarrierLabel"> · 最近执行载体：{{ projection.executionCarrierLabel }}</template>
            </p>
          </div>

          <div v-if="projection?.available" class="rounded-md border border-border bg-background p-3 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="min-w-0 truncate">
                <span class="text-muted-foreground">最近白名单检查点：</span>
                <code v-if="!dshReadOnlyView && projection.displayUrl" class="break-all">{{ projection.displayUrl }}</code>
                <code v-else-if="projection.displayHostOnly">{{ projection.displayHostOnly }}</code>
                <span v-else class="text-muted-foreground">已脱敏</span>
              </div>
              <Button
                v-if="projection.canOpenExternal && !dshWorkbenchView && projection.displayUrl && /^https?:\/\//i.test(projection.displayUrl)"
                type="button"
                size="sm"
                variant="outline"
                class="h-7 gap-1 text-xs"
                @click="handleOpenExternal"
              >
                <ExternalLink :size="12" aria-hidden="true" />
                <span>在系统浏览器打开</span>
              </Button>
            </div>
            <AuthenticatedMediaImage
              v-if="degradedScreenshotUrl"
              :url="degradedScreenshotUrl"
              alt="最近一次受控浏览器白名单检查点画面"
            />
            <p v-else-if="dshReadOnlyView" class="m-0 text-muted-foreground">
              DSH 只读会话仅展示脱敏域名与模式摘要，不提供原始截图媒体与操作按钮。
            </p>
          </div>
          <p v-else class="m-0 text-muted-foreground">
            当前会话暂无受控浏览器检查点记录。
          </p>
        </div>
      </div>
    </div>

    <!-- Inline confirmation overlay: Add Origin to assistant upper bound (FR-03.3) -->
    <div
      v-if="confirmOriginModal"
      role="dialog"
      aria-modal="true"
      aria-label="确认扩充助手 Origin 白名单"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
    >
      <div class="w-full max-w-md space-y-3 rounded-lg border border-border bg-background p-4 shadow-lg">
        <h3 class="m-0 text-sm font-semibold">确认加入 Origin 白名单</h3>
        <p class="m-0 text-xs text-muted-foreground">{{ confirmOriginModal.message }}</p>
        <div v-if="isChannel && channelMembers?.length" class="space-y-1">
          <label class="text-xs font-medium">选择同步扩充白名单的目标助手</label>
          <select
            v-model="confirmOriginModal.assistantId"
            class="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
          >
            <option v-for="m in channelMembers" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </div>
        <div class="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" @click="confirmOriginModal = null">取消</Button>
          <Button type="button" size="sm" :disabled="originAllowBusy" @click="handleAllowOrigin(true)">
            {{ originAllowBusy ? '写入中…' : '确认写入白名单' }}
          </Button>
        </div>
      </div>
    </div>

    <!-- Inline confirmation overlay: Clear persistent profile login state (FR-03.3) -->
    <div
      v-if="confirmClearModal"
      role="dialog"
      aria-modal="true"
      aria-label="确认清理持久化档案登录态"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
    >
      <div class="w-full max-w-md space-y-3 rounded-lg border border-border bg-background p-4 shadow-lg">
        <h3 class="m-0 text-sm font-semibold">确认清理当前档案登录态</h3>
        <p class="m-0 text-xs text-muted-foreground">
          此操作将清空同助手同项目下共享该持久化分区的全部会话登录态（Cookie、LocalStorage 与缓存）并刷新当前页面，是否继续？
        </p>
        <div class="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" @click="confirmClearModal = false">取消</Button>
          <Button type="button" size="sm" variant="destructive" :disabled="clearBusy" @click="handleConfirmClearProfile">
            {{ clearBusy ? '清理中…' : '确认清理' }}
          </Button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bot-browser-pane-header {
  height: 40px;
}
.bot-browser-pane-header[data-fullscreen='true'] {
  height: var(--workbench-topbar-height, 40px);
  background: var(--workbench-topbar-surface, var(--color-background, #ffffff));
}
.bot-browser-pane-header[data-fullscreen-desktop='true'] {
  -webkit-app-region: drag;
  user-select: none;
}
.bot-browser-pane-header[data-fullscreen-desktop='true'] :deep(button),
.bot-browser-pane-header[data-fullscreen-desktop='true'] :deep([role='tab']),
.bot-browser-pane-header[data-fullscreen-desktop='true'] :deep(a),
.bot-browser-pane-header[data-fullscreen-desktop='true'] :deep(input) {
  -webkit-app-region: no-drag;
}
.bot-browser-pane-header[data-mac-inset='true'] {
  padding-inline-start: 78px;
}
.bot-browser-pane-header[data-win-inset='true'] {
  padding-inline-end: 140px;
}
</style>
