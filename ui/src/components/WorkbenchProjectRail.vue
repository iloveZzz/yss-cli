<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Folders, RefreshCw } from '@lucide/vue'
import projectCatalog from '@/assets/project-catalog.png?inline'
import ControlTooltip from '@/components/ControlTooltip.vue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ProjectIcon } from '@/lib/project-icons'
import type { ProjectRecord } from '@/services/workbench-model'

const props = defineProps<{
  recentProjects: readonly ProjectRecord[]
  iconFor: (id: string) => ProjectIcon
  currentProject?: ProjectRecord
  compact: boolean
  loading: boolean
  error: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const route = useRoute()
const rail = useTemplateRef<HTMLElement>('rail')
const tooltipSide = computed(() => props.compact ? 'bottom' : 'right')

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
  <nav id="workbench-project-rail" ref="rail" class="project-rail" :data-compact="compact" aria-label="工程快捷导航">
    <span class="project-rail-title" aria-hidden="true">工程</span>
    <ul v-if="shortcuts.length" class="project-shortcuts">
      <li v-for="{ project, name, path, avatar } in shortcuts" :key="project.id">
        <Tooltip>
          <TooltipTrigger as-child>
            <RouterLink
              :to="`/projects/${encodeURIComponent(project.id)}`"
              class="project-shortcut"
              :aria-label="path ? `${name} · ${path}` : name"
              :aria-current="currentProject?.id === project.id ? 'page' : undefined"
              :data-inactive="!project.active"
            >
              <img :src="avatar" alt="" width="40" height="40" class="project-avatar" draggable="false" />
            </RouterLink>
          </TooltipTrigger>
          <TooltipContent :side="tooltipSide" class="max-w-64 wrap-anywhere">
            {{ name }}
            <span v-if="path" class="block opacity-85">{{ path }}</span>
          </TooltipContent>
        </Tooltip>
      </li>
    </ul>
    <div v-else-if="loading" class="project-shortcut project-loading" role="status">
      <span class="sr-only">正在读取工程</span>
      <span class="project-avatar" aria-hidden="true" />
    </div>
    <ControlTooltip v-else-if="error" label="重试读取工程" :side="tooltipSide">
      <button type="button" class="project-shortcut project-catalog" aria-label="重试读取工程" @click="emit('retry')">
        <RefreshCw :size="17" :stroke-width="1.7" aria-hidden="true" />
      </button>
    </ControlTooltip>
    <ControlTooltip label="查看全部工程" :side="tooltipSide">
      <RouterLink
        to="/projects"
        class="project-shortcut project-catalog"
        aria-label="查看全部工程"
        :aria-current="route.path === '/projects' ? 'page' : undefined"
      >
        <img :src="projectCatalog" alt="" width="36" height="36" class="project-avatar project-catalog-art" draggable="false" />
        <Folders :size="20" :stroke-width="1.7" class="project-catalog-contrast" aria-hidden="true" />
      </RouterLink>
    </ControlTooltip>
  </nav>
</template>

<style scoped>
.project-rail {
  position: fixed;
  z-index: 20;
  inset-block: 0;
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
  background: var(--workbench-glass-chrome);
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
.project-avatar {
  inline-size: 40px;
  block-size: 40px;
  object-fit: contain;
}
.project-shortcut[data-inactive='true'] .project-avatar { opacity: .62; }
.project-shortcut:is(:hover, [aria-current]) { background: var(--brand-color-fill-secondary); }
.project-shortcut[aria-current] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
}
.project-shortcut[aria-current]::before {
  content: '';
  position: absolute;
  inset-block-start: 13px;
  inset-inline-start: -5px;
  inline-size: 3px;
  block-size: 18px;
  border-radius: 2px;
  background: currentColor;
}
.project-shortcut:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.project-catalog {
  border: 1px dashed var(--yss-colors-border-control);
  background: var(--workbench-glass-card);
}
.project-catalog:hover { border-style: solid; }
.project-catalog-art {
  inline-size: 36px;
  block-size: 36px;
}
.project-catalog-contrast { display: none; }
.project-loading .project-avatar {
  inline-size: 32px;
  block-size: 28px;
  border-radius: 10px;
  background: var(--brand-color-fill-secondary);
}
.project-rail[data-compact='true'] {
  position: relative;
  inset: auto;
  inline-size: auto;
  margin-inline-start: var(--workbench-rail-width);
  flex-direction: row;
  overflow: auto hidden;
  padding: 6px 12px;
  border-inline-end: 0;
  border-block-end: 1px solid var(--workbench-glass-edge);
}
.project-rail[data-compact='true'] .project-shortcuts { flex-direction: row; }
.project-rail[data-compact='true'] .project-shortcut[aria-current]::before {
  inset-block: auto -4px;
  inset-inline-start: 13px;
  inline-size: 18px;
  block-size: 3px;
}

@media (prefers-reduced-motion: no-preference) {
  .project-rail { transition: inset-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease); }
  .project-shortcut { transition: background-color var(--workbench-motion-fast), box-shadow var(--workbench-motion-fast); }
  .project-avatar { transition: transform var(--workbench-motion-fast) var(--workbench-motion-ease); }
  .project-shortcut:active .project-avatar { transform: translateY(1px) scale(.93); }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .project-shortcut:hover:not(:active) .project-avatar { transform: translateY(-2px) scale(1.05); }
}
@media (forced-colors: active) {
  .project-rail { border-color: CanvasText; }
  .project-shortcut[aria-current], .project-shortcut:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .project-shortcut[aria-current]::before { background: Highlight; }
  .project-catalog-art { display: none; }
  .project-catalog-contrast { display: block; }
}
</style>
