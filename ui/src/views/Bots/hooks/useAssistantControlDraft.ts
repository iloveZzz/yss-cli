import { computed, watch, type Ref } from 'vue'
import type { AssistantDelegationPolicy } from '@/services/workbench-delegation'
import type { AssistantGuiControlConfig } from '@/services/workbench-cua'

export type SiteControlInput = { config: AssistantGuiControlConfig; site: string; appId: string; appLabel: string }
export type ControlDraft<T> = { original: string; value: T }
export interface ControlDrafts {
  delegation?: ControlDraft<AssistantDelegationPolicy>
  guiControl?: ControlDraft<SiteControlInput>
}

// The parent owns a separate in-memory draft for each assistant and page.
// An unrelated edit (e.g. memory) can advance the revision without touching
// this policy. Never silently rebase a draft onto a changed policy.
export function useAssistantControlDraft<T>(pending: Ref<ControlDraft<T> | undefined>, options: {
  source: () => unknown
  dirty: Readonly<Ref<boolean>>
  input: () => T
  restore: (value: T) => void
  reset: () => void
}) {
  const original = computed(() => JSON.stringify(options.source() ?? null))
  const conflict = computed(() => !!pending.value && pending.value.original !== original.value)
  watch(original, () => {
    if (pending.value) options.restore(pending.value.value)
    else options.reset()
  }, { immediate: true })
  watch(options.input, value => {
    pending.value = options.dirty.value ? { original: pending.value?.original ?? original.value, value } : undefined
  }, { deep: true })
  function reset() {
    pending.value = undefined
    options.reset()
  }
  return { conflict, reset }
}
