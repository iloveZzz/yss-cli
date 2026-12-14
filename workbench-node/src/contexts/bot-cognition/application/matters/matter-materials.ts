import { createHash } from 'node:crypto'
import type { ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'

// A material-only result is tied to the submitted request. Never resolve a user-supplied label as a checkout.
export function materialVersion(m: ChannelMatter) {
  return createHash('sha256').update(JSON.stringify([m.conversationId, m.sourceRequestId, m.goal])).digest('hex')
}
