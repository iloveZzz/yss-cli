import { computed, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import {
  defaultWorkQuery,
  type WorkQuery,
  type SavedView
} from '@/services/workbench'
import { decodeWorkQuery, encodeWorkQuery, savedSpecQuery } from '@/domains/spec'
export function useSpecFilters() {
  const route = useRoute()
  const router = useRouter()
  const state = shallowRef(decodeWorkQuery(route.query))
  const { catalog } = useWorkbenchCatalog()
  let navigation = 0
  let pending = false
  const filters = computed(() => state.value.query)
  const viewId = computed(() => state.value.viewId)
  const savedViewOnly = computed(() => !!viewId.value &&
    !['q', 'project', 'spec', 'activity', 'sourceProblems', 'sort'].some(key => key in route.query))
  watch(
    () => route.query,
    (query) => {
      if (!pending) state.value = decodeWorkQuery(query)
    }
  )
  function navigate(next: typeof state.value) {
    // 连续操作合并到即时状态，不等待上一轮路由写入。
    state.value = next
    pending = true
    const own = ++navigation
    void router
      .replace({ query: { ...encodeWorkQuery(next.query, next.viewId), scope: route.query.scope === 'all' ? 'all' : undefined } })
      .finally(() => {
        if (own !== navigation) return
        pending = false
        state.value = decodeWorkQuery(route.query)
      })
  }
  function update(patch: Partial<WorkQuery>) {
    const next: WorkQuery = { ...filters.value, ...patch, entity: 'spec' }
    navigate({ ...state.value, query: next })
  }
  watch(
    [viewId, catalog, savedViewOnly],
    ([id, current, restore]) => {
      if (!id || !current || pending || !restore) return
      const view = current.savedViews.find(item => item.id === id)
      // Never expand an unavailable saved view to a query for every project.
      if (view?.query.entity === 'spec') apply(view)
    },
    { immediate: true }
  )
  function apply(view: SavedView) {
    if (view.query.entity === 'spec')
      navigate({ query: savedSpecQuery(view), viewId: view.id })
  }
  function toggle(
    key: 'projectIds',
    value: string,
    checked: boolean
  ) {
    const selected = filters.value[key]
    update({
      [key]: checked
        ? [...new Set([...selected, value])]
        : selected.filter((item) => item !== value)
    })
  }
  function clear() {
    navigate({
      query: { ...defaultWorkQuery(), sort: filters.value.sort }
    })
  }
  function detachView() {
    navigate({ ...state.value, viewId: undefined })
  }
  return { filters, viewId, savedViewOnly, update, toggle, apply, clear, detachView }
}
