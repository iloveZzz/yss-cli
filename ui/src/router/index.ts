import { shallowReadonly, shallowRef } from 'vue'
import { createRouter, createWebHashHistory, type RouteLocationNormalized } from 'vue-router'
import Workbench from '@/views/Workbench/index.vue'
import { specRoute } from '@/services/desktop-spec-navigation'

const ProjectDetail = () => import('@/views/ProjectDetail/index.vue')
const HomeWiki = () => import('@/views/HomeWiki/index.vue')
const WikiDirectory = () => import('@/views/HomeWiki/LibraryDirectory.vue')
const Specs = () => import('@/views/Specs/index.vue')
const SpecDetail = () => import('@/views/SpecDetail/index.vue')
const Repositories = () => import('@/views/Repositories/index.vue')
const Tasks = () => import('@/views/Tasks/index.vue')
const BotWorkspace = () => import('@/views/Bots/index.vue')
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

const specListParams = new Set([
  'q', 'project', 'spec', 'viewId', 'activity', 'sourceProblems', 'sort', 'scope', 'view',
  'cDim', 'cQ', 'cProject', 'cSpec', 'cInactive'
])

function legacyAgentDestination(to: Pick<RouteLocationNormalized, 'params' | 'fullPath' | 'path'>) {
  const path = '/specs/' + encodeURIComponent(String(to.params.specId))
  const destination = specRoute(path + to.fullPath.slice(to.path.length).split('#')[0])
  if (!destination) return { path: '/specs', query: {}, hash: '' }
  const safe = router.resolve(destination)
  return { path: safe.path, query: safe.query, hash: '' }
}
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/workbench' },
    { path: '/workbench', component: Workbench, meta: { lightweight: true } },
    {
      path: '/projects',
      redirect: ({ query, hash }) => {
        const { home, wikiReturn, agentReturn, project } = query
        if (home != null || wikiReturn || agentReturn || hash === '#home-heading')
          return { path: '/settings', query: { section: 'homes', home, wikiReturn, agentReturn }, hash }
        return { path: '/workbench', query: { project }, hash: '' }
      }
    },
    { path: '/projects/homes/:homeId/wiki', name: 'home-wiki', component: HomeWiki, meta: { lightweight: true } },
    { path: '/projects/:projectId', component: ProjectDetail, meta: { lightweight: true, projectDetail: true } },
    { path: '/specs', component: Specs, meta: { lightweight: true } },
    { path: '/wiki', name: 'wiki-directory', component: WikiDirectory, meta: { lightweight: true } },
    { path: '/wiki/projects/:projectId', name: 'project-wiki', component: HomeWiki, meta: { lightweight: true } },
    { path: '/tasks', component: Tasks, meta: { lightweight: true } },
    { path: '/repositories', component: Repositories, meta: { lightweight: true } },
    { path: '/merge-requests', redirect: to => ({ path: '/repositories', query: { ...to.query, view: 'merges' } }) },
    { path: '/issues', redirect: to => ({ path: '/repositories', query: { ...to.query, view: 'issues' } }) },
    { path: '/specs/team/:teamSpecId', component: () => import('@/views/SpecDetail/TeamDetail.vue'), meta: { lightweight: true } },
    { path: '/specs/:specId', component: SpecDetail, meta: { lightweight: true, specDetail: true } },
    { path: '/specs/:specId/agent', redirect: legacyAgentDestination },
    { path: '/agent', redirect: '/workbench' },
    { path: '/memory-context', name: 'memory-context', component: BotWorkspace, meta: { conversationWorkspace: 'bots', lightweight: true } },
    { path: '/bots', name: 'workbench-bots', component: BotWorkspace, meta: { conversationWorkspace: 'bots', lightweight: true } },
    // Legacy bookmarks must not select or replay a request in the Bot workspace.
    { path: '/bots/deliveries/:pathMatch(.*)*', redirect: () => ({ path: '/bots', query: {}, hash: '' }) },
    { path: '/jobs/:pathMatch(.*)*', redirect: () => ({ path: '/bots', query: {}, hash: '' }) },
    { path: '/agent/bots', redirect: to => ({ name: 'workbench-bots', query: to.query, hash: to.hash }) },
    { path: '/agent/:specId', redirect: legacyAgentDestination },
    { path: '/settings', component: Settings },
    { path: '/:pathMatch(.*)*', redirect: '/workbench' }
  ],
  scrollBehavior(to, from, saved) {
    if (saved) return saved
    // In-page query updates include reading progress and component-managed anchors.
    if (to.path === from.path) return false
    return { top: 0 }
  }
})

router.beforeEach((to, from) => {
  const query = { ...to.query }
  let changed = false
  if (to.path === '/tasks' && (query.view === 'issues' || query.view === 'merges')) {
    const { view, project, platform, q } = query
    return { path: '/repositories', query: { view, project, platform, q }, hash: to.hash }
  }
  if (to.path === '/tasks' && query.view === 'mine') {
    return { path: '/tasks', query: { project: query.project, view: 'inbox' }, hash: to.hash }
  }
  if (to.path === '/specs') {
    for (const key of Object.keys(query)) {
      if (!specListParams.has(key) || (key === 'view' && query.view !== 'clauses')) {
        delete query[key]
        changed = true
      }
    }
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
