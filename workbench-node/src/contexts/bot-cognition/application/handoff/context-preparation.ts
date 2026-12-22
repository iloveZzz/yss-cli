import type { ContextUsageSnapshot } from '../bot-context-sync.js'
import type { HandoffCoverage } from './conversation-history.js'
import type { HandoffModelResult } from './handoff-runtime.js'
import { DEFAULT_HANDOFF_TIMEOUT_MS } from './handoff-runtime.js'

export interface PreparedContext {
  targetDigest: string
  sourceDigest: string
  evidenceDigest: string
  roundCount: number
  coverage: HandoffCoverage
  result: HandoffModelResult
}

type Task = {
  controller: AbortController
  prefix: Omit<PreparedContext, 'result'>
  promise: Promise<PreparedContext | undefined>
}
type Member = {
  cid: string
  ownerId: string
  contextStart?: string
  assistantId: string
  host: string
  usage: ContextUsageSnapshot
  hostCompacted?: boolean
  prepared?: PreparedContext
  task?: Task
  lastAttempt?: number
  calls: number
  used: number
  outputTokens?: number
  totalTokens?: number
}

// Derived, bounded and deliberately disposable. Never persist another copy of
// private messages, or give an automatic request a user-editable handoff ID.
export class ContextPreparation {
  private readonly members = new Map<string, Member>()
  private readonly running = new Set<Task>()

  private remove(key: string) {
    this.members.get(key)?.task?.controller.abort()
    this.members.delete(key)
  }

  clear(id?: string) {
    for (const [key, m] of this.members) {
      if (!id || m.cid === id || m.ownerId === id || m.assistantId === id) this.remove(key)
    }
  }

  cancel(cid: string, assistantId: string) {
    const member = this.members.get(cid + '/' + assistantId)
    if (member?.task) {
      member.task.controller.abort()
      member.task = undefined
    }
  }

  member(cid: string, assistantId: string) {
    return this.members.get(cid + '/' + assistantId)
  }

  observe(cid: string, ownerId: string, assistantId: string, host: string, usage: ContextUsageSnapshot,
          compacted: boolean, contextStart?: string, refreshed = false) {
    const key = cid + '/' + assistantId
    let m = this.members.get(key)
    if (m && (compacted || m.contextStart !== contextStart || m.host !== host || m.ownerId !== ownerId ||
        m.usage.model?.id !== usage.model?.id || m.usage.model?.provider !== usage.model?.provider ||
        m.usage.size !== usage.size)) {
      this.remove(key)
      m = undefined
    }
    const previous = m?.usage.ratio
    if (!m) {
      if (this.members.size >= 64) this.remove(this.members.keys().next().value!)
      m = { cid, ownerId, contextStart, assistantId, host, usage, calls: 0, used: 0 }
    }
    m.hostCompacted = compacted
    m.usage = compacted && !refreshed ? { ...usage, used: null, ratio: null, warningLevel: 'unknown' } : usage
    this.members.delete(key)
    this.members.set(key, m)
    const ratio = m.usage.ratio
    if (compacted || process.env.YSS_CONTEXT_PREPARE === '0' || process.env.YSS_CONTEXT_REUSE === '0') return
    if (ratio == null || !Number.isFinite(ratio) || !usage.model || !usage.size || usage.used == null) return
    const growth = previous == null ? 0 : Math.max(0, ratio - previous)
    if (ratio < 0.65 || ratio + 2 * growth < 0.8 || m.task || this.running.size >= 2) return
    // Do not launch another summary on every new message above the threshold.
    if (m.lastAttempt && Date.now() - m.lastAttempt < 60_000) return
    return m
  }

  start(m: Member, prefix: Task['prefix'], run: (signal: AbortSignal) => Promise<HandoffModelResult | undefined>) {
    if (m.task || this.running.size >= 2 || m.prepared?.sourceDigest === prefix.sourceDigest &&
        m.prepared.evidenceDigest === prefix.evidenceDigest && m.prepared.targetDigest === prefix.targetDigest) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_HANDOFF_TIMEOUT_MS)
    timer.unref()
    m.lastAttempt = Date.now()
    const task: Task = { controller, prefix, promise: Promise.resolve(undefined) }
    m.task = task
    this.running.add(task)
    task.promise = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return
      // A host that ignores cancellation must not retain a scheduler slot.
      const stopped = new Promise<undefined>(resolve =>
        controller.signal.addEventListener('abort', () => resolve(undefined), { once: true }))
      const result = await Promise.race([run(controller.signal), stopped])
      if (!result || controller.signal.aborted || m.task !== task) return
      const prepared = { ...prefix, result }
      m.prepared = prepared
      return prepared
    }).catch(() => undefined).finally(() => {
      clearTimeout(timer)
      this.running.delete(task)
      if (m.task === task) m.task = undefined
    })
  }
}
