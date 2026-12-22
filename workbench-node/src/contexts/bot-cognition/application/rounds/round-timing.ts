// Replayed with the existing trace scan. The trace waterfall itself still includes waits.
export function roundTiming(agentStartedAt: number | null) {
  let start = agentStartedAt
  let finishedAt: number | null = null
  let waitingSince: number | null = null
  let waitedMs = 0
  let incomplete = false
  const pending = new Set<string>()
  const requested = new Set<string>()

  function record(kind: string, payload: Record<string, unknown>, at: number | null) {
    if (kind === 'finished') {
      finishedAt ??= at
      return
    }
    if (finishedAt !== null) return
    if (kind === 'agentDispatched') {
      start = at ?? start
      return
    }
    if (kind === 'run') {
      // Local verification rounds have a run event but no agent dispatch.
      start ??= at
      return
    }

    const opens = kind === 'inputRequested' || (kind === 'botGuiApproval' && payload.status === 'waiting')
    const closes = kind === 'inputResolved' || kind === 'botQuestionResult' ||
      kind === 'botWriteApproval' || kind === 'botGuiApproval'
    if (!opens && !closes) return
    const id = typeof payload.requestId === 'string' ? payload.requestId : ''
    if (!id || at === null || start === null || at < start) {
      incomplete = true
      return
    }
    if (opens) {
      // GUI approval can emit both inputRequested and botGuiApproval for the same request.
      if (requested.has(id)) return
      waitingSince ??= at
      requested.add(id)
      pending.add(id)
    } else if (!requested.has(id)) {
      // A reply without its request has no reliable wait start in older histories.
      incomplete = true
    } else if (pending.delete(id) && !pending.size && waitingSince !== null) {
      if (at < waitingSince) incomplete = true
      waitedMs += at - waitingSince
      waitingSince = null
    }
  }

  function snapshot(terminal: boolean) {
    const end = terminal ? finishedAt : null
    const now = end ?? Date.now()
    const stoppedAt = waitingSince ?? now
    const running = !terminal && waitingSince === null && start !== null && !incomplete
    const activeMs = incomplete || start === null || (terminal && end === null)
      ? null
      : stoppedAt - start - waitedMs
    return {
      waitedMs: activeMs === null || activeMs < 0 || stoppedAt > now ? null : waitedMs + now - stoppedAt,
      activeMs: activeMs !== null && activeMs >= 0 ? activeMs : null,
      running,
      finishedAt: end === null ? null : new Date(end).toISOString(),
    }
  }
  return { record, snapshot }
}
