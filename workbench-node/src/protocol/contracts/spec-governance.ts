import { z } from 'zod'
import { wireObject } from '../wire.js'

export const runtimeHealthStateSchema = z.enum(['healthy', 'degraded', 'stalled'])
export type RuntimeHealthState = z.infer<typeof runtimeHealthStateSchema>

export const runtimeHealthSnapshotSchema = wireObject({
  state: runtimeHealthStateSchema,
  probedAt: z.string(),
  consecutiveFailures: z.number().int().nonnegative(),
  lastError: z.string().nullable().optional(),
  eventLoopLagMs: z.number().nonnegative().optional(),
})
export type RuntimeHealthSnapshotDto = z.infer<typeof runtimeHealthSnapshotSchema>

export const nodeSessionResponseSchema = wireObject({
  protocolVersion: z.number().int(),
  runtime: z.string(),
  version: z.string(),
  pid: z.number().int(),
  dataDir: z.string(),
  databaseId: z.string(),
  instanceId: z.string(),
  origin: z.string(),
  capabilities: z.array(z.string()).default([]),
  runtimeHealth: runtimeHealthSnapshotSchema.optional(),
})
export type NodeSessionResponseDto = z.infer<typeof nodeSessionResponseSchema>

export const revisionResponseSchema = wireObject({
  revision: z.number().int().nonnegative(),
})
export type RevisionResponseDto = z.infer<typeof revisionResponseSchema>
