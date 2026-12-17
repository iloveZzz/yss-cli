import type { BotFolderMode, BotPermission, BotWorkspaceChoice } from '@/services/workbench-bots'

export const sourceLabel = { project: '本工程', home: 'Home 关联', manual: '手动添加' }

export function accessLabel(permission: BotPermission, mode?: BotFolderMode) {
  if (mode === 'blocked') return '禁止访问'
  const label = permission === 'readOnly' ? '只读' : permission === 'requestEdit' ? '先询问' : '读写'
  return mode === 'selected' ? '限定目录 · ' + label : label
}

function needsRestore(choice: BotWorkspaceChoice) {
  return choice.disposition === 'removed' && !choice.restored && !choice.viaHomeRoot
}

export function workspaceStatus(choice: BotWorkspaceChoice, options?: { showAccess: boolean }) {
  if (choice.denied) return choice.denied
  if (choice.scope === 'blocked') return '禁止访问'
  if (choice.disposition === 'archived') return '已归档'
  if (choice.pending && !options?.showAccess) return '待选择检出'
  if (needsRestore(choice)) return '访问前需确认恢复'
  return accessLabel(choice.permission, choice.scope)
}

export function usableChoice(choice: BotWorkspaceChoice) {
  return !choice.denied && !choice.pending && choice.scope !== 'blocked' && choice.disposition !== 'archived' &&
    !needsRestore(choice)
}
