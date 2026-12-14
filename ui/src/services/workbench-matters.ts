import { apiRequest } from './workbench'
import { channelMatterSchema, type ChannelMatter, type MatterCommand } from '../../../workbench-node/src/protocol/contracts/bot-matter'

export type { ChannelMatter, MatterAction, MatterCommand, MatterCheck, MatterEvidence, MatterStatus, MatterScope } from '../../../workbench-node/src/protocol/contracts/bot-matter'

export interface MatterProject { effective?: boolean; assistantId: string; projectId: string; projectName: string; checkout: string; canWrite: boolean }

export interface MatterList {
  projectsByAssistant?: MatterProject[]
  matters: ChannelMatter[]
  permissions: { canCoordinate: boolean; canManage: boolean }
  receipt?: { state: 'pending' | 'accepted' | 'notAccepted'; matterId?: string }
}

const path = (conversationId: string) => '/api/bots/conversations/' + encodeURIComponent(conversationId) + '/matters'

export async function listBotMatters(id: string, signal?: AbortSignal, requestId?: string) {
  const url = id ? path(id) : '/api/bots/matters'
  const snapshot = await apiRequest<MatterList>(url + (requestId ? '?' + new URLSearchParams({ requestId }) : ''), { signal })
  if (!Array.isArray(snapshot.matters) || snapshot.matters.some(item => !channelMatterSchema.safeParse(item).success
    || (id && item.conversationId !== id))) throw new Error('事项记录不完整，请重新读取。')
  return snapshot
}

export async function submitBotMatter(id: string, command: MatterCommand) {
  const { matter, notice } = await apiRequest<{ matter: ChannelMatter; notice?: string }>(path(id), {
    body: command, trackIntent: false, retryUncertain: false,
  })
  if (!channelMatterSchema.safeParse(matter).success || matter.conversationId !== id
    || ('matterId' in command && command.matterId !== matter.id)) throw new Error('事项结果待核对。')
  return { matter, notice }
}
