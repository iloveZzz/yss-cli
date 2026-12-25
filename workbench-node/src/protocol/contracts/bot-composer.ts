import { z } from 'zod'
import { identifier } from '../../protocol.js'
import { wireObject } from '../wire.js'

const composerReference = z.discriminatedUnion('kind', [
  wireObject({
    kind: z.literal('history'), id: z.string().min(1).max(512),
    name: z.string().trim().min(1).max(512), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    query: z.string().max(256),
  }),
  wireObject({
    kind: z.literal('ignore_memory'), revision: z.int().positive().optional(), id: z.string().min(1).max(128), name: z.string().trim().min(1).max(240),
  }),
  wireObject({
    kind: z.literal('assistant'),
    id: identifier,
    name: z.string().trim().min(1).max(240),
  }),
  wireObject({
    kind: z.literal('skill'),
    id: z.string().min(1).max(400),
    name: z.string().trim().min(1).max(240),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  }),
])

export const composerReferences = z.array(composerReference).max(20).superRefine((items, ctx) => {
  if (items.filter(item => item.kind === 'history').length > 3)
    ctx.addIssue({ code: 'custom', message: '每轮最多选择 3 条历史资料。' })
  if (new Set(items.map(item => item.kind + ':' + item.id)).size !== items.length) {
    ctx.addIssue({ code: 'custom', message: '不能重复选择同一引用。' })
  }
})
