import type { RoutingContext } from '../../../../protocol/contracts/bot-professional-routing.js'

export interface MatterContext {
  conversationId: string
  channelId: string
  projectId: string
  hostId: string
  defaultAssistantId?: string
  channelReadOnly?: boolean
  coordinationOnlyIds?: string[]
  unassignedMemberIds?: string[]
  memberIds: string[]
  canHost?: (assistantId: string) => boolean
  projectIds?: string[]
  routing?: RoutingContext['routing']
  roles?: Record<string, string>
  capability?: import('../../../../protocol/contracts/bot-channel-capabilities.js').CapabilityQuery
  projectsByMember?: Record<string, string>
}
