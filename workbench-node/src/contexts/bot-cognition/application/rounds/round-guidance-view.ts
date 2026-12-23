import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import type { ModelRow } from '../../../../store.js'
import { asObject } from '../local-bot-prompt.js'
import type { ActiveRun, RoundRuntimeContext } from './round-types.js'

type Receipt = {
  requestId: string
  text: string
  createdAt: string
  status: 'unknown' | 'accepted' | 'consumed' | 'unused' | 'rejected'
}

/** Local detail only. Queue entries have their own authoritative status. */
export function withGuidance(ctx: RoundRuntimeContext, rounds: ModelRow[]) {
  const receipts = new Map<string, Map<string, Receipt>>()
  for (const { jobId, kind, payload, createdAt } of ctx.store.guidanceEvents(rounds.map(r => String(r.id)))) {
    const id = String(payload.requestId)
    if (kind === 'botSteerSubmitted' && typeof payload.text === 'string') {
      const rows = receipts.get(jobId) ?? new Map<string, Receipt>()
      rows.set(id, { requestId: id, text: payload.text, createdAt, status: 'unknown' })
      receipts.set(jobId, rows)
      continue
    }
    const rows = receipts.get(jobId)
    const row = rows?.get(id)
    if (!row) continue
    if (kind === 'botSteerDegradedToQueue' || asObject(payload.result).queuedNoteId) {
      rows?.delete(id)
    } else if (kind === 'botSteerRejected' || payload.status === 'rejected' || payload.error) {
      row.status = 'rejected'
    } else if (kind === 'botSteerStatus' && (payload.status === 'consumed' || payload.status === 'unused')) {
      row.status = payload.status
    } else if (row.status === 'unknown' && (kind === 'botSteerAccepted' || payload.status === 'accepted')) {
      row.status = 'accepted'
    }
  }
  return rounds.map(row => {
    const id = String(row.id)
    const bot = asObject(row.bot)
    const running = ctx.activeJobs.get(id)
    const items = [...(receipts.get(id)?.values() ?? [])]
    if (terminalJobStatus(String(row.status))) return items.length ? { ...row, supplements: items } : row
    const blocked = running?.switchingContext ? '正在恢复任务，草稿会保留。' : row.status === 'waitingInput' ? '请在原卡答复或确认，输入框里的草稿会保留。'
      : row.status === 'stopping' || running?.controller.signal.aborted ? '本轮正在停止，草稿已保留。'
      : row.status !== 'running' || !running ? '尚未进入可追加的运行状态，草稿已保留。'
      : bot.matterId || bot.delivery || bot.mandateId || bot.consultation || bot.delegationWakeup || bot.delegation
        ? '请在原任务中继续处理，草稿已保留。' : undefined
    const turnInput = blocked ? 'blocked' : getDefaultAgentRuntimeRegistry()
      .steerAvailability(String(running?.host ?? row.agentHost), id)
    return { ...row, turnInput, turnInputReason: blocked, supplements: items }
  })
}

export function settledGuidance(active: ActiveRun | undefined, host: string, jobId: string, convId: string) {
  const drainedSteers = getDefaultAgentRuntimeRegistry()
    .drainUnconsumedSteers(host, jobId)
    .map((s) => ({
      ...s,
      conversationId: convId,
      jobId,
    }))
  const hasUnconsumedSteers = drainedSteers.length > 0
  const guidance = [...active?.openCodeGuidance ?? []].map(([steerId, guide]) => ({
    steerId, requestId: guide.requestId, status: guide.status,
    ...(guide.status === 'unused' ? { text: guide.text } : {}),
  }))
  const steerUnconfirmed = Boolean(active?.pendingSteerRequestId) || guidance.some(item => item.status === 'unknown')
  return { drainedSteers, hasUnconsumedSteers, guidance, steerUnconfirmed }
}

/** Only OpenCode has a model-level relay receipt. Preserve its existing write guard. */
export function recoverGuidance(ctx: RoundRuntimeContext, jobId: string) {
  const items = new Map<string, ModelRow>()
  for (const { kind, payload: p } of ctx.store.guidanceEvents([jobId])) {
    if (typeof p.steerId !== 'string') continue
    if (kind === 'botSteerSubmitted' && p.host === 'opencode') {
      items.set(p.steerId, { steerId: p.steerId, requestId: p.requestId, text: p.text, status: 'unknown' })
    } else if (kind === 'botSteerDegradedToQueue' || kind === 'botSteerRejected') {
      items.delete(p.steerId)
    } else if (kind === 'botSteerStatus') {
      const item = items.get(p.steerId)
      if (item && item.requestId === p.requestId) item.status = p.status
    }
  }
  return [...items.values()].map(({ text, ...item }) => item.status === 'unused' ? { ...item, text } : item)
}
