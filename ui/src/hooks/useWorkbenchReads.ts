import { inject, onScopeDispose, provide, shallowReadonly, shallowRef, type InjectionKey, type Ref, type ShallowRef } from 'vue'
import { ApiError, errorMessage, expired } from '@/services/workbench'
import { loadWorkbenchCatalog, type WorkbenchCatalog } from '@/services/workbench-read'

const catalog = shallowRef<WorkbenchCatalog>()
const catalogLoading = shallowRef(false)
const catalogError = shallowRef('')
let catalogRequest: Promise<boolean> | undefined
let catalogController: AbortController | undefined
export const directoryGeneration = shallowRef(0)

export function clearWorkbenchCatalog() {
  catalogController?.abort()
  catalogController = undefined
  catalogRequest = undefined
  catalog.value = undefined
  catalogError.value = ''
  catalogLoading.value = false
  directoryGeneration.value++
}

function refreshCatalog(minimumRevision?: number): Promise<boolean> {
  if (expired.value) return Promise.resolve(false)
  if (catalogRequest) {
    return minimumRevision === undefined ? catalogRequest : catalogRequest.then((ok) =>
      ok && (catalog.value?.revision ?? -1) < minimumRevision ? refreshCatalog() : ok
    )
  }
  catalogLoading.value = true
  const controller = new AbortController()
  catalogController = controller
  catalogRequest = loadWorkbenchCatalog(controller.signal)
    .then((next) => {
      if (controller.signal.aborted || expired.value) return false
      catalog.value = next
      catalogError.value = ''
      return true
    })
    .catch((cause) => {
      if (controller.signal.aborted) return false
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) catalog.value = undefined
      catalogError.value = errorMessage(cause)
      return false
    })
    .finally(() => {
      if (catalogController !== controller) return
      catalogController = undefined
      catalogRequest = undefined
      catalogLoading.value = false
    })
  return catalogRequest
}

export function useWorkbenchCatalog() {
  return {
    catalog: shallowReadonly(catalog),
    catalogLoading: shallowReadonly(catalogLoading),
    catalogError: shallowReadonly(catalogError),
    refreshCatalog
  }
}

interface RouteReads {
  sync?: boolean
  busy: Readonly<Ref<boolean>>
  readAt: Readonly<Ref<string | undefined>>
  refresh: () => Promise<unknown>
}

interface WorkbenchRefreshAction {
  busy: Readonly<Ref<boolean>>
  disabled: Readonly<Ref<boolean>>
  refresh: () => Promise<void>
}

const routeReadsKey: InjectionKey<ShallowRef<RouteReads | undefined>> = Symbol('workbench route reads')
const refreshActionKey: InjectionKey<WorkbenchRefreshAction> = Symbol('workbench refresh action')

export function provideWorkbenchRefreshAction(action: WorkbenchRefreshAction) {
  provide(refreshActionKey, action)
}

export function useWorkbenchRefreshAction() {
  return inject(refreshActionKey)!
}

export function provideWorkbenchRouteReads() {
  const routeReads = shallowRef<RouteReads>()
  provide(routeReadsKey, routeReads)
  return routeReads
}

export function registerWorkbenchRouteReads(reads: RouteReads) {
  const routeReads = inject(routeReadsKey)
  if (!routeReads) return
  routeReads.value = reads
  onScopeDispose(() => {
    if (routeReads.value === reads) routeReads.value = undefined
  })
}
