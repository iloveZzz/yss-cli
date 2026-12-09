import { z } from 'zod'

export const REALTIME_CAPABILITY_V1 = 'realtime-topics-v1' as const
export const REALTIME_CAPABILITY_V2 = 'realtime-topics-v2' as const

export const wsTopicCommandSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('subscribe'),
    topic: z.string().min(1).max(128),
    after: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('unsubscribe'),
    topic: z.string().min(1).max(128),
  }),
])

export type WsTopicCommand = z.infer<typeof wsTopicCommandSchema>

export type ParsedRealtimeTopic =
  | { readonly kind: 'directory', readonly version: 'v1' }
  | { readonly kind: 'queue', readonly version: 'v1' }
  | { readonly kind: 'delivery', readonly deliveryId: string, readonly version: 'v1' }
  | { readonly kind: 'job', readonly jobId: string, readonly version: 'v1' }
  | { readonly kind: 'spec', readonly specId: string, readonly version: 'v2' }
  | { readonly kind: 'project', readonly projectId: string, readonly version: 'v2' }
  | { readonly kind: 'bots:overview', readonly version: 'v2' }
  | { readonly kind: 'bots:setup', readonly version: 'v2' }
  | { readonly kind: 'team', readonly version: 'v2' }

const HEX_32_RE = /^[0-9a-f]{32}$/
const SAFE_TOPIC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

export function parseRealtimeTopic(raw: string): ParsedRealtimeTopic | null {
  if (raw === 'directory') return { kind: 'directory', version: 'v1' }
  if (raw === 'queue') return { kind: 'queue', version: 'v1' }
  if (raw === 'bots:overview') return { kind: 'bots:overview', version: 'v2' }
  if (raw === 'bots:setup') return { kind: 'bots:setup', version: 'v2' }
  if (raw === 'team') return { kind: 'team', version: 'v2' }
  if (raw.startsWith('job:')) {
    const id = raw.slice(4)
    return HEX_32_RE.test(id) ? { kind: 'job', jobId: id, version: 'v1' } : null
  }
  if (raw.startsWith('delivery:')) {
    const id = raw.slice(9)
    return HEX_32_RE.test(id) ? { kind: 'delivery', deliveryId: id, version: 'v1' } : null
  }
  if (raw.startsWith('spec:')) {
    const id = raw.slice(5)
    return SAFE_TOPIC_ID_RE.test(id) ? { kind: 'spec', specId: id, version: 'v2' } : null
  }
  if (raw.startsWith('project:')) {
    const id = raw.slice(8)
    return SAFE_TOPIC_ID_RE.test(id) ? { kind: 'project', projectId: id, version: 'v2' } : null
  }
  return null
}

export function isV2RealtimeTopic(raw: string): boolean {
  const parsed = parseRealtimeTopic(raw)
  return parsed?.version === 'v2'
}

export const realtimeServerFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribed'),
    topic: z.string(),
    mode: z.enum(['event-log', 'state-revision']),
  }),
  z.object({
    type: z.literal('unsubscribed'),
    topic: z.string(),
  }),
  z.object({
    type: z.literal('resync'),
    topic: z.string(),
    mode: z.literal('state-revision'),
    revision: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('update'),
    topic: z.string(),
    revision: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative(),
    aggregateId: z.string().optional(),
    runtimeHealth: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('event'),
    topic: z.string(),
    event: z.unknown(),
  }),
  z.object({
    type: z.literal('error'),
    topic: z.string().optional(),
    code: z.string(),
    message: z.string(),
  }),
])

export type RealtimeServerFrame = z.infer<typeof realtimeServerFrameSchema>
