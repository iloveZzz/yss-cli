import { manageDesktopExtensions } from '@/services/desktop-window'

export type ExtensionId = 'claude-mem' | 'cua-driver'
export type ExtensionAction = 'install' | 'update' | 'rollback' | 'uninstall'
export interface ExtensionItem {
  id: ExtensionId
  source: 'missing' | 'managed' | 'external' | 'broken'
  version?: string
  availableVersion?: string
  previousVersion?: string
  downloadBytes?: number
  installedBytes?: number
  otherWorkspaces: number
  sharedVersion?: string
  issue?: string
}
export interface ExtensionJob {
  id: string
  component: ExtensionId
  phase: 'downloading' | 'verifying' | 'installing' | 'done' | 'failed' | 'cancelled'
  received: number
  total: number
  message?: string
}
export interface ExtensionOverview {
  supported: boolean
  trusted: boolean
  online: boolean
  items: ExtensionItem[]
  job?: ExtensionJob
}

export interface LocalPackage {
  ticket: string
  version: string
  bytes: number
}

type ExtensionRequest =
  | { action: 'list'; refresh?: boolean }
  | { action: ExtensionAction; id: ExtensionId; expectedVersion?: string }
  | { action: 'cancel'; id: ExtensionId; jobId: string }
  | { action: 'import'; id: ExtensionId; ticket: string }

export async function manageExtensions(input: ExtensionRequest): Promise<ExtensionOverview> {
  if (!manageDesktopExtensions) throw new Error('请从本机桌面工作台管理扩展。')
  return await manageDesktopExtensions(input) as ExtensionOverview
}

// The renderer receives a single-use ticket, never a path or the package bytes.
export async function choosePackage(id: ExtensionId): Promise<LocalPackage | null> {
  if (!manageDesktopExtensions) throw new Error('请从本机桌面工作台选择扩展包。')
  return await manageDesktopExtensions({ action: 'choose', id }) as LocalPackage | null
}
