import { computed, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { apiRequest, dshWorkbenchView, errorMessage } from './workbench'

const endpoint = '/api/settings/bot-composer'
export const inputDefaults = { append: true, modifier: false }
type Preferences = typeof inputDefaults
export const macKeyboard = /Mac|iPhone|iPad/.test(navigator.platform)
export const modifierLabel = macKeyboard ? '⌘ + Enter' : 'Ctrl + Enter'
export const inputPreferences = shallowRef(inputDefaults)
export const preferencesReady = shallowRef(false)
export const preferenceError = shallowRef('')
export const sendKey = computed(() => inputPreferences.value.modifier ? modifierLabel : 'Enter')
export const savingPreferences = shallowRef(false)
let saved = inputDefaults
let change: Partial<Preferences> | undefined
let failed: Partial<Preferences> | undefined
let generation = 0

async function refresh() {
  if (dshWorkbenchView.value) { preferencesReady.value = true; return }
  if (savingPreferences.value || failed) return
  const id = ++generation
  try {
    const result = await apiRequest<Preferences>(endpoint)
    if (generation !== id) return
    inputPreferences.value = saved = result
    preferenceError.value = ''
    preferencesReady.value = true
  } catch (cause) {
    if (generation === id) preferenceError.value = '读取偏好失败，' + errorMessage(cause)
  }
}

export function useComposerPreferences() {
  void refresh()
  useEventListener(window, 'focus', refresh)
}

// Serialize writes and merge rapid clicks, keeping the last confirmed value for rollback.
export async function setPreferences(patch: Partial<Preferences>) {
  if (!preferencesReady.value || dshWorkbenchView.value) return
  generation++
  preferenceError.value = ''
  failed = undefined
  inputPreferences.value = { ...inputPreferences.value, ...patch }
  change = { ...change, ...patch }
  if (savingPreferences.value) return
  savingPreferences.value = true
  try {
    while (change) {
      const body: Partial<Preferences> = change
      change = undefined
      try {
        saved = await apiRequest<Preferences>(endpoint, { body })
      } catch (cause) {
        if (change) { change = Object.assign({}, body, change); continue }
        failed = body
        preferenceError.value = '偏好未确认保存，' + errorMessage(cause)
        try { saved = await apiRequest<Preferences>(endpoint) } catch { /* Keep the last confirmed values. */ }
      }
      if (!change) inputPreferences.value = saved
    }
  } finally { savingPreferences.value = false }
}
export function retryPreferences() {
  return failed ? setPreferences(failed) : refresh()
}
