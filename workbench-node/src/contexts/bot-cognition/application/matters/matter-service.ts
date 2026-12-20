import { WorkbenchError } from '../../../../protocol.js'
import { BOT_CHANNEL_MATTER_KIND as kind, channelMatterSchema, type ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'

// Keep the stored version intact. Reading an old receipt must never advance its clock or schedule work.
export class MatterArchive {
  constructor(private readonly directory: BotDirectoryRepository) {}

  get(id: string): ChannelMatter | null {
    const row = this.directory.find(kind, id)
    return row ? channelMatterSchema.parse(row) : null
  }

  require(id: string): ChannelMatter {
    const record = this.get(id)
    if (!record) throw new WorkbenchError('NOT_FOUND', '未找到原频道记录。', 404)
    return record
  }

  list(conversationId: string): ChannelMatter[] {
    return this.directory.list(kind).filter(row => row.conversationId === conversationId)
      .map(row => channelMatterSchema.parse(row)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
}
