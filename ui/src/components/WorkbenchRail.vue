<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Check, CircleUserRound, Copy, Monitor, RefreshCw } from '@lucide/vue'
import ControlTooltip from '@/components/ControlTooltip.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { dshReadOnlyView, expired } from '@/services/workbench'
import { ensureNodeSession, formatCliDataDirFlag, nodeSession } from '@/services/workbench-session-info'

const props = defineProps<{
  collapsed: boolean
  canToggle: boolean
  showRefresh: boolean
  refreshBusy: boolean
  refreshDisabled: boolean
  terminalUrl?: string
  terminalVisible: boolean
  badges?: {
    workbench?: number
    bots?: number
  }
}>()
const emit = defineEmits<{ refresh: []; toggleCollapse: [] }>()
const route = useRoute()
const desktopSettingsUrl = (window as Window & { __YSS_DESKTOP_SETTINGS_URL__?: string }).__YSS_DESKTOP_SETTINGS_URL__
const navigation = [
  { path: '/workbench', label: '工作台', icon: 'workbench' },
  { path: '/specs', label: '规格', icon: 'specs' },
  { path: '/wiki', label: '知识库', icon: 'wiki' },
  { path: '/tasks', label: '任务', icon: 'tasks' },
  { path: '/bots', label: 'Bot 工作区', icon: 'bot' },
] as const
const collapseLabel = computed(() => props.collapsed ? '展开侧栏' : '收起侧栏')
const activeIndex = computed(() => navigation.findIndex(item => indicateCurrent(item.path)))
const userTrigger = useTemplateRef<InstanceType<typeof Button>>('userTrigger')
let openedUserMenu: { path: string; linkSelected: boolean } | undefined
const visibleDataDir = computed(() => (dshReadOnlyView.value ? undefined : nodeSession.value?.dataDir))
const isCustomDataDir = computed(() => Boolean(visibleDataDir.value && nodeSession.value?.isDefaultDataDir === false))
const copiedDataDir = shallowRef(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

onMounted(() => {
  void ensureNodeSession()
})
watch(expired, (isExpired) => {
  if (!isExpired) void ensureNodeSession()
})
onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})

async function copyDataDirFlag() {
  const dir = visibleDataDir.value
  if (!dir) return
  try {
    await navigator.clipboard.writeText(formatCliDataDirFlag(dir))
    copiedDataDir.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedDataDir.value = false
    }, 2000)
  } catch {
    copiedDataDir.value = false
  }
}

function badgeCount(path: string): number {
  if (path === '/workbench') return props.badges?.workbench ?? 0
  if (path === '/bots') return props.badges?.bots ?? 0
  return 0
}

function badgeLabel(path: string, baseLabel: string): string {
  const count = badgeCount(path)
  if (count <= 0) return baseLabel
  if (path === '/workbench') return `${baseLabel}（${count} 项高危阻断）`
  return `${baseLabel}（全局 ${count} 项待处理，含守望器和跨 Bot 委派）`
}

function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

function railTarget(path: string) {
  if ((path === '/memory-context' && route.path === '/bots') || (path === '/bots' && route.path === '/memory-context')) {
    return { path, query: { conversation: route.query.origin || route.query.conversation } }
  }
  return path
}

function indicateCurrent(path: string) {
  if (route.path === path) return 'page'
  if (route.meta.projectDetail) return path === '/workbench' ? 'location' : undefined
  if (route.name === 'home-wiki') return path === '/wiki' ? 'location' : undefined
  if (route.path.startsWith(path + '/')) return 'location'
}

function recordOpening(open: boolean) {
  if (open) {
    openedUserMenu = { path: route.path, linkSelected: false }
    void ensureNodeSession()
  }
}

function recordLinkSelection() {
  if (openedUserMenu) openedUserMenu.linkSelected = true
}

function restoreMenuFocus(event: Event) {
  const opened = openedUserMenu
  if (!opened) return
  if (opened.path !== route.path) {
    event.preventDefault()
    return
  }
  if (!opened.linkSelected) return
  event.preventDefault()
  // A link may commit its route before Reka's deferred focus restoration runs.
  setTimeout(() => {
    if (openedUserMenu !== opened || opened.path !== route.path || document.activeElement !== document.body) return
    const trigger: unknown = userTrigger.value?.$el
    if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
  }, 0)
}
</script>

