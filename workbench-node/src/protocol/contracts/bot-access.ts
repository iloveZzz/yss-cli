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

export function isBotPermission(value: unknown): value is BotPermission {
  return botPermissions.some(mode => mode === value)
}

/** Legacy channelReadOnly is a stored default, never a ceiling on individual topics. */
export function channelPermission(settings: { permission?: unknown; channelReadOnly?: unknown }): BotPermission {
  if (isBotPermission(settings.permission)) return settings.permission
  if (settings.permission != null) return 'readOnly'
  return settings.channelReadOnly == null || settings.channelReadOnly === false ? 'fullAccess' : 'readOnly'
}

export function conversationPermission(value: unknown, parent: BotPermission): BotPermission {
  return value == null ? parent : isBotPermission(value) ? value : 'readOnly'
}

/** A request carries the originating conversation, never a reusable write approval. */
export interface TaskAccess {
  /** Persisted by the service for descendants and delayed delivery. */
  dshOnly?: true
  conversationId: string
  permission: BotPermission
  revision: number
}
