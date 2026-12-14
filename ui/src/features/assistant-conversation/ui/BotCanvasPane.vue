<script setup lang="ts">
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Eye,
  GitCompare,
  History,
  Maximize2,
  Minimize2,
  ShieldAlert,
  Wrench,
  X,
} from '@lucide/vue'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { dateLabel } from '@/services/workbench'
import type { BotCanvasSnapshot } from '@/services/workbench-bots'
import { computeCanvasLineDiff } from '../model/canvas-diff'
import {
  buildSandboxedCanvasDocument,
  createHostDiscussRateLimiter,
  createSandboxNonce,
  parseHostBridgeMessage,
} from '../model/canvas-sandbox'

const BotReport = defineAsyncComponent(() => import('./report/BotReport.vue'))

type CanvasViewTab = 'preview' | 'source' | 'diff'

interface FoldedRuntimeError {
  message: string
  count: number
}

const props = defineProps<{
  conversationId: string
  snapshots: readonly BotCanvasSnapshot[]
  activeLogicalId: string
  activeVersion: number | null
  unreadLogicalIds?: ReadonlySet<string>
  canFillDraft: boolean
  readOnlyReason?: string | null
  fullscreen: boolean
  drawerMode?: boolean
  connectionWarning?: string | null
  isChannel?: boolean
  sourceConversationLink?: { path: string; label?: string } | null
}>()

const emit = defineEmits<{
  'select-canvas': [logicalId: string, version: number | null]
  'toggle-fullscreen': []
  close: []
  'fill-draft': [payload: { kind: 'fix' | 'discuss'; snapshot: BotCanvasSnapshot; label: string; text: string }]
  'open-source-conversation': []
}>()

const viewTab = ref<CanvasViewTab>('preview')
// Keep a visited preview alive for this version only. Looking at another version's
// source must not start its sandbox or carry over local filters.
const previewMounted = ref(true)
watch(viewTab, tab => { if (tab === 'preview') previewMounted.value = true })

const versionMenuOpen = ref(false)
const diffBaseMenuOpen = ref(false)
const diffBaseVersion = ref<number | null>(null)
const copiedState = shallowRef<'idle' | 'source' | 'error'>('idle')
const fillNotice = shallowRef('')
const runtimeErrors = ref<FoldedRuntimeError[]>([])
const runtimeBlockedCount = ref(0)
const runtimeBlockedReasons = ref<string[]>([])
const sandboxFrame = useTemplateRef<HTMLIFrameElement>('sandboxFrame')
const closeButtonRef = useTemplateRef<{ $el?: HTMLElement }>('closeButtonRef')

const mountNonce = shallowRef(createSandboxNonce())
const bridgeToken = shallowRef(createSandboxNonce())
const discussLimiter = createHostDiscussRateLimiter()
let copyTimer: ReturnType<typeof setTimeout> | undefined
let fillTimer: ReturnType<typeof setTimeout> | undefined
let mountTimestamp = Date.now()

const readySnapshots = computed(() =>
  props.snapshots.filter(snap => snap.status === 'ready' && snap.version !== null && (typeof snap.html === 'string' || typeof snap.report === 'string')),
)

interface LogicalCanvasGroup {
  logicalId: string
  title: string
  versions: BotCanvasSnapshot[]
  latest: BotCanvasSnapshot
}

const logicalGroups = computed<LogicalCanvasGroup[]>(() => {
  const byId = new Map<string, BotCanvasSnapshot[]>()
  for (const snap of readySnapshots.value) {
    const list = byId.get(snap.logicalId) ?? []
    list.push(snap)
    byId.set(snap.logicalId, list)
  }
  const groups: LogicalCanvasGroup[] = []
  for (const [logicalId, list] of byId) {
    const sorted = [...list].sort((a, b) => (a.version ?? 0) - (b.version ?? 0))
    const latest = sorted[sorted.length - 1]
    groups.push({ logicalId, title: latest.title, versions: sorted, latest })
  }
  return groups
})

const currentGroup = computed<LogicalCanvasGroup | null>(() => {
  if (!logicalGroups.value.length) return null
  return logicalGroups.value.find(group => group.logicalId === props.activeLogicalId) ?? logicalGroups.value[logicalGroups.value.length - 1]
})

