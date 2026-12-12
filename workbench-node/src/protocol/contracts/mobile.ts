import { z } from 'zod'
import { wireObject } from '../wire.js'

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

export type ActiveTurnGuideInput = z.infer<typeof activeTurnGuideSchema>
