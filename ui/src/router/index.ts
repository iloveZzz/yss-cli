import { shallowReadonly, shallowRef } from 'vue'
import { createRouter, createWebHashHistory, type RouteLocationNormalized } from 'vue-router'

const Workbench = () => import('@/views/Workbench/index.vue')
const Projects = () => import('@/views/Projects/index.vue')
const ProjectDetail = () => import('@/views/ProjectDetail/index.vue')
const HomeWiki = () => import('@/views/HomeWiki/index.vue')
const WikiDirectory = () => import('@/views/HomeWiki/LibraryDirectory.vue')
const Specs = () => import('@/views/Specs/index.vue')
const SpecDetail = () => import('@/views/SpecDetail/index.vue')
const MergeRequests = () => import('@/views/MergeRequests/index.vue')
const Issues = () => import('@/views/Issues/index.vue')
const BotWorkspace = () => import('@/views/Bots/index.vue')
const BotDeliveries = () => import('@/features/bot-delivery/ui/DeliveryPanel.vue')
const Jobs = () => import('@/views/Jobs/index.vue')
const Settings = () => import('@/views/Settings/index.vue')

const pending = shallowRef<RouteLocationNormalized>()
const failure = shallowRef<RouteLocationNormalized>()
const lastWorkbench = shallowRef('/workbench')
export const pendingRoute = shallowReadonly(pending)
export const failedRoute = shallowReadonly(failure)
export const lastWorkbenchRoute = shallowReadonly(lastWorkbench)

const retrySearchKey = 'reload-workbench-view'
const preloadReloadStorageKey = 'workbench.route-reload'
const preloadCooldownMs = 10_000
const startUrl = new URL(window.location.href)
if (startUrl.searchParams.has(retrySearchKey)) {
  startUrl.searchParams.delete(retrySearchKey)
  window.history.replaceState(window.history.state, '', startUrl)
}

function isChunkLoadError(cause: unknown) {
  if (!cause || typeof cause !== 'object') return false
  const record = cause as { name?: unknown; message?: unknown }
  const name = typeof record.name === 'string' ? record.name : ''
  const message = typeof record.message === 'string' ? record.message : ''
  return (
    name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
      message
    )
  )
}

function reloadRoute(targetFullPath: string) {
  const destination = new URL(router.resolve(targetFullPath).href, window.location.href)
  if (destination.href === window.location.href) {
    window.location.reload()
    return
  }
  // A failed dynamic import can stay cached for the lifetime of the current document.
  destination.searchParams.set(retrySearchKey, '1')
  window.location.assign(destination)
}

function tryAutoReload(targetFullPath: string) {
  try {
    const resolved = new URL(router.resolve(targetFullPath).href, window.location.href).href
    const now = Date.now()
    const raw = sessionStorage.getItem(preloadReloadStorageKey)
    if (raw) {
      const previous = JSON.parse(raw) as { href?: unknown; at?: unknown }
      if (previous.href === resolved && typeof previous.at === 'number' && now - previous.at < preloadCooldownMs) {
        return false
      }
    }
    sessionStorage.setItem(preloadReloadStorageKey, JSON.stringify({ href: resolved, at: now }))
  } catch {
    return false
  }
  reloadRoute(targetFullPath)
  return true
}

const positions = new Map<string, number>()
function legacyAgentDestination(to: Pick<RouteLocationNormalized, 'params' | 'query'>) {
  const { round, session } = to.query
  if (typeof round === 'string' && /^[a-f0-9]{32}$/.test(round)) {
    return { path: '/jobs/' + round, query: { detail: '1' } }
  }
  const specId = to.params.specId
  if (typeof session === 'string' && /^[a-f0-9]{32}$/.test(session)) {
    return { path: '/jobs', query: { run: session, spec: typeof specId === 'string' ? specId : undefined } }
  }
  return { path: typeof specId === 'string' ? '/specs/' + encodeURIComponent(specId) : '/workbench' }
}
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/workbench' },
    { path: '/workbench', component: Workbench, meta: { lightweight: true } },
    { path: '/projects', component: Projects, meta: { lightweight: true } },
    { path: '/projects/homes/:homeId/wiki', name: 'home-wiki', component: HomeWiki, meta: { lightweight: true } },
    { path: '/projects/:projectId', component: ProjectDetail, meta: { lightweight: true, projectDetail: true } },
    { path: '/specs', component: Specs, meta: { lightweight: true } },
    { path: '/wiki', name: 'wiki-directory', component: WikiDirectory, meta: { lightweight: true } },
    { path: '/wiki/projects/:projectId', name: 'project-wiki', component: HomeWiki, meta: { lightweight: true } },
    { path: '/merge-requests', component: MergeRequests, meta: { lightweight: true } },
    { path: '/issues', component: Issues, meta: { lightweight: true } },
    { path: '/specs/team/:teamSpecId', component: () => import('@/views/SpecDetail/TeamDetail.vue'), meta: { lightweight: true } },
    { path: '/specs/:specId', component: SpecDetail, meta: { lightweight: true, specDetail: true } },
    { path: '/specs/:specId/agent', redirect: legacyAgentDestination },
    { path: '/agent', redirect: '/workbench' },
    { path: '/bots', name: 'workbench-bots', component: BotWorkspace, meta: { conversationWorkspace: 'bots', lightweight: true } },
    { path: '/bots/deliveries/:deliveryId?', name: 'bot-deliveries', component: BotDeliveries, meta: { lightweight: true } },
    { path: '/agent/bots', redirect: to => ({ name: 'workbench-bots', query: to.query, hash: to.hash }) },
    { path: '/agent/:specId', redirect: legacyAgentDestination },
    { path: '/jobs', component: Jobs },
    { path: '/jobs/:jobId', component: Jobs },
    { path: '/settings', component: Settings },
    { path: '/:pathMatch(.*)*', redirect: '/workbench' }
  ],
  scrollBehavior(to, from, saved) {
    if (saved) return saved
    // In-page query updates include reading progress and component-managed anchors.
    if (to.path === from.path) return false
    return { top: positions.get(to.fullPath) ?? 0 }
  }
})

router.beforeEach((to, from) => {
  positions.set(from.fullPath, window.scrollY)
  const query = { ...to.query }
  let changed = false
  if ('entity' in query && query.entity !== 'spec') {
    query.entity = 'spec'
    changed = true
  }
  if ('taskId' in query) {
    delete query.taskId
    changed = true
  }
  const tabs = Array.isArray(query.tab) ? query.tab : [query.tab]
  if (tabs.includes('tasks') || (to.meta.specDetail && tabs.includes('run'))) {
    delete query.tab
    changed = true
  }
  if (changed) return { path: to.path, query, hash: to.hash, replace: true }
  failure.value = undefined
  pending.value = to.path !== from.path ? to : undefined
})

router.afterEach((to, _from, error) => {
  if (pending.value === to) pending.value = undefined
  if (!error && to.path === '/workbench') lastWorkbench.value = to.fullPath
})

router.onError((cause, to) => {
  if (pending.value !== to) return
  pending.value = undefined
  if (isChunkLoadError(cause) && tryAutoReload(to.fullPath)) return
  failure.value = to
})

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (pending.value) return
    if (tryAutoReload(router.currentRoute.value.fullPath)) {
      event.preventDefault()
    }
  })
}

export function dismissFailedRoute() {
  failure.value = undefined
}

export function retryFailedRoute() {
  if (!failure.value) return
  try {
    sessionStorage.removeItem(preloadReloadStorageKey)
  } catch {
    // ignore storage failures
  }
  reloadRoute(failure.value.fullPath)
}
