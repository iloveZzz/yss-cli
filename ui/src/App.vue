<script setup lang="ts">
import { layoutRect } from '@/lib/layout-geometry'
import { layoutWidth, preferredMotion, scale, shortViewport } from '@/features/appearance'
import { computed, nextTick, onMounted, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
import { useRoute } from 'vue-router'
import { Button } from '@/components/ui/button'
import DesktopConnectionNotice from '@/components/DesktopConnectionNotice.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import ReaderFind from '@/components/ReaderFind.vue'
import ScrollToTopButton from '@/components/ScrollToTopButton.vue'
import UnifiedImageLightbox from '@/components/UnifiedImageLightbox.vue'
import WorkbenchRail from '@/components/WorkbenchRail.vue'
import WorkbenchProjectRail from '@/components/WorkbenchProjectRail.vue'
import WorkbenchTopBar, { type TopBarCrumb } from '@/components/WorkbenchTopBar.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useGlassHighlight } from '@/hooks/useGlassHighlight'
import { clearWorkbenchSnapshot, useWorkbench } from '@/hooks/useWorkbench'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useGlobalWorkbenchHomeSummary } from '@/hooks/useWorkbenchHomeSummary'
import { provideDshPageActions } from '@/hooks/useDshPageActions'
import { provideWorkbenchMotion, useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'
import { clearWorkbenchCatalog, provideWorkbenchRefreshAction, provideWorkbenchRouteReads, useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { dismissFailedRoute, failedRoute, pendingRoute, retryFailedRoute } from '@/router'
import { projectDestination, projectSection, singleProject } from '@/router/project-navigation'
import { dateLabel, dshReadOnlyView, dshWorkbenchPanel } from '@/services/workbench'
import { requestWorkbenchReadRefresh } from '@/services/workbench-read'
import { desktopDraftError, flushDesktopDrafts } from '@/services/desktop-storage'
import { useDesktopWindow } from '@/services/desktop-window'
import { ensureNodeSession, nodeSession } from '@/services/workbench-session-info'
import { initialTerminalLayout, reportTerminalRailWidth, terminalPanelOpenUrl, workbenchTerminalLayout } from '@/services/terminal-panel'
import { projectAppearance } from '@/lib/project-icons'
import { withTimeout } from '@/lib/abort'
const { snapshot, loading, error, expired, refresh, startChanges, stopChanges, checkChanges, requireSnapshot, sourceState, changesError } =
  useWorkbench()
const routeReads = provideWorkbenchRouteReads()
const { catalog, catalogLoading, catalogError, refreshCatalog } = useWorkbenchCatalog()
function refreshAccess() {
  clearWorkbenchSnapshot()
  clearWorkbenchCatalog()
  if (!expired.value) void refreshCatalog()
}
watch(expired, refreshAccess, { flush: 'sync' })
useRealtimeTopic('team', refreshAccess)
const route = useRoute()
const { homeProjectIds, refreshHomes } = useWorkbenchHomes()
const {
  summary: globalHomeSummary,
  loading: globalHomeSummaryLoading,
  error: globalHomeSummaryError,
  refresh: refreshGlobalHomeSummary,
} = useGlobalWorkbenchHomeSummary()
const railBadges = computed(() => ({
  workbench: globalHomeSummary.value?.shellBadges.workbenchHardBlockers ?? 0,
  bots: globalHomeSummary.value?.shellBadges.botsAttention ?? 0,
}))
const topBarFacilityAlerts = computed(() => globalHomeSummary.value?.facilityAlerts ?? [])
const savedViews = computed(() => catalog.value?.savedViews ?? [])
const wikiWorkspace = computed(() => route.name === 'project-wiki' || route.name === 'home-wiki')
const lightweight = computed(() => route.meta.lightweight === true)
const specDetail = computed(() => route.meta.specDetail === true)
const conversationWorkspace = computed(() => route.meta.conversationWorkspace != null)
const terminalOpen = terminalPanelOpenUrl()
const nativeLayout = shallowRef(terminalOpen ? initialTerminalLayout() : undefined)
const terminalMode = computed(() => nativeLayout.value?.mode ?? 'hidden')
const terminalMaximized = computed(() => terminalMode.value === 'maximized')
const canExpandBrowserRail = computed(() => layoutWidth.value >= 720)
const canExpandRail = computed(() => nativeLayout.value?.railViewport?.canExpand ?? canExpandBrowserRail.value)
const railPreference = shallowRef(true)
const railCollapsed = computed(() => !canExpandRail.value || railPreference.value)
const isHome = computed(() => route.path === '/workbench')
const feedbackMotion = provideWorkbenchMotion(() => route.fullPath, () =>
  preferredMotion.value === 'no-preference' && !terminalMaximized.value && !expired.value)
const staticGlass = useMediaQuery('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
const { moveGlassHighlight, clearGlassHighlight } = useGlassHighlight(() => preferredMotion.value === 'no-preference' && !staticGlass.value)
watch([staticGlass, preferredMotion], clearGlassHighlight)
const surface = useTemplateRef<HTMLElement>('surface')
const skipLinkEl = useTemplateRef<HTMLAnchorElement>('skipLinkEl')
const SKIP_LINK_POS_KEY = 'yss.workbench.skipLinkPos.v1'
function loadSkipLinkPos(): { x: number; y: number } | null {
  try {
    const raw = window.localStorage.getItem(SKIP_LINK_POS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown }
    if (typeof parsed?.x === 'number' && Number.isFinite(parsed.x) && typeof parsed?.y === 'number' && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y }
    }
  } catch {
    // ignore storage errors
  }
  return null
}
const skipLinkPos = shallowRef<{ x: number; y: number } | null>(loadSkipLinkPos())
const skipLinkDragging = shallowRef(false)
let skipLinkDragMoved = false
let skipLinkDragState: { pointerId: number; startX: number; startY: number; originX: number; originY: number } | null = null

function clampSkipLinkPos(x: number, y: number): { x: number; y: number } {
  const rect = skipLinkEl.value ? layoutRect(skipLinkEl.value) : undefined
  const width = rect?.width && rect.width > 0 ? rect.width : 92
  const height = rect?.height && rect.height > 0 ? rect.height : 24
  const minX = 8
  const maxX = Math.max(minX, layoutWidth.value - width - 8)
  const minY = 46
  const maxY = Math.max(minY, window.innerHeight * 100 / scale.value - height - 8)
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, x))),
    y: Math.round(Math.min(maxY, Math.max(minY, y))),
  }
}

