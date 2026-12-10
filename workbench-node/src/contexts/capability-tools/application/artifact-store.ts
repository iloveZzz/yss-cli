import { ChatMediaStore, type ChatMediaIndexEntry, type ChatMediaReadResult } from '../infrastructure/chat-media-store.js'
import {
  DEFAULT_GUI_MEDIA_QUOTA_BYTES,
  GuiMediaStore,
  MAX_ROUND_DOWNLOAD_BYTES,
  MAX_SINGLE_DOWNLOAD_BYTES,
  redactGuiSecretString,
  redactGuiUnknown,
  type GuiMediaOwnerMeta,
} from '../infrastructure/gui-media-store.js'

export interface ArtifactOwnerFilter {
  readonly assistantId?: string
  readonly channelId?: string
  readonly conversationId?: string
}

/**
 * Unified ArtifactStore coordinating both `chat-media` and `gui-media` namespaces (`contexts/capability-tools`, FR-05).
 * Preserves existing `<dataDir>/chat-media/` and `<dataDir>/gui-media/` directory structures with zero migration loss,
 * while providing unified single-call cascade deletion across assistant/channel/conversation lifecycles.
 */
export class ArtifactStore {
  readonly chatMedia: ChatMediaStore
  readonly guiMedia: GuiMediaStore

  constructor(dataDir: string, options?: { readonly chatQuotaBytes?: number, readonly guiQuotaBytes?: number }) {
    this.chatMedia = new ChatMediaStore(dataDir, options?.chatQuotaBytes)
    this.guiMedia = new GuiMediaStore(dataDir, options?.guiQuotaBytes ?? DEFAULT_GUI_MEDIA_QUOTA_BYTES)
  }

  deleteByOwner(filter: ArtifactOwnerFilter): {
    readonly chat: ReturnType<ChatMediaStore['deleteByOwner']>
    readonly gui: ReturnType<GuiMediaStore['deleteByOwner']>
  } {
    const chat = this.chatMedia.deleteByOwner(filter)
    const gui = this.guiMedia.deleteByOwner(filter)
    return { chat, gui }
  }
}

export {
  ChatMediaStore,
  DEFAULT_GUI_MEDIA_QUOTA_BYTES,
  GuiMediaStore,
  MAX_ROUND_DOWNLOAD_BYTES,
  MAX_SINGLE_DOWNLOAD_BYTES,
  redactGuiSecretString,
  redactGuiUnknown,
  type ChatMediaIndexEntry,
  type ChatMediaReadResult,
  type GuiMediaOwnerMeta,
}
