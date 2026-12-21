import type { ExecuteRoundParams } from './round-types.js'

type ExtensionSettings = Pick<ExecuteRoundParams, 'extensionPolicy' | 'extensionSkipReason' | 'workingDir' | 'hasValidCheckout'>
type Scope = Pick<ExecuteRoundParams, 'checkoutRoot' | 'folderScope' | 'accessMode' | 'sandboxMode'> & {
  homeRoot: string | null
  filesOnly: boolean
  controlled: boolean
  independent: boolean
}

/** Extension execution has separate sandbox and directory requirements. */
export function roundExtensions(scope: Scope): ExtensionSettings {
  const { checkoutRoot, homeRoot, folderScope, accessMode, sandboxMode } = scope
  const valid = !!(homeRoot || checkoutRoot && !folderScope?.reason && folderScope?.mode !== 'blocked')
  const workingDir = valid && !scope.filesOnly && sandboxMode !== 'required' && !scope.independent
    ? checkoutRoot ?? homeRoot : null
  const result = (extensionPolicy: ExtensionSettings['extensionPolicy'], extensionSkipReason: string | null) =>
    ({ hasValidCheckout: valid, workingDir, extensionPolicy, extensionSkipReason })
  if (scope.filesOnly || scope.controlled) return result('none', 'controlled_tools_only')
  if (sandboxMode === 'required') return result('none', 'sandbox_mode')
  if (!valid) return result('readonly_only', checkoutRoot ? 'folder_blocked' : 'standalone')
  if (accessMode !== 'fullAccess') return result('readonly_only', accessMode === 'readOnly' ? 'read_only' : 'request_edit')
  if (folderScope?.mode === 'selected') return result('readonly_only', 'restricted_directory')
  return result('full', null)
}
