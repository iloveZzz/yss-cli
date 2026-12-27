import { computed, shallowReadonly, shallowRef } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { dshReadOnlyView, errorFeedback, expired, type ErrorFeedback } from '@/services/workbench'
import { getHomes, removeHome, type HomeImport } from '@/services/workbench-engineering'

const savedHomeId = useLocalStorage('yss:workbench:home', '', { writeDefaults: false })
const selectedHomeId = computed(() => dshReadOnlyView.value ? '' : savedHomeId.value)
const homes = shallowRef<HomeImport[]>()
const loading = shallowRef(false)
const error = shallowRef<ErrorFeedback>()
let controller: AbortController | undefined

export function homeName(home: { root: string; name?: string | null }) {
  return home.name || home.root.split(/[/\\]/).filter(Boolean).at(-1) || home.root
}

export function homeManagementLink(id?: string, agentReturn?: string) {
  return { path: '/settings', query: { section: 'homes', home: id, agentReturn }, hash: '#home-heading' }
}

const activeHome = computed(() => homes.value?.find(home => home.id === selectedHomeId.value))
const homeProjectIds = computed(() => selectedHomeId.value ? activeHome.value?.projectIds ?? [] : undefined)
// Include saved bindings for diagnostics only. The service revalidates the checkout before scanning.
const homeSyncIds = computed(() => [...new Set([
  ...homeProjectIds.value ?? [],
  ...activeHome.value?.bindings?.flatMap(entry => entry.projectId ? [entry.projectId] : []) ?? []
])])
const homeLabel = computed(() => activeHome.value ? homeName(activeHome.value) : selectedHomeId.value ? '产品 Home' : '')
const homeIssue = computed(() => {
  if (!selectedHomeId.value) return ''
  if (error.value) return '产品 Home 读取失败'
  if (!homes.value) return ''
  if (!activeHome.value) return '当前 Home 无法找到'
  if (activeHome.value.sourceError) return '地图无法读取'
  if (activeHome.value.stale) return '地图待核对'
  return ''
})

async function refreshHomes() {
  if (expired.value || dshReadOnlyView.value) return
  controller?.abort()
  const request = new AbortController()
  controller = request
  loading.value = true
  try {
    const result = await getHomes(request.signal)
    if (controller !== request) return
    homes.value = result.homes
    error.value = undefined
  } catch (cause) {
    if (controller === request) error.value = errorFeedback(cause)
  } finally {
    if (controller === request) {
      controller = undefined
      loading.value = false
    }
  }
}

async function removeRegistration(id: string, revision: string) {
  await removeHome(id, revision)
  // Discard older list requests and clear this scope even if the follow-up read fails.
  controller?.abort()
  if (savedHomeId.value === id) savedHomeId.value = ''
  homes.value = homes.value?.filter(home => home.id !== id)
  await refreshHomes()
}

export function useWorkbenchHomes() {
  function selectHome(id: string) {
    if (!dshReadOnlyView.value && (!id || homes.value?.some(home => home.id === id))) savedHomeId.value = id
  }

  return {
    selectedHomeId: shallowReadonly(selectedHomeId), homes: shallowReadonly(homes),
    loading: shallowReadonly(loading), error: shallowReadonly(error),
    activeHome, homeLabel, homeIssue, homeProjectIds, homeSyncIds, refreshHomes, selectHome, removeRegistration
  }
}
