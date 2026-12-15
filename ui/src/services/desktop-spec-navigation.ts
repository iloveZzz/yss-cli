import type { Router } from 'vue-router'
import { lifecycleStages } from './workbench-model'

const launchKey = 'desktopSpecRoute'
const navigateEvent = 'yss:desktop-spec-navigate'
const stages = new Set<string>(lifecycleStages)
const reminders = new Set(['ready', 'decision', 'signoff', 'overdue', 'research', 'writeback'])
const teamId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/
const listFilters: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['reminder', reminders],
  ['attention', new Set(['unverified', 'needsReview', 'awaitingConfirmation'])],
  ['showClosed', new Set(['true'])],
  ['scope', new Set(['all'])],
  ['status', new Set(['todo'])],
  ['stage', stages]
])

export function specRoute(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[#\r\n]/.test(value)) return
  const queryStart = value.indexOf('?')
  const path = queryStart === -1 ? value : value.slice(0, queryStart)
  const query = new URLSearchParams(queryStart === -1 ? '' : value.slice(queryStart))

  if (path === '/specs') {
    const seen = new Set<string>()
    for (const [key, filter] of query) {
      if (!listFilters.get(key)?.has(filter)) return
      const entry = key === 'attention' || key === 'reminder' ? key + ':' + filter : key
      if (seen.has(entry)) return
      seen.add(entry)
    }
  } else if (path.length === 39 && /^\/specs\/[0-9a-f]{32}$/.test(path)) {
    const count = Array.from(query).length
    const tab = query.get('tab')
    const stage = query.get('stage')
    const keys = new Set(query.keys())
    if (keys.size !== count) return
    const team = tab === 'lifecycle' && query.get('team') === '1' && teamId.test(query.get('round') ?? '') &&
      [...keys].every(key => ['tab', 'team', 'round'].includes(key) ||
        (['task', 'item'].includes(key) && teamId.test(query.get(key) ?? '')))
    const question = tab === 'content' && count === 3 && reminders.has(query.get('category') ?? '') &&
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(query.get('questionId') ?? '')
    if (count && !team && !question && !(
      (tab === 'content' && count === 2 && query.get('category') === 'ready') ||
      (tab === 'lifecycle' && (count === 1 || (count === 2 && stage !== null && stages.has(stage))))
    )) return
  } else if (path === '/settings' && ['cua', 'mobile'].includes(query.get('section') ?? '') && Array.from(query).length === 1) {
    // Only known desktop permission and service restart destinations.
  } else if ((path === '/bots' || path === '/workbench') && Array.from(query).length === 0) {
    // Menu bar AI & Home workbench destinations.
  } else {
    return
  }

  const search = query.toString()
  return search ? `${path}?${search}` : path
}

export function registerDesktopSpecNavigation(router: Router): void {
  const desktop = window as Window & {
    __YSS_DESKTOP_SETTINGS_URL__?: string
    __YSS_DESKTOP_SPEC_ROUTE__?: unknown
    yssDesktopNavigation?: { onSpecNavigation: (listener: (route: string) => void) => void }
  }
  if (desktop !== desktop.top || location.pathname !== '/' ||
      (!desktop.yssDesktopNavigation && typeof desktop.__YSS_DESKTOP_SETTINGS_URL__ !== 'string')) return

  const url = new URL(location.href)
  const launchRoutes = url.searchParams.getAll(launchKey)
  if (launchRoutes.length) {
    url.searchParams.delete(launchKey)
    history.replaceState(history.state, '', url)
  }
  let pending = launchRoutes.length === 1 ? specRoute(launchRoutes[0]) : undefined
  let active: string | undefined
  let navigating = false

  async function navigate() {
    if (navigating || !pending) return
    navigating = true
    try {
      await router.isReady()
      while (pending) {
        active = pending
        pending = undefined
        try {
          await router.push(active)
        } catch {
          // The workbench router reports route load failures.
        }
      }
    } catch {
      // The initial navigation failed. The workbench router handles recovery.
    } finally {
      active = undefined
      navigating = false
    }
  }

  function receiveRoute(input: unknown) {
    const route = specRoute(input)
    if (route) pending = route === active ? undefined : route
    void navigate()
  }

  function receive() {
    const input = desktop.__YSS_DESKTOP_SPEC_ROUTE__
    delete desktop.__YSS_DESKTOP_SPEC_ROUTE__
    receiveRoute(input)
  }

  desktop.yssDesktopNavigation?.onSpecNavigation(receiveRoute)
  desktop.addEventListener(navigateEvent, receive)
  receive()
}
