import type { ModelRow } from '../../../../store.js'

/** Latest occupancy, independent of accumulated billing. Compacting invalidates the previous reading. */
export function contextTrace(restricted: boolean) {
  let contextUsage: ModelRow | null = null
  const contextUsageTimeline: ModelRow[] = []
  let injection: ModelRow | null = null
  const compactionStates: string[] = []
  const excerpts: ModelRow[] = []
  let hostCompacted = false
  return {
    record(kind: string, p: ModelRow, at: number) {
      switch (kind) {
        case 'acpContextUsage': {
          const size = typeof p.size === 'number' && Number.isFinite(p.size) && p.size > 0 ? p.size : null
          const used = typeof p.used === 'number' && Number.isFinite(p.used) && p.used >= 0 ? p.used : null
          contextUsage = used === null ? null : { reportedAt: at, used, size, ratio: size ? used / size : null }
          contextUsageTimeline.push(contextUsage ?? { reportedAt: at, used: null, size, ratio: null })
          break
        }
        case 'botContextReduced':
          contextUsage = null
          injection = { ...injection, automaticContext: p }
          contextUsageTimeline.push({ reportedAt: at, used: null, size: null, ratio: null })
          break
        case 'botContextInjection':
          injection = p
          break
        case 'hostCompactionState':
          if (typeof p.status === 'string') compactionStates.push(p.status)
          break
        case 'botContextExcerpt':
          if (!restricted) excerpts.push(p)
          break
        case 'hostCompacted':
          contextUsage = null
          contextUsageTimeline.push({ reportedAt: at, used: null, size: null, ratio: null })
          hostCompacted = true
          break
      }
    },
    snapshot() {
      const contextInjection =
        injection || compactionStates.length || excerpts.length ? { ...injection, compactionStates, excerpts } : null
      return { contextUsage, contextUsageTimeline, contextInjection, hostCompacted }
    },
  }
}
