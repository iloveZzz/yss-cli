<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, FolderKanban, RefreshCw, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'
import { homeName } from '@/hooks/useWorkbenchHomes'
import type { HomeImport } from '@/services/workbench-engineering'
import ControlTooltip from '@/components/ControlTooltip.vue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ProjectIcon } from '@/lib/project-icons'
import type { ProjectRecord } from '@/services/workbench-model'
import type { RouteLocationRaw } from 'vue-router'

const props = defineProps<{
  recentProjects: readonly ProjectRecord[]
  iconFor: (id: string) => ProjectIcon
  targetFor: (id: string) => RouteLocationRaw
  currentProject?: ProjectRecord
  compact: boolean
  loading: boolean
  error: boolean
  homes?: readonly HomeImport[]
  selectedHomeId?: string
  homeLabel?: string
}>()
const emit = defineEmits<{ retry: []; selectHome: [id: string] }>()
const rail = useTemplateRef<HTMLElement>('rail')
const loadingList = useTemplateRef<HTMLElement>('loadingList')
const homeSearch = shallowRef('')
const homeMenu = useTemplateRef<HTMLElement>('homeMenu')
const tooltipSide = computed(() => props.compact ? 'bottom' : 'right')
const searchableHomes = computed(() => (props.homes?.length ?? 0) >= 8)
const filteredHomes = computed(() => {
  const items = props.homes ?? []
  const q = homeSearch.value.trim().toLocaleLowerCase()
  if (!q) return items
  return items.filter((home) => homeName(home).toLocaleLowerCase().includes(q))
})

function onHomeMenuOpen(open: boolean) {
  if (!open) {
    homeSearch.value = ''
    return
  }
  void nextTick(() => {
    homeMenu.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' })
  })
}

const shortcuts = computed(() => {
  const { recentProjects, currentProject } = props
  const olderProject = currentProject && !recentProjects.some(({ id }) => id === currentProject.id)
    ? [currentProject]
    : []
  const projects = [...recentProjects, ...olderProject]
  return projects.map((project) => {
    const name = project.active ? project.name : `${project.name}（已停用）`
    const duplicatedName = projects.some(({ id, name }) => id !== project.id && name === project.name)
    return { project, name, path: duplicatedName ? project.rootPath : '', avatar: props.iconFor(project.id).src }
  })
})
const loadingPulse = useDelayedBusy(() => props.loading && !shortcuts.value.length, () => 180)
const loadingMotion = useWorkbenchWaitMotion(loadingPulse, () => loadingList.value)

watch([rail, () => props.compact, () => props.currentProject?.id], ([container, compact, id]) => {
  if (!container || !compact || !id) return
  const selected = container.querySelector('.project-shortcuts [aria-current="page"]')
  if (!selected) return
  const viewport = container.getBoundingClientRect()
  const shortcut = selected.getBoundingClientRect()
  if (shortcut.left < viewport.left) container.scrollBy({ left: shortcut.left - viewport.left - 6, behavior: 'instant' })
  else if (shortcut.right > viewport.right) container.scrollBy({ left: shortcut.right - viewport.right + 6, behavior: 'instant' })
}, { flush: 'post' })
</script>

