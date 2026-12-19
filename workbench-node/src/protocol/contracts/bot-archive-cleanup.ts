export interface ArchiveTarget {
  kind: 'assistant' | 'channel'
  id: string
}

export interface ArchiveItem extends ArchiveTarget {
  name: string
  conversationCount: number
  memberOf: string[]
  coordinatorOf?: string[]
}

export interface ArchivePreview {
  version: number
  items: (ArchiveItem & { reason?: string })[]
}

export interface ArchiveResult {
  deleted: ArchiveItem[]
  skipped: (ArchiveItem & { reason: string })[]
  deletedConversationIds: string[]
}
