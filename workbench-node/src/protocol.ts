import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export const protocolVersion = 2
export const sessionFile = 'workbench-node.session.json'
export const maxStateBytes = 16 * 1024 * 1024
export const lifecycleStages = ['research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery'] as const
export const workStatuses = ['unmarked', 'todo', 'doing', 'blocked', 'done', 'canceled'] as const
export const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)
export const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const opaqueId = z.string().regex(/^[0-9a-f]{32}$/)

export const sessionInfo = z.object({
  protocolVersion: z.literal(protocolVersion),
  runtime: z.literal('node'),
  version: z.string().min(1).max(100),
  pid: z.int().positive(),
  dataDir: z.string().min(1),
  databaseId: opaqueId,
  instanceId: opaqueId,
  origin: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/),
  token: digest,
}).strict()
export type SessionInfo = z.infer<typeof sessionInfo>

export class WorkbenchError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400, readonly context?: Record<string, string>) {
    super(message)
  }
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function sameSecret(actual: unknown, expected: string): boolean {
  return typeof actual === 'string' &&
    Buffer.byteLength(actual) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

export function proveSession(session: SessionInfo, challenge: string): string {
  return createHmac('sha256', session.token)
    .update(JSON.stringify([
      session.protocolVersion, session.version, session.pid, session.origin, session.instanceId,
      session.dataDir, session.databaseId, challenge,
    ]))
    .digest('hex')
}

export function errorBody(cause: unknown): { status: number, value: { error: { code: string, message: string, context?: Record<string, string> } } } {
  if (cause instanceof WorkbenchError) {
    return { status: cause.status, value: { error: { code: cause.code, message: cause.message, context: cause.context } } }
  }
  if (cause instanceof z.ZodError) {
    return { status: 400, value: { error: { code: 'INVALID_INPUT', message: '工作台请求格式无效。' } } }
  }
  return { status: 500, value: { error: { code: 'IO', message: '工作台操作失败，请核对目录和数据。' } } }
}