const activeSnapshot = computed<BotCanvasSnapshot | null>(() => {
  const group = currentGroup.value
  if (!group) return null
  if (props.activeVersion !== null) {
    const exact = group.versions.find(v => v.version === props.activeVersion)
    if (exact) return exact
  }
  return group.latest
})

const latestVersionNumber = computed(() => currentGroup.value?.latest.version ?? null)
const isViewingOlderVersion = computed(() => Boolean(
  activeSnapshot.value
  && latestVersionNumber.value !== null
  && activeSnapshot.value.version !== null
  && activeSnapshot.value.version < latestVersionNumber.value,
))

/**
 * FR-04.3 / RQ-VIZ-01:
 * Fill-back is allowed ONLY on the current latest valid version of a logical canvas in an active writable session.
 * Superseded versions, branch-inherited versions, and archived/invalidated/stalled/DSH-readonly sessions are strictly read-only.
 */
const canFillCurrentSnapshot = computed(() => {
  const snap = activeSnapshot.value
  if (!snap || snap.status !== 'ready') return false
  if (!props.canFillDraft) return false
  if (isViewingOlderVersion.value) return false
  if (snap.inheritedFromBranch) return false
  return true
})

const effectiveReadOnlyBanner = computed(() => {
  if (props.readOnlyReason) return props.readOnlyReason
  if (activeSnapshot.value?.inheritedFromBranch) {
    return '此版本继承自原单聊分支，仅供只读回看与源码对照；在本话题迭代生成新版后可继续回填。'
  }
  return null
})

const totalBlockedExternalCount = computed(() =>
  (activeSnapshot.value?.blockedExternalCount ?? 0) + runtimeBlockedCount.value,
)

const mergedBlockedReasons = computed(() => {
  const set = new Set<string>([
    ...(activeSnapshot.value?.blockedExternalReasons ?? []),
    ...runtimeBlockedReasons.value,
  ])
  return [...set]
})

const historicalDiffCandidates = computed(() => {
  const group = currentGroup.value
  const current = activeSnapshot.value
  if (!group || !current || current.version === null) return []
  return group.versions.filter(v => v.version !== null && v.version !== current.version)
})

const selectedDiffBase = computed<BotCanvasSnapshot | null>(() => {
  const candidates = historicalDiffCandidates.value
  if (!candidates.length) return null
  if (diffBaseVersion.value !== null) {
    const found = candidates.find(c => c.version === diffBaseVersion.value)
    if (found) return found
  }
  const currentVer = activeSnapshot.value?.version ?? 1
  // Default: immediate previous valid version v(N-1) -> vN (FR-06.3)
  const previous = [...candidates].reverse().find(c => (c.version ?? 0) < currentVer)
  return previous ?? candidates[0]
})

const source = computed(() => activeSnapshot.value?.report ?? activeSnapshot.value?.html ?? '')
const diffResult = computed(() => {
  const base = selectedDiffBase.value
  const original = base?.report ?? base?.html
  return original && source.value ? computeCanvasLineDiff(original, source.value) : null
})
const sourceLines = computed(() => source.value.replace(/\r\n?/g, '\n').split('\n'))

const sandboxSrc = computed(() => `/bot-canvas-sandbox?mount=${mountNonce.value}`)

watch(
  () => activeSnapshot.value?.id,
  () => {
    previewMounted.value = viewTab.value === 'preview'
    copiedState.value = 'idle'
    fillNotice.value = ''
    mountNonce.value = createSandboxNonce()
    bridgeToken.value = createSandboxNonce()
    mountTimestamp = Date.now()
    runtimeErrors.value = []
    runtimeBlockedCount.value = 0
    runtimeBlockedReasons.value = []
    discussLimiter.reset()
    versionMenuOpen.value = false
    diffBaseMenuOpen.value = false
    diffBaseVersion.value = null
  },
)

function pushRuntimeError(message: string) {
  const list = runtimeErrors.value
  const existing = list.find(item => item.message === message)
  if (existing) {
    existing.count += 1
    runtimeErrors.value = [...list]
    return
  }
  if (list.length >= 6) {
    const overflow = list[list.length - 1]
    overflow.count += 1
    runtimeErrors.value = [...list]
    return
  }
  runtimeErrors.value = [...list, { message, count: 1 }]
}

