<script setup lang="ts">
import { scale, saveAppearance, saving } from '@/features/appearance'
import { computed, nextTick } from 'vue'
import {
  ArrowLeft,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Database,
  PanelLeft,
  PanelLeftClose,
  Pin,
  PinOff,
  RefreshCw,
  Search,
} from '@lucide/vue'
import ControlTooltip from '@/components/ControlTooltip.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import FacilityHealthPill from '@/components/FacilityHealthPill.vue'
import ProjectOpenMenu from '@/components/ProjectOpenMenu.vue'
import WorkbenchSystemReminders from '@/components/WorkbenchSystemReminders.vue'
import { Button } from '@/components/ui/button'
import { useWorkbenchHistory } from '@/hooks/useWorkbenchHistory'
import { useDesktopWindow } from '@/services/desktop-window'
import type { HomeFacilityAlert, WorkbenchHomeSummary } from '@/services/workbench-home'

export interface TopBarCrumb {
  label: string
  to?: string
}

const props = defineProps<{
  conversationWorkspace: boolean
  railCollapsed: boolean
  canToggleRail: boolean
  showRefresh: boolean
  refreshBusy: boolean
  refreshDisabled: boolean
  breadcrumbs: readonly TopBarCrumb[]
  currentTitle: string
  currentProjectName?: string
  currentProjectPath?: string
  isCustomDataDir: boolean
  dataDir?: string
  facilityAlerts?: readonly HomeFacilityAlert[]
  homeSummary?: WorkbenchHomeSummary
  homeSummaryLoading?: boolean
  homeSummaryError?: string
  expired?: boolean
  desktopDraftError?: string
  changesError?: string
  refreshReminders: () => Promise<unknown> | void
  retryDrafts: () => Promise<unknown> | void
}>()

const emit = defineEmits<{
  toggleRail: []
  refresh: []
  openCommandPalette: []
}>()

const { isDesktopElectron, desktopPlatform, isMacPlatform, windowState, toggleAlwaysOnTop, triggerTitleBarDoubleClick } =
  useDesktopWindow()
const { canGoBack, canGoForward, goBack, goForward } = useWorkbenchHistory()
const showRefreshWait = useDelayedBusy(() => props.refreshBusy && props.showRefresh, () => 180)

const showMacTrafficInset = computed(
  () => isDesktopElectron && desktopPlatform === 'darwin' && !windowState.value.fullScreen,
)
const showWinControlsInset = computed(
  () => isDesktopElectron && desktopPlatform === 'win32' && !windowState.value.fullScreen,
)
const searchShortcut = isMacPlatform ? '⌘K' : 'Ctrl+K'
const backShortcut = isMacPlatform ? '⌘[' : 'Alt+←'
const forwardShortcut = isMacPlatform ? '⌘]' : 'Alt+→'

async function restoreZoom(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLElement
  const focused = document.activeElement === trigger
  await saveAppearance({ zoom: 100 })
  await nextTick()
  if (focused && document.activeElement === document.body) {
    const target = trigger.isConnected ? trigger : document.getElementById('main')
    target?.focus({ preventScroll: true })
  }
}

function onHeaderDoubleClick(event: MouseEvent) {
  if (!isDesktopElectron) return
  const target = event.target as HTMLElement | null
  if (target?.closest('.topbar-no-drag, button, a, input, [role="button"], [role="tab"], [role="combobox"]')) return
  void triggerTitleBarDoubleClick()
}
</script>

