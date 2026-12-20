import { onScopeDispose, provide, watch, type InjectionKey } from 'vue'
import { getBotMessages, getBotTrace } from '@/services/workbench-bots'

type Page = Awaited<ReturnType<typeof getBotMessages>>
type Trace = Awaited<ReturnType<typeof getBotTrace>>
type Snapshot = { page?: Page; trace?: Trace; bytes: number }
type Task = { priority: () => number; run: () => Promise<void>; cancel: () => void }

export function createBotHistory(owner: string, heights = new Map<string, number>()) {
  const controller = new AbortController()
  const { signal } = controller
  const cache = new Map<string, Snapshot>()
  const pending = new Map<string, Promise<unknown>>()
  const queue: Task[] = []
  let bytes = 0
  let running = 0

  function remember(key: string, data: Partial<Snapshot>) {
    const old = cache.get(key)
    if (old) bytes -= old.bytes
    const entry = { bytes: 0, ...old, ...data }
    entry.bytes = new TextEncoder().encode(JSON.stringify(entry)).length
    cache.delete(key)
    cache.set(key, entry)
    bytes += entry.bytes
    while (cache.size > 64 || bytes > 32 * 1024 * 1024) {
      const [id, item] = cache.entries().next().value!
      cache.delete(id)
      bytes -= item.bytes
    }
  }

  function pump() {
    while (running < 3 && queue.length && !signal.aborted) {
      queue.sort((a, b) => a.priority() - b.priority())
      const task = queue.shift()!
      running++
      void task.run().finally(() => { running--; pump() })
    }
  }

  function load<T>(key: string, priority: () => number, read: () => Promise<T>) {
    signal.throwIfAborted()
    const existing = pending.get(key)
    if (existing) return existing as Promise<T>
    const promise = new Promise<T>((resolve, reject) => {
      queue.push({
        priority,
        cancel: () => reject(signal.reason),
        async run() {
          try {
            const value = await read()
            signal.throwIfAborted()
            resolve(value)
          } catch (error) { reject(error) }
        },
      })
    }).finally(() => pending.delete(key))
    pending.set(key, promise)
    queueMicrotask(pump)
    return promise
  }

  function round(id: string, version: string, priority: () => number) {
    const key = JSON.stringify([id, version])
    function current() {
      const hit = cache.get(key)
      if (hit) { cache.delete(key); cache.set(key, hit) }
      return hit
    }
    return {
      snapshot: current,
      messages(before?: number) {
        const hit = current()?.page
        if (hit && before === undefined) return Promise.resolve(hit)
        return load(key + ':page:' + before, priority, async () => {
          const page = await getBotMessages(owner, id, before, signal)
          signal.throwIfAborted()
          const latest = current()?.page
          if (before === undefined) remember(key, { page })
          else if (latest && latest.items[0]?.id === before) {
            remember(key, { page: { ...latest, items: [...page.items, ...latest.items], hasOlder: page.hasOlder } })
          }
          return page
        })
      },
      trace() {
        const hit = current()?.trace
        if (hit) return Promise.resolve(hit)
        return load(key + ':trace', priority, async () => {
          const trace = await getBotTrace(owner, id, signal)
          signal.throwIfAborted()
          remember(key, { trace })
          return trace
        })
      },
    }
  }

  return {
    owner, round, heights,
    clear() {
      controller.abort()
      for (const task of queue.splice(0)) task.cancel()
      cache.clear()
      bytes = 0
    },
  }
}
type History = ReturnType<typeof createBotHistory>
export const botHistoryKey: InjectionKey<() => History | undefined> = Symbol('bot-history')
export function provideBotHistory(conversation: () => string | undefined) {
  // Only bounded row measurements survive a switch. BotWindow keys them by
  // conversation, row version and width. Message and trace caches never do.
  const heights = new Map<string, number>()
  let history: History | undefined
  let incoming: History | undefined
  watch(conversation, id => {
    history?.clear()
    history = id ? (incoming?.owner === id ? incoming : createBotHistory(id, heights)) : undefined
    if (history === incoming) incoming = undefined
  }, { immediate: true, flush: 'sync' })
  provide(botHistoryKey, () => history)
  onScopeDispose(() => { history?.clear(); incoming?.clear(); heights.clear() })
  return (owner: string, job: { id: string; updatedAt: string }, signal: AbortSignal) => {
    const session = incoming = createBotHistory(owner, heights)
    signal.addEventListener('abort', () => {
      if (incoming !== session) return
      incoming = undefined
      session.clear()
    }, { once: true })
    const round = session.round(job.id, job.updatedAt, () => 0)
    // A slow trace must not hold up navigation. Once mounted, the card
    // continues the very same in-flight reads through the history session.
    const ready = Promise.allSettled([round.messages(), round.trace()])
    return new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 160)
      void ready.then(() => { clearTimeout(timer); resolve() })
    })
  }
}
