/**
 * Pure TypeScript shared contract for DSH Toolbar actions and state.
 * Consumed by `ui/` and `plugins/dsh-workbench/` via `import type` (zero runtime dependencies).
 */

export interface DshToolbarAction {
  id: string
  label: string
  primary?: boolean
  disabled?: boolean
  focusContent?: boolean
  checkout?: { specId: string; digest: string }
}

export interface DshToolbarState {
  revision: number
  page: string
  blocked: boolean
  expired: boolean
  actions: DshToolbarAction[]
}
