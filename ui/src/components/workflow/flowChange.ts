import type { ObjectDirective } from 'vue'
import { layoutZoom } from '../../lib/layout-geometry'

type Mark = { element: HTMLElement; stage: string; box?: DOMRect; focus?: string }
type Change = { key: string; stage: string; from: Mark; to: Mark }
type Scope = {
  cached?: Map<string, Mark>
  active: Map<HTMLElement, Animation>
  stop: () => void
}

const scopes = new WeakMap<HTMLElement, Scope>()
const reduce = () => document.documentElement.hasAttribute('data-reduced') ||
  matchMedia('(prefers-reduced-motion: reduce)').matches

function read(root: HTMLElement, measure: boolean) {
  const rows = new Map<string, Mark>()
  const repeated = new Set<string>()
  for (const element of root.querySelectorAll<HTMLElement>('[data-flow-id][data-flow-stage]')) {
    const { flowId: key, flowStage: stage } = element.dataset
    if (!key || !stage || element.closest('[hidden], [inert], [aria-hidden=true]')) continue
    if (rows.has(key)) repeated.add(key)
    if (repeated.has(key)) continue
    const active = element.contains(document.activeElement) ? document.activeElement : undefined
    const focus = active?.getAttribute('data-flow-action') ?? active?.id ?? undefined
    rows.set(key, { element, stage, focus, box: measure ? element.getBoundingClientRect() : undefined })
  }
  for (const key of repeated) rows.delete(key)
  return rows
}

function visible(box: DOMRect) {
  return box.height > 0 && box.width > 0 && box.bottom > 0 && box.top < innerHeight &&
    box.right > 0 && box.left < innerWidth
}

function applyChanges(root: HTMLElement, scope: Scope, before: Map<string, Mark>) {
  const changes: Change[] = []
  for (const [key, to] of read(root, false)) {
    const from = before.get(key)
    if (from && from.stage !== to.stage) changes.push({ key, stage: to.stage, from, to })
  }
  const reduced = reduce()
  const moves = changes.map(change => ({ ...change, box: change.to.element.getBoundingClientRect() }))
  for (const { from, to, box } of moves) {
    const el = to.element
    if (from.focus !== undefined && document.activeElement === document.body) {
      const target = Array.from(el.querySelectorAll<HTMLElement>('button, a, [tabindex]')).find(child =>
        from.focus && (child.id === from.focus || child.dataset.flowAction === from.focus))
      ;(target ?? el.querySelector<HTMLElement>('button, a'))?.focus({ preventScroll: true })
    }
    if (!visible(box) || document.hidden || reduced || !el.animate || !from.box) continue
    const dx = from.box.x - box.x
    const dy = from.box.y - box.y
    // The exact same record crossed lanes. Never animate a filter result,
    // an initial load or a different actor's similarly named record.
    const travel = moves.length <= 3 && visible(from.box) && Math.abs(dy) < innerHeight * .75 &&
      !el.closest('[data-flow-contained]') && (Math.abs(dx) > 3 || Math.abs(dy) > 3)
    // Rects above are viewport pixels. Transforms use the target's CSS pixels.
    const scale = travel ? layoutZoom(el) : 1
    const start = travel ? `translate(${dx / scale}px, ${dy / scale}px)` : 'none'
    const animation = el.animate([
      { transform: start, outlineColor: 'transparent', zIndex: 2 },
      { transform: 'none', outlineColor: 'var(--flow-highlight, var(--workbench-action, #187253))', offset: .57, zIndex: 2 },
      { transform: 'none', outlineColor: 'transparent', zIndex: 2 },
    ], { duration: travel ? 640 : 460, easing: 'cubic-bezier(.32,.72,.25,1)' })
    scope.active.set(el, animation)
    animation.onfinish = animation.oncancel = () => {
      if (scope.active.get(el) === animation) scope.active.delete(el)
    }
  }
}

// Feed the directive a compact status signature. No per-frame loops and no
// layout reads on message streaming, elapsed time ticks or unchanged polling.
export const vFlowChange: ObjectDirective<HTMLElement, string> = {
  mounted(root) {
    const active = new Map<HTMLElement, Animation>()
    function cancel() {
      for (const animation of active.values()) animation.cancel()
      active.clear()
    }
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    media.addEventListener('change', cancel)
    document.addEventListener('visibilitychange', cancel)
    const observer = new MutationObserver(cancel)
    observer.observe(document.documentElement, { attributeFilter: ['data-reduced'], attributes: true })
    scopes.set(root, { active, stop() {
      cancel()
      observer.disconnect()
      media.removeEventListener('change', cancel)
      document.removeEventListener('visibilitychange', cancel)
    } })
  },
  beforeUpdate(root, { value, oldValue }) {
    const scope = scopes.get(root)
    if (!scope || value === oldValue || document.hidden) return
    scope.cached = read(root, !reduce())
    for (const a of scope.active.values()) a.cancel()
  },
  updated(root) {
    const scope = scopes.get(root)
    if (!scope?.cached) return
    const before = scope.cached
    scope.cached = undefined
    applyChanges(root, scope, before)
  },
  beforeUnmount(root) {
    scopes.get(root)?.stop()
    scopes.delete(root)
  },
}
