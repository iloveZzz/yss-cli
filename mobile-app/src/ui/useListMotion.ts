import { nextTick, watch } from 'vue'
import { enter, move, reducedMotion } from './motion'

// Only run for membership/order changes. Stable keys let a row move between sections.
export function useListMotion(keys: () => string, scope: () => string) {
  watch([keys, scope], async ([, nextScope], [, oldScope]) => {
    if (nextScope !== oldScope || document.hidden) return
    const view = document.querySelector<HTMLElement>('.phone:not(.cockpit) main.content')
    if (!view) return
    const positions = () =>
      Array.from(view.querySelectorAll<HTMLElement>('[data-origin]'), (node) => ({
        node,
        key: node.dataset.origin!,
        rect: node.getBoundingClientRect(),
      }))
    const bounds = view.getBoundingClientRect()
    const visible = (rect: DOMRect) => rect.bottom > bounds.top && rect.top < bounds.bottom
    const before = new Map(
      positions()
        .filter((x) => visible(x.rect))
        .map((x) => [x.key, x.rect.top]),
    )
    const top = view.scrollTop
    await nextTick()
    if (!view.isConnected || view.scrollTop !== top) return
    const after = positions()
    let delta = 0
    if (top > 4) {
      const byKey = new Map(after.map((x) => [x.key, x.rect.top]))
      for (const [key, y] of before) {
        if (!byKey.has(key)) continue
        view.scrollTop = top + byKey.get(key)! - y
        delta = view.scrollTop - top
        break
      }
    }
    if (reducedMotion()) return
    for (const { node, key, rect } of after) {
      if (rect.bottom - delta < bounds.top || rect.top - delta > bounds.bottom) continue
      const y = before.get(key)
      if (y == null) enter(node, 0, 8, 180)
      else if (Math.abs(y - rect.top + delta) > 1) {
        const dy = Math.min(70, Math.max(-70, y - rect.top + delta))
        move(node, [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], 235)
      }
    }
  })
}
