import { onBeforeUnmount, onMounted, watch, nextTick, type Ref } from 'vue'
import { feedback } from '@/native/feedback'
import { cancelMotion, enter, glide, move, spring } from './motion'
import { attachBackGesture } from './backGesture'

type Location = {
  list: string
  tab: number
  scope: number
  detail: string
}

export function useNavigationMotion(
  phone: Ref<HTMLElement | undefined>,
  scroll: Ref<HTMLElement | undefined>,
  location: Ref<Location>,
  locked: Ref<boolean>,
  ios: boolean,
  back: () => void,
) {
  const offsets = new Map<string, number>()
  let source: { key: string; rect: DOMRect; list: string; at: number } | undefined
  let release: (() => void) | undefined
  function reset() {
    source = undefined
    cancelMotion()
  }
  function visibility() {
    if (document.hidden) reset()
  }
  watch(
    locked,
    (value) => {
      if (value) reset()
    },
    { flush: 'sync' },
  )
  function capture(event: MouseEvent) {
    const node = (event.target as Element).closest<HTMLButtonElement>('button:enabled')
    if (!node) return
    if (node.matches('.seg [aria-pressed="false"], nav button:not([aria-current])')) feedback('selection')
    const key = node.dataset.origin
    if (!key || location.value.detail) return
    source = { key, rect: node.getBoundingClientRect(), list: location.value.list, at: performance.now() }
  }
  watch(location, async (to, from) => {
    if (locked.value || (to.list === from.list && to.detail === from.detail)) return
    if (scroll.value && !from.detail) offsets.set(from.list, scroll.value.scrollTop)
    await nextTick()
    const root = phone.value
    if (!root || locked.value || location.value.list !== to.list || location.value.detail !== to.detail)
      return
    // End a previous interactive slide before setting the next route's geometry.
    root.dispatchEvent(new Event('yss-cancel-motion', { bubbles: true }))
    root
      .getAnimations?.()
      .find((a) => a.id === 'yss-feedback')
      ?.cancel()
    if (to.detail) {
      const anchor =
        source &&
        source.list === from.list &&
        performance.now() - source.at < 1500 &&
        !from.detail &&
        to.detail !== 'notice'
          ? source
          : undefined
      source = anchor
      const surface = root.querySelector('.scroll-window, .receipt-page')
      if (!anchor) {
        enter(surface, 24, 0, 260)
        return
      }
      const rect = anchor.rect
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      // Scale around the actual card, keeping the safe-area and the active controls intact.
      const origin = x + 'px ' + y + 'px'
      move(
        root,
        [
          { transformOrigin: origin, transform: 'scale(.86)', borderRadius: '36px', opacity: 0.25 },
          { transformOrigin: origin, transform: 'scale(1)', borderRadius: '0px', opacity: 1 },
        ],
        320,
        0,
        spring,
      )
      return
    }
    const view = scroll.value
    if (!view) return
    view.scrollTop = offsets.get(to.list) ?? 0
    if (from.detail) {
      const trigger =
        source?.list === to.list
          ? Array.from(view.querySelectorAll<HTMLElement>('[data-origin]')).find(
              (n) => n.dataset.origin === source?.key,
            )
          : null
      source = undefined
      const rect = trigger?.getBoundingClientRect()
      const visible =
        rect &&
        rect.top >= view.getBoundingClientRect().top &&
        rect.bottom <= (root.querySelector('nav')?.getBoundingClientRect().top ?? innerHeight)
      ;(visible ? trigger! : view).focus({ preventScroll: true })
      enter(view.parentElement, -18, 0, 280)
      if (trigger && visible)
        move(
          trigger,
          [
            { transform: 'scale(1.025)', backgroundColor: 'var(--wash)' },
            { transform: 'none', backgroundColor: 'transparent' },
          ],
          280,
        )
    } else {
      const direction = Math.sign(to.tab - from.tab || to.scope - from.scope || 1)
      enter(view.parentElement, 14 * direction, 0, 235)
      if (to.tab !== from.tab) enter(root.querySelector('.page-title h2'), 8 * direction, 0, 180)
    }
  })
  onMounted(() => {
    document.addEventListener('visibilitychange', visibility)
    if (ios && phone.value)
      release = attachBackGesture(phone.value, () => !!location.value.detail && !locked.value, back)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', visibility)
    release?.()
  })
  function scrollToTop() {
    if (scroll.value) glide(scroll.value, 0)
  }
  return { capture, scrollToTop }
}
