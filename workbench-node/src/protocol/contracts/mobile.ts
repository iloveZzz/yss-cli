import { z } from 'zod'
import { wireObject } from '../wire.js'

const optionalWsUrl = z
  .string()
  .trim()
  .max(512)
  .refine(
    (v) => v === '' || /^wss?:\/\/[^\s]+$/i.test(v),
    '仅支持 ws:// 或 wss:// 加密隧道地址。',
  )

const optionalHttpUrl = z
  .string()
  .trim()
  .max(512)
  .refine(
    (v) => v === '' || /^https?:\/\/[^\s]+$/i.test(v),
    '仅支持 http:// 或 https:// Webhook 地址。',
  )

export const pushCategoriesSchema = wireObject({
  waitingInput: z.boolean().optional(),
  suspended: z.boolean().optional(),
  finished: z.boolean().optional(),
  interrupted: z.boolean().optional(),
})

export const mobilePushBridgeConfigSchema = wireObject({
  mode:z.enum(['off','official','self']).optional(),
  apnsGatewayUrl: optionalHttpUrl.optional(),
  apnsGatewayToken: z.string().trim().max(256).optional(),
  fcmGatewayUrl: optionalHttpUrl.optional(),
  fcmGatewayToken: z.string().trim().max(256).optional(),
  wecomWebhookUrl: optionalHttpUrl.optional(),
  feishuWebhookUrl: optionalHttpUrl.optional(),
  enabledCategories: pushCategoriesSchema.optional(),
})

export const mobileHostConfigPatchSchema = wireObject({
  hostAlias: z.string().trim().min(1).max(60).optional(),
  relayMode: z.enum(['public', 'custom', 'off']).optional(),
  relayUrl: optionalWsUrl.optional(),
  relayToken: z.string().trim().max(256).optional(),
  directUrl: optionalWsUrl.optional(),
  directListenEnabled: z.boolean().optional(),
  privateNetworkId: z.string().trim().max(80).optional(),
  directBindHost: z.string().trim().max(128).optional(),
  directPort: z.number().int().min(0).max(65535).optional(),
  pushBridge: mobilePushBridgeConfigSchema.optional(),
})

export const mobilePairingGenerateSchema = wireObject({
  repairDeviceId: z.string().regex(/^[A-Za-z0-9_.:-]{8,64}$/).optional(),
  ttlSeconds: z.number().int().min(30).max(120).optional(),
})

export const mobilePairingDecisionSchema = wireObject({
  inviteId: z.string().regex(/^[a-f0-9]{32}$/),
  action: z.enum(['approve', 'reject', 'cancel']),
  requestId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  wordsConfirmed: z.literal(true).optional(),
})
export type MobilePairingDecision = z.infer<typeof mobilePairingDecisionSchema>

export const mobileDeviceGrantSchema = wireObject({
  highPrivilege: z.boolean(),
})

export const mobileDeviceRevokeSchema = wireObject({
  stopInFlightRounds: z.boolean().optional(),
  reason: z.string().trim().max(200).optional(),
})

export const mobileSelfPushRegisterSchema = wireObject({
  service:z.string().length(64).optional(),
  signature:z.string().max(64).optional(),
  generation:z.string().length(32).optional(),
  permission:z.enum(['allowed','denied','unknown']).optional(),
  registration:z.enum(['registered','failed','unknown']).optional(),
  pushToken: z.string().trim().max(512),
  pushChannel: z.enum(['apns', 'fcm', 'none']),
  categories: pushCategoriesSchema.optional(),
})

export const mobileUnconsumedSteersAckSchema = wireObject({
  steerIds: z.array(z.string().trim().min(1).max(128)).max(50),
})

export const activeTurnGuideSchema = wireObject({
  matterId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  confirmedMatterVersion: z.number().int().positive().optional(),
  mode: z.enum(['steer', 'queue', 'interrupt']),
  sendAfterReply: z.literal(true).optional(),
  composerDraftVersion: z.number().int().nonnegative().optional(),
  expectedQueuedRevision: z.number().int().positive().optional(),
  continueOnce: z.literal(true).optional(),
  text: z.string().trim().max(32768),
  requestId: z.string().trim().min(4).max(128),
  assistantId: z.string().trim().min(1).max(128).optional(),
  withdrawQueuedNoteId: z.string().trim().min(1).max(128).optional(),
  confirmAbortWaiting: z.boolean().optional(),
  expectedConversationVersion: z.number().int().min(0).optional(),
  expectedAssistantVersion: z.number().int().min(0).optional(),
}).refine(v => v.mode === 'queue' && v.composerDraftVersion !== undefined ||
  v.text.length > 0 && v.text.length <= 2000, '补充需为 1 至 2000 字。')

export type MobileHostConfigPatch = z.infer<typeof mobileHostConfigPatchSchema>
export type MobilePushBridgeConfig = z.infer<typeof mobilePushBridgeConfigSchema>
export type ActiveTurnGuideInput = z.infer<typeof activeTurnGuideSchema>
