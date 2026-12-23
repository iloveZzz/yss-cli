import { terminalJobStatus } from '../../../../../kernel/storage/history.js'
import { asObject } from '../../local-bot-prompt.js'
import { getDefaultAgentRuntimeRegistry } from '../../../../agent-runtime/index.js'
import type { BotContextStatusSnapshot as Snapshot, BotContextReading } from '../../../../../protocol/contracts/bot-context-status.js'
import type { ModelRow, WorkbenchStore } from '../../../../../store.js'

export function emptyStatus(jobId: string, assistantId: string, host: string, model: Snapshot['model']): Snapshot {
  return {
    jobId, assistantId, host, model, revision:0, policyVersion:'1', phase:'running', attemptId:0,
    currentUsage:null, lastMeasuredUsage:null, recoveryCount:0, updatedAt:new Date().toISOString(),
    stats:{calls:0,tools:0,stalled:0,readChars:0,repeatChars:0,reused:0,deduplicated:0,restored:0,
      projections:0,removedChars:0,compactions:0},
    compression:{owner:'unknown',state:'unknown'},
    capabilities:{batch:getDefaultAgentRuntimeRegistry().get(host)?.contextBoundary ?? 'unknown',
      visibility:false,requestHold:false,exitVerified:false,freshSession:false},
  }
}

export function sample(p: ModelRow, call: number | null, at = new Date().toISOString()): BotContextReading | null {
  if (typeof p.used !== 'number' || !Number.isFinite(p.used) || p.used < 0) return null
  const size = typeof p.size === 'number' && p.size > 0 && Number.isFinite(p.size) ? p.size : null
  return {used:p.used, size, reportedAt:at, call}
}

/** Legacy recovery is local to a failed job. Never seed a new session from this reading. */
export function priorStatus(store: WorkbenchStore, round: ModelRow) {
  const bot = round.bot as ModelRow | undefined
  const runtime = bot?.runtime as ModelRow | undefined
  if (!bot?.assistantId || typeof round.id !== 'string' || !['failed','interrupted'].includes(String(round.status))) return
  const jobId = round.id
  const entry = store.lastMeasuredContext(jobId)
  if (!entry) return
  const host = String(runtime?.host ?? round.agentHost ?? '')
  const model = runtime?.model as ModelRow | undefined
  const status = emptyStatus(jobId, String(bot.assistantId), host,
    typeof model?.provider === 'string' && typeof model.id === 'string' ? {provider:model.provider,id:model.id} : null)
  const index = entry.payload.callIndex
  const call = typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index + 1 : entry.call
  const reading = sample(entry.payload, status.capabilities.batch === 'model' ? call : null, entry.createdAt)
  const last = store.latestJobEvent(jobId,'botModelCall')
  if (status.capabilities.batch === 'model' && typeof last?.payload.index === 'number') status.stats.calls = last.payload.index + 1
  if (!reading) return
  if (last?.payload.errorCode === 'stream_error' || last?.payload.stopReason === 'stream_error' ||
      last?.payload.error === 'stream_error')
    status.reason = '模型流错误，原因未确定'
  status.policyVersion = 'legacy'
  status.phase = round.status === 'failed' ? 'failed' : 'interrupted'
  status.lastMeasuredUsage = reading
  status.updatedAt = String(round.updatedAt ?? entry.createdAt)
  return status
}

export function hydrateLatestContexts(store: WorkbenchStore, rounds: ModelRow[]) {
  const seenMembers = new Set<string>()
  for (const round of [...rounds].reverse()) {
    const member = asObject(round.bot).assistantId
    if (typeof member !== 'string' || seenMembers.has(member)) continue
    seenMembers.add(member)
    if (asObject(round.result).contextStatus) continue
    const contextStatus = terminalJobStatus(String(round.status)) ? priorStatus(store, round)
      : store.latestJobEvent(String(round.id), 'botContextStatus')?.payload
    if (contextStatus) round.result = { ...asObject(round.result), contextStatus }
  }
}
