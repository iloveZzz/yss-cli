import { onBeforeUnmount } from 'vue'
import { layoutZoom } from '@/lib/layout-geometry'

export function useGlassHighlight(enabled: () => boolean) {
  let surface: HTMLElement | null = null
  let pointerX = 0
  let frame = 0

  function clearGlassHighlight() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    surface?.removeAttribute('data-glass-lit')
    surface = null
  }

  function paintHighlight() {
    frame = 0
    if (!surface?.isConnected) {
      clearGlassHighlight()
      return
    }
    const bounds = surface.getBoundingClientRect()
    const width = Math.min(bounds.width * .66, 288)
    const left = Math.max(0, Math.min(bounds.width - width, pointerX - bounds.left - width / 2))
    const zoom = layoutZoom(surface)
    surface.style.setProperty('--glass-light-width', `${width / zoom}px`)
    surface.style.setProperty('--glass-light-offset', `${left / zoom}px`)
    if (!surface.hasAttribute('data-glass-lit')) surface.setAttribute('data-glass-lit', '')
  }

  function moveGlassHighlight(event: PointerEvent) {
    if (!enabled() || event.pointerType !== 'mouse' || !(event.target instanceof Element)) return
    const next = event.target.closest<HTMLElement>('[data-glass-surface]')
    if (next !== surface) {
      clearGlassHighlight()
      surface = next
    }
    if (!surface) return
    pointerX = event.clientX
    if (!frame) frame = requestAnimationFrame(paintHighlight)
  }

  onBeforeUnmount(clearGlassHighlight)
  return { moveGlassHighlight, clearGlassHighlight }
}
