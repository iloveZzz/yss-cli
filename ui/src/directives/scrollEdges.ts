import type { Directive, DirectiveBinding } from 'vue'
import { layoutRect } from '@/lib/layout-geometry'

export interface ScrollEdgesOptions {
  /** Also sync `data-scroll-*` attributes onto the parent frame element (or explicit target). */
  frame?: boolean | HTMLElement | null
  /** Pixel tolerance before considering an edge scrollable. */
  threshold?: number
}

const EDGE_ATTRS = ['data-scroll-top', 'data-scroll-bottom', 'data-scroll-left', 'data-scroll-right'] as const

type CleanupFn = () => void
const cleanups = new WeakMap<HTMLElement, CleanupFn>()

// History and deep links can select an offscreen tab without moving focus.
// Scroll this strip only, never its page or the surrounding dialog.
function revealTab(strip: HTMLElement, selectionChanged = false) {
  const focused = strip.querySelector<HTMLElement>(':scope > [role="tab"]:focus-visible')
  const selected = strip.querySelector<HTMLElement>(':scope > [role="tab"][aria-selected="true"]')
  // Keep keyboard focus with Back/Forward, but let arrows explore unselected tabs.
  if (selectionChanged && focused && selected && focused !== selected) {
    selected.focus({ preventScroll: true })
  }
  if (strip.scrollWidth <= strip.clientWidth) return
  const tab = selectionChanged ? selected : focused ?? selected
  if (!tab) return
  const bounds = layoutRect(strip)
  const item = layoutRect(tab)
  const inset = Math.min(16, Math.max(0, (strip.clientWidth - item.width) / 2))
  const left = item.left - bounds.left - inset
  const right = item.right - bounds.right + inset
  if (left < 0 || right > 0) strip.scrollBy({ left: left < 0 ? left : right, behavior: 'instant' })
}

function setEdgeAttr(el: HTMLElement, attr: (typeof EDGE_ATTRS)[number], active: boolean) {
  if (active) el.setAttribute(attr, 'true')
  else el.removeAttribute(attr)
}

function resolveFrame(el: HTMLElement, binding: DirectiveBinding<boolean | ScrollEdgesOptions | undefined>): HTMLElement | null {
  if (binding.modifiers.frame) return el.parentElement
  if (typeof binding.value === 'object' && binding.value !== null) {
    if (binding.value.frame === true) return el.parentElement
    if (binding.value.frame instanceof HTMLElement) return binding.value.frame
  }
  return null
}

function resolveThreshold(binding: DirectiveBinding<boolean | ScrollEdgesOptions | undefined>): number {
  if (typeof binding.value === 'object' && binding.value !== null && typeof binding.value.threshold === 'number') {
    return binding.value.threshold
  }
  return 2
}

function mountEdges(el: HTMLElement, binding: DirectiveBinding<boolean | ScrollEdgesOptions | undefined>) {
  cleanups.get(el)?.()
  if (binding.value === false) return

  let frameEl = resolveFrame(el, binding)
  const threshold = resolveThreshold(binding)
  const syncTab = () => {
    if (binding.modifiers.tabs) revealTab(el)
  }
  let rafId = 0

  const measure = () => {
    rafId = 0
    const top = el.scrollTop > threshold
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - threshold
    const left = el.scrollLeft > threshold
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - threshold

    setEdgeAttr(el, 'data-scroll-top', top)
    setEdgeAttr(el, 'data-scroll-bottom', bottom)
    setEdgeAttr(el, 'data-scroll-left', left)
    setEdgeAttr(el, 'data-scroll-right', right)

    if (!frameEl && binding.modifiers.frame) frameEl = el.parentElement
    if (frameEl) {
      setEdgeAttr(frameEl, 'data-scroll-top', top)
      setEdgeAttr(frameEl, 'data-scroll-bottom', bottom)
      setEdgeAttr(frameEl, 'data-scroll-left', left)
      setEdgeAttr(frameEl, 'data-scroll-right', right)
    }
  }

  const scheduleMeasure = () => {
    if (!rafId) rafId = window.requestAnimationFrame(measure)
  }

  el.addEventListener('scroll', scheduleMeasure, { passive: true })
  if (binding.modifiers.tabs) el.addEventListener('focusin', syncTab)

  let ro: ResizeObserver | undefined
  let observedChild: Element | null = null
  const syncChildObserve = () => {
    if (!ro) return
    const nextChild = el.firstElementChild
    if (observedChild && observedChild !== nextChild) ro.unobserve(observedChild)
    if (nextChild && observedChild !== nextChild) ro.observe(nextChild)
    observedChild = nextChild
  }

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      syncChildObserve()
      syncTab()
      scheduleMeasure()
    })
    ro.observe(el)
    syncChildObserve()
  }

  let mo: MutationObserver | undefined
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver((records) => {
      syncChildObserve()
      if (binding.modifiers.tabs) revealTab(el, records.some((r) => r.attributeName === 'aria-selected'))
      scheduleMeasure()
    })
    mo.observe(el, binding.modifiers.tabs
      ? { childList: true, subtree: true, attributeFilter: ['aria-selected'] }
      : { childList: true })
  }

  syncTab()
  measure()

  cleanups.set(el, () => {
    el.removeEventListener('scroll', scheduleMeasure)
    el.removeEventListener('focusin', syncTab)
    ro?.disconnect()
    mo?.disconnect()
    if (rafId) window.cancelAnimationFrame(rafId)
    for (const attr of EDGE_ATTRS) {
      el.removeAttribute(attr)
      frameEl?.removeAttribute(attr)
    }
    cleanups.delete(el)
  })
}

export const vScrollEdges: Directive<HTMLElement, boolean | ScrollEdgesOptions | undefined> = {
  mounted(el, binding) {
    mountEdges(el, binding)
  },
  updated(el, binding) {
    if (binding.value !== binding.oldValue) {
      mountEdges(el, binding)
    }
  },
  beforeUnmount(el) {
    cleanups.get(el)?.()
  },
}

declare module 'vue' {
  export interface GlobalDirectives {
    vScrollEdges: typeof vScrollEdges
  }
}