<template>
  <nav id="workbench-project-rail" ref="rail" v-scroll-edges class="project-rail" :class="compact ? 'scroll-fade-x' : 'scroll-fade-y'" :data-compact="compact" aria-label="工程快捷导航">
    <DropdownMenu v-if="homes" @update:open="onHomeMenuOpen">
      <DropdownMenuTrigger as-child>
        <Button type="button" variant="ghost" class="home-switcher"
          :aria-label="'切换产品 Home · ' + (homeLabel || '全部项目')" :title="homeLabel || '全部项目'">
          <FolderKanban :size="18" aria-hidden="true" />
          <ChevronDown :size="12" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent :side="compact ? 'bottom' : 'right'" align="start" class="min-w-48 max-w-64 p-0">
        <div v-if="searchableHomes" class="home-menu-search" @keydown.stop>
          <Search :size="13" aria-hidden="true" />
          <Input v-model="homeSearch" type="search" placeholder="筛选产品 Home" aria-label="筛选产品 Home" />
        </div>
        <div ref="homeMenu" v-scroll-edges class="home-menu-list scroll-fade-y">
          <DropdownMenuItem role="menuitemradio" :aria-checked="!selectedHomeId" @select="emit('selectHome', '')">
            <Check v-if="!selectedHomeId" :size="14" aria-hidden="true" />
            全部项目
          </DropdownMenuItem>
          <DropdownMenuItem v-for="home in filteredHomes" :key="home.id"
            role="menuitemradio" :aria-checked="selectedHomeId === home.id" @select="emit('selectHome', home.id)">
            <Check v-if="selectedHomeId === home.id" :size="14" aria-hidden="true" />
            <span class="break-all">{{ homeName(home) }}</span>
          </DropdownMenuItem>
          <p v-if="searchableHomes && !filteredHomes.length" class="home-menu-empty muted">无匹配产品 Home</p>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
    <span class="project-rail-title" aria-hidden="true">工程</span>
    <ul v-if="shortcuts.length" class="project-shortcuts">
      <li v-for="{ project, name, path, avatar } in shortcuts" :key="project.id">
        <Tooltip>
          <TooltipTrigger as-child>
            <RouterLink
              :to="targetFor(project.id)"
              class="project-shortcut"
              :aria-label="path ? `${name} · ${path}` : name"
              aria-current-value="false"
              :aria-current="currentProject?.id === project.id ? 'page' : undefined"
              :data-inactive="!project.active"
            >
              <img :src="avatar" alt="" width="40" height="40" class="project-avatar" draggable="false" />
              <span class="project-shortcut-name" aria-hidden="true">{{ project.name }}</span>
            </RouterLink>
          </TooltipTrigger>
          <TooltipContent :side="tooltipSide" class="max-w-64 wrap-anywhere">
            {{ name }}
            <span v-if="path" class="block opacity-85">{{ path }}</span>
          </TooltipContent>
        </Tooltip>
      </li>
    </ul>
    <ul
      v-else-if="loading"
      ref="loadingList"
      class="project-shortcuts project-shortcuts-loading"
      role="status"
      :data-workbench-wait-motion="loadingMotion || undefined"
    >
      <li class="sr-only">正在读取工程</li>
      <li v-for="item in 3" :key="item" class="project-shortcut project-loading-item" aria-hidden="true">
        <Skeleton class="project-avatar-skeleton" />
        <Skeleton class="project-name-skeleton" />
      </li>
    </ul>
    <ControlTooltip v-else-if="error" label="重试读取工程" :side="tooltipSide">
      <button type="button" class="project-shortcut project-retry" aria-label="重试读取工程" @click="emit('retry')">
        <RefreshCw :size="17" :stroke-width="1.7" aria-hidden="true" />
      </button>
    </ControlTooltip>
  </nav>
</template>

