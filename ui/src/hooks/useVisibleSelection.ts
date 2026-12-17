import { computed, type Ref } from 'vue'

/** Snapshot the actionable IDs before toggling, including in the "only selected" view. */
export function useVisibleSelection(selection: Ref<string[]>, actionable: () => string[]) {
  const visible = computed(actionable)
  const count = computed(() => {
    const selected = new Set(selection.value)
    return visible.value.filter(id => selected.has(id)).length
  })
  const all = computed(() => visible.value.length > 0 && count.value === visible.value.length)
  const partial = computed(() => count.value > 0 && !all.value)
  function toggle() {
    const selected = new Set(selection.value)
    const clear = all.value
    for (const id of visible.value) {
      if (clear) selected.delete(id)
      else selected.add(id)
    }
    selection.value = [...selected]
  }
  return { all, partial, toggle, disabled: computed(() => !visible.value.length) }
}