function classifyCspDirective(directive: string): string {
  if (directive.startsWith('script')) return '外部脚本（已拦截）'
  if (directive.startsWith('style')) return '外部样式（已拦截）'
  if (directive.startsWith('img')) return '外链图片（已拦截）'
  if (directive.startsWith('font')) return '外部字体（已拦截）'
  if (directive.startsWith('connect')) return '网络或工作台接口请求（已拦截）'
  if (directive === 'navigation') return '外部链接跳转（已拦截）'
  return `受限外部资源（${directive}）`
}

function handleSandboxMessage(event: MessageEvent) {
  const frameWin = sandboxFrame.value?.contentWindow
  if (!frameWin || event.source !== frameWin) return

  // Step 1: Bootstrap handshake from /bot-canvas-sandbox (no secrets, nonce-matched).
  if (
    event.data
    && typeof event.data === 'object'
    && (event.data as Record<string, unknown>).type === 'yss-canvas-ready'
    && (event.data as Record<string, unknown>).mount === mountNonce.value
  ) {
    const html = activeSnapshot.value?.html
    if (!html) return
    const wrapped = buildSandboxedCanvasDocument(html, bridgeToken.value)
    frameWin.postMessage({ type: 'yss-canvas-render', mount: mountNonce.value, html: wrapped }, '*')
    return
  }

  // Step 2: Runtime events from rendered zero-same-origin document (must verify origin === 'null' + bridgeToken).
  const parsed = parseHostBridgeMessage(event.data, bridgeToken.value, event.origin)
  if (!parsed) return

  if (parsed.type === 'yss-canvas-error') {
    pushRuntimeError(parsed.message)
    return
  }
  if (parsed.type === 'yss-canvas-csp') {
    runtimeBlockedCount.value += 1
    const label = classifyCspDirective(parsed.directive)
    if (!runtimeBlockedReasons.value.includes(label)) {
      runtimeBlockedReasons.value = [...runtimeBlockedReasons.value, label]
    }
    return
  }
  if (viewTab.value !== 'preview') return
  if (parsed.type === 'yss-canvas-escape') {
    // Forward unconsumed Escape to host window so the 4-layer Escape handler runs cleanly (AC-13).
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return
  }
  if (parsed.type === 'yss-canvas-discuss') {
    // Reject onload/timer auto-triggers immediately after mount and enforce host-side rate limit (AC-07).
    if (Date.now() - mountTimestamp < 350) return
    discuss(parsed)
  }
}

function discuss({ label, text }: { label: string; text: string }) {
  if (viewTab.value !== 'preview' || !canFillCurrentSnapshot.value || !activeSnapshot.value) return
  if (!discussLimiter.allow()) return
  emit('fill-draft', { kind: 'discuss', snapshot: activeSnapshot.value, label, text })
  showFillNotice('已将画布讨论摘录填入草稿（需手动发送）')
}

function navigateTabs(event: KeyboardEvent) {
  if (!(event.currentTarget instanceof HTMLElement) || event.altKey || event.metaKey || event.ctrlKey) return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')]
  const index = tabs.findIndex(tab => tab === event.target)
  if (index < 0) return
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  const tab = tabs[(next + tabs.length) % tabs.length]
  tab.focus()
  tab.click()
}

function showFillNotice(msg: string) {
  fillNotice.value = msg
  clearTimeout(fillTimer)
  fillTimer = setTimeout(() => { fillNotice.value = '' }, 2600)
}

async function copyText(text: string, kind: 'source' | 'error') {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedState.value = kind
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copiedState.value = 'idle' }, 2000)
  } catch {
    // Ignore clipboard unavailability.
  }
}

function triggerFillErrorFix() {
  const snap = activeSnapshot.value
  if (!snap || !canFillCurrentSnapshot.value || !runtimeErrors.value.length) return
  const summary = runtimeErrors.value
    .map(err => err.count > 1 ? `${err.message}（重复 ${err.count} 次）` : err.message)
    .join('；')
  emit('fill-draft', {
    kind: 'fix',
    snapshot: snap,
    label: '画布运行异常修复',
    text: summary,
  })
  showFillNotice('已将修复说明填入草稿（需手动发送）')
}

function selectLogical(logicalId: string) {
  versionMenuOpen.value = false
  diffBaseMenuOpen.value = false
  emit('select-canvas', logicalId, null)
}

