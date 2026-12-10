import { z } from 'zod'
import { wireObject } from '../wire.js'

export const BOT_MAX_USER_IMAGES_PER_TURN = 6
export const BOT_MAX_USER_IMAGE_BYTES = 10 * 1024 * 1024 // 10 MiB
export const BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES = 16 * 1024 * 1024 // 16 MiB
export const BOT_MAX_IMAGE_EDGE_PX = 16_384
export const BOT_MAX_IMAGE_PIXELS = 64_000_000
export const BOT_MAX_GIF_FRAMES = 600
export const BOT_DEFAULT_CHAT_MEDIA_QUOTA_BYTES = 512 * 1024 * 1024 // 512 MiB
export const BOT_DEFAULT_MODEL_IMAGE_MAX_EDGE = 1_568
export const BOT_DEFAULT_MODEL_IMAGE_MAX_BYTES = 1_500_000 // ~1.5 MiB

export const modelVisionCapabilities = ['supported', 'text_only', 'unknown'] as const
export type ModelVisionCapability = (typeof modelVisionCapabilities)[number]

export const supportedUserImageMimes = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const
export type SupportedUserImageMime = (typeof supportedUserImageMimes)[number]

export const userImageMediaIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{8,96}$/)

export const userImageAttachmentSchema = wireObject({
  mediaId: userImageMediaIdSchema,
  name: z.string().trim().min(1).max(240),
  mimeType: z.enum(supportedUserImageMimes),
  bytes: z.int().positive().max(BOT_MAX_USER_IMAGE_BYTES),
  width: z.int().positive().max(BOT_MAX_IMAGE_EDGE_PX),
  height: z.int().positive().max(BOT_MAX_IMAGE_EDGE_PX),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().min(1).max(64),
  purged: z.boolean().optional(),
  sourceDeleted: z.boolean().optional(),
})
export type UserImageAttachmentDto = z.infer<typeof userImageAttachmentSchema>

export const userImageAttachmentsSchema = z
  .array(userImageAttachmentSchema)
  .max(BOT_MAX_USER_IMAGES_PER_TURN)
  .superRefine((items, ctx) => {
    if (new Set(items.map(item => item.mediaId)).size !== items.length) {
      ctx.addIssue({ code: 'custom', message: '不能重复附带同一张图片。' })
    }
  })

export const chatMediaPurgeModes = ['orphans', 'archived_history', 'all_history'] as const
export type ChatMediaPurgeMode = (typeof chatMediaPurgeModes)[number]

export const chatMediaPurgeRequestSchema = wireObject({
  mode: z.enum(chatMediaPurgeModes),
  confirm: z.literal(true).optional(),
})
export type ChatMediaPurgeRequest = z.infer<typeof chatMediaPurgeRequestSchema>

export interface ChatMediaStatsDto {
  rootDir: string
  quotaBytes: number
  totalBytes: number
  fileCount: number
  draftBytes: number
  draftCount: number
  orphanBytes: number
  orphanCount: number
  historyBytes: number
  historyCount: number
  archivedHistoryBytes: number
  archivedHistoryCount: number
  locked: boolean
  lockReason?: string
}

export interface ChatMediaPurgeResultDto {
  ok: boolean
  mode: ChatMediaPurgeMode
  removedFiles: number
  freedBytes: number
  stats: ChatMediaStatsDto
}
