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
  disposed: boolean
}

const activeChannels = new Map<string, ActivePiSteerChannel>()
const drainedUnconsumed = new Map<string, AgentTrackedSteer[]>()

export interface PiSteerChannelHandle {
  handleEvent(evt: Record<string, unknown>): boolean
  dispose(): void
}

/**
 * Tracks active Pi RPC subprocess stdin/stdout steer commands (`{ type: 'steer' }` in Pi 1.9.1+)
 * and records whether each injected steer was consumed by the agent loop before round termination.
 */
export function registerPiSteerChannel(runId: string, child: ChildProcess): PiSteerChannelHandle {
  const channel: ActivePiSteerChannel = {
    runId,
    child,
    pendingAcks: new Map(),
    tracked: [],
    disposed: false,
  }
  activeChannels.set(runId, channel)

  return {
    handleEvent(evt: Record<string, unknown>): boolean {
      if (evt.type === 'response' && typeof evt.id === 'string' && channel.pendingAcks.has(evt.id)) {
        const pending = channel.pendingAcks.get(evt.id)!
        channel.pendingAcks.delete(evt.id)
        clearTimeout(pending.timer)
        const success = evt.success === true
        const data = evt.data && typeof evt.data === 'object' ? (evt.data as Record<string, unknown>) : {}
        const disposition = typeof data.disposition === 'string' ? data.disposition : (success ? 'queued_for_next_turn_step' : 'rejected')
        pending.entry.disposition = disposition
        if (disposition === 'applied' || disposition === 'consumed' || disposition === 'delivered') {
          pending.entry.consumed = true
        }
        pending.resolve({
          accepted: success,
          steerId: pending.entry.steerId,
          disposition,
          ...(typeof evt.error === 'string' ? { error: evt.error } : {}),
        })
        return true
      }
      // When Pi injects a queued steer into the agent context, it emits a user `message_start` or new `turn_start`.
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
          for (const item of channel.tracked) {
            if (!item.consumed && contentText.includes(item.text.slice(0, 64))) {
              item.consumed = true
            }
          }
        }
      }
      return false
    },
    dispose(): void {
      if (channel.disposed) return
      channel.disposed = true
      activeChannels.delete(runId)
      for (const [, pending] of channel.pendingAcks) {
        clearTimeout(pending.timer)
        pending.resolve({
          accepted: false,
          steerId: pending.entry.steerId,
          disposition: 'round_ended_before_ack',
          error: '轮次在收到引导回执前已结束。',
        })
      }
      channel.pendingAcks.clear()
      const unconsumed: AgentTrackedSteer[] = channel.tracked
        .filter((s) => !s.consumed)
        .map((s) => ({
          steerId: s.steerId,
          requestId: s.requestId,
          deviceId: s.deviceId,
          text: s.text,
          createdAt: s.createdAt,
        }))
      if (unconsumed.length > 0) {
        drainedUnconsumed.set(runId, unconsumed)
      }
    },
  }
}

export function sendPiSteer(runId: string, input: AgentSteerInput): Promise<AgentSteerResult> {
  const channel = activeChannels.get(runId)
  if (!channel || channel.disposed || !channel.child.stdin || channel.child.exitCode !== null) {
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
      if (channel.pendingAcks.delete(input.steerId)) {
        resolve({
          accepted: true,
          steerId: input.steerId,
          disposition: 'accepted_pending_consumption',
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
        .filter((s) => !s.consumed)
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
