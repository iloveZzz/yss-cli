import { computed } from 'vue'
import { desktopPlatform, manageDesktopExtensions } from '@/services/desktop-window'
import { dshWorkbenchView, expired } from '@/services/workbench'
import { nodeSession } from '@/services/workbench-session-info'
import type { GuiRuntimeStatus } from '@/services/workbench-cua'
import type { ExtensionId } from './api'

export const extensionHost = !!manageDesktopExtensions && desktopPlatform === 'darwin'
export const canOpenExtensions = computed(() => extensionHost && !expired.value && !dshWorkbenchView.value)
export function needsDriver(status?: GuiRuntimeStatus | null) {
  return !!status && status.isDesktopHost && !status.ready && (!status.installed ||
    (!!status.version && status.issues.some(issue => issue.code === 'DRIVER_VERSION_INCOMPATIBLE')))
}

// Skip automatic prompts after the first attempt. The explicit install button remains available.
const prompted = new Set<string>()
export function shouldOfferExtension(component: ExtensionId) {
  if (!canOpenExtensions.value) return false
  const key = 'yss:extension-offer:' + (nodeSession.value?.databaseId ?? 'local') + ':' + component
  if (prompted.has(key)) return false
  prompted.add(key)
  try {
    if (localStorage.getItem(key)) return false
    localStorage.setItem(key, '1')
  } catch { /* In a storage-restricted window, remember the choice for this session. */ }
  return true
}
