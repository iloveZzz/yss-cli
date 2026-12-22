import { setImmediate as tick } from 'node:timers/promises'
import { z } from 'zod'
import { summarizeRoundProcess, type Confirmation } from '../../protocol/contracts/bot-process.js'
import { historicalJob, recordedJob, terminalJobStatus } from './history.js'
import { opaqueId, WorkbenchError } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'

const eventNumber = z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.int().nonnegative())
const pageRequest = z.object({ before: eventNumber.optional(), view: z.literal('conversation').optional() }).strict()
export const jobCursor = z.object({ after: eventNumber.optional() }).strict()
const itemKinds: Record<string, string> = {
  agentMessage: 'message', 'item/agentMessage/delta': 'message',
  piReasoning: 'reasoning', 'item/piReasoning/delta': 'reasoning',
  grokProgress: 'progress', userMessage: 'user',
  commandExecution: 'command', 'item/commandExecution/outputDelta': 'command',
  fileChange: 'files', piTool: 'tool', piCompaction: 'tool', piQuestionResult: 'question',
}
const statusLabels: Record<string, string> = {
  run: '准备工作区', hostThread: '已连接原会话', hostTurn: '已接收任务',
  inputRequested: '等待输入或授权', inputResolved: '已提交答复',
  finished: '本轮执行结束', plan: '已核对操作内容', query: '读取外部关联',
}
const errorKinds = new Set(['error', 'failed', 'progressError', 'unsupportedRequest'])

type Event = ReturnType<WorkbenchStore['jobEvents']>['items'][number]
type Activity = {
  id: number, updatedEventId: number, createdAt: unknown, kind: string, text: string, status: string,
  toolBreaks?: number[],
  exitCode: number | null, output?: string, textTruncated?: boolean, itemId?: string, operation?: string, toolSource?: string,
  turnId?: string, projectId?: string, projectLabel?: string, path?: string, error?: string, errorCode?: string,
  hint?: string, displayPath?: string, durationMs?: number, question?: ModelRow, citations?: unknown[],
}
function object(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}
function text(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && value.length > 0) ?? ''
}
function message(value: ModelRow) {
  const parts = Array.isArray(value.content) ? value.content.map(part => text(object(part).text)).filter(Boolean) : []
  return text(value.text, value.message, value.output, object(value.error).message, parts.join('\n'))
}
function eventKind(event: string, payload: ModelRow, item: ModelRow) {
  if (event === 'inputRequested' && object(payload.request).protocolMethod === 'pi/askSpecQuestion') return 'question'
  const key = text(item.type, event)
  if (Object.hasOwn(itemKinds, key)) return itemKinds[key]
  if (errorKinds.has(event) || typeof payload.error === 'object' && payload.error) return 'error'
  if (Object.hasOwn(statusLabels, event) || ['status', 'stateChanged', 'piStatus'].includes(event)) return 'status'
  return 'info'
}

export function readJob(store: WorkbenchStore, id: string, allowDelivery = false) {
  const record = store.extensionById('job', opaqueId.parse(id))
  if (!record) throw new WorkbenchError('NOT_FOUND', '未找到对应作业。', 404)
  if (!allowDelivery && !historicalJob(record)) {
    throw new WorkbenchError('NOT_READY', '此执行须先核对原 Bot 工程任务的访问范围。', 409)
  }
  return recordedJob(record)
}

