import { newId, type ModelRow } from '../../../store.js'

export function freshConversation(ownerId: string, title: string, runtime: unknown): ModelRow {
  return {
    id: newId(),
    ownerId,
    title,
    archived: false,
    createdAt: new Date().toISOString(),
    version: 0,
    runtime: runtime ?? null,
    checkout: null,
    draft: {
      version: 0,
      text: '',
      assistantId: null,
      needsRecipient: false,
      reference: null,
      expectedDelivery: [],
    },
    grant: null,
  }
}
