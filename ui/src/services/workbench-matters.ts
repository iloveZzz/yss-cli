import { channelActivitySchema, type ChannelActivity } from '@yss/protocol/contracts/bot-channel-activity.js'
import { apiRequest } from './workbench'
import { channelMatterSchema, type ChannelMatter, type MatterCommand } from '../../../workbench-node/src/protocol/contracts/bot-matter'

export type { ChannelMatter, MatterAction, MatterCommand, MatterCheck, MatterEvidence, MatterStatus, MatterScope } from '../../../workbench-node/src/protocol/contracts/bot-matter'

export interface MatterProject { effective?: boolean; assistantId: string; projectId: string; projectName: string; checkout: string; canWrite: boolean }

export interface MatterList {
  capabilities?: import('@yss/protocol/contracts/bot-channel-capabilities.js').ChannelCapability[]
  activity?: ChannelActivity[]
  projectsByAssistant?: MatterProject[]
  matters: ChannelMatter[]
  permissions: { canCoordinate: boolean; canManage: boolean }
  receipt?: { state: 'pending' | 'accepted' | 'notAccepted'; matterId?: string }
}

const path = (conversationId: string) => '/api/bots/conversations/' + encodeURIComponent(conversationId) + '/matters'
// An invalid optional projection must not block emergency actions on a valid matter.
const activitySchema = channelActivitySchema.array().optional().catch([])
export class InvalidMatterSnapshot extends Error {}

export type MatterHome = NonNullable<ChannelMatter['home']>
export type ProjectDecision = { action: 'selectHome'; homeId: string; mapDigest: string; projectIds: string[]; checkouts: string[] }
  | { action: 'createRelatedMatter'; deliveryId: string; goal: string }

export function matterHomes(id: string) {
  return apiRequest<{ homes: MatterHome[] }>(path(id) + '/homes')
}

export interface HomeCheckRequest {
  action:'list'|'run'|'stop'
  homeId:string
  projectId:string
  scopeVersion:string
  checkout?:string
  verifierId?:string
  configDigest?:string
}
export interface HomeCheckResult {
  running?:boolean
  head?:string
  checkout?:string
  items?:{ id:string; name:string; configDigest:string }[]
  id?:string
  status?:string
  stopping?:boolean
}
export function verifyHomeProject(conversationId:string, body:HomeCheckRequest) {
  return apiRequest<HomeCheckResult>('/api/bots/' + encodeURIComponent(conversationId) + '/home-workspace/verify',
    { body, trackIntent:false, retryUncertain:false })
}

export async function listBotMatters(id: string, signal?: AbortSignal, requestId?: string, activity?: 'only' | 'include') {
  const url = id ? path(id) : '/api/bots/matters'
  const params = new URLSearchParams()
  if (activity) params.set('activity', activity)
  if (requestId) params.set('requestId', requestId)
  const snapshot = await apiRequest<MatterList>(url + (params.size ? '?' + params : ''), { signal })
  if (typeof snapshot?.permissions?.canManage !== 'boolean' || typeof snapshot.permissions.canCoordinate !== 'boolean' ||
    (snapshot.permissions.canManage && !snapshot.permissions.canCoordinate) ||
    !Array.isArray(snapshot.matters) || snapshot.matters.some(item => !channelMatterSchema.safeParse(item).success
    || (id && item.conversationId !== id))) throw new InvalidMatterSnapshot('事项记录不完整，请重新读取。')
  return { ...snapshot, activity: activitySchema.parse(snapshot.activity) }
}

export async function submitBotMatter(id: string, command: MatterCommand) {
  const { matter, notice } = await apiRequest<{ matter: ChannelMatter; notice?: string }>(path(id), {
    body: command, trackIntent: false, retryUncertain: false,
  })
  if (!channelMatterSchema.safeParse(matter).success || matter.conversationId !== id
    || ('matterId' in command && command.matterId !== (command.action === 'createRelatedMatter' ? matter.related?.matterId : matter.id))) throw new Error('事项结果待核对。')
  return { matter, notice }
}

export type { AudiencePreview, AudienceChoice } from '../../../workbench-node/src/protocol/contracts/bot-matter'
export function previewRecipients(id: string, body: {
  requestId: string; prompt: string; recipientIds?: string[]; newMatter?: boolean
  matterId?: string; replyMatterId?: string; confirmedMatterVersion?: number; manage?: boolean
}) {
  return apiRequest<import('../../../workbench-node/src/protocol/contracts/bot-matter').AudiencePreview>(
    path(id) + '/recipients', { body, trackIntent: false, retryUncertain: false })
}

export type { ReceiptTransfer, TransferPreview } from '../../../workbench-node/src/protocol/contracts/bot-matter'
export function previewReceiptTransfer(id: string, body: {
  matterId: string; batchId: string; recipientId?: string
  parts: import('../../../workbench-node/src/protocol/contracts/bot-matter').ReceiptTransfer['parts']
}) {
  return apiRequest<import('../../../workbench-node/src/protocol/contracts/bot-matter').TransferPreview>(
    path(id) + '/receipt-transfer', { body, trackIntent: false, retryUncertain: false })
}