function appendActivity(rows: Map<string, Activity>, event: Event, lastTool: number) {
  const raw = object(event.payload)
  const payload = !raw.item && !raw.itemId && raw.params ? { ...raw, ...object(raw.params) } : raw
  const item = object(payload.item)
  const name = String(event.kind)
  const kind = eventKind(name, payload, item)
  const itemId = kind === 'question'
    ? text(payload.requestId)
    : text(payload.itemId, payload.toolCallId, kind === 'tool' ? payload.id : '', item.id)
  const key = itemId ? JSON.stringify([kind, text(payload.turnId), itemId]) : String(event.id)
  let row = rows.get(key)
  const body = text(message(item), message(payload))
  const delta = text(payload.delta, object(payload.delta).text)
  if (!row) {
    if (!body && !delta && kind === 'info') return
    row = { id: event.id, updatedEventId: event.id, createdAt: event.createdAt, kind,
      text: '', status: '', exitCode: null }
    if (itemId) row.itemId = itemId
    if (typeof payload.turnId === 'string' && payload.turnId) row.turnId = payload.turnId
    rows.set(key, row)
  }
  const previousEventId = row.updatedEventId
  row.updatedEventId = event.id
  const fields = { ...payload, ...item }
  const started = name === 'item/started' && (kind === 'tool' || kind === 'command')
  const status = text(fields.status, name === 'item/completed' ? 'completed' : started ? 'inProgress' : '', row.status)
  if ((kind === 'tool' || kind === 'command') && ['completed', 'failed', 'cancelled', 'canceled', 'interrupted', 'stopped'].includes(row.status)
    && ['running', 'inProgress', 'pending'].includes(status)) return
  row.status = status
  const cap = 2 * 1024 * 1024
  if (kind === 'command') {
    row.text = text(fields.command, row.text, body).slice(0, cap)
    row.output = (text(fields.aggregatedOutput, fields.output, row.output) + delta).slice(0, cap)
  } else if (kind === 'tool') {
    row.text = (delta ? row.text + delta : text(body, row.text)).slice(0, cap)
  } else {
    const next = delta ? row.text + delta : text(body, row.text, Object.hasOwn(statusLabels, name) ? statusLabels[name] : '', name)
    if (kind === 'message') {
      // ACP hosts reuse one message across tool calls. Keep UTF-16 offsets for
      // presentation only, including when the tool and delta span event pages.
      if (!delta && lastTool && !next.startsWith(row.text)) {
        delete row.toolBreaks
      } else if (previousEventId < lastTool && row.text && row.text.length < cap && next.length > row.text.length) {
        const breaks = row.toolBreaks ??= []
        breaks.push(row.text.length)
      }
      if (next.length > cap) row.textTruncated = true
      else if (body && !delta) delete row.textTruncated
    }
    row.text = next.slice(0, cap)
  }
  if (typeof fields.exitCode === 'number') row.exitCode = fields.exitCode
  if (typeof fields.durationMs === 'number' && Number.isFinite(fields.durationMs)) row.durationMs = fields.durationMs
  const properties = ['operation', 'projectId', 'projectLabel', 'error', 'errorCode', 'hint', 'displayPath'] as const
  for (const property of properties) {
    if (typeof fields[property] === 'string') row[property] = fields[property]
  }
  if (name === 'piCompaction' || item.type === 'piCompaction') row.operation = 'compact'
  const source = text(fields.toolSource, kind === 'tool' ? fields.source : '')
  if (source) row.toolSource = source
  row.path = text(fields.reviewPath, fields.path, row.path) || undefined
  if (Array.isArray(fields.citations)) row.citations = fields.citations
  if (kind === 'question' && itemId) {
    const request = object(payload.request)
    const question = object(row.question)
    row.question = {
      requestId: itemId, questionId: text(fields.questionId, request.questionId, question.questionId),
      reason: text(fields.reason, request.reason, question.reason),
      options: fields.options ?? request.options ?? question.options ?? [],
      answer: text(fields.answer, question.answer) || null,
      responseId: text(fields.responseId, question.responseId) || null,
      error: text(fields.error, question.error) || null,
    }
  }
}

