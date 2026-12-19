import type { ObjectDirective } from 'vue'
import { layoutRect } from '@/lib/layout-geometry'

// Only the buttons of this list participate. Nested panels, close buttons and
// disabled options must not receive arrow navigation or become the Tab stop.
function ownTabs(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].filter(tab =>
    tab.closest('[role="tablist"]') === list,
  )
}

function enabled(tab: HTMLButtonElement) {
  if (tab.matches(':disabled, [aria-disabled="true"], [data-disabled]')) return false
  // A modal can temporarily hide the whole list. Keep its Tab stop intact.
  const hidden = tab.closest('[hidden], [inert], [aria-hidden="true"]')
  return !hidden || hidden.contains(tab.closest('[role="tablist"]'))
}

// Native Enter/Space confirm the choice. Arrows only move focus.
export function navigateTabs(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const list = event.currentTarget
  if (!(list instanceof HTMLElement) || !(event.target instanceof HTMLButtonElement) || !event.target.matches('[role="tab"]')) return
  const vertical = list.getAttribute('aria-orientation') === 'vertical'
  const forward = vertical ? 'ArrowDown' : 'ArrowRight'
  const backward = vertical ? 'ArrowUp' : 'ArrowLeft'
  if (![forward, backward, 'Home', 'End'].includes(event.key)) return
  const tabs = ownTabs(list).filter(tab => enabled(tab) && tab.getClientRects().length)
  const index = tabs.indexOf(event.target)
  if (index < 0) return
  const rtl = !vertical && getComputedStyle(list).direction === 'rtl'
  const step = (event.key === forward) !== rtl ? 1 : -1
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length
  event.preventDefault()
  const target = tabs[next]!
  target.focus({ preventScroll: true })
  return target
}

function syncStop(list: HTMLElement, focused: EventTarget | null = document.activeElement) {
  const tabs = ownTabs(list)
  const choices = tabs.filter(enabled)
  const stop = choices.find(tab => tab === focused) ?? choices.find(tab => tab.matches('[aria-selected="true"]')) ?? choices[0]
  for (const tab of tabs) {
    const index = tab === stop ? 0 : -1
    if (tab.tabIndex !== index) tab.tabIndex = index
  }
}

function onKeydown(event: KeyboardEvent) {
  const tab = navigateTabs(event)
  const list = event.currentTarget as HTMLElement
  if (!tab || (list.scrollWidth <= list.clientWidth && list.scrollHeight <= list.clientHeight)) return
  const bounds = layoutRect(list)
  const rect = layoutRect(tab)
  list.scrollBy({
    left: Math.min(0, rect.left - bounds.left) || Math.max(0, rect.right - bounds.right),
    top: Math.min(0, rect.top - bounds.top) || Math.max(0, rect.bottom - bounds.bottom),
    behavior: 'instant',
  })
}

function onFocus(event: FocusEvent) {
  syncStop(event.currentTarget as HTMLElement, event.type === 'focusin' ? event.target : event.relatedTarget)
}

export const vManualTabs: ObjectDirective<HTMLElement> = {
  mounted(list) {
    syncStop(list)
    list.addEventListener('keydown', onKeydown)
    list.addEventListener('focusin', onFocus)
    list.addEventListener('focusout', onFocus)
  },
  updated(list) { syncStop(list) },
  beforeUnmount(list) {
    list.removeEventListener('keydown', onKeydown)
    list.removeEventListener('focusin', onFocus)
    list.removeEventListener('focusout', onFocus)
  },
}
