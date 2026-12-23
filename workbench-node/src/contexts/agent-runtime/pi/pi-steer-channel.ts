import type { ChildProcess } from 'node:child_process'
import type { AgentSteerInput, AgentSteerResult, AgentTrackedSteer } from '../types.js'

interface PendingSteerAck {
  readonly resolve: (res: AgentSteerResult) => void
  readonly timer: NodeJS.Timeout
  readonly entry: MutableTrackedSteer
}

interface MutableTrackedSteer {
  readonly steerId: string
  readonly requestId: string
  readonly deviceId: string
  readonly text: string
  readonly createdAt: string
  consumed: boolean
  disposition: string | null
}

interface ActivePiSteerChannel {
  readonly runId: string
  readonly child: ChildProcess
  readonly pendingAcks: Map<string, PendingSteerAck>
  readonly tracked: MutableTrackedSteer[]
  ready: boolean
  disposed: boolean
}

const activeChannels = new Map<string, ActivePiSteerChannel>()
const drainedUnconsumed = new Map<string, AgentTrackedSteer[]>()

export interface PiSteerChannelHandle {
  ready(): void
  handleEvent(evt: Record<string, unknown>): boolean
  dispose(): void
}

/**
 * Tracks active Pi RPC subprocess stdin/stdout steer commands (`{ type: 'steer' }` in Pi 1.9.1+)
 * and records whether each injected steer was consumed by the agent loop before round termination.
 */
export function piSteerAvailability(runId: string) {
  return activeChannels.get(runId)?.ready ? 'ready' as const : 'starting' as const
}

export function registerPiSteerChannel(runId: string, child: ChildProcess,
  emit: (kind: string, payload: Record<string, unknown>) => void): PiSteerChannelHandle {
  const channel: ActivePiSteerChannel = {
    runId,
    child,
    pendingAcks: new Map(),
    tracked: [],
    disposed: false, ready: false,
  }
  activeChannels.set(runId, channel)

  function consumed(entry: MutableTrackedSteer) {
    if (entry.consumed) return
    entry.consumed = true
    emit('botSteerStatus', { steerId: entry.steerId, requestId: entry.requestId, status: 'consumed' })
  }
  return {
    ready() { if (!channel.disposed && activeChannels.get(runId) === channel) channel.ready = true },
    handleEvent(evt: Record<string, unknown>): boolean {
      if (channel.disposed || activeChannels.get(runId) !== channel) return false
      if (evt.type === 'response' && typeof evt.id === 'string' && channel.pendingAcks.has(evt.id)) {
        const pending = channel.pendingAcks.get(evt.id)!
        channel.pendingAcks.delete(evt.id)
        clearTimeout(pending.timer)
        const success = evt.success === true
        const data = evt.data && typeof evt.data === 'object' ? (evt.data as Record<string, unknown>) : {}
        const disposition = typeof data.disposition === 'string' ? data.disposition : (success ? 'queued_for_next_turn_step' : 'rejected')
        pending.entry.disposition = disposition
        if (!success) {
          channel.tracked.splice(channel.tracked.indexOf(pending.entry), 1)
          emit('botSteerStatus', { steerId: pending.entry.steerId, requestId: pending.entry.requestId, status: 'rejected' })
        } else if (disposition === 'consumed' || disposition === 'applied') consumed(pending.entry)
        else emit('botSteerStatus', { steerId: pending.entry.steerId, requestId: pending.entry.requestId, status: 'accepted' })
        pending.resolve({
          accepted: success,
          steerId: pending.entry.steerId,
          disposition,
          ...(typeof evt.error === 'string' ? { error: evt.error } : {}),
        })
        return true
      }
      // When Pi injects a queued steer into the agent context, it emits a user `message_start`.
      if (evt.type === 'message_start') {
        const msg = evt.message && typeof evt.message === 'object' ? (evt.message as Record<string, unknown>) : null
        if (msg?.role === 'user') {
          const contentText = typeof msg.content === 'string'
            ? msg.content
            : Array.isArray(msg.content)
              ? msg.content
                  .map((p) => (p && typeof p === 'object' && typeof (p as Record<string, unknown>).text === 'string' ? (p as Record<string, unknown>).text : ''))
                  .join('\n')
              : ''
          // Each message start can account for at most one queued input.
          const item = channel.tracked.find(s => !s.consumed && contentText === s.text)
          if (item) consumed(item)
        }
      }
      return false
    },
    dispose(): void {
      if (channel.disposed) return
      channel.disposed = true
      // A late close from the previous attempt must not tear down its successor.
      if (activeChannels.get(runId) === channel) activeChannels.delete(runId)
      for (const [, pending] of channel.pendingAcks) {
        clearTimeout(pending.timer)
        pending.resolve({
          accepted: pending.entry.consumed,
          steerId: pending.entry.steerId,
          disposition: pending.entry.consumed ? 'consumed' : 'round_ended_before_ack',
          ...(!pending.entry.consumed ? { error: '轮次在收到引导回执前已结束。' } : {}),
        })
      }
      channel.pendingAcks.clear()
      const unconsumed: AgentTrackedSteer[] = channel.tracked
        .filter((s) => !s.consumed && s.disposition !== null)
        .map((s) => ({
          steerId: s.steerId,
          requestId: s.requestId,
          deviceId: s.deviceId,
          text: s.text,
          createdAt: s.createdAt,
        }))
      if (unconsumed.length > 0) {
        drainedUnconsumed.set(runId, [...(drainedUnconsumed.get(runId) ?? []), ...unconsumed])
      }
    },
  }
}

