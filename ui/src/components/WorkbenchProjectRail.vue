<script setup lang="ts">
import { layoutRect } from '@/lib/layout-geometry'
import { computed, useTemplateRef, watch } from 'vue'
import { ProjectActions } from '@/features/project-management'
import { Ellipsis, RefreshCw } from '@lucide/vue'
import { Skeleton } from '@/components/ui/skeleton'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'
import ControlTooltip from '@/components/ControlTooltip.vue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ProjectIcon } from '@/lib/project-icons'
import type { ProjectRecord } from '@/services/workbench-model'
import type { RouteLocationRaw } from 'vue-router'

const props = defineProps<{
  notify: (message: string, failed: boolean) => void
  recentProjects: readonly ProjectRecord[]
  iconFor: (id: string) => ProjectIcon
  targetFor: (id: string) => RouteLocationRaw
  currentProject?: ProjectRecord
  compact: boolean
  loading: boolean
  error: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const rail = useTemplateRef<HTMLElement>('rail')
const loadingList = useTemplateRef<HTMLElement>('loadingList')
const tooltipSide = computed(() => props.compact ? 'bottom' : 'right')

const shortcuts = computed(() => {
  const { recentProjects, currentProject } = props
  const olderProject = currentProject && currentProject.disposition !== 'removed' && !recentProjects.some(({ id }) => id === currentProject.id)
    ? [currentProject]
    : []
  const projects = [...recentProjects, ...olderProject]
  return projects.map((project) => {
    const suffix = project.disposition === 'archived' ? '（已归档）' : project.active ? '' : '（已停用）'
    const name = project.name + suffix
    const duplicatedName = projects.some(({ id, name }) => id !== project.id && name === project.name)
    return { project, name, path: duplicatedName ? project.rootPath : '', avatar: props.iconFor(project.id).src }
  })
})
const loadingPulse = useDelayedBusy(() => props.loading && !shortcuts.value.length, () => 180)
const loadingMotion = useWorkbenchWaitMotion(loadingPulse, () => loadingList.value)

watch([rail, () => props.compact, () => props.currentProject?.id, () => shortcuts.value.map(row => row.project.id).join('/')], ([container, compact, id]) => {
  if (!container || !id) return
  const selected = container.querySelector('.project-shortcuts [aria-current="page"]')
  if (!selected) return
  const viewport = layoutRect(container)
  const shortcut = layoutRect(selected)
  const start = compact ? shortcut.left - viewport.left : shortcut.top - viewport.top
  const end = compact ? shortcut.right - viewport.right : shortcut.bottom - viewport.bottom
  const delta = start < 0 ? start - 6 : end > 0 ? end + 6 : 0
  if (delta) container.scrollBy({ [compact ? 'left' : 'top']: delta, behavior: 'instant' })
}, { flush: 'post' })
</script>

<template>
  <nav id="workbench-project-rail" ref="rail" v-scroll-edges class="project-rail" :class="compact ? 'scroll-fade-x' : 'scroll-fade-y'" :data-compact="compact" aria-label="工程快捷导航">
    <span class="project-rail-title" aria-hidden="true">工程</span>
    <ul v-if="shortcuts.length" class="project-shortcuts">
      <li v-for="{ project, name, path, avatar } in shortcuts" :key="project.id">
        <ProjectActions :project="project" :notify="notify">
          <template #shortcut="{ show }">
            <Tooltip>
              <TooltipTrigger as-child>
                <RouterLink
                  :to="targetFor(project.id)"
                  @contextmenu.prevent="show()"
                  @keydown.shift.f10.prevent="show()"
                  @keydown.context-menu.prevent="show()"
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
          </template>
          <button type="button" class="shortcut-actions" :aria-label="(path ? name + ' · ' + path : name) + ' 的更多操作'">
            <Ellipsis :size="14" aria-hidden="true" />
          </button>
        </ProjectActions>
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
.project-shortcuts > li { position: relative; }
.shortcut-actions {
  position: absolute;
  inset: 0 0 auto auto;
  display: grid;
  place-items: center;
  inline-size: 24px;
  block-size: 24px;
  border-radius: 50%;
  border: 1px solid var(--workbench-glass-edge);
  background: var(--brand-color-bg-container, Canvas);
  color: inherit;
}
@media (hover: hover) {
  li:not(:hover, :focus-within) .shortcut-actions:not([aria-expanded="true"]) { opacity: 0; }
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
.project-shortcut:focus-visible {
  outline: 2px solid var(--workbench-nav-focus, var(--yss-color-primary-control));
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
  flex: none;
  flex-direction: row;
  overflow: auto hidden;
  padding: 2px 12px;
  border-inline-end: 0;
  border-block-end: 1px solid var(--workbench-glass-edge);
}
.project-rail[data-compact='true'] .project-shortcuts { flex-direction: row; }
.project-rail[data-compact='true'] .project-shortcut {
  display: flex;
  gap: 5px;
  inline-size: auto;
  min-inline-size: 44px;
  min-block-size: 44px;
  padding: 4px 24px 4px 7px;
}
.project-rail[data-compact='true'] :is(.project-avatar, .project-avatar-skeleton) {
  inline-size: 24px;
  block-size: 24px;
}
.project-rail[data-compact='true'] .project-shortcut-name {
  display: block;
  max-inline-size: 8em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

@media (prefers-reduced-motion: no-preference) {
  .project-rail { transition: inset-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease); }
}
@media (forced-colors: active) {
  .project-rail { border-color: CanvasText; }
  .project-shortcut[aria-current="page"], .project-shortcut:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
}
</style>
