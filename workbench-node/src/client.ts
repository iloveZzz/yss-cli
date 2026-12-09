import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { dataDirectory, missing, readLocal } from './kernel/app-paths.js'
import { digest, opaqueId, proveSession, sameSecret, sessionFile, sessionInfo, WorkbenchError, type SessionInfo } from './protocol.js'
import { assertServerCapability } from './protocol/wire.js'

export async function connect(raw: string): Promise<SessionInfo | null> {
  let directory: string
  let bytes: Buffer
  try {
    directory = dataDirectory(raw)
    bytes = readLocal(join(directory, sessionFile), 16 * 1024, { privateFile: true })
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
  let session: SessionInfo
  try { session = sessionInfo.parse(JSON.parse(bytes.toString('utf8'))) } catch {
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台连接记录无法核对，请检查原入口。', 409)
  }
  if (session.dataDir !== directory) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台连接记录属于其他数据目录。', 409)
  }
  const challenge = randomBytes(32).toString('hex')
  let response: globalThis.Response
  try {
    response = await fetch(`${session.origin}/api/desktop-challenge?challenge=${challenge}`, {
      redirect: 'error', signal: AbortSignal.timeout(1200),
    })
  } catch (error) {
    // A crashed instance may no longer be listening. Starting a replacement
    // still requires the same OS lock. Other failures do not grant ownership.
    const code = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ECONNREFUSED') return null
    throw new WorkbenchError('RECOVERY_REQUIRED', '未能核对原服务，暂不接管其数据。', 409)
  }
  if (!response.ok) throw new WorkbenchError('RECOVERY_REQUIRED', '原服务协议无法核对，暂不接管。', 409)
  const proof = z.object({ proof: z.string(), instanceId: opaqueId }).safeParse(await response.json())
  if (!proof.success || proof.data.instanceId !== session.instanceId ||
      !sameSecret(proof.data.proof, proveSession(session, challenge))) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '原工作台服务身份无法验证。', 409)
  }
  return session
}

export async function call(session: SessionInfo, path: string, body?: unknown, timeout = 15000): Promise<unknown> {
  if (!path.startsWith('/api/')) throw new WorkbenchError('INVALID_INPUT', '工作台接口路径无效。')
  const response = await fetch(session.origin + path, {
    headers: { Authorization: `Bearer ${session.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  })
  const value = await response.json()
  if (response.ok) return value
  const problem = z.object({ error: z.object({
    code: z.string(), message: z.string(), context: z.record(z.string(), z.string()).optional(),
  }) }).safeParse(value)
  if (!problem.success) throw new WorkbenchError('IO', '工作台响应无法核对。', response.status)
  const { code, message, context } = problem.data.error
  throw new WorkbenchError(code, message, response.status, context)
}

export async function browserLink(session: SessionInfo, route?: string): Promise<string> {
  const { grant } = z.object({ grant: digest }).parse(await call(session, '/api/local-view/grant', { route }))
  return `${session.origin}/#connect=${grant}`
}

export async function assertRemoteCapability(
  session: SessionInfo,
  requiredCapability: string,
  actionLabel?: string,
): Promise<void> {
  const handshake = await call(session, '/api/node-session') as { capabilities?: unknown }
  const advertised = Array.isArray(handshake?.capabilities)
    ? handshake.capabilities.filter((item): item is string => typeof item === 'string')
    : undefined
  assertServerCapability(advertised, requiredCapability, actionLabel)
}
