import { terminalJobStatus } from '../../../kernel/storage/history.js'
import { readJob } from '../../../kernel/storage/local-activities.js'
import { asArray, asObject, epochMs, failureLabel, toolTitle, type TraceStep } from './local-bot-prompt.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

/** Build step/timeline trace for a normal Bot round (`GET /api/bots/:id/rounds/:job/trace`). */
export function buildBotRoundTrace(store: WorkbenchStore, conversationId: string, jobId: string): ModelRow {
    const convId = opaqueId.parse(conversationId)
    const id = opaqueId.parse(jobId)
    const job = readJob(store, id, true)
    const bot = asObject(job.bot)
    if ((job.kind !== 'botRound' && job.kind !== 'bot') || bot.conversationId !== convId) {
      throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
    }

    const origin = epochMs(job.createdAt) ?? Date.now()
    const cutoff = store.lastEventId(id)
    let duration = 0
    let partial = false
    const steps = new Map<string, TraceStep>()
    let plan: unknown[] = []
    const questions = new Map<string, ModelRow>()
    let usage: ModelRow | null = null
    let contextUsage: ModelRow | null = null
    let contextInjection: ModelRow | null = null
    let hostCompacted = false
    const readOnlyToolCalls: ModelRow[] = []
    let model: { provider: string, id: string } | null = null

    const updateStep = (
      at: number,
      activity: {
        id: string
        kind: 'model' | 'tool' | 'wait' | 'request'
        title: string
        eventStatus: string
        code?: unknown
        questionId: string | null
      },
    ) => {
      const finished: TraceStep['outcome'] =
        activity.eventStatus === 'completed'
          ? 'completed'
          : activity.eventStatus === 'failed'
            ? 'failed'
            : activity.eventStatus === 'stopped' || activity.eventStatus === 'canceled'
              ? 'stopped'
              : null
      const existing = steps.get(activity.id)
      if (!existing) {
        steps.set(activity.id, {
          id: activity.id,
          kind: activity.kind,
          title: activity.title,
          start: at,
          end: finished ? at : null,
          outcome: finished,
          error: finished === 'failed' ? failureLabel(activity.code) : null,
          questionId: activity.questionId,
        })
        return
      }
      if (existing.end !== null) return
      if (finished) {
        existing.end = Math.max(at, existing.start)
        existing.outcome = finished
        if (finished === 'failed') {
          existing.error = failureLabel(activity.code)
        }
      }
    }

    let cursor = 0
    while (cursor < cutoff) {
      const page = store.eventsThrough(id, cursor, cutoff)
      if (!page.length) break
      for (const evt of page) {
        const createdMs = epochMs(evt.createdAt)
        const at = createdMs !== null ? Math.max(0, createdMs - origin) : duration
        const p = evt.payload

        if (evt.kind === 'finished' && p.status === 'interrupted' && asObject(p.error).code === 'INTERRUPTED') {
          partial = true
          continue
        }
        duration = Math.max(duration, at)

        switch (evt.kind) {
          case 'agentDispatching':
            updateStep(at, { id: 'acp-request', kind: 'request', title: 'ACP 请求', eventStatus: 'running', questionId: null })
            break
          case 'finished':
            if (steps.has('acp-request')) {
              const s = p.status === 'completed' ? 'completed' : p.status === 'canceled' ? 'stopped' : p.status === 'failed' ? 'failed' : 'running'
              updateStep(at, { id: 'acp-request', kind: 'request', title: 'ACP 请求', eventStatus: s, questionId: null })
            }
            break
          case 'botModelCall':
            if (typeof p.index === 'number') {
              updateStep(at, {
                id: `model-${p.index}`,
                kind: 'model',
                title: '模型调用',
                eventStatus: typeof p.status === 'string' ? p.status : '',
                questionId: null,
              })
            }
            break
          case 'botToolStarted':
          case 'botToolCompleted':
          case 'botToolFinished':
          case 'piTool':
            if (typeof p.id === 'string' && p.id) {
              const s = evt.kind === 'botToolStarted'
                ? 'running'
                : evt.kind === 'botToolCompleted'
                  ? 'completed'
                  : (typeof p.status === 'string' ? p.status : '')
              updateStep(at, {
                id: `tool-${p.id}`,
                kind: 'tool',
                title: toolTitle(p.operation),
                eventStatus: s,
                code: p.errorCode,
                questionId: null,
              })
            }
            break
          case 'piPlan':
            if (Array.isArray(p.steps)) plan = p.steps
            break
          case 'inputRequested': {
            const req = asObject(p.request)
            if (req.protocolMethod === 'bot/askQuestion' && typeof p.requestId === 'string') {
              const reqParams = asObject(req.params)
              const question = asArray(reqParams.questions)[0]
              const promptText = question && typeof question.question === 'string' ? question.question : null
              if (promptText) {
                const options = asArray(question?.options)
                  .filter(opt => typeof opt.label === 'string')
                  .map(opt => ({ label: String(opt.label) }))
                questions.set(p.requestId, {
                  id: p.requestId,
                  eventId: evt.id,
                  prompt: promptText,
                  options,
                  reason: typeof reqParams.reason === 'string' ? reqParams.reason : '',
                  answer: null,
                  state: 'open',
                  start: at,
                })
              } else {
                partial = true
              }
              updateStep(at, {
                id: `wait-${p.requestId}`,
                kind: 'wait',
                title: '等待用户答复',
                eventStatus: 'running',
                questionId: promptText ? p.requestId : null,
              })
            }
            break
          }
          case 'botQuestionResult':
            if (typeof p.requestId === 'string' && questions.has(p.requestId)) {
              const q = questions.get(p.requestId)!
              q.answer = p.answer ?? null
              q.state = 'answered'
              updateStep(at, {
                id: `wait-${p.requestId}`,
                kind: 'wait',
                title: '等待用户答复',
                eventStatus: 'completed',
                questionId: p.requestId,
              })
            }
            break
          case 'acpContextUsage': {
            const used = typeof p.used === 'number' && Number.isFinite(p.used) ? p.used : null
            const size = typeof p.size === 'number' && Number.isFinite(p.size) && p.size > 0 ? p.size : null
            if (used !== null) {
              contextUsage = {
                reportedAt: at,
                used,
                size,
                ratio: size ? Number((used / size).toFixed(4)) : null,
              }
            }
            break
          }
          case 'botContextInjection':
            contextInjection = p
            break
          case 'hostCompacted':
            hostCompacted = true
            break
          case 'botReadOnlyToolCall':
            readOnlyToolCalls.push({ at, ...p })
            break
          case 'piUsage': {
            const turn = asObject(p.turn)
            if (Object.keys(turn).length > 0) {
              usage = {
                reportedAt: at,
                tokens: turn.total,
                cacheRead: turn.cacheRead,
                costUsd: turn.cost,
              }
            }
            break
          }
          case 'acpConfiguration':
            if (typeof p.provider === 'string' && typeof p.model === 'string' && p.provider && p.model) {
              model = { provider: p.provider, id: p.model }
            }
            break
          case 'piStatus': {
            const m = asObject(p.model)
            if (typeof m.provider === 'string' && typeof m.id === 'string' && m.provider && m.id) {
              model = { provider: m.provider, id: m.id }
            }
            break
          }
        }
      }
      cursor = page[page.length - 1].id
    }

    const terminal = terminalJobStatus(String(job.status ?? ''))
    if (terminal) {
      if (job.status !== 'interrupted') {
        const updatedMs = epochMs(job.updatedAt)
        if (updatedMs !== null) {
          duration = Math.max(duration, updatedMs - origin)
        }
      }
      for (const step of steps.values()) {
        if (step.end !== null) continue
        if (job.status === 'canceled' && step.kind === 'wait') {
          step.end = duration
          step.outcome = 'stopped'
        } else {
          step.outcome = 'unknown'
          partial = true
        }
      }
      for (const q of questions.values()) {
        if (q.state !== 'open') continue
        q.state = 'closed'
        q.closeReason = job.status === 'interrupted' || job.status === 'recoveryRequired'
          ? 'interrupted'
          : ['canceled', 'cancelled', 'stopped'].includes(String(job.status)) ? 'stopped' : 'unanswered'
      }
    } else {
      duration = Math.max(duration, Date.now() - origin)
    }

    if (![...steps.values()].some(s => s.kind === 'model')) {
      partial = true
    }

    const sortedSteps = [...steps.values()].sort((a, b) => a.start - b.start)
    const sortedQuestions = [...questions.values()].sort((a, b) => Number(a.eventId ?? 0) - Number(b.eventId ?? 0))
    return {
      job,
      terminal,
      duration,
      partial,
      steps: sortedSteps,
      plan,
      questions: sortedQuestions,
      model,
      usage,
      contextUsage,
      contextInjection,
      hostCompacted,
      readOnlyToolCalls,
    }
  }