<template>
  <aside id="workbench-rail" v-scroll-edges class="workbench-rail scroll-fade-y" :data-collapsed="collapsed" aria-label="工作台侧栏">
    <nav class="rail-nav" aria-label="主导航">
      <span v-if="activeIndex >= 0" class="rail-selection" aria-hidden="true" :style="{ '--row': activeIndex }" />
      <ControlTooltip v-for="item in navigation" :key="item.path" :label="badgeLabel(item.path, item.label)" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <RouterLink
            :to="railTarget(item.path)"
            class="rail-link"
            :aria-label="badgeLabel(item.path, item.label)"
            :aria-current="indicateCurrent(item.path)"
          >
            <span class="rail-icon-badge-wrap">
              <WorkbenchRailIcon :name="item.icon" />
              <span
                v-if="collapsed && badgeCount(item.path) > 0"
                class="rail-badge-compact"
                aria-hidden="true"
              >
                {{ formatBadge(badgeCount(item.path)) }}
              </span>
            </span>
            <span class="rail-label-wide">{{ item.label }}</span>
            <span
              v-if="!collapsed && badgeCount(item.path) > 0"
              class="rail-badge-wide"
              aria-hidden="true"
            >
              {{ formatBadge(badgeCount(item.path)) }}
            </span>
          </RouterLink>
        </Button>
      </ControlTooltip>
    </nav>

    <div class="rail-actions">
      <ControlTooltip v-if="terminalUrl" label="终端" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <a :href="terminalUrl" class="rail-link" aria-label="终端" draggable="false" :aria-expanded="terminalVisible">
            <WorkbenchRailIcon name="terminal" />
            <span class="rail-label-wide">终端</span>
          </a>
        </Button>
      </ControlTooltip>
      <ControlTooltip label="记忆与上下文" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <RouterLink :to="railTarget('/memory-context')" class="rail-link" aria-label="记忆与上下文" :aria-current="indicateCurrent('/memory-context')">
            <WorkbenchRailIcon name="memory" />
            <span class="rail-label-wide">记忆与上下文</span>
          </RouterLink>
        </Button>
      </ControlTooltip>
      <ControlTooltip label="仓库" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <RouterLink to="/repositories" class="rail-link" aria-label="仓库" :aria-current="indicateCurrent('/repositories')">
            <WorkbenchRailIcon name="repositories" />
            <span class="rail-label-wide">仓库</span>
          </RouterLink>
        </Button>
      </ControlTooltip>
      <ControlTooltip v-if="desktopSettingsUrl" label="桌面设置" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <a :href="desktopSettingsUrl" class="rail-link" aria-label="桌面设置" draggable="false">
            <WorkbenchRailIcon name="desktop" />
            <span class="rail-label-wide">桌面设置</span>
          </a>
        </Button>
      </ControlTooltip>
      <ControlTooltip label="本机设置" side="right" :disabled="!collapsed">
        <Button variant="ghost" as-child>
          <RouterLink to="/settings" class="rail-link" aria-label="本机设置" :aria-current="indicateCurrent('/settings')">
            <WorkbenchRailIcon name="settings" />
            <span class="rail-label-wide">本机设置</span>
          </RouterLink>
        </Button>
      </ControlTooltip>
      <Separator class="rail-divider" decorative />
      <DropdownMenu :modal="false" @update:open="recordOpening">
        <DropdownMenuTrigger as-child>
          <Button
            ref="userTrigger"
            variant="ghost"
            class="rail-link"
            :aria-label="isCustomDataDir ? '本机用户菜单（当前使用自定义工作台数据目录）' : '本机用户菜单'"
          >
            <span class="rail-profile-icon">
              <WorkbenchRailIcon name="profile" />
              <span v-if="isCustomDataDir" class="custom-dir-dot" aria-hidden="true" />
            </span>
            <span class="rail-label-wide">本机用户</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          :class="['workbench-rail-user-menu', { 'has-data-dir': !!visibleDataDir }]"
          side="right"
          align="end"
          :side-offset="8"
          :collision-padding="8"
          @close-auto-focus="restoreMenuFocus"
        >
          <DropdownMenuLabel class="user-summary">
            <CircleUserRound class="size-4" aria-hidden="true" />
            <span>本机用户</span>
            <Badge
              v-if="visibleDataDir"
              :variant="isCustomDataDir ? 'outline' : 'secondary'"
              :class="['dir-kind-badge', { 'custom-dir-badge': isCustomDataDir }]"
            >
              {{ isCustomDataDir ? '自定义目录' : '默认目录' }}
            </Badge>
          </DropdownMenuLabel>
          <template v-if="visibleDataDir">
            <div class="user-data-dir" :title="visibleDataDir">
              <span class="user-data-dir-label">工作台数据目录</span>
              <code class="user-data-dir-path">{{ visibleDataDir }}</code>
            </div>
            <DropdownMenuItem class="rail-menu-item" @select.prevent="copyDataDirFlag">
              <Check v-if="copiedDataDir" class="size-4" aria-hidden="true" />
              <Copy v-else class="size-4" aria-hidden="true" />
              {{ copiedDataDir ? '已复制 --data-dir 参数' : '复制 --data-dir 参数' }}
            </DropdownMenuItem>
          </template>
          <DropdownMenuSeparator />
          <DropdownMenuItem as-child class="rail-menu-item" @select="recordLinkSelection">
            <RouterLink to="/settings"><Monitor aria-hidden="true" />本机设置</RouterLink>
          </DropdownMenuItem>
          <DropdownMenuItem
            v-if="showRefresh"
            class="rail-menu-item"
            :disabled="refreshDisabled || refreshBusy"
            @select="emit('refresh')"
          >
            <LoadingIndicator v-if="refreshBusy" active />
            <RefreshCw v-else aria-hidden="true" />
            {{ refreshBusy ? '正在刷新当前页面…' : '刷新当前页面' }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ControlTooltip v-if="canToggle" :label="collapseLabel" side="right" :disabled="!collapsed">
        <Button
          type="button"
          variant="ghost"
          class="rail-link rail-toggle"
          :aria-label="collapseLabel"
          :aria-expanded="!collapsed"
          aria-controls="workbench-rail"
          @click="emit('toggleCollapse')"
        >
          <WorkbenchRailIcon :name="collapsed ? 'open' : 'close'" />
          <span class="rail-label-wide">{{ collapseLabel }}</span>
        </Button>
      </ControlTooltip>
    </div>
  </aside>
</template>

<style scoped>
.workbench-rail {
  --rail-gutter: 4px;
  --rail-row: 48px;
  --rail-surface: 40px;
  --rail-gap: 4px;
  --rail-selection: color-mix(in srgb, var(--brand-color-text) 9%, transparent);
  --workbench-rail-icon-size: 32px;
  --rail-symbol-size: 20px;
  position: fixed;
  z-index: 20;
  inset-block: var(--workbench-topbar-height, 0px) 0;
  inset-inline-start: 0;
  inline-size: var(--workbench-rail-width);
  display: flex;
  flex-direction: column;
  padding: 12px var(--rail-gutter);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-inline-end: 1px solid var(--workbench-sidebar-divider);
  background: var(--workbench-sidebar-wash) var(--workbench-sidebar-surface);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
}
.rail-nav, .rail-actions {
  display: flex;
  flex-direction: column;
  gap: var(--rail-gap);
  flex: none;
}
.rail-nav {
  position: relative;
  --workbench-rail-icon-size: 36px;
  --rail-symbol-size: 22px;
}
/* All visual states share one inset, leaving the full row available for input. */
.rail-selection, .rail-link::before {
  position: absolute;
  inset-block-start: calc((var(--rail-row) - var(--rail-surface)) / 2);
  inset-inline: calc((var(--workbench-rail-compact-width) - 1px - var(--rail-surface)) / 2 - var(--rail-gutter));
  block-size: var(--rail-surface);
  border-radius: 9px;
  pointer-events: none;
}
.rail-selection {
  background: var(--rail-selection);
  translate: 0 calc(var(--row) * (var(--rail-row) + var(--rail-gap)));
}
.rail-link::before {
  content: '';
  z-index: -1;
}
.rail-divider[data-slot='separator'] {
  flex: none;
  align-self: center;
  inline-size: calc(100% - 16px);
  margin-block: 4px;
}
.workbench-rail .rail-link {
  background: transparent;
  isolation: isolate;
  position: relative;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 10px;
  inline-size: 100%;
  min-block-size: var(--rail-row);
  padding: 8px 10px;
  /* Anchor each icon to the compact rail, including while the width reverses. */
  padding-inline-start: calc((var(--workbench-rail-compact-width) - 1px - var(--workbench-rail-icon-size)) / 2 - var(--rail-gutter));
  color: #676b72;
  font-size: var(--workbench-nav-font-size);
  line-height: 1.2;
  text-decoration: none;
}
.workbench-rail .rail-nav .rail-link { padding-block: 6px; }
.workbench-rail .rail-link:is(:hover, [aria-expanded='true']):not([aria-current]) {
  color: var(--brand-color-text);
}
@media (hover: hover) {
  .rail-link:hover:not([aria-current])::before {
    background-color: color-mix(in srgb, var(--brand-color-text) 5%, transparent);
  }
}
.rail-actions .rail-link[aria-current]::before,
.rail-link[aria-expanded='true']:not(.rail-toggle)::before {
  background-color: var(--rail-selection);
}
.workbench-rail .rail-link:focus-visible {
  outline: 2px solid var(--workbench-nav-focus, var(--yss-color-primary-control));
  outline-offset: -2px;
}
.workbench-rail .rail-link[aria-current] {
  --rail-stroke: 1.95px;
  color: #17191d;
}
.rail-nav .rail-badge-compact { translate: 1px -2px; }
.rail-nav .rail-icon:has(+ .rail-badge-compact) { translate: 0 2px; }
@media (prefers-contrast: more) {
  .workbench-rail .rail-link { color: var(--brand-color-text); }
  .workbench-rail { --rail-selection: color-mix(in srgb, var(--brand-color-text) 18%, transparent); }
}
.rail-actions {
  margin-block-start: auto;
  padding-block-start: 16px;
}
.rail-toggle { margin-block-start: 4px; }
:global(.workbench-rail-user-menu) {
  min-inline-size: 0;
  inline-size: 186px;
  max-inline-size: min(
    var(--reka-dropdown-menu-content-available-width, 100vw),
    calc(100vw - 16px)
  );
  max-block-size: min(360px, var(--reka-dropdown-menu-content-available-height, 360px));
  overscroll-behavior: contain;
}
:global(.workbench-rail-user-menu.has-data-dir) {
  inline-size: 276px;
}
.rail-profile-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rail-icon-badge-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.rail-badge-compact {
  position: absolute;
  inset-block-start: -4px;
  inset-inline-end: -5px;
  min-inline-size: 15px;
  block-size: 15px;
  padding-inline: 3px;
  border-radius: 999px;
  background: var(--yss-color-primary-control-active);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 1.5px var(--workbench-glass-pane, #ffffff);
}
.rail-badge-wide {
  margin-inline-start: auto;
  min-inline-size: 18px;
  block-size: 17px;
  padding-inline: 5px;
  border-radius: 999px;
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 17px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.workbench-rail .rail-link[aria-current] .rail-badge-wide {
  background: var(--brand-color-bg-container);
}
.custom-dir-dot {
  position: absolute;
  inset-block-start: -1px;
  inset-inline-end: -1px;
  inline-size: 8px;
  block-size: 8px;
  border-radius: 999px;
  background: var(--yss-color-warning, #d97706);
  box-shadow: 0 0 0 2px var(--workbench-sidebar-surface);
}
.rail-menu-item { min-block-size: 34px; }
.user-summary { display: flex; align-items: center; gap: 8px; }
.dir-kind-badge { margin-inline-start: auto; font-size: 11px; font-weight: 500; }
.custom-dir-badge { border-color: var(--yss-color-warning, #d97706); color: var(--yss-color-warning, #b45309); }
.user-data-dir {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 8px 6px;
}
.user-data-dir-label {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
}
.user-data-dir-path {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  line-height: 1.35;
  color: var(--brand-color-text);
  overflow-wrap: anywhere;
  user-select: all;
}

.workbench-rail[data-collapsed='true'] {
  --rail-symbol-size: 22px;
}
.workbench-rail[data-collapsed='true'] .rail-nav {
  --rail-symbol-size: 24px;
}
.workbench-rail[data-collapsed='true'] .rail-label-wide { opacity: 0; visibility: hidden; }
.workbench-rail .rail-link { overflow: clip; }
.rail-label-wide, .rail-profile-icon { flex: none; }
@media (prefers-reduced-motion: no-preference) {
  .workbench-rail { transition: inline-size var(--workbench-motion-panel) var(--workbench-motion-ease); }
  .rail-link::before { transition: background-color var(--workbench-motion-feedback) ease-out; }
  .rail-selection {
    transition: translate var(--workbench-motion-enter) var(--workbench-motion-drawer-ease);
  }
  .rail-label-wide {
    transition: opacity var(--workbench-motion-switch) ease-out, visibility var(--workbench-motion-switch);
  }
  /* Fade before the moving edge reaches the first character. */
  .workbench-rail[data-collapsed='true'] .rail-label-wide {
    transition: opacity 65ms var(--workbench-motion-ease), visibility 65ms;
  }
}
@media (width < 720px) {
  .rail-menu-item { min-block-size: 44px; }
}
@media (forced-colors: active) {
  .workbench-rail { border-inline-end-color: CanvasText; }
  .rail-badge-compact,
  .rail-badge-wide {
    border: 1px solid CanvasText;
  }
  .rail-link[aria-current], .rail-menu-item[data-highlighted] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  .workbench-rail .rail-link:focus-visible,
  .workbench-rail .rail-link[aria-expanded='true'] { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
