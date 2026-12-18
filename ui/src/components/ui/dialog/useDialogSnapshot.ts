import { shallowRef, watch } from 'vue'

// Closing a data-driven dialog clears its selection immediately. Keep the last
// rendered value only until Reka releases the panel and restores focus.
export function useDialogSnapshot<T>(read: () => T | null | undefined) {
  const displayed = shallowRef<T>()
  watch(read, value => {
    if (value != null) displayed.value = value
  }, { immediate: true })
  function release() {
    if (read() == null) displayed.value = undefined
  }
  return { displayed, release }
}