const skipLinkStyle = computed(() => {
  const pos = skipLinkPos.value
  if (!pos) return undefined
  return {
    insetInlineStart: `${pos.x}px`,
    insetBlockStart: `${pos.y}px`,
  }
})

function onSkipLinkPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  const el = skipLinkEl.value
  if (!el) return
  const rect = layoutRect(el)
  skipLinkDragMoved = false
  skipLinkDragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originX: skipLinkPos.value?.x ?? rect.left,
    originY: skipLinkPos.value?.y ?? rect.top,
  }
  try { el.setPointerCapture(event.pointerId) } catch { /* ignore */ }
}

function onSkipLinkPointerMove(event: PointerEvent) {
  if (!skipLinkDragState || event.pointerId !== skipLinkDragState.pointerId) return
  const dx = event.clientX - skipLinkDragState.startX
  const dy = event.clientY - skipLinkDragState.startY
  if (!skipLinkDragMoved && Math.hypot(dx, dy) < 4) return
  skipLinkDragMoved = true
  skipLinkDragging.value = true
  skipLinkPos.value = clampSkipLinkPos(skipLinkDragState.originX + dx * 100 / scale.value, skipLinkDragState.originY + dy * 100 / scale.value)
}

function finishSkipLinkDrag(event: PointerEvent) {
  if (!skipLinkDragState || event.pointerId !== skipLinkDragState.pointerId) return
  const el = skipLinkEl.value
  if (el) {
    try {
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
    } catch { /* ignore */ }
  }
  if (skipLinkDragMoved && skipLinkPos.value) {
    try {
      window.localStorage.setItem(SKIP_LINK_POS_KEY, JSON.stringify(skipLinkPos.value))
    } catch { /* ignore */ }
  }
  skipLinkDragState = null
  skipLinkDragging.value = false
}

function onSkipLinkClick() {
  if (skipLinkDragMoved) {
    skipLinkDragMoved = false
    return
  }
  focusMain()
}