<template>
  <header
    id="workbench-topbar"
    class="workbench-topbar"
    :data-desktop="isDesktopElectron || undefined"
    :data-platform="desktopPlatform"
    :data-focused="windowState.focused"
    :data-conversation="conversationWorkspace || undefined"
    :data-mac-inset="showMacTrafficInset || undefined"
    :data-win-inset="showWinControlsInset || undefined"
    aria-label="工作台顶栏"
    @dblclick="onHeaderDoubleClick"
  >
    <div class="topbar-leading">
      <ControlTooltip v-if="conversationWorkspace" label="返回工作台" side="bottom">
        <Button variant="ghost" size="icon-sm" as-child class="topbar-icon-btn topbar-no-drag">
          <RouterLink to="/workbench" aria-label="返回工作台">
            <ArrowLeft :size="15" aria-hidden="true" />
          </RouterLink>
        </Button>
      </ControlTooltip>
      <ControlTooltip
        v-else-if="canToggleRail"
        :label="railCollapsed ? '展开左侧导航栏' : '收起左侧导航栏'"
        side="bottom"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="topbar-icon-btn topbar-no-drag"
          :aria-label="railCollapsed ? '展开左侧导航栏' : '收起左侧导航栏'"
          :aria-expanded="!railCollapsed"
          aria-controls="workbench-rail"
          @click="emit('toggleRail')"
        >
          <PanelLeft v-if="railCollapsed" :size="15" aria-hidden="true" />
          <PanelLeftClose v-else :size="15" aria-hidden="true" />
        </Button>
      </ControlTooltip>

      <div class="topbar-nav-group topbar-no-drag" role="group" aria-label="浏览历史">
        <ControlTooltip :label="`后退 (${backShortcut})`" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="topbar-icon-btn topbar-history-btn"
            :disabled="!canGoBack"
            aria-label="后退"
            @click="goBack"
          >
            <ChevronLeft :size="15" aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <ControlTooltip :label="`前进 (${forwardShortcut})`" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="topbar-icon-btn topbar-history-btn"
            :disabled="!canGoForward"
            aria-label="前进"
            @click="goForward"
          >
            <ChevronRight :size="15" aria-hidden="true" />
          </Button>
        </ControlTooltip>
      </div>

      <div v-if="conversationWorkspace" id="workbench-topbar-left-extra" class="topbar-slot-left" />
    </div>

    <div class="topbar-center">
      <div v-if="conversationWorkspace" id="workbench-topbar-center" class="topbar-slot-center" />
      <div v-else class="topbar-ordinary-center">
        <nav class="topbar-crumbs topbar-no-drag" aria-label="当前位置">
          <template v-for="(crumb, index) in breadcrumbs" :key="`${crumb.label}-${index}`">
            <RouterLink v-if="crumb.to" :to="crumb.to" :title="crumb.label" class="topbar-crumb-link truncate">
              {{ crumb.label }}
            </RouterLink>
            <span v-else class="topbar-crumb-text truncate" :title="crumb.label">{{ crumb.label }}</span>
            <span class="topbar-crumb-sep" aria-hidden="true">/</span>
          </template>
          <span class="topbar-crumb-current truncate" :title="currentTitle">{{ currentTitle }}</span>
        </nav>

        <ProjectOpenMenu
          v-if="currentProjectPath"
          :project-name="currentProjectName"
          :directory="currentProjectPath"
          align="start"
        />

        <button
          type="button"
          class="topbar-search-pill topbar-no-drag"
          :aria-label="`全局搜索 (${searchShortcut})`"
          @click="emit('openCommandPalette')"
        >
          <Search :size="13" class="topbar-search-pill-icon" aria-hidden="true" />
          <span class="topbar-search-pill-text">搜索工程、Spec、记忆、事项…</span>
          <kbd class="topbar-search-pill-kbd">{{ searchShortcut }}</kbd>
        </button>
      </div>
    </div>

    <div class="topbar-trailing">
      <button v-if="scale !== 100" class="topbar-no-drag appearance-restore" type="button"
        :disabled="saving" aria-label="快捷还原 100%" title="还原界面缩放至 100%" @click="restoreZoom">
        {{ scale }}% <RotateCcw :size="13" />
      </button>
      <template v-if="conversationWorkspace">
        <FacilityHealthPill v-if="facilityAlerts?.length" :alerts="facilityAlerts" />
        <ControlTooltip :label="`全局搜索 (${searchShortcut})`" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="topbar-icon-btn topbar-no-drag"
            :aria-label="`全局搜索 (${searchShortcut})`"
            @click="emit('openCommandPalette')"
          >
            <Search :size="14" aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <div id="workbench-topbar-right" class="topbar-slot-right" />
      </template>

      <template v-else>
        <ControlTooltip
          v-if="isCustomDataDir && dataDir"
          :label="`自定义数据目录：${dataDir}`"
          side="bottom"
        >
          <RouterLink to="/settings" class="topbar-datadir-pill topbar-no-drag">
            <Database :size="12" aria-hidden="true" />
            <span>自定义目录</span>
          </RouterLink>
        </ControlTooltip>
        <WorkbenchSystemReminders
          :summary="homeSummary"
          :loading="Boolean(homeSummaryLoading)"
          :error="homeSummaryError ?? ''"
          :expired="expired"
          :desktop-draft-error="desktopDraftError"
          :changes-error="changesError"
          :current-project-name="currentProjectName"
          :refresh-reminders="refreshReminders"
          :retry-drafts="retryDrafts"
        />
        <ControlTooltip v-if="showRefresh" :label="refreshBusy ? '正在刷新…' : '刷新当前页面'" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="topbar-icon-btn topbar-no-drag"
            :disabled="refreshDisabled || refreshBusy"
            :aria-busy="refreshBusy"
            aria-label="刷新当前页面"
            @click="emit('refresh')"
          >
            <LoadingIndicator v-if="showRefreshWait" active :delay="0" aria-hidden="true" />
            <RefreshCw v-else :size="14" aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <span class="sr-only" role="status">{{ showRefreshWait ? '正在刷新当前页面…' : '' }}</span>
      </template>

      <template v-if="isDesktopElectron">
        <span class="topbar-divider" aria-hidden="true" />
        <ControlTooltip :label="windowState.alwaysOnTop ? '取消窗口置顶' : '窗口置顶'" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="topbar-icon-btn topbar-pin-btn topbar-no-drag"
            :data-pinned="windowState.alwaysOnTop || undefined"
            :aria-pressed="windowState.alwaysOnTop"
            :aria-label="windowState.alwaysOnTop ? '取消窗口置顶' : '窗口置顶'"
            @click="toggleAlwaysOnTop"
          >
            <PinOff v-if="windowState.alwaysOnTop" :size="14" aria-hidden="true" />
            <Pin v-else :size="14" aria-hidden="true" />
          </Button>
        </ControlTooltip>
      </template>
    </div>
  </header>
