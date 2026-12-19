import { channelActivitySchema, type ChannelActivity } from '@yss/protocol/contracts/bot-channel-activity.js'
import { deliveryIdentity, deliveryManifest, localApplicationUrl, type ExperienceCommand, type ExperienceState } from '@yss/protocol/contracts/bot-matter-experience.js'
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
  if (!id && activity !== 'only') params.set('history', 'include')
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

export type { IsolationPreview } from '@yss/protocol/contracts/bot-matter.js'
export interface IsolationArtifacts {
  matterId: string
  deliveryId: string
  combination: NonNullable<ChannelMatter['evidence'][number]['combination']>
  spec: NonNullable<ChannelMatter['specSource']>
  candidates: {
    id: string
    projectId: string
    baseline: string
    contentDigest: string
    snapshotContentDigest?: string
    sourceKind: 'matter' | 'baseline'
    author: string
    inherited?: { deliveryId:string; snapshotId:string; paths:string[] }
    files: {
      path: string
      before: { text: string; executable: boolean } | null
      after: { text: string; executable: boolean } | null
    }[]
  }[]
  evidence: ChannelMatter['evidence']
}
async function digestText(text:string) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),byte => byte.toString(16).padStart(2,'0')).join('')
}

export async function inspectIsolation<T extends 'preview' | 'heartbeat' | 'artifacts' | 'experience'>(item: ChannelMatter, action: T) {
  const download = action === 'artifacts' || action === 'experience'
  const deliveryId = download ? deliveryIdentity(item) : undefined
  if (download && !deliveryId) throw new Error('无法确认受测版本，请刷新原回执。')
  const result = await apiRequest<T extends 'preview' ? import('@yss/protocol/contracts/bot-matter.js').IsolationPreview :
    T extends 'artifacts' | 'experience' ? IsolationArtifacts : { active: true }>(path(item.conversationId) + '/isolation', {
    body: { matterId: item.id, action, deliveryId, grantId: action === 'heartbeat' ? item.isolation?.id : undefined },
    trackIntent: false, retryUncertain: false,
  })
  if (download) {
    if (!('combination' in result) || result.matterId !== item.id || result.deliveryId !== deliveryId ||
        result.combination.digest !== deliveryId || result.spec.version !== item.specSource?.version ||
        JSON.stringify(result.candidates.map(c => c.id)) !== JSON.stringify(result.combination.snapshots) ||
        !item.checks.every(c => result.evidence.some(e => e.id === c.evidenceId && e.combination?.digest === deliveryId)))
      throw new Error('取回内容与本次验收不一致，请刷新原回执。')
    const contents = await Promise.all(result.candidates.map(c => digestText(JSON.stringify(c.files))))
    if (result.candidates.some((c,i) => c.contentDigest !== contents[i]) ||
        await digestText(deliveryManifest(item,result.combination.snapshots,contents)) !== deliveryId)
      throw new Error('取回文件与受测原件不一致，已取消下载。')
  }
  return result
}

export async function matterExperience(item: ChannelMatter, command: ExperienceCommand, signal?: AbortSignal) {
  const deliveryId = deliveryIdentity(item)
  if (!deliveryId) throw new Error('受测版本待核对，请刷新原回执。')
  const result = await apiRequest<ExperienceState>(path(item.conversationId) + '/experience', {
    body: { ...command,matterId:item.id,deliveryId }, signal, trackIntent:false, retryUncertain:false,
  })
  if (result.matterId !== item.id || result.deliveryId !== deliveryId ||
      result.messages.some(m => m.matterId !== item.id || m.deliveryId !== deliveryId) ||
      result.instance?.url && !localApplicationUrl(result.instance.url))
    throw new Error('体验入口或交付版本不符，请重新核对。')
  return result
}
