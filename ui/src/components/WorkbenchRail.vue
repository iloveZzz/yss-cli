<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useRoute, type RouteLocationRaw } from 'vue-router'
import { Bot, CircleDot, CircleUserRound, ClipboardList, GitPullRequest, LayoutDashboard, LibraryBig, Monitor, MonitorCog, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings, Sparkles, Terminal, UserRoundPen } from '@lucide/vue'
import ControlTooltip from '@/components/ControlTooltip.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'

const props = defineProps<{
  collapsed: boolean
  canToggle: boolean
  agentTarget: RouteLocationRaw
  showRefresh: boolean
  refreshBusy: boolean
  refreshDisabled: boolean
  terminalUrl?: string
  terminalVisible: boolean
}>()
const emit = defineEmits<{ refresh: []; toggleCollapse: [] }>()
const route = useRoute()
const desktopSettingsUrl = (window as Window & { __YSS_DESKTOP_SETTINGS_URL__?: string }).__YSS_DESKTOP_SETTINGS_URL__
const navigation = [
  { path: '/workbench', label: '工作台', icon: LayoutDashboard },
  { path: '/projects', label: '产品与工程', icon: UserRoundPen },
  { path: '/specs', label: '规格管理', icon: ClipboardList },
  { path: '/wiki', label: '知识库', icon: LibraryBig },
  { path: '/merge-requests', label: '合并请求', icon: GitPullRequest },
  { path: '/issues', label: 'Issues', icon: CircleDot },
  { path: '/agent', label: 'AI Agent', icon: Sparkles },
  { path: '/agent/bots', label: 'Bot 工作区', icon: Bot },
] as const
const collapseLabel = computed(() => props.collapsed ? '展开侧栏' : '收起侧栏')
const userTrigger = useTemplateRef<InstanceType<typeof Button>>('userTrigger')
let openedUserMenu: { path: string; linkSelected: boolean } | undefined

function indicateCurrent(path: string) {
  if (route.path === path) return 'page'
  if (route.name === 'home-wiki') return path === '/wiki' ? 'location' : undefined
  if (path === '/agent' && route.name === 'workbench-bots') return undefined
  if (route.path.startsWith(path + '/') || (path === '/workbench' && /^\/jobs(?:\/|$)/.test(route.path))) return 'location'
}

