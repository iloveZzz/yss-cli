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
  relayUrl: optionalWsUrl.optional(),
  relayToken: z.string().trim().max(256).optional(),
  directUrl: optionalWsUrl.optional(),
  directListenEnabled: z.boolean().optional(),
  directBindHost: z.string().trim().max(128).optional(),
  directPort: z.number().int().min(0).max(65535).optional(),
  pushBridge: mobilePushBridgeConfigSchema.optional(),
})

export const mobilePairingGenerateSchema = wireObject({
  ttlSeconds: z.number().int().min(30).max(120).optional(),
})

export const mobileDeviceGrantSchema = wireObject({
  highPrivilege: z.boolean(),
})

export const mobileDeviceRevokeSchema = wireObject({
  stopInFlightRounds: z.boolean().optional(),
  reason: z.string().trim().max(200).optional(),
})

export const mobileSelfPushRegisterSchema = wireObject({
  pushToken: z.string().trim().max(512),
  pushChannel: z.enum(['apns', 'fcm', 'none']),
  categories: pushCategoriesSchema.optional(),
})

export const mobileUnconsumedSteersAckSchema = wireObject({
  steerIds: z.array(z.string().trim().min(1).max(128)).max(50),
})

export const activeTurnGuideSchema = wireObject({
  mode: z.enum(['steer', 'queue', 'interrupt']),
  text: z.string().trim().min(1).max(2000),
  requestId: z.string().trim().min(4).max(128),
  assistantId: z.string().trim().min(1).max(128).optional(),
  withdrawQueuedNoteId: z.string().trim().min(1).max(128).optional(),
  confirmAbortWaiting: z.boolean().optional(),
  expectedConversationVersion: z.number().int().min(0).optional(),
  expectedAssistantVersion: z.number().int().min(0).optional(),
})

export type MobileHostConfigPatch = z.infer<typeof mobileHostConfigPatchSchema>
export type MobilePushBridgeConfig = z.infer<typeof mobilePushBridgeConfigSchema>
export type ActiveTurnGuideInput = z.infer<typeof activeTurnGuideSchema>