async function activityIndex(store: WorkbenchStore, id: string, signal: AbortSignal, allowDelivery = false) {
  const job = readJob(store, id, allowDelivery)
  const rows = new Map<string, Activity>()
  let cursor = 0
  let lastTool = 0
  let prompt: string | undefined
  const pending = new Map<string, Event>()
  const confirmations = new Map<string, Confirmation>()
  let confirmationsComplete = true
  while (true) {
    signal.throwIfAborted()
    const page = store.jobEvents(id, cursor)
    for (const event of page.items) {
      if (job.bot && event.kind === 'piTool') lastTool = event.id
      appendActivity(rows, event, lastTool)
      const payload = object(event.payload)
      const requestId = text(payload.requestId)
      if (!confirmations.has(requestId) && (event.kind === 'inputRequested' || event.kind === 'botGuiApproval')) {
        const method = object(payload.request).protocolMethod
        const kind = event.kind === 'botGuiApproval' ? 'guiApproval'
          : method === 'bot/askStructuredInput' ? 'structuredInput'
          : method === 'bot/askQuestion' || method === 'pi/askSpecQuestion' ? 'question'
          : method === 'bot/requestWrite' ? 'writeApproval' : undefined
        if (kind) {
          if (!requestId || (kind === 'guiApproval' && payload.status && payload.status !== 'waiting')) confirmationsComplete = false
          else confirmations.set(requestId, { requestId, eventId: event.id, kind })
        }
      }
      if (event.kind === 'inputRequested' && requestId) pending.set(requestId, event)
      if (event.kind === 'inputResolved' && requestId) pending.delete(requestId)
      if (event.kind === 'run') prompt = text(payload.prompt) || prompt
    }
    cursor = page.nextAfter
    if (!page.hasMore) break
    await tick(undefined, { signal })
  }
  return { job, items: [...rows.values()], cursor, prompt, pending: [...pending.values()], confirmations: [...confirmations.values()], confirmationsComplete }
}

/** Read the public assistant messages from the same paged event stream as the conversation view. */
export async function publicJobReply(store: WorkbenchStore, id: string, signal: AbortSignal) {
  const { items } = await activityIndex(store, id, signal)
  const messages = items.filter(item => item.kind === 'message')
  const truncated = messages.some(item => item.textTruncated)
  return { text: messages.map(item => item.text).join('\n\n'), truncated }
}

export async function localActivities(store: WorkbenchStore, id: string, query: unknown, signal: AbortSignal,
  onlyKind?: 'message', allowDelivery = false) {
  const { before, view } = pageRequest.parse(query)
  const { job, items, cursor, prompt, pending, confirmations, confirmationsComplete } = await activityIndex(store, id, signal, allowDelivery)
  const process = view === 'conversation' && job.bot && before === undefined
    ? summarizeRoundProcess(items, confirmations) : undefined
  if (process && !confirmationsComplete) process.complete = false
  const finished = terminalJobStatus(String(job.status))
  const filtered = items.filter(row => (!onlyKind || row.kind === onlyKind) && (before === undefined || row.id < before) &&
    (view !== 'conversation' || ['message', 'user', 'reasoning', 'tool', 'command', 'files', 'progress', 'question', 'error'].includes(row.kind)))
  let used = 0
  let start = filtered.length
  for (const row of filtered.slice(-50).reverse()) {
    used += Buffer.byteLength(row.text)
    if (used > 2 * 1024 * 1024 && start < filtered.length) break
    start--
  }
  return { items: filtered.slice(start).map(row => view === 'conversation' ? row : {
      ...row, text: row.text.slice(0, 240), output: undefined, citations: undefined,
    }), total: items.length, hasOlder: start > 0, cursor, terminal: finished, process,
    runId: job.agentRunId ?? null, host: job.agentHost ?? null, prompt,
    commandExecution: job.commandExecution, pendingInputs: finished ? [] : pending,
    latestMessage: items.findLast(row => row.kind === 'message')?.text.slice(0, 240) ?? null,
  }
}

export async function localActivity(store: WorkbenchStore, id: string, first: string, signal: AbortSignal, allowDelivery = false) {
  const activityId = eventNumber.parse(first)
  const row = (await activityIndex(store, id, signal, allowDelivery)).items.find(item => item.id === activityId)
  if (!row) throw new WorkbenchError('NOT_FOUND', '活动记录不存在。', 404)
  return row
}
