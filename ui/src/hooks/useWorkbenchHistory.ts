import { onMounted, onUnmounted, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { isMacPlatform } from '@/services/desktop-window'

interface RouterHistoryState {
  back?: string | null
  forward?: string | null
  position?: number
}

function readHistoryState(): RouterHistoryState {
  if (typeof window === 'undefined') return {}
  const state = window.history.state
  return state && typeof state === 'object' ? (state as RouterHistoryState) : {}
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function useWorkbenchHistory() {
  const router = useRouter()
  const initialPos = typeof readHistoryState().position === 'number' ? readHistoryState().position! : 0
  let sessionMinPosition = initialPos

  const canGoBack = shallowRef(false)
  const canGoForward = shallowRef(false)

  function syncHistoryState() {
    const state = readHistoryState()
    const pos = typeof state.position === 'number' ? state.position : 0
    if (pos < sessionMinPosition) sessionMinPosition = pos
    canGoBack.value = Boolean(state.back) && pos > sessionMinPosition
    canGoForward.value = Boolean(state.forward)
  }

  function goBack() {
    if (!canGoBack.value) return
    router.back()
  }

  function goForward() {
    if (!canGoForward.value) return
    router.forward()
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || isEditableTarget(event.target)) return
    if (document.querySelector('[role="dialog"][data-state="open"]')) return
    const isBack = isMacPlatform
      ? (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === '[')
      : (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowLeft')
    const isForward = isMacPlatform
      ? (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === ']')
      : (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowRight')
    if (isBack && canGoBack.value) {
      event.preventDefault()
      goBack()
    } else if (isForward && canGoForward.value) {
      event.preventDefault()
      goForward()
    }
  }

  const removeAfterEach = router.afterEach(() => {
    syncHistoryState()
  })

  onMounted(() => {
    syncHistoryState()
    window.addEventListener('popstate', syncHistoryState)
    window.addEventListener('keydown', onKeydown)
  })

  onUnmounted(() => {
    removeAfterEach()
    window.removeEventListener('popstate', syncHistoryState)
    window.removeEventListener('keydown', onKeydown)
  })

  return {
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  }
}