function constrainSkipLink() {
  if (skipLinkPos.value) {
    skipLinkPos.value = clampSkipLinkPos(skipLinkPos.value.x, skipLinkPos.value.y)
  }
}
useEventListener(window, 'resize', constrainSkipLink)
watch(scale, constrainSkipLink, { flush: 'post', immediate: true })
const loadingRegion = useTemplateRef<InstanceType<typeof LoadingRegion>>('loadingRegion')
let pageMotion: Animation | undefined
let railObserver: ResizeObserver | undefined
let railReportFrame = 0
let reportedRailWidth: number | undefined
const resumeRefresh = new AbortController()
let lastResumeRefresh = -Infinity
let lastHomeSummaryResume = -Infinity
const refreshAction = shallowRef<{ type: 'manual' | 'retry' }>()
const projectNotice = shallowRef<{ message: string; failed: boolean }>()
let noticeTimer: ReturnType<typeof setTimeout> | undefined
function notifyProject(message: string, failed: boolean) {
  clearTimeout(noticeTimer)
  projectNotice.value = { message, failed }
  if (document.activeElement === document.body) focusMain()
  noticeTimer = setTimeout(() => { projectNotice.value = undefined }, failed ? 8000 : 3500)
}
onBeforeUnmount(() => clearTimeout(noticeTimer))
const projects = computed(() => {
  if (expired.value) return []
  if (catalog.value && (lightweight.value || catalog.value.revision >= (snapshot.value?.revision ?? 0)))
    return catalog.value.projects
  const records = snapshot.value?.projects.map(({ record }) => record)
  return records ?? []
})
const section = computed(() => projectSection(route))
const homeSection = computed(() => section.value === '/projects' || section.value === '/specs')
const routeProjectScope = computed(() =>
  (typeof route.params.projectId === 'string' ? route.params.projectId : singleProject(route.query.project)) ?? ''
)
const currentProjectId = computed(() => {
  if (typeof route.params.projectId === 'string') return route.params.projectId
  if (specDetail.value) {
    return catalog.value?.specs.find(spec => spec.id === route.params.specId)?.projectId ??
      snapshot.value?.specs.find(({ record }) => record.id === route.params.specId)?.record.projectId
  }
  return singleProject(route.query.project)
})
const currentProject = computed(() => projects.value.find((project) => project.id === currentProjectId.value))
const commandPaletteOpen = shallowRef(false)
const { isDesktopElectron, windowState, toggleAlwaysOnTop } = useDesktopWindow()
const visibleDataDir = computed(() => (dshReadOnlyView.value ? undefined : nodeSession.value?.dataDir))
const isCustomDataDir = computed(() => Boolean(visibleDataDir.value && nodeSession.value?.isDefaultDataDir === false))
const allSpecs = computed(() => {
  if (expired.value) return []
  if (catalog.value?.specs) return catalog.value.specs
  return snapshot.value?.specs.map(({ record }) => record) ?? []
})
const currentSpec = computed(() => {
  if (!specDetail.value || typeof route.params.specId !== 'string') return undefined
  return allSpecs.value.find(spec => spec.id === route.params.specId)
})
const topBarContext = computed<{ breadcrumbs: TopBarCrumb[]; title: string }>(() => {
  const project = currentProject.value
  const path = route.path
  if (path === '/workbench') {
    return project
      ? { breadcrumbs: [{ label: '工作台', to: '/workbench' }], title: project.name }
      : { breadcrumbs: [], title: '工作台' }
  }
  if (route.meta.projectDetail === true) {
    return { breadcrumbs: [{ label: '工作台', to: '/workbench' }], title: project?.name ?? '工程详情' }
  }
  if (route.name === 'home-wiki' || route.name === 'project-wiki') {
    return {
      breadcrumbs: [{ label: '知识库', to: '/wiki' }],
      title: project?.name ?? (route.name === 'home-wiki' ? '产品知识库' : '工程知识库'),
    }
  }
  if (path === '/wiki') {
    return { breadcrumbs: [], title: '知识库' }
  }
  if (path === '/specs') {
    return project
      ? { breadcrumbs: [{ label: '规格', to: '/specs' }], title: project.name }
      : { breadcrumbs: [], title: '规格' }
  }
  if (specDetail.value) {
    const crumbs: TopBarCrumb[] = [{ label: '规格', to: '/specs' }]
    if (project) crumbs.push({ label: project.name, to: `/specs?project=${encodeURIComponent(project.id)}` })
    return { breadcrumbs: crumbs, title: currentSpec.value?.title ?? '规格详情' }
  }
  if (path.startsWith('/specs/team/')) {
    return { breadcrumbs: [{ label: '规格', to: '/specs' }], title: '团队规格详情' }
  }
  if (path === '/tasks' || path === '/repositories') {
    const label = path === '/tasks' ? '任务' : '仓库'
    return project
      ? { breadcrumbs: [{ label, to: path }], title: project.name }
      : { breadcrumbs: [], title: label }
  }
  if (path === '/settings') {
    return { breadcrumbs: [], title: '本机设置' }
  }
  return { breadcrumbs: [], title: 'YSS 工作台' }
})
const targetForProject = (id: string) => section.value === '/tasks' || section.value === '/repositories'
  ? { path: section.value, query: { ...route.query, project: id } }
  : section.value ? projectDestination(section.value, id) : route.path