<style scoped>
.project-rail {
  position: fixed;
  z-index: 20;
  inset-block: var(--workbench-topbar-height, 0px) 0;
  inset-inline-start: var(--workbench-rail-width);
  inline-size: var(--workbench-project-rail-width);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 16px 5px 12px;
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-inline-end: 1px solid var(--workbench-glass-edge);
  background: var(--workbench-sidebar-wash) var(--workbench-sidebar-surface);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
}
.home-menu-search {
  position: relative;
  display: flex;
  align-items: center;
  padding: 6px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.home-menu-search svg {
  position: absolute;
  left: 14px;
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
.home-menu-search :deep(input) {
  height: 30px;
  min-height: 30px;
  padding-inline-start: 26px;
  font-size: 12px;
}
.home-menu-list {
  max-block-size: min(300px, calc(var(--reka-dropdown-menu-content-available-height, 300px) - 44px));
  overflow-y: auto;
  padding: 4px;
  scrollbar-width: thin;
}
.home-menu-empty {
  margin: 0;
  padding: 10px 8px;
  font-size: 12px;
  text-align: center;
}
.home-switcher {
  flex: none;
  inline-size: 44px;
  block-size: 44px;
  gap: 3px;
  padding-inline: 4px;
}
.project-rail-title {
  flex: none;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}
.project-shortcuts {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  padding: 0;
  margin: 0;
  list-style: none;
}
.project-shortcut {
  position: relative;
  display: grid;
  flex: none;
  place-items: center;
  inline-size: 44px;
  block-size: 44px;
  border-radius: 12px;
  color: var(--brand-color-text-secondary);
}
.project-shortcuts .project-shortcut {
  inline-size: 52px;
  block-size: auto;
  min-block-size: 60px;
  align-content: start;
  row-gap: 2px;
  padding: 2px 2px 4px;
}
.project-shortcut-name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  max-inline-size: 100%;
  overflow: hidden;
  overflow-wrap: anywhere;
  text-align: center;
  font-size: .75rem;
  font-weight: 600;
  line-height: 1.2;
}
.project-avatar {
  inline-size: 40px;
  block-size: 40px;
  object-fit: contain;
}
.project-shortcut[data-inactive='true'] .project-avatar { opacity: .62; }
.project-shortcut:is(:hover, [aria-current="page"]) { background: var(--brand-color-fill-secondary); }
.project-shortcut[aria-current="page"] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
}
.project-shortcut::before {
  content: '';
  position: absolute;
  inset-block-start: 13px;
  inset-inline-start: -5px;
  inline-size: 3px;
  block-size: 18px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0;
  scale: .65;
  pointer-events: none;
}
.project-shortcut[aria-current="page"]::before { opacity: 1; scale: 1; }
.project-shortcut:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.project-retry {
  border: 1px dashed var(--yss-colors-border-control);
  background: var(--workbench-glass-card);
}
.project-retry:hover { border-style: solid; }
.project-loading-item {
  pointer-events: none;
}
.project-avatar-skeleton {
  inline-size: 40px;
  block-size: 40px;
  border-radius: 12px;
}
.project-name-skeleton {
  inline-size: 38px;
  block-size: 9px;
  margin-block-start: 3px;
  border-radius: 4px;
}
@media (prefers-reduced-motion: no-preference) {
  .project-shortcuts-loading[data-workbench-wait-motion] :deep([data-slot='skeleton']) {
    animation: workbench-wait-pulse 2.2s ease-in-out 2;
  }
}
.project-rail[data-compact='true'] {
  position: relative;
  inset: auto;
  inline-size: auto;
  max-inline-size: calc(100% - var(--workbench-rail-width));
  margin-inline-start: var(--workbench-rail-width);
  flex-direction: row;
  overflow: auto hidden;
  padding: 6px 12px;
  border-inline-end: 0;
  border-block-end: 1px solid var(--workbench-glass-edge);
}
.project-rail[data-compact='true'] .project-shortcuts { flex-direction: row; }
.project-rail[data-compact='true'] .project-shortcut::before {
  inset-block: auto -4px;
  inset-inline-start: calc(50% - 9px);
  inline-size: 18px;
  block-size: 3px;
}

@media (prefers-reduced-motion: no-preference) {
  .project-rail { transition: inset-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease); }
  .project-shortcut { transition: background-color var(--workbench-motion-fast), box-shadow var(--workbench-motion-fast); }
  .project-shortcut::before { transition: opacity var(--workbench-motion-fast), scale var(--workbench-motion-panel) var(--workbench-motion-ease); }
  .project-avatar { transition: transform var(--workbench-motion-fast) var(--workbench-motion-ease); }
  .project-shortcut:active .project-avatar { transform: translateY(1px) scale(.93); }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .project-shortcut:hover:not(:active) .project-avatar { transform: translateY(-2px) scale(1.05); }
}
@media (forced-colors: active) {
  .project-rail { border-color: CanvasText; }
  .project-shortcut[aria-current="page"], .project-shortcut:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .project-shortcut[aria-current="page"]::before { background: Highlight; }
}
</style>
