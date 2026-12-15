import { nextTick, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useRoute, useRouter, type Router } from 'vue-router'

interface Reading {
  path: string
  specPath: string
  rule: string
  expanded: string
  all: boolean
  more: boolean
  listTop: number
  detailTop: number
}

// 仅保存本窗口最近一次规则阅读位置，不缓存条款或证据。
const readings = new WeakMap<Router, Reading>()

export function useFrReading(
  rule: Readonly<Ref<string>>,
  list: Readonly<Ref<HTMLElement | null>>,
  detail: Readonly<Ref<HTMLElement | null>>,
  more: Ref<boolean>,
  selected: Ref<string>,
) {
  const router = useRouter()
  const route = useRoute()
  const expanded = shallowRef('')
  const all = shallowRef(false)
  const returnRule = shallowRef('')
  const stop = router.beforeEach((to, from) => {
    if (!rule.value || (to.path === from.path && to.query.tab === from.query.tab && to.query.cView !== 'ac' && to.query.cScope !== 'adopted')) return
    readings.set(router, {
      path: from.fullPath, specPath: from.path, rule: rule.value, expanded: expanded.value, all: all.value, more: more.value,
      listTop: list.value?.scrollTop ?? 0, detailTop: detail.value?.scrollTop ?? 0,
    })
  })
  onScopeDispose(stop)

  watch([rule, () => route.fullPath], async () => {
    const saved = readings.get(router)
    returnRule.value = saved && route.path === saved.specPath && router.options.history.state.back === saved.path ? saved.rule : ''
    expanded.value = ''
    all.value = false
    if (!saved || route.fullPath !== saved.path || !rule.value) return
    if (saved.rule !== rule.value) {
      if (selected.value !== saved.rule) selected.value = saved.rule
      return
    }
    readings.delete(router)
    expanded.value = saved.expanded
    all.value = saved.all
    more.value = saved.more
    await nextTick()
    if (route.fullPath !== saved.path) return
    if (list.value) list.value.scrollTop = saved.listTop
    if (detail.value) detail.value.scrollTop = saved.detailTop
  }, { immediate: true, flush: 'post' })

  return { expanded, all, returnRule }
}
