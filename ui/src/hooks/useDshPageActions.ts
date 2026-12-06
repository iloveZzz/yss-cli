import { computed, inject, onScopeDispose, provide, shallowRef, watch, type InjectionKey } from 'vue'
import { useRoute } from 'vue-router'
import { dshWorkbenchPanel, expired } from '@/services/workbench'
import type { DshToolbarAction, DshToolbarState } from '@/services/dsh-toolbar-model'

interface PageAction extends DshToolbarAction {
  run: () => unknown
}

interface PageActions {
  record: ReturnType<typeof useRoute>['matched'][number] | undefined
  actions: () => PageAction[]
}

const key: InjectionKey<{
  page: ReturnType<typeof shallowRef<PageActions | undefined>>
  attached: ReturnType<typeof shallowRef<boolean>>
}> = Symbol('dsh-page-actions')

function hasModal() {
  return !!document.querySelector(':modal, :is([role="dialog"], [role="alertdialog"])[data-state="open"]')
}

export function provideDshPageActions(available: () => boolean) {
  if (!dshWorkbenchPanel.value) return
  const route = useRoute()
  const page = shallowRef<PageActions>()
  const attached = shallowRef(false)
  const blocked = shallowRef(false)
  const changed = new EventTarget()
  let revision = 0
  const actions = computed(() =>
    available() && !expired.value && page.value?.record === route.matched.at(-1)
      ? page.value?.actions() ?? []
      : []
  )
  const listed = computed(() => actions.value.map(({ id, label, primary, disabled, focusContent, checkout }) =>
    ({ id, label, primary, disabled, focusContent, checkout }))
  )
  watch([() => route.fullPath, page, blocked, expired, () => JSON.stringify(listed.value)], () => {
    revision++
    changed.dispatchEvent(new Event('change'))
  }, { flush: 'sync' })
  provide(key, { page, attached })

  const observer = new MutationObserver(() => { blocked.value = hasModal() })
  function snapshot(): DshToolbarState {
    return {
      revision,
      page: route.path,
      blocked: blocked.value,
      expired: expired.value,
      actions: listed.value
    }
  }
  let running = false
  const toolbar = {
    read(after: number | null) {
      if (!attached.value) {
        blocked.value = hasModal()
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'open'] })
        attached.value = true
      }
      if (after !== revision) return snapshot()
      return new Promise<DshToolbarState>((resolve) => {
        changed.addEventListener('change', () => resolve(snapshot()), { once: true })
      })
    },
    async invoke(expected: number, id: string) {
      if (running || expected !== revision || expired.value || hasModal()) return false
      const action = actions.value.find(item => item.id === id)
      if (!action || action.disabled) return false
      running = true
      try {
        await action.run()
        return true
      } finally {
        running = false
      }
    }
  }
  const guest = window as Window & { __yssPaneToolbar?: typeof toolbar }
  guest.__yssPaneToolbar = toolbar
  window.dispatchEvent(new Event('yss-pane-toolbar-ready'))
  onScopeDispose(() => {
    delete guest.__yssPaneToolbar
    observer.disconnect()
  })
}

export function useDshPageActions(actions: () => PageAction[]) {
  const toolbar = inject(key, undefined)
  const route = useRoute()
  const owner = { record: route.matched.at(-1), actions }
  if (toolbar) {
    toolbar.page.value = owner
    onScopeDispose(() => {
      if (toolbar.page.value === owner) toolbar.page.value = undefined
    })
  }
  return computed(() => !!toolbar?.attached.value && toolbar.page.value === owner)
}