const projectArt = computed(() => projectAppearance(projects.value))
const recentProjects = computed(() => {
  const ids = homeSection.value ? homeProjectIds.value : undefined
  if (!ids) return projectArt.value.recentProjects
  return projectAppearance(projects.value.filter(project => ids.includes(project.id))).recentProjects
})
const projectRailLoading = computed(() =>
  !expired.value && (catalogLoading.value || (!catalog.value && !snapshot.value && !catalogError.value))
)
const projectRailError = computed(() => !expired.value && !!catalogError.value && !catalog.value && !snapshot.value)
const hasProjectRail = computed(() =>
  !!section.value && ((!!currentProject.value && currentProject.value.disposition !== 'removed') ||
    recentProjects.value.length > 0 || projectRailLoading.value || projectRailError.value)
)
const routeReady = computed(() => route.matched.length > 0)
const snapshotTargetReady = computed(() => {
  const value = snapshot.value
  if (!value || !loading.value) return !!value
  const { projectId, specId } = route.params
  return (!projectId || value.projects.some((project) => project.record.id === projectId)) &&
    (!specId || value.specs.some((spec) => spec.record.id === specId))
})
const availableRoute = computed(() =>
  routeReady.value && (lightweight.value || snapshotTargetReady.value || conversationWorkspace.value || /^\/(settings|jobs)(\/|$)/.test(route.path))
)
provideDshPageActions(() => availableRoute.value && !pendingRoute.value && !failedRoute.value)
const refreshLoading = computed(() => !!routeReads.value?.busy.value || (!lightweight.value && loading.value))
const refreshDisabled = computed(() => refreshLoading.value || !!refreshAction.value || expired.value)
const manualRefreshBusy = computed(() => refreshAction.value?.type === 'manual')
provideWorkbenchRefreshAction({ busy: manualRefreshBusy, disabled: refreshDisabled, refresh: refreshCurrentPage })
const readAt = computed(() => {
  if (routeReads.value || lightweight.value) return routeReads.value?.readAt.value
  return snapshot.value?.readAt
})
const readLabel = computed(() => readAt.value && !conversationWorkspace.value && !isHome.value
  ? `最近读取 ${dateLabel(readAt.value)}` : '')
