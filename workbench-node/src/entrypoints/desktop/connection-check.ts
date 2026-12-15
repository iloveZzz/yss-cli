import { setTimeout as wait } from 'node:timers/promises'
import { connect, ConnectionError } from '../../client.js'
import type { SessionInfo } from '../../protocol.js'

type Source = 'open' | 'activate' | 'resume' | 'retry' | 'ready'
const messages = {
  timeout: '工作台服务响应超时，请稍后重新连接。',
  interrupted: '与工作台服务的连接中断，请重新连接。',
  transport: '无法连接本机服务，请检查原工作台入口。',
  protocol: '服务响应不兼容，请核对工作台版本。',
  identity: '服务身份无法核实，请核对原服务后重试。',
  directory: '数据目录或数据库与原工作台不匹配，请检查所选目录。',
  record: '连接记录无法读取，请检查原工作台版本和数据目录。',
  changed: '工作台实例已变化，请确认原服务状态后重新连接。',
  absent: '原服务未监听或连接记录已移除，请核对服务状态。',
  local: '无法读取本机工作台信息，请检查目录及访问权限。',
}
type Reason = keyof typeof messages
export class ProbeFailure extends Error {
  constructor(readonly reason: Reason, readonly diagnostic: string) {
    super(messages[reason])
  }
}

// Only the identity challenge is retryable. Never replay a grant, launch or business command.
export async function probeDesktop(directory: string, source: Source, options: {
  signal?: AbortSignal
  expected?: SessionInfo
  databaseId?: string
  deadline?: number
} = {}): Promise<SessionInfo | null> {
  const start = performance.now()
  // Reserve time for abort delivery and the renderer notification within the 8 s budget.
  const deadline = Math.min(start + 8000, options.deadline ?? Infinity) - 75
  const { signal } = options
  let pinned = options.expected
  let attempts = 0
  let last: Reason | undefined
  function report(result: Reason | 'verified' | 'unavailable' | 'cancelled') {
    const line = `${new Date().toISOString()} source=${source} attempts=${attempts} elapsed=${Math.round(performance.now() - start)}ms reason=${last ?? '-'} result=${result}`
    if (last || (result !== 'verified' && result !== 'unavailable')) console.info('[desktop-connection]', line)
    return line
  }
  function fail(reason: Reason): never {
    throw new ProbeFailure(reason, report(reason))
  }
  try {
    for (const budget of [1500, 2500, 3000]) {
      signal?.throwIfAborted()
      const delay = [0, 300, 700][attempts]
      if (deadline - performance.now() <= delay) fail(last ?? 'timeout')
      if (delay) await wait(delay, undefined, { signal })
      const remaining = Math.floor(deadline - performance.now())
      if (remaining <= 0) fail(last ?? 'timeout')
      attempts++
      try {
        const live = await connect(directory, {
          signal, timeoutMs: Math.min(budget, remaining),
          checkRecord(record) {
            if ((options.databaseId && record.databaseId !== options.databaseId) ||
                (pinned && record.databaseId !== pinned.databaseId)) fail('directory')
            if (pinned && (record.instanceId !== pinned.instanceId ||
                record.pid !== pinned.pid || record.origin !== pinned.origin || record.token !== pinned.token)) fail('changed')
            pinned = record
          },
        })
        signal?.throwIfAborted()
        if (!live && (options.expected || last)) fail('absent')
        report(live ? 'verified' : 'unavailable')
        return live
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof ProbeFailure) throw error
        if (!(error instanceof ConnectionError)) fail('local')
        last = error.reason
        if (last !== 'timeout' && last !== 'interrupted') fail(last)
      }
    }
    return fail(last ?? 'timeout')
  } finally {
    if (signal?.aborted) report('cancelled')
  }
}

export function assertSameInstance(before: SessionInfo | undefined, next: SessionInfo) {
  if (before?.instanceId === next.instanceId &&
      (before.databaseId !== next.databaseId || before.origin !== next.origin ||
       before.pid !== next.pid || before.token !== next.token)) {
    throw new ProbeFailure('changed', '同一实例的连接记录发生变化，已保留原窗口。')
  }
}