</template>

<style scoped>
.workbench-topbar {
  position: fixed;
  inset: 0 0 auto 0;
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 8px;
  block-size: var(--workbench-topbar-height);
  padding-inline: 10px;
  border-block-end: 1px solid var(--workbench-topbar-border);
  background: var(--workbench-topbar-wash) var(--workbench-topbar-surface);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
  box-shadow: var(--workbench-topbar-rim);
  color: var(--brand-color-text);
  user-select: none;
  transition: color 160ms ease, opacity 160ms ease, background-color 160ms ease;
}
.workbench-topbar[data-desktop='true'] {
  -webkit-app-region: drag;
}
.workbench-topbar[data-mac-inset='true'] {
  padding-inline-start: 78px;
}
.workbench-topbar[data-win-inset='true'] {
  padding-inline-end: 140px;
}
.workbench-topbar[data-focused='false'] {
  color: var(--brand-color-text-secondary);
}
.workbench-topbar[data-focused='false'] .topbar-leading,
.workbench-topbar[data-focused='false'] .topbar-center,
.workbench-topbar[data-focused='false'] .topbar-trailing {
  opacity: 0.72;
}
.topbar-no-drag,
.workbench-topbar :deep(button),
.workbench-topbar :deep(a),
.workbench-topbar :deep(input),
.workbench-topbar :deep([role='tab']),
.workbench-topbar :deep([role='button']) {
  -webkit-app-region: no-drag;
}

.topbar-leading,
.topbar-trailing,
.topbar-nav-group,
.topbar-slot-left,
.topbar-slot-right {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: none;
  min-inline-size: 0;
}
.topbar-slot-left:empty,
.topbar-slot-right:empty {
  display: none;
}

.topbar-center {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  min-inline-size: 0;
  block-size: 100%;
}
.topbar-slot-center {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  min-inline-size: 0;
  block-size: 100%;
}

