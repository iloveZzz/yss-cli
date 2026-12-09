export const botPermissions = ['readOnly', 'requestEdit', 'fullAccess'] as const
export type BotPermission = typeof botPermissions[number]

export const botPermissionLabels: Record<BotPermission, string> = {
  readOnly: '仅工作区',
  requestEdit: '先询问',
  fullAccess: '完全访问',
}

export function limitBotPermission(requested: unknown, ceiling: BotPermission): BotPermission {
  const selected = botPermissions.indexOf(requested as BotPermission)
  return selected >= 0 && selected < botPermissions.indexOf(ceiling) ? botPermissions[selected]! : ceiling
}