const navigationBusy = useDelayedBusy(() => !!pendingRoute.value && availableRoute.value && !expired.value, () => 160)
const navigationProgress = useTemplateRef<InstanceType<typeof Progress>>('navigation-progress')
const navigationMotion = useWorkbenchWaitMotion(navigationBusy, () => navigationProgress.value?.$el, feedbackMotion)
const initialLoading = computed(() =>
  !availableRoute.value &&
  !expired.value &&
  !error.value &&
  !failedRoute.value &&
  (!routeReady.value || loading.value)
)
const initialLayout = computed(() => {
  const destination = pendingRoute.value ?? route
  if (destination.meta.specDetail === true) return 'spec-detail'
  const path = destination.path
  if (/^\/(projects|specs|jobs)\//.test(path)) return 'detail'
  return path === '/' || path === '/workbench' ? 'cards' : 'table'
})
function focusMain() {
  if (!terminalMaximized.value) document.getElementById('main')?.focus({ preventScroll: true })
}
function acceptTerminalLayout(layout: ReturnType<typeof workbenchTerminalLayout>) {
  const current = nativeLayout.value?.revision
  if (!layout || (current !== undefined && (layout.revision ?? 0) <= current)) return
  nativeLayout.value = layout
}
function reportRail() {
  if (railReportFrame || !terminalOpen) return
  railReportFrame = window.requestAnimationFrame(() => {
    railReportFrame = 0
    const rail = document.getElementById('workbench-rail')
    if (!rail && !conversationWorkspace.value) return
    const projectRail = canExpandRail.value ? document.getElementById('workbench-project-rail') : null
    const width = Math.ceil((rail?.getBoundingClientRect().width ?? 0) + (projectRail?.getBoundingClientRect().width ?? 0))
    if (reportedRailWidth !== width && reportTerminalRailWidth(width)) reportedRailWidth = width
  })
}
function observeRail() {
  if (!railObserver) return
  const rail = document.getElementById('workbench-rail')
  const projectRail = document.getElementById('workbench-project-rail')
  railObserver.disconnect()
  if (rail) railObserver.observe(rail)
  if (projectRail) railObserver.observe(projectRail)
  reportRail()
}
function refreshCurrentPage() {
  return refreshFrom('manual')
}
async function refreshFrom(action: 'manual' | 'retry', event?: MouseEvent) {
  if (refreshDisabled.value) return
  const returnFocus = document.activeElement === event?.currentTarget
  const owner = { type: action }
  refreshAction.value = owner
  try {
    if (action === 'manual' && routeReads.value?.sync) {
      await routeReads.value.refresh()
      return
    }
    if (lightweight.value) {
      if (specDetail.value || route.meta.projectDetail === true) {
        await Promise.all([routeReads.value?.refresh(), refreshGlobalHomeSummary()])
      } else {
        await Promise.all([
          routeReads.value?.refresh(),
          refreshCatalog(),
          isHome.value && !currentProjectId.value ? undefined : refreshGlobalHomeSummary(),
          homeSection.value ? refreshHomes() : undefined,
        ])
      }
      return
    }
    if (action === 'manual') {
      await Promise.all([refresh(), routeReads.value?.refresh(), refreshGlobalHomeSummary()])
      return
    }
    const recovered = await refresh()
    if (recovered && returnFocus) {
      await nextTick()
      if (refreshAction.value === owner && document.activeElement === document.body) focusMain()
    }
  } finally {
    if (refreshAction.value === owner) refreshAction.value = undefined
  }
}
// The shell stays mounted across routes. Save the actual scrolling element
// before Vue replaces its children. In-page filters and anchors own their scroll.
const pagePositions = new Map<string, number>()
const maxPagePositions = 64
watch([() => route.path, () => route.fullPath], async ([path, key], [previous, priorKey]) => {
  if (path === previous) return
  const top = loadingRegion.value?.content?.scrollTop
  pagePositions.delete(priorKey)
  if (top && top > 0) {
    pagePositions.set(priorKey, top)
    // Search terms and detail IDs create distinct URLs in long-lived windows.
    if (pagePositions.size > maxPagePositions) pagePositions.delete(pagePositions.keys().next().value!)
  }
  refreshAction.value = undefined
  await nextTick()
  if (path !== route.path) return
  loadingRegion.value?.content?.scrollTo({ top: pagePositions.get(key) ?? 0, behavior: 'instant' })
  if (previous !== '/') focusMain()
})
function stopPageMotion() {
  pageMotion?.cancel()
  pageMotion = undefined
}
useEventListener(document, 'visibilitychange', stopPageMotion)
watch([() => route.path, section, routeProjectScope, surface, preferredMotion],
  ([key, area, scope, element, preference], [previousKey, previousArea, previousScope, previousElement]) => {
    clearGlassHighlight()
    if (!element?.animate || element !== previousElement || previousKey === '/' ||
      document.hidden || preference !== 'no-preference' || terminalMaximized.value) return stopPageMotion()
    const switchingProject = !!area && area === previousArea && scope !== previousScope
    if (key === previousKey && !switchingProject) return
    // Reuse an in-flight fade on rapid navigation. Never translate the whole
    // scrollport (it also hosts sticky headers and fixed-position tools).
    if (pageMotion?.playState === 'running') return
    pageMotion = element.animate([{ opacity: switchingProject ? .9 : .82 }, { opacity: 1 }],
      { duration: switchingProject ? 120 : 160, easing: 'ease-out' })
  }, { flush: 'post' }
)
onMounted(() => {
  if (!expired.value) {
    startChanges()
    void ensureNodeSession()
  }
  if (terminalOpen) {
    acceptTerminalLayout(initialTerminalLayout())
    railObserver = new ResizeObserver(reportRail)
    observeRail()
  }
})
watch([conversationWorkspace, canExpandRail, hasProjectRail], observeRail, { flush: 'post' })
watch(homeSection, (usesHome) => {
  if (usesHome) void refreshHomes()
}, { immediate: true })
watch([routeReady, lightweight], ([ready, compact]) => {
  requireSnapshot(ready && !compact)
}, { immediate: true })
watch([routeReady, () => sourceState.value?.revision], ([ready, revision]) => {
  if (ready && (!catalog.value || (revision !== undefined && revision > catalog.value.revision)))
    void refreshCatalog(revision)
}, { immediate: true })
onBeforeUnmount(() => {
  stopPageMotion()
  railObserver?.disconnect()
  if (railReportFrame) window.cancelAnimationFrame(railReportFrame)
  resumeRefresh.abort()
  stopChanges()
})
function onWorkbenchResume() {
  if (document.visibilityState !== 'visible' || expired.value) return
  void checkChanges()
  const now = performance.now()
  if (now - lastHomeSummaryResume >= 5_000) {
    lastHomeSummaryResume = now
    void refreshGlobalHomeSummary()
  }
  if (dshReadOnlyView.value || !routeReady.value || (!isHome.value && route.path !== '/specs' && !specDetail.value) ||
    now - lastResumeRefresh < 5_000) return
  lastResumeRefresh = now
  const request = withTimeout(resumeRefresh.signal, 5_000)
  void requestWorkbenchReadRefresh(request.signal)
    .catch(() => { /* The regular background observation also checks external changes. */ })
    .finally(request.dispose)
}
useEventListener(window, 'focus', onWorkbenchResume)
useEventListener(document, 'visibilitychange', onWorkbenchResume)
useEventListener(window, 'yss:terminal-layout', (event) => {
  if (!terminalOpen || !(event instanceof CustomEvent)) return
  acceptTerminalLayout(workbenchTerminalLayout(event.detail))
})
</script>
<template>
  <TooltipProvider :delay-duration="220">
    <div
      class="app-shell"
      :data-wiki-workspace="wikiWorkspace"
      :data-conversation-workspace="conversationWorkspace"
      :data-bot-workspace="route.meta.conversationWorkspace === 'bots' || undefined"
      :data-rail-collapsed="railCollapsed"
      :data-project-rail-compact="!canExpandRail"
      :data-project-rail-visible="hasProjectRail"
      :data-terminal-mode="terminalMode"
      @pointermove.passive="moveGlassHighlight"
      @pointerleave="clearGlassHighlight"
    >
      <a
        v-show="!terminalMaximized"
        ref="skipLinkEl"
        class="skip-link"
        href="#main"
        title="点击跳到主内容，按住可拖动位置"
        :style="skipLinkStyle"
        :data-dragging="skipLinkDragging || undefined"
        :data-custom-pos="Boolean(skipLinkPos) || undefined"
        @pointerdown="onSkipLinkPointerDown"
        @pointermove="onSkipLinkPointerMove"
        @pointerup="finishSkipLinkDrag"
        @pointercancel="finishSkipLinkDrag"
        @click.prevent="onSkipLinkClick"
      >跳到主内容</a>
      <DesktopConnectionNotice />
      <WorkbenchTopBar
        :conversation-workspace="conversationWorkspace"
        :rail-collapsed="railCollapsed"
        :can-toggle-rail="canExpandRail"
        :show-refresh="!conversationWorkspace"
        :refresh-busy="manualRefreshBusy"
        :refresh-disabled="refreshDisabled"
        :breadcrumbs="topBarContext.breadcrumbs"
        :current-title="topBarContext.title"
        :current-project-name="currentProject?.name"
        :current-project-path="currentProject?.rootPath"
        :is-custom-data-dir="isCustomDataDir"
        :data-dir="visibleDataDir"
        :facility-alerts="topBarFacilityAlerts"
        :home-summary="globalHomeSummary"
        :home-summary-loading="globalHomeSummaryLoading"
        :home-summary-error="globalHomeSummaryError"
        :expired="expired"
        :desktop-draft-error="expired ? '' : desktopDraftError"
        :changes-error="expired ? '' : changesError"
        :refresh-reminders="refreshGlobalHomeSummary"
        :retry-drafts="flushDesktopDrafts"
        @toggle-rail="railPreference = !railCollapsed"
        @refresh="refreshCurrentPage"
        @open-command-palette="commandPaletteOpen = true"
      />
      <WorkbenchRail
        v-if="!conversationWorkspace || route.name === 'memory-context'"
        :collapsed="railCollapsed"
        :can-toggle="canExpandRail"
        :show-refresh="!isHome"
        :refresh-busy="manualRefreshBusy"
        :refresh-disabled="refreshDisabled"
        :terminal-url="terminalOpen"
        :terminal-visible="terminalMode !== 'hidden'"
        :badges="railBadges"
        @refresh="refreshCurrentPage"
        @toggle-collapse="railPreference = !railCollapsed"
      />
      <WorkbenchProjectRail
        v-if="!conversationWorkspace && hasProjectRail"
        v-show="!terminalMaximized || canExpandRail"
        :notify="notifyProject"
        :recent-projects="recentProjects"
        :icon-for="projectArt.iconFor"
        :target-for="targetForProject"
        :current-project="currentProject"
        :compact="!canExpandRail"
        :loading="projectRailLoading"
        :error="projectRailError"
        @retry="refreshCatalog()"
      />
      <main
        id="main"
        :class="[conversationWorkspace ? 'pi-main' : 'main', { 'main-wiki': wikiWorkspace }]"
        :inert="terminalMaximized"
        :aria-hidden="terminalMaximized ? 'true' : undefined"
        tabindex="-1"
      >
        <Alert v-if="desktopDraftError && conversationWorkspace" variant="destructive" class="notice error" role="alert">
          <AlertTitle>{{ desktopDraftError }}</AlertTitle>
          <Button type="button" variant="outline" @click="flushDesktopDrafts">重试保存</Button>
        </Alert>
        <Transition name="workbench-feedback">
          <div v-if="navigationBusy" class="workbench-route-activity">
            <Progress ref="navigation-progress" :model-value="null" aria-label="正在打开页面"
              :data-workbench-wait-motion="navigationMotion || undefined" class="workbench-route-progress" />
            <span class="workbench-route-label" aria-hidden="true">正在打开页面…</span>
          </div>
        </Transition>
        <Alert v-if="expired" variant="destructive" class="notice error">
          <AlertTitle>会话已失效</AlertTitle>
          <AlertDescription v-if="dshWorkbenchPanel">请在 DSH 的「YSS 工作台」内重新连接。当前输入仍保留。</AlertDescription>
          <AlertDescription v-else>请从终端重新打开完整工作台链接。当前输入仍保留。</AlertDescription>
        </Alert>
        <Alert v-else-if="error && !conversationWorkspace && !lightweight" variant="destructive" class="notice error">
          <AlertTitle>{{ error }}</AlertTitle>
          <AlertDescription v-if="snapshot">显示上次快照 {{ dateLabel(snapshot.readAt) }}</AlertDescription>
          <div class="notice-actions">
            <Button
              variant="outline"
              :disabled="refreshDisabled"
              @click="refreshFrom('retry', $event)"
            >
              <LoadingIndicator :active="refreshAction?.type === 'retry'" />
              {{ refreshAction?.type === 'retry' ? '重试中…' : '重试读取' }}
            </Button>
          </div>
        </Alert>
        <Alert v-if="!expired && failedRoute" variant="destructive" class="notice error">
          <AlertTitle>页面加载失败</AlertTitle>
          <AlertDescription>
            无法打开目标页面（{{ failedRoute.fullPath }}），请重试打开{{ availableRoute ? '，或留在此页继续查看当前内容' : '' }}。
          </AlertDescription>
          <div class="notice-actions">
            <Button variant="outline" @click="retryFailedRoute">重试打开页面</Button>
            <Button v-if="availableRoute" type="button" variant="ghost" size="sm" @click="dismissFailedRoute">留在此页</Button>
          </div>
        </Alert>
        <div ref="surface" class="workbench-view">
          <LoadingRegion ref="loadingRegion" scroll :loading="initialLoading" :variant="initialLayout" :rows="3" label="正在读取本机工作台…">
            <RouterView v-if="availableRoute && (!conversationWorkspace || !expired)" />
            <Empty v-else-if="!loading && !error && !expired && !failedRoute">
              <EmptyHeader><EmptyTitle>尚未读取工作台</EmptyTitle></EmptyHeader>
            </Empty>
            <footer v-if="shortViewport && readLabel" class="page-footer">{{ readLabel }}</footer>
          </LoadingRegion>
        </div>
        <footer v-if="!shortViewport && readLabel" class="page-footer">{{ readLabel }}</footer>
      </main>
    </div>
    <Alert v-if="projectNotice && !expired" class="project-notice" :role="projectNotice.failed ? 'alert' : 'status'" :variant="projectNotice.failed ? 'destructive' : 'default'">
      <AlertTitle>{{ projectNotice.message }}</AlertTitle>
    </Alert>
    <ReaderFind />
    <CommandPalette
      v-model:open="commandPaletteOpen"
      :projects="projects"
      :specs="allSpecs"
      :saved-views="savedViews"
      :running-items="globalHomeSummary?.running.items ?? []"
      :current-project-id="currentProjectId"
      :is-desktop="isDesktopElectron"
      :always-on-top="windowState.alwaysOnTop"
      :can-refresh="!conversationWorkspace && !refreshDisabled"
      @toggle-always-on-top="toggleAlwaysOnTop"
      @refresh="refreshCurrentPage"
    />
    <UnifiedImageLightbox />
    <ScrollToTopButton v-if="!conversationWorkspace && !wikiWorkspace && !terminalMaximized" :target="loadingRegion?.content" />
  </TooltipProvider>
</template>

<style scoped>
.project-notice {
  position: fixed;
  z-index: 60;
  inset: auto auto 24px 50%;
  transform: translateX(-50%);
  width: fit-content;
  max-width: min(90vw, 34rem);
  pointer-events: none;
}
.app-shell {
  --workbench-project-rail-width: 64px;
  --workbench-content-start: calc(var(--workbench-rail-width) + var(--workbench-project-rail-width));
  display: flex;
  flex-direction: column;
  block-size: 100dvh;
  padding-block-start: var(--workbench-topbar-height);
  overflow: hidden;
}
.app-shell:not([data-bot-workspace]) {
  background:
    radial-gradient(ellipse 55% 69% at 0% 0%, #ffe5be, #feeddd9e 38%, transparent 90%),
    radial-gradient(ellipse 51% 70% at 94% 104%, #dfd6fd91, transparent 90%),
    linear-gradient(180deg, #f5faff4d, #f4f6fb99 65%, #ebeffc55),
    url('@/assets/bot/tide.svg') center / cover no-repeat, #e6eef8;
}
@media (forced-colors: active) {
  .app-shell:not([data-bot-workspace]) { background: Canvas; }
}
.app-shell[data-rail-collapsed='true'] { --workbench-rail-width: var(--workbench-rail-compact-width); }
.app-shell[data-project-rail-compact='true'],
.app-shell[data-project-rail-visible='false'] { --workbench-content-start: var(--workbench-rail-width); }
.app-shell[data-terminal-mode='maximized'] > main { visibility: hidden; }
@media (prefers-reduced-motion: no-preference) {
  .app-shell > .main {
    transition: margin-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease);
  }
  .main .workbench-route-activity {
    transition: inset-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease);
  }
}
.workbench-view {
  min-width: 0;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-block-size: 0;
  overflow: hidden;
}
.app-shell > .main,
.app-shell > .pi-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-block-size: 0;
  overflow: hidden;
}
.app-shell:has(.mc-root) > .pi-main { margin-inline-start: var(--workbench-rail-width); }
.app-shell > .main > .page-footer {
  flex: none;
  margin-block-start: 8px;
  padding-block: 6px 8px;
  border-color: var(--yss-colors-border);
}
.app-shell[data-wiki-workspace='true'] {
  display: flex;
  flex-direction: column;
  block-size: 100dvh;
  overflow: hidden;
}
.main-wiki {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-block-size: 0;
  overflow: hidden;
}
.main-wiki > .workbench-view {
  flex: 1;
  min-block-size: 0;
  overflow: auto;
}
.main-wiki > .page-footer {
  flex: none;
  margin-block-start: 8px;
  padding-block: 6px 8px;
  border-color: var(--yss-colors-border);
}
.workbench-route-activity {
  position: fixed;
  inset: var(--workbench-topbar-height, 0px) 0 auto;
  z-index: 45;
  pointer-events: none;
}
.main .workbench-route-activity { inset-inline-start: var(--workbench-content-start); }
.workbench-route-progress[data-slot='progress'] {
  height: 3px;
  border-radius: 0;
}
.workbench-route-label {
  position: absolute;
  inset-block-start: 10px;
  inset-inline-end: 12px;
  padding: 4px 9px;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
  background: var(--brand-color-bg-elevated);
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.workbench-route-progress :deep([data-slot='progress-indicator']) {
  width: 29%;
  opacity: .85;
}
</style>