export function sendPiSteer(runId: string, input: AgentSteerInput): Promise<AgentSteerResult> {
  const channel = activeChannels.get(runId)
  if (!channel?.ready || channel.disposed || !channel.child.stdin || channel.child.exitCode !== null) {
    return Promise.resolve({
      accepted: false,
      steerId: input.steerId,
      disposition: 'run_not_active',
      error: '目标运行中进程已结束或暂不可写入轮中引导。',
    })
  }
  const entry: MutableTrackedSteer = {
    steerId: input.steerId,
    requestId: input.requestId,
    deviceId: input.deviceId,
    text: input.text,
    createdAt: input.createdAt,
    consumed: false,
    disposition: null,
  }
  channel.tracked.push(entry)
  return new Promise<AgentSteerResult>((resolve) => {
    const timer = setTimeout(() => {
      if (channel.pendingAcks.has(input.steerId)) {
        resolve({
          accepted: entry.consumed,
          steerId: input.steerId,
          disposition: entry.consumed ? 'consumed' : 'ack_unknown',
        })
      }
    }, 3000)
    timer.unref()
    channel.pendingAcks.set(input.steerId, { resolve, timer, entry })
    try {
      channel.child.stdin!.write(
        JSON.stringify({ id: input.steerId, type: 'steer', message: input.text }) + '\n',
      )
    } catch (err) {
      clearTimeout(timer)
      channel.pendingAcks.delete(input.steerId)
      channel.tracked.splice(channel.tracked.indexOf(entry), 1)
      resolve({
        accepted: false,
        steerId: input.steerId,
        disposition: 'write_failed',
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

export function drainPiUnconsumedSteers(runId: string): AgentTrackedSteer[] {
  const active = activeChannels.get(runId)
  const fromActive: AgentTrackedSteer[] = active
    ? active.tracked
        .filter((s) => !s.consumed && s.disposition !== null)
        .map((s) => ({
          steerId: s.steerId,
          requestId: s.requestId,
          deviceId: s.deviceId,
          text: s.text,
          createdAt: s.createdAt,
        }))
    : []
  const fromDrained = drainedUnconsumed.get(runId) ?? []
  drainedUnconsumed.delete(runId)
  const seen = new Set<string>()
  const out: AgentTrackedSteer[] = []
  for (const item of [...fromDrained, ...fromActive]) {
    if (seen.has(item.steerId)) continue
    seen.add(item.steerId)
    out.push(item)
  }
  return out
}