function selectVersion(version: number) {
  versionMenuOpen.value = false
  diffBaseMenuOpen.value = false
  if (!currentGroup.value) return
  emit('select-canvas', currentGroup.value.logicalId, version)
}

function jumpToLatest() {
  if (!currentGroup.value || latestVersionNumber.value === null) return
  emit('select-canvas', currentGroup.value.logicalId, latestVersionNumber.value)
}

function hasOpenMenu(): boolean {
  return versionMenuOpen.value || diffBaseMenuOpen.value
}

function closeOpenMenu(): boolean {
  if (!hasOpenMenu()) return false
  versionMenuOpen.value = false
  diffBaseMenuOpen.value = false
  return true
}

function focusHeader() {
  closeButtonRef.value?.$el?.focus({ preventScroll: true })
}

onMounted(() => {
  window.addEventListener('message', handleSandboxMessage)
})

onBeforeUnmount(() => {
  window.removeEventListener('message', handleSandboxMessage)
  clearTimeout(copyTimer)
  clearTimeout(fillTimer)
})

defineExpose({ hasOpenMenu, closeOpenMenu, focusHeader })
</script>

<template>
  <section
    class="bot-canvas-pane"
    :class="{ 'is-fullscreen': fullscreen, 'is-drawer': drawerMode }"
    aria-label="报告与画布预览"
  >
    <!-- Multi-canvas logical tabs (shown when >= 2 logical canvases exist in conversation) -->
    <div v-if="logicalGroups.length > 1" class="bot-canvas-tabs" role="tablist" @keydown="navigateTabs" aria-label="会话画布列表">
      <button
        v-for="group in logicalGroups"
        :key="group.logicalId"
        type="button"
        role="tab"
        class="bot-canvas-tab"
        :tabindex="currentGroup?.logicalId === group.logicalId ? 0 : -1"
        :aria-selected="currentGroup?.logicalId === group.logicalId"
        :data-active="currentGroup?.logicalId === group.logicalId || undefined"
        @click="selectLogical(group.logicalId)"
      >
        <span class="truncate">{{ group.title }}</span>
        <span class="bot-canvas-tab-ver tabular-nums">v{{ group.latest.version }}</span>
        <span
          v-if="unreadLogicalIds?.has(group.logicalId) && currentGroup?.logicalId !== group.logicalId"
          class="bot-canvas-unread-dot"
          title="有新版本"
          aria-label="有新版本"
        />
      </button>
    </div>

    <!-- Always-visible host control header (guarantees visible Exit Fullscreen / Close even when focus is inside iframe — AC-13) -->
    <header class="bot-canvas-header">
      <div class="bot-canvas-title-group">
        <h2 class="bot-canvas-title truncate" :title="activeSnapshot?.title ?? '预览画布'">
          {{ activeSnapshot?.title ?? '预览画布' }}
        </h2>
        <div v-if="currentGroup && activeSnapshot" class="bot-canvas-menu-anchor">
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="bot-canvas-version-trigger tabular-nums"
            :aria-expanded="versionMenuOpen"
            aria-haspopup="listbox"
            @click="versionMenuOpen = !versionMenuOpen; diffBaseMenuOpen = false"
          >
            <History :size="13" aria-hidden="true" />
            <span>v{{ activeSnapshot.version }}</span>
            <ChevronDown :size="13" aria-hidden="true" />
          </Button>
          <div
            v-if="versionMenuOpen"
            class="bot-canvas-dropdown"
            role="listbox"
            aria-label="选择画布版本"
          >
            <button
              v-for="ver in [...currentGroup.versions].reverse()"
              :key="ver.id"
              type="button"
              role="option"
              class="bot-canvas-dropdown-item"
              :aria-selected="ver.version === activeSnapshot.version"
              :data-active="ver.version === activeSnapshot.version || undefined"
              @click="ver.version !== null && selectVersion(ver.version)"
            >
              <span class="font-semibold tabular-nums">v{{ ver.version }}</span>
              <span class="truncate text-muted-foreground">{{ ver.assistantName }}</span>
              <span class="ml-auto text-xs text-muted-foreground tabular-nums">
                {{ dateLabel(ver.createdAt).split(' ').at(-1) }}
              </span>
            </button>
          </div>
        </div>
      </div>

      <div class="bot-canvas-controls">
        <div class="bot-canvas-segmented" role="tablist" @keydown="navigateTabs" aria-label="画布视图模式">
          <button
            type="button"
            role="tab"
            :tabindex="viewTab === 'preview' ? 0 : -1"
            :aria-selected="viewTab === 'preview'"
            :data-active="viewTab === 'preview' || undefined"
            @click="viewTab = 'preview'"
          >
            <Eye :size="13" aria-hidden="true" />
            <span>预览</span>
          </button>
          <button
            type="button"
            role="tab"
            :tabindex="viewTab === 'source' ? 0 : -1"
            :aria-selected="viewTab === 'source'"
            :data-active="viewTab === 'source' || undefined"
            @click="viewTab = 'source'"
          >
            <Code2 :size="13" aria-hidden="true" />
            <span>源码</span>
          </button>
          <button
            type="button"
            role="tab"
            :tabindex="viewTab === 'diff' ? 0 : -1"
            :aria-selected="viewTab === 'diff'"
            :data-active="viewTab === 'diff' || undefined"
            @click="viewTab = 'diff'"
          >
            <GitCompare :size="13" aria-hidden="true" />
            <span>差异</span>
          </button>
        </div>

        <Button
          v-if="sourceConversationLink"
          type="button"
          size="sm"
          variant="outline"
          @click="emit('open-source-conversation')"
        >
          <ArrowUpRight :size="13" aria-hidden="true" />
          {{ sourceConversationLink.label || '打开原会话' }}
        </Button>

        <Button
          v-if="!drawerMode"
          type="button"
          size="sm"
          variant="ghost"
          :aria-label="fullscreen ? '退出全屏' : '全屏查看画布'"
          :title="fullscreen ? '退出全屏 (Esc)' : '全屏查看画布'"
          @click="emit('toggle-fullscreen')"
        >
          <Minimize2 v-if="fullscreen" :size="14" aria-hidden="true" />
          <Maximize2 v-else :size="14" aria-hidden="true" />
          <span v-if="fullscreen">退出全屏</span>
        </Button>

        <Button
          ref="closeButtonRef"
          type="button"
          size="sm"
          variant="ghost"
          aria-label="关闭画布"
          title="关闭画布 (Esc)"
          @click="emit('close')"
        >
          <X :size="15" aria-hidden="true" />
          <span v-if="drawerMode">返回</span>
        </Button>
      </div>
    </header>

    <!-- Conditional status bars -->
    <div v-if="connectionWarning" class="bot-canvas-banner tone-info" role="status">
      <AlertTriangle :size="14" aria-hidden="true" />
      <span>{{ connectionWarning }}</span>
    </div>

    <div v-if="effectiveReadOnlyBanner" class="bot-canvas-banner tone-neutral" role="status">
      <ShieldAlert :size="14" aria-hidden="true" />
      <span>{{ effectiveReadOnlyBanner }}</span>
    </div>

    <div v-if="isViewingOlderVersion && activeSnapshot" class="bot-canvas-banner tone-info" role="status">
      <History :size="14" aria-hidden="true" />
      <span class="tabular-nums">
        当前查看 v{{ activeSnapshot.version }}（已有新版 v{{ latestVersionNumber }}，历史旧版仅支持本地浏览与对照）
      </span>
      <Button type="button" size="sm" variant="outline" class="ml-auto h-6 px-2 text-xs" @click="jumpToLatest">
        切至最新版
      </Button>
    </div>

    <div v-if="totalBlockedExternalCount > 0" class="bot-canvas-banner tone-amber" role="status">
      <ShieldAlert :size="14" aria-hidden="true" />
      <span>
        已拦截 {{ totalBlockedExternalCount }} 项外部资源（离线沙箱仅支持自包含内容）<template v-if="mergedBlockedReasons.length">：{{ mergedBlockedReasons.join('、') }}</template>
      </span>
    </div>

    <div v-if="runtimeErrors.length > 0" class="bot-canvas-banner tone-error" role="alert">
      <AlertTriangle :size="14" class="mt-0.5 shrink-0" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p v-for="(err, idx) in runtimeErrors" :key="idx" class="bot-canvas-error-line">
          <span>{{ err.message }}</span>
          <span v-if="err.count > 1" class="bot-canvas-error-count tabular-nums">×{{ err.count }}</span>
        </p>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-6 px-2 text-xs"
          @click="copyText(runtimeErrors.map(e => e.count > 1 ? `${e.message} (×${e.count})` : e.message).join('\n'), 'error')"
        >
          <Check v-if="copiedState === 'error'" :size="12" aria-hidden="true" />
          <Copy v-else :size="12" aria-hidden="true" />
          {{ copiedState === 'error' ? '已复制' : '复制错误' }}
        </Button>
        <Button
          v-if="canFillCurrentSnapshot"
          type="button"
          size="sm"
          variant="default"
          class="h-6 px-2 text-xs"
          @click="triggerFillErrorFix"
        >
          <Wrench :size="12" aria-hidden="true" />
          填入修复说明
        </Button>
      </div>
    </div>

    <div v-if="fillNotice" class="bot-canvas-banner tone-success" role="status">
      <Check :size="14" aria-hidden="true" />
      <span>{{ fillNotice }}</span>
    </div>

    <!-- Main body: Preview / Source / Diff -->
    <div v-if="!activeSnapshot" class="bot-canvas-empty">
      <p>当前会话暂无可预览的有效画布快照。</p>
    </div>

    <div v-else-if="previewMounted" v-show="viewTab === 'preview'" class="bot-canvas-preview-stage">
      <BotReport
        v-if="activeSnapshot.report != null"
        :key="activeSnapshot.id"
        :source="activeSnapshot.report"
        :can-discuss="canFillCurrentSnapshot"
        @discuss="discuss"
      />
      <iframe
        v-else
        ref="sandboxFrame"
        :key="mountNonce"
        class="bot-canvas-iframe"
        :class="{ 'is-menu-open': versionMenuOpen || diffBaseMenuOpen }"
        :src="sandboxSrc"
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        :title="`离线沙箱画布：${activeSnapshot.title} v${activeSnapshot.version}`"
      />
    </div>

    <div v-if="activeSnapshot && viewTab === 'source'" class="bot-canvas-code-stage">
      <div class="bot-canvas-subbar">
        <span class="text-xs text-muted-foreground tabular-nums">
          {{ activeSnapshot.logicalId }} · v{{ activeSnapshot.version }} · {{ activeSnapshot.assistantName }} · {{ Math.max(1, Math.ceil(activeSnapshot.byteSize / 1024)) }} KB
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-7 px-2.5 text-xs"
          @click="copyText(source, 'source')"
        >
          <Check v-if="copiedState === 'source'" :size="12" aria-hidden="true" />
          <Copy v-else :size="12" aria-hidden="true" />
          {{ copiedState === 'source' ? '已复制源码' : '复制源码' }}
        </Button>
      </div>
      <div class="bot-canvas-code-scroll" tabindex="0" role="region" :aria-label="activeSnapshot.report != null ? 'OpenUI 报告源码' : '画布 HTML 源码'">
        <table class="bot-canvas-code-table">
          <tbody>
            <tr v-for="(line, idx) in sourceLines" :key="idx">
              <td class="code-ln tabular-nums">{{ idx + 1 }}</td>
              <td class="code-text">{{ line }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-else-if="activeSnapshot && viewTab === 'diff'" class="bot-canvas-code-stage">
      <div v-if="!selectedDiffBase" class="bot-canvas-empty">
        <p>首版暂无历史版本可对比。</p>
        <p class="mt-1 text-xs text-muted-foreground">继续在同一画布上迭代生成新版本后，可在此逐行核对源码变化。</p>
      </div>
      <template v-else>
        <div class="bot-canvas-subbar">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-muted-foreground">基准版本</span>
            <div class="bot-canvas-menu-anchor">
              <Button
                type="button"
                size="sm"
                variant="outline"
                class="h-7 px-2 text-xs tabular-nums"
                :aria-expanded="diffBaseMenuOpen"
                aria-haspopup="listbox"
                @click="diffBaseMenuOpen = !diffBaseMenuOpen; versionMenuOpen = false"
              >
                v{{ selectedDiffBase.version }} → v{{ activeSnapshot.version }}
                <ChevronDown :size="12" aria-hidden="true" />
              </Button>
              <div v-if="diffBaseMenuOpen" class="bot-canvas-dropdown" role="listbox" aria-label="选择对比基准版本">
                <button
                  v-for="cand in historicalDiffCandidates"
                  :key="cand.id"
                  type="button"
                  role="option"
                  class="bot-canvas-dropdown-item"
                  :aria-selected="cand.version === selectedDiffBase.version"
                  :data-active="cand.version === selectedDiffBase.version || undefined"
                  @click="diffBaseVersion = cand.version; diffBaseMenuOpen = false"
                >
                  <span class="font-semibold tabular-nums">v{{ cand.version }}</span>
                  <span class="truncate text-muted-foreground">{{ cand.assistantName }}</span>
                </button>
              </div>
            </div>
          </div>
          <div v-if="diffResult" class="flex items-center gap-2 text-xs tabular-nums">
            <span class="diff-stat-add">+{{ diffResult.addedCount }}</span>
            <span class="diff-stat-del">-{{ diffResult.removedCount }}</span>
            <span v-if="diffResult.truncated" class="text-muted-foreground">（已截断超长尾部）</span>
          </div>
        </div>
        <div v-if="diffResult" class="bot-canvas-code-scroll" tabindex="0" role="region" aria-label="画布版本源码差异">
          <table class="bot-canvas-code-table bot-canvas-diff-table">
            <tbody>
              <tr v-for="(line, idx) in diffResult.lines" :key="idx" :data-diff="line.kind">
                <td class="code-ln tabular-nums">{{ line.oldLine ?? '' }}</td>
                <td class="code-ln tabular-nums">{{ line.newLine ?? '' }}</td>
                <td class="diff-sign" aria-hidden="true">{{ line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' ' }}</td>
                <td class="code-text">{{ line.text }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.bot-canvas-pane {
  --color-foreground: var(--workbench-text);
  --color-muted-foreground: var(--workbench-secondary);
  --color-border: var(--workbench-border);
  --color-background: var(--workbench-surface);
  --color-muted: var(--workbench-report-bg);
  --yss-colors-primary-bg: var(--workbench-selection);
  --yss-colors-border: var(--workbench-border);
  color: var(--workbench-text);
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--color-background, #ffffff);
  border-inline-start: 1px solid var(--color-border, #e4e4e7);
}
.bot-canvas-pane.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 60;
  border: 0;
  background: var(--color-background, #ffffff);
}
.bot-canvas-pane.is-drawer {
  border-inline-start: 0;
}
.bot-canvas-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px 0;
  border-block-end: 1px solid var(--color-border, #e4e4e7);
  background: var(--color-muted, #f4f4f5);
  overflow-x: auto;
  scrollbar-width: none;
}
.bot-canvas-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-inline-size: 200px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: transparent;
  color: var(--color-muted-foreground, #52525b);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.bot-canvas-tab[data-active='true'] {
  background: var(--color-background, #ffffff);
  border-color: var(--color-border, #e4e4e7);
  color: var(--workbench-action-hover);
  font-weight: 600;
}
.bot-canvas-tab-ver {
  font-size: 11px;
  color: var(--color-muted-foreground, #52525b);
}
.bot-canvas-unread-dot {
  inline-size: 7px;
  block-size: 7px;
  border-radius: 999px;
  background: var(--workbench-action);
  flex-shrink: 0;
}
.bot-canvas-header {
  position: relative;
  z-index: 30;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  border-block-end: 1px solid var(--color-border, #e4e4e7);
  background: var(--color-background, #ffffff);
}
.bot-canvas-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  min-inline-size: min(220px, 100%);
  max-inline-size: fit-content;
  flex: 1 1 220px;
}
.bot-canvas-title {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--workbench-title);
}
.bot-canvas-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bot-canvas-segmented {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--color-muted, #f4f4f5);
  border: 1px solid var(--color-border, #e4e4e7);
}
.bot-canvas-segmented button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-muted-foreground, #52525b);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 150ms cubic-bezier(.16, 1, .3, 1), color 150ms cubic-bezier(.16, 1, .3, 1);
}
.bot-canvas-segmented button:hover,
.bot-canvas-tab:hover,
.bot-canvas-dropdown-item:hover,
.bot-canvas-dropdown-item[data-active='true'] {
  background: var(--workbench-selection);
  color: var(--workbench-action-hover);
}
.bot-canvas-segmented button[data-active='true'] {
  background: var(--color-background, #ffffff);
  color: var(--workbench-action-hover);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.06);
}
.bot-canvas-menu-anchor {
  position: relative;
}
.bot-canvas-version-trigger {
  height: 28px;
  padding-inline: 8px;
  font-size: 12px;
}
.bot-canvas-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  inset-inline-start: 0;
  z-index: 50;
  min-inline-size: min(220px, 100vw - 24px);
  max-block-size: 260px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--color-border, #e4e4e7);
  border-radius: 8px;
  background: var(--color-popover, #ffffff);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
}
.bot-canvas-dropdown-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-foreground, #18181b);
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
/* Keep the version list inside the title group even when the header wraps. */
.bot-canvas-title-group .bot-canvas-menu-anchor { position: static; }
.bot-canvas-title-group .bot-canvas-dropdown {
  inset-inline: auto 0;
  width: max-content;
  max-inline-size: 100%;
}
.bot-canvas-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  font-size: 12px;
  line-height: 1.45;
  border-block-end: 1px solid var(--color-border, #e4e4e7);
}
.bot-canvas-banner.tone-amber {
  background: #fffbeb;
  color: #92400e;
}
.bot-canvas-banner.tone-error {
  align-items: flex-start;
  background: #fff1f2;
  color: #9f1239;
}
.bot-canvas-banner.tone-info {
  background: #eff6ff;
  color: #1e40af;
}
.bot-canvas-banner.tone-neutral {
  background: #f4f4f5;
  color: #3f3f46;
}
.bot-canvas-banner.tone-success {
  background: #f0fdf4;
  color: #166534;
}
.bot-canvas-error-line {
  margin: 0;
  overflow-wrap: anywhere;
}
.bot-canvas-error-count {
  display: inline-block;
  margin-inline-start: 6px;
  padding: 0 5px;
  border-radius: 999px;
  background: #fecdd3;
  font-size: 11px;
  font-weight: 650;
}
.bot-canvas-preview-stage {
  flex: 1 1 0;
  min-height: 0;
  position: relative;
  z-index: 1;
  background: var(--color-muted);
}
.bot-canvas-iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: #ffffff;
}
.bot-canvas-iframe.is-menu-open {
  pointer-events: none;
}
.bot-canvas-code-stage {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.bot-canvas-subbar {
  position: relative;
  z-index: 25;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-block-end: 1px solid var(--color-border, #e4e4e7);
  background: var(--color-muted, #f4f4f5);
}
.bot-canvas-code-scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  background: #ffffff;
}
.bot-canvas-code-table {
  width: 100%;
  border-collapse: collapse;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}
.bot-canvas-code-table .code-ln {
  width: 42px;
  padding: 0 8px;
  text-align: right;
  color: var(--workbench-secondary);
  user-select: none;
  border-inline-end: 1px solid #f4f4f5;
  vertical-align: top;
}
.bot-canvas-code-table .diff-sign {
  width: 18px;
  text-align: center;
  user-select: none;
  font-weight: 700;
  vertical-align: top;
}
.bot-canvas-code-table .code-text {
  padding: 0 10px;
  white-space: pre;
  color: var(--workbench-text);
}
.bot-canvas-diff-table tr[data-diff='added'] {
  background: #dcfce7;
}
.bot-canvas-diff-table tr[data-diff='added'] .diff-sign,
.diff-stat-add {
  color: #166534;
  font-weight: 650;
}
.bot-canvas-diff-table tr[data-diff='removed'] {
  background: #ffe4e6;
}
.bot-canvas-diff-table tr[data-diff='removed'] .diff-sign,
.diff-stat-del {
  color: #9f1239;
  font-weight: 650;
}
.bot-canvas-empty {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  font-size: 13px;
  color: var(--color-muted-foreground, #52525b);
}
@media (width < 720px), (pointer: coarse) {
  .bot-canvas-pane :is(.bot-canvas-tab, .bot-canvas-segmented button, .bot-canvas-dropdown-item, [data-slot='button']) {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .bot-canvas-segmented button {
    transition: none;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .bot-canvas-pane,
  .bot-canvas-header,
  .bot-canvas-dropdown {
    background: #ffffff;
  }
}
</style>
