import type { ModelRow, WorkbenchStore } from '../../../store.js'

export const BOT_HOME_SELECTION_KIND = 'botHomeSelection'
const BOT_HOME_RESTORE_KIND = 'botHomeRestore'

export class BotHomeWorkspaceRepository {
  constructor(private readonly store: WorkbenchStore) {}

  selection(conversationId: string) {
    return this.store.extensionById(BOT_HOME_SELECTION_KIND, conversationId)
  }

  saveSelection(conversationId: string, value: ModelRow) {
    this.store.saveExtension(BOT_HOME_SELECTION_KIND, conversationId, value)
  }

  restored(id: string) {
    return this.store.extensionById(BOT_HOME_RESTORE_KIND, id) !== null
  }

  restore(id: string, value: ModelRow) {
    this.store.saveExtension(BOT_HOME_RESTORE_KIND, id, value)
  }

  conversation(id: string) {
    return this.store.extensionById('botConversation', id)
  }

  assistantOptions(id: string) {
    return this.store.extensionById('botAssistantOptions', id)
  }

  assistant(id: string) {
    const catalog = this.store.extensionById('botCatalog', 'main')
    return Array.isArray(catalog?.assistants)
      ? (catalog.assistants as ModelRow[]).find(assistant => assistant.id === id)
      : undefined
  }
}
