import { apiRequest } from './workbench'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'

export interface Roster {
  permissions: { canManage: boolean; canCoordinate: boolean }
  capabilities?: ChannelCapability[]
  projectsByAssistant?: { assistantId: string; projectId: string; effective?: boolean }[]
}

export const readChannelRoster = (id: string, signal: AbortSignal) =>
  apiRequest<Roster>('/api/bots/conversations/' + encodeURIComponent(id) + '/channel', { signal })
