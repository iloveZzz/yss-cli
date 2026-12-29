import type { Router } from 'vue-router'
import { AC_ID_BODY, FR_ID_BODY, normalizeClauseId } from '@yss/protocol/spec-reader'

const launchKey = 'desktopSpecRoute'
const navigateEvent = 'yss:desktop-spec-navigate'
const clauseId = new RegExp('^(?:' + FR_ID_BODY + '|' + AC_ID_BODY + ')(?:\\.\\d+)*$', 'i')
const locationId = (value: string) => value.replace(/^[^.]+/, normalizeClauseId)
const projectId = /^[a-f0-9]{32}$/
const playbookQuestions = new Set(['basis', 'agreement', 'prototype', 'tests'])
const legacyStages = new Set(['research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery'])

export function specRoute(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[#\r\n]/.test(value)) return
  const queryStart = value.indexOf('?')
  const path = queryStart === -1 ? value : value.slice(0, queryStart)
  const query = new URLSearchParams(queryStart === -1 ? '' : value.slice(queryStart))

  if (path === '/specs') {
    // Never forward old operations or filters from a tray notification.
    const safe = new URLSearchParams()
    for (const [key, item] of query) {
      if (key === 'scope' && item === 'all' || key === 'view' && item === 'clauses' ||
          (key === 'q' || key === 'cQ') && item.length <= 1024 ||
          key === 'viewId' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(item) ||
          key === 'activity' && ['active', 'inactive', 'all'].includes(item) ||
          key === 'sourceProblems' && item === 'true' ||
          key === 'sort' && ['updatedDesc', 'titleAsc'].includes(item) ||
          key === 'cInactive' && item === '1' ||
          key === 'cDim' && ['fr', 'ac'].includes(item) ||
          ['project', 'spec', 'cProject', 'cSpec'].includes(key) && projectId.test(item)) safe.append(key, item)
    }
    return safe.size ? path + '?' + safe.toString() : path
  } else if (/^\/specs\/(?:[0-9a-f]{32}|team\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,99})$/.test(path)) {
    const tab = query.getAll('tab')
    const clause = [...new Set(['clause', 'ac', 'fr'].flatMap(key => query.getAll(key)))]
    const safe = new URLSearchParams()
    if (tab.length === 1 && ['clauses', 'playbook'].includes(tab[0]!)) safe.set('tab', tab[0]!)
    if (clause.length === 1 && clauseId.test(clause[0]!)) {
      if (!safe.has('tab')) safe.set('tab', 'clauses')
      safe.set('clause', locationId(clause[0]!))
    }
    if (safe.get('tab') === 'playbook') {
      const stage = query.getAll('stage')
      const question = query.getAll('question')
      if (question.length === 1 && playbookQuestions.has(question[0]!)) safe.set('question', question[0]!)
      else if (stage.length === 1 && legacyStages.has(stage[0]!)) safe.set('stage', stage[0]!)
      const fact = query.getAll('fact')
      if (fact.length === 1 && /^[a-zA-Z0-9_.:-]{1,160}$/.test(fact[0]!)) safe.set('fact', fact[0]!)
    } else if (!safe.has('tab')) {
      const locate = query.getAll('locate')
      if (locate.length === 1 && clauseId.test(locate[0]!)) safe.set('locate', locationId(locate[0]!))
    }
    return safe.size ? path + '?' + safe.toString() : path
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
