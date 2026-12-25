import type { InjectionKey } from 'vue'
import type { BotMemory } from '@/services/workbench-bots'

export function ignoreReference(row: BotMemory) {
  return { kind: 'ignore_memory' as const, revision: row.revision ?? 1, id: row.id, name: (row.topic || '默认').slice(0, 64) + ' #' + row.id.slice(0, 8) }
}

export const memoryActionsKey: InjectionKey<{
  canIgnore: (conversationId: string, id: string) => boolean
  ignored: (id: string) => boolean
  current?: (conversationId: string, id: string, revision: number) => BotMemory | undefined
  openSource?: (conversationId: string, round?: string) => void
  manage?: (id: string) => void
  ignore: (conversationId: string, id: string) => void
}> = Symbol('memoryActions')
