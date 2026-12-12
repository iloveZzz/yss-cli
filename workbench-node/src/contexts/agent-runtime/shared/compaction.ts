type Update = Record<string, unknown>
export function acpCompactionStatus(update: Update) {
  const kind = update.sessionUpdate
  if (
    kind !== 'compaction_update' &&
    kind !== 'compaction' &&
    kind !== 'context_compacted' &&
    kind !== 'session_compacted' &&
    update.compacted !== true
  )
    return null
  switch (update.status) {
    case 'started':
    case 'completed':
    case 'failed':
      return update.status
    case 'cancelled':
    case 'canceled':
    case 'aborted':
      return 'cancelled'
    case undefined:
      return kind === 'context_compacted' || kind === 'session_compacted' || update.compacted === true
        ? 'completed'
        : 'unknown'
    default:
      return 'unknown'
  }
}

export function piCompactionStatus(event: Update) {
  if (event.type === 'response' && event.id === 'c0') return event.success === true ? 'disabled' : 'unknown'
  if (event.type === 'compaction_start' || event.type === 'auto_compaction_start') return 'started'
  if (event.type !== 'compaction_end' && event.type !== 'auto_compaction_end') return null
  if (event.aborted || event.cancelled || event.canceled) return 'cancelled'
  if (event.error || event.errorMessage) return 'failed'
  return event.result ? 'completed' : 'unknown'
}