.topbar-ordinary-center {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 0;
  min-inline-size: 0;
}

.topbar-crumbs {
  display: flex;
  align-items: center;
  gap: 5px;
  min-inline-size: 0;
  max-inline-size: 46%;
  font-size: 12.5px;
  line-height: 1.3;
}
.topbar-crumb-link,
.topbar-crumb-text,
.topbar-crumb-current {
  flex: 1 1 0;
  max-inline-size: max-content;
}
.topbar-crumb-link,
.topbar-crumb-text {
  color: var(--brand-color-text-secondary);
  font-weight: 500;
  transition: color var(--workbench-motion-feedback) ease-out;
}
.topbar-crumb-link:hover {
  color: var(--yss-colors-text-title);
}
.topbar-crumb-sep {
  flex: none;
  color: var(--yss-colors-border-control);
  font-size: 11px;
}
.topbar-crumb-current {
  color: var(--yss-colors-text-title);
  font-weight: 620;
}

.topbar-search-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-inline-start: auto;
  inline-size: clamp(160px, 24vw, 270px);
  block-size: 26px;
  min-block-size: 26px;
  padding: 0 6px 0 9px;
  border: 1px solid color-mix(in srgb, var(--workbench-glass-edge) 115%, transparent);
  border-radius: 8px;
  background: rgb(255 255 255 / 62%);
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  text-align: left;
  transition: background-color var(--workbench-motion-feedback) ease-out,
    border-color var(--workbench-motion-feedback) ease-out, color var(--workbench-motion-feedback) ease-out;
}
.topbar-search-pill:hover {
  background: rgb(255 255 255 / 88%);
  border-color: var(--yss-colors-border-control);
  color: var(--brand-color-text);
}
.topbar-search-pill-icon {
  flex: none;
  opacity: 0.72;
}
.topbar-search-pill-text {
  flex: 1 1 auto;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.topbar-search-pill-kbd {
  flex: none;
  padding: 0 5px;
  border: 1px solid rgb(23 26 32 / 9%);
  border-radius: 5px;
  background: rgb(240 242 246 / 85%);
  color: var(--brand-color-text-secondary);
  font-family: inherit;
  font-size: 10.5px;
  line-height: 1.5;
}

.topbar-icon-btn {
  width: 28px;
  min-width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  border-radius: 7px;
  color: var(--brand-color-text-secondary);
}
.topbar-icon-btn:hover:not(:disabled) {
  color: var(--yss-colors-text-title);
  background: rgb(23 26 32 / 6%);
}
.topbar-icon-btn:disabled {
  opacity: 0.34;
}
.topbar-history-btn {
  width: 24px;
  min-width: 24px;
}
.topbar-pin-btn[data-pinned='true'] {
  color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
}
.topbar-pin-btn[data-pinned='true']:hover {
  background: #dfe9ff;
}

.topbar-datadir-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, #d97706 42%, transparent);
  border-radius: 999px;
  background: rgb(254 243 199 / 68%);
  color: #9a5508;
  font-size: 11px;
  font-weight: 560;
  white-space: nowrap;
}
.topbar-datadir-pill:hover {
  background: rgb(254 243 199 / 95%);
  color: #7c4306;
}

.topbar-divider {
  flex: none;
  inline-size: 1px;
  block-size: 14px;
  margin-inline: 3px;
  background: rgb(23 26 32 / 11%);
}

@media (width < 880px) {
  .topbar-search-pill {
    flex: none;
    inline-size: auto;
    padding-inline: 7px;
  }
  .topbar-search-pill-text,
  .topbar-search-pill-kbd {
    display: none;
  }
}

@media (width < 680px) {
  .topbar-crumbs {
    max-inline-size: 62%;
  }
  .topbar-datadir-pill span {
    display: none;
  }
}

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  .workbench-topbar {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@media (forced-colors: active) {
  .workbench-topbar {
    border-block-end-color: CanvasText;
  }
  .topbar-search-pill {
    border-color: ButtonBorder;
    background: Canvas;
  }
}
</style>