function recordOpening(open: boolean) {
  if (open) openedUserMenu = { path: route.path, linkSelected: false }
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
  <aside id="workbench-rail" class="workbench-rail" :data-collapsed="collapsed" aria-label="工作台侧栏">
    <nav class="rail-nav" aria-label="主导航">
      <ControlTooltip v-for="item in navigation" :key="item.path" :label="item.label" side="right">
        <Button variant="ghost" as-child>
          <RouterLink
            :to="item.path === '/agent' ? agentTarget : item.path"
            class="rail-link"
            :aria-label="item.label"
            :aria-current="indicateCurrent(item.path)"
          >
            <component :is="item.icon" class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
            <span class="rail-label-wide">{{ item.label }}</span>
          </RouterLink>
        </Button>
      </ControlTooltip>
    </nav>

    <div class="rail-actions">
      <ControlTooltip v-if="terminalUrl" label="终端" side="right">
        <Button variant="ghost" as-child>
          <a :href="terminalUrl" class="rail-link" aria-label="终端" draggable="false" :aria-expanded="terminalVisible">
            <Terminal class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
            <span class="rail-label-wide">终端</span>
          </a>
        </Button>
      </ControlTooltip>
      <ControlTooltip v-if="desktopSettingsUrl" label="桌面设置" side="right">
        <Button variant="ghost" as-child>
          <a :href="desktopSettingsUrl" class="rail-link" aria-label="桌面设置" draggable="false">
            <MonitorCog class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
            <span class="rail-label-wide">桌面设置</span>
          </a>
        </Button>
      </ControlTooltip>
      <ControlTooltip label="本机设置" side="right">
        <Button variant="ghost" as-child>
          <RouterLink to="/settings" class="rail-link" aria-label="本机设置" :aria-current="indicateCurrent('/settings')">
            <Settings class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
            <span class="rail-label-wide">本机设置</span>
          </RouterLink>
        </Button>
      </ControlTooltip>
      <Separator class="rail-divider" decorative />
      <DropdownMenu :modal="false" @update:open="recordOpening">
        <DropdownMenuTrigger as-child>
          <Button ref="userTrigger" variant="ghost" class="rail-link" aria-label="本机用户菜单">
            <CircleUserRound class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
            <span class="rail-label-wide">本机用户</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          class="workbench-rail-user-menu"
          side="right"
          align="end"
          :side-offset="8"
          :collision-padding="8"
          @close-auto-focus="restoreMenuFocus"
        >
          <DropdownMenuLabel class="user-summary"><CircleUserRound class="size-4" aria-hidden="true" />本机用户</DropdownMenuLabel>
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
      <ControlTooltip v-if="canToggle" :label="collapseLabel" side="right">
        <Button
          type="button"
          variant="ghost"
          class="rail-link rail-toggle"
          :aria-label="collapseLabel"
          :aria-expanded="!collapsed"
          aria-controls="workbench-rail"
          @click="emit('toggleCollapse')"
        >
          <component :is="collapsed ? PanelLeftOpen : PanelLeftClose" class="size-[17px]" :stroke-width="1.7" aria-hidden="true" />
          <span class="rail-label-wide">{{ collapseLabel }}</span>
        </Button>
      </ControlTooltip>
    </div>
  </aside>
</template>

<style scoped>
.workbench-rail {
  position: fixed;
  z-index: 20;
  inset-block: 0;
  inset-inline-start: 0;
  inline-size: var(--workbench-rail-width);
  display: flex;
  flex-direction: column;
  padding: 12px 8px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-inline-end: 1px solid var(--workbench-glass-edge);
  background: var(--workbench-glass-chrome);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
}
.rail-nav, .rail-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: none;
}
.rail-divider[data-slot='separator'] {
  flex: none;
  align-self: center;
  inline-size: calc(100% - 16px);
  margin-block: 4px;
}
.workbench-rail .rail-link {
  position: relative;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 8px;
  inline-size: 100%;
  min-block-size: 44px;
  padding: 4px 8px;
  color: var(--brand-color-text-secondary);
  font-size: var(--workbench-nav-font-size);
  line-height: 1.2;
  text-decoration: none;
}
.workbench-rail .rail-link:hover,
.workbench-rail .rail-link[aria-expanded='true'] {
  color: var(--brand-color-text);
  background: var(--brand-color-fill-secondary);
}
.workbench-rail .rail-link:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.workbench-rail .rail-link[aria-current] {
  color: var(--yss-color-primary-control-active);
  background: var(--yss-colors-primary-bg);
  font-weight: 650;
}
.workbench-rail .rail-link::before {
  content: '';
  position: absolute;
  inset-block: 13px;
  inset-inline-start: 0;
  inline-size: 3px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0;
  scale: .65;
  pointer-events: none;
}
.workbench-rail .rail-link[aria-current]::before { opacity: 1; scale: 1; }
@media (prefers-reduced-motion: no-preference) {
  .workbench-rail .rail-link::before { transition: opacity var(--workbench-motion-fast), scale var(--workbench-motion-panel) var(--workbench-motion-ease); }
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
  overscroll-behavior: contain;
}
.rail-menu-item { min-block-size: 34px; }
.user-summary { display: flex; align-items: center; gap: 8px; }

.workbench-rail[data-collapsed='true'] { padding-inline: 4px; }
.workbench-rail[data-collapsed='true'] .rail-link { justify-content: center; padding-inline: 2px; }
.workbench-rail[data-collapsed='true'] .rail-label-wide { display: none; }
@media (prefers-reduced-motion: no-preference) {
  .workbench-rail { transition: inline-size var(--workbench-motion-panel) var(--workbench-motion-ease); }
  .workbench-rail[data-collapsed='false'] .rail-label-wide {
    animation: rail-label-in var(--workbench-motion-panel) var(--workbench-motion-ease);
  }
  @keyframes rail-label-in { from { opacity: .35; translate: -4px 0; } }
}
@media (width < 720px) {
  .rail-menu-item { min-block-size: 44px; }
}
@media (forced-colors: active) {
  .workbench-rail { border-inline-end-color: CanvasText; }
  .rail-link[aria-current], .rail-menu-item[data-highlighted] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  .workbench-rail .rail-link:focus-visible,
  .workbench-rail .rail-link[aria-expanded='true'] { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
