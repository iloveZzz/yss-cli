import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { dataDirectory, missing, readLocal } from './kernel/app-paths.js'
import { digest, opaqueId, proveSession, sameSecret, sessionFile, sessionInfo, WorkbenchError, type SessionInfo } from './protocol.js'
import { assertServerCapability } from './protocol/wire.js'
import type { ProgressView, ServiceReading, TrialCommand, TrialResult } from './protocol/board-progress.js'

export class ConnectionError extends WorkbenchError {
  constructor(readonly reason: 'timeout' | 'interrupted' | 'transport' | 'protocol' | 'identity' | 'directory' | 'record', message: string) {
    super('RECOVERY_REQUIRED', message, 409)
  }
}

export async function connect(raw: string, options: {
  timeoutMs?: number
  signal?: AbortSignal
  checkRecord?: (session: SessionInfo) => void
} = {}): Promise<SessionInfo | null> {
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
    throw new ConnectionError('record', '工作台连接记录无法核对，请检查原入口。')
  }
  if (session.dataDir !== directory) {
    throw new ConnectionError('directory', '工作台连接记录属于其他数据目录。')
  }
  options.checkRecord?.(session)
  const challenge = randomBytes(32).toString('hex')
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 1200)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  let body: unknown
  try {
    const response = await fetch(`${session.origin}/api/desktop-challenge?challenge=${challenge}`, {
      redirect: 'error', signal,
    })
    if (!response.ok) throw new ConnectionError('protocol', '原服务协议无法核对，暂不接管。')
    body = await response.json()
  } catch (error) {
    options.signal?.throwIfAborted()
    if (error instanceof ConnectionError) throw error
    if (error instanceof SyntaxError) throw new ConnectionError('protocol', '原服务返回了无法识别的响应。')
    const code = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ECONNREFUSED') return null
    const reason = timeout.aborted || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' ? 'timeout'
      : code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET' ? 'interrupted' : 'transport'
    throw new ConnectionError(reason, '未能核对原服务，暂不接管其数据。')
  }
  const proof = z.object({ proof: z.string(), instanceId: opaqueId }).safeParse(body)
  if (!proof.success || proof.data.instanceId !== session.instanceId ||
      !sameSecret(proof.data.proof, proveSession(session, challenge))) {
    throw new ConnectionError('identity', '原工作台服务身份无法验证。')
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

/** Consume only the requested task's pending service readings. The integration
 * supplies its own trusted runner. Neither commands, endpoints nor credentials
 * come from the board. The callback never receives a Workbench session. */
export async function runServiceRechecks(
  session: SessionInfo,
  scope: { identity:string; spec:string; version:string; task:string; clauses:string[] },
  measure: (request: {clause:string; sources:TrialResult['sources']}) => Promise<ServiceReading>,
) {
  const path = '/api/acceptance-board/progress'
  const {identity,spec,version,task,clauses}=scope
  const submit = (trial: TrialCommand) => call(session,path,{identity,spec,version,action:'trial',trial},60_000) as Promise<ProgressView>
  let page = await call(session,path+'?'+new URLSearchParams({spec,version})) as ProgressView
  const completed:string[]=[]
  for (const clause of new Set(clauses)) {
    const find = () => page.rechecks?.find(group=>group.task===task && group.checks.some(c=>c.clause===clause))
      ?.checks.find(c=>c.clause===clause)?.trial
    const pending=find()
    if (pending?.scope!=='真实服务' || pending.state!=='service' || pending.serviceStarted ||
        pending.localService && pending.localService.phase!=='unavailable') continue
    const job=randomUUID()
    page=await submit({kind:'claim',job,check:{clause,token:pending.token}})
    const current=find()
    if (current?.state!=='service' || !current.serviceStarted || !page.accepted?.includes(clause))
      throw new WorkbenchError('CONFLICT','服务复验范围已变化，未启动实测。',409)
    const check={clause,token:current.token}
    try {
      const reading=await measure({clause,sources:current.sources})
      page=await submit({kind:'service',job,check,reading})
      if (!page.accepted?.includes(clause)) throw new WorkbenchError('CONFLICT','未收到服务复验回执。',409)
      completed.push(clause)
    } catch (error) {
      // A release is valid only while this lease still owns the pending item.
      // It cannot delete a receipt even if its acknowledgement was lost.
      await submit({kind:'release',job,check}).catch(()=>{})
      throw error
    }
  }
  return {completed,page}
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
