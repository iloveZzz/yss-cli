import { objectValue, type AssistantCitation, type JobActivity, type JobEvent } from '@/services/workbench-platform'

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function assistantCitations(value: unknown): AssistantCitation[] {
  if (!Array.isArray(value)) return []
  const result: AssistantCitation[] = []
  for (const raw of value.slice(0, 12)) {
    const { number, marker, kind, projectId, path, startLine, endLine, snippet, digest, snippetTruncated,
      activityId, command, exitCode } = objectValue(raw)
    if (!positiveInteger(number) || number > 12 || result.some(citation => citation.number === number) ||
      typeof marker !== 'string' || !/^\{\{yss-citation:[0-9a-f]{32}:\d{1,2}\}\}$/.test(marker) ||
      !marker.endsWith(`:${number}}}`)) continue
    if (kind === 'command' && positiveInteger(activityId) && typeof command === 'string') {
      result.push({ number, marker, kind, activityId, command,
        exitCode: typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? exitCode : null })
    } else if ((kind === 'excerpt' || kind === 'file') && typeof projectId === 'string' && projectId &&
      typeof path === 'string' && path && positiveInteger(startLine) && positiveInteger(endLine) && endLine >= startLine &&
      typeof snippet === 'string' && typeof digest === 'string' && digest) {
      result.push({ number, marker, kind, projectId, path, startLine, endLine, snippet, digest,
        snippetTruncated: snippetTruncated === true })
    }
  }
  return result
}

export function isPiQuestion(event: JobEvent) {
  return objectValue(objectValue(event.payload).request).protocolMethod === 'pi/askSpecQuestion'
}

export function isJobApproval(event: JobEvent) {
  const payload = objectValue(event.payload)
  const method = text(objectValue(payload.request).protocolMethod ?? payload.protocolMethod)
  return method.endsWith('/requestApproval') || method === 'execCommandApproval' || method === 'applyPatchApproval'
}

export function activityKey(kind: JobActivity['kind'], itemId: string, turnId?: string) {
  return JSON.stringify([kind, turnId ?? '', itemId])
}

export function conversationEvent(
  event: JobEvent,
  lookup: (key: string) => JobActivity | undefined,
  sdkText?: string
): JobActivity | undefined {
  const raw = objectValue(event.payload)
  const payload = !raw.item && !raw.itemId && raw.params ? { ...raw, ...objectValue(raw.params) } : raw
  const item = objectValue(payload.item)
  const turnId = text(payload.turnId) || undefined
  const row = (kind: JobActivity['kind'], body: string, status: string): JobActivity => ({
    id: event.id,
    updatedEventId: event.id,
    createdAt: event.createdAt,
    turnId,
    kind,
    text: body,
    status,
    exitCode: null
  })
  const find = (kind: JobActivity['kind'], id: string) => lookup(activityKey(kind, id, turnId))
  const update = (previous: JobActivity, changes: Partial<JobActivity>) =>
    event.id > previous.updatedEventId
      ? { ...previous, ...changes, updatedEventId: event.id }
      : undefined

  if (event.kind === 'inputRequested' && isPiQuestion(event)) {
    const params = objectValue(objectValue(payload.request).params)
    const detail = objectValue(Array.isArray(params.questions) ? params.questions[0] : null)
    const requestId = text(payload.requestId)
    const questionId = text(detail.id)
    if (!requestId || !questionId || !text(detail.question)) return
    const options = Array.isArray(detail.options)
      ? detail.options.map((option: unknown) => text(objectValue(option).label)).filter(Boolean)
      : []
    return {
      ...row('question', text(detail.question), 'pending'),
      itemId: requestId,
      question: {
        requestId,
        questionId,
        reason: text(params.reason),
        options,
        answer: null,
        responseId: null,
        error: null
      }
    }
  }
  if (event.kind === 'inputResolved' || event.kind === 'piQuestionResult') {
    const previous = find('question', text(payload.requestId))
    if (!previous?.question) return
    if (event.kind === 'inputResolved') return update(previous, { status: 'saving' })
    const responseId = text(payload.responseId) || null
    const answer = text(payload.answer) || null
    return update(previous, {
      status: responseId && answer ? 'saved' : 'failed',
      question: { ...previous.question, responseId, answer, error: text(payload.error) || null }
    })
  }
  if (event.kind === 'piTool') {
    const toolCallId = text(payload.itemId) || text(payload.toolCallId) || text(payload.id) || text(item.id)
    const rawSource = payload.toolSource ?? payload.source
    const toolSource = rawSource === 'workbench' || rawSource === 'builtin' || rawSource === 'extension'
      ? rawSource
      : undefined
    const durationMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)
      ? payload.durationMs
      : undefined
    if (toolCallId) {
      const previous = find('tool', toolCallId)
      const incoming = text(payload.status)
      let status = previous?.status || 'pending'
      if (['completed', 'failed', 'cancelled', 'canceled', 'interrupted', 'stopped'].includes(incoming)) status = incoming
      else if (['running', 'inProgress'].includes(incoming) && ['pending', 'running', 'inProgress'].includes(status)) status = 'inProgress'
      const body = typeof payload.message === 'string' && payload.message ? payload.message : previous?.text || ''
      const operation = text(payload.operation) || previous?.operation
      const details = {
        operation,
        toolSource: toolSource ?? previous?.toolSource,
        projectId: text(payload.projectId) || previous?.projectId,
        projectLabel: text(payload.projectLabel) || previous?.projectLabel,
        path: text(payload.reviewPath) || text(payload.path) || previous?.path,
        displayPath: text(payload.displayPath) || previous?.displayPath,
        error: text(payload.error) || previous?.error,
        errorCode: text(payload.errorCode) || previous?.errorCode,
        hint: text(payload.hint) || previous?.hint,
        durationMs: durationMs ?? previous?.durationMs
      }
      return previous
        ? update(previous, { text: body, status, ...details })
        : { ...row('tool', body, status), itemId: toolCallId, ...details }
    }
    return {
      ...row('tool', text(payload.message), text(payload.status) || 'completed'),
      itemId: text(payload.id) || undefined,
      operation: text(payload.operation) || undefined,
      toolSource,
      projectId: text(payload.projectId) || undefined,
      projectLabel: text(payload.projectLabel) || undefined,
      path: text(payload.reviewPath) || text(payload.path) || undefined,
      displayPath: text(payload.displayPath) || undefined,
      error: text(payload.error) || undefined,
      errorCode: text(payload.errorCode) || undefined,
      hint: text(payload.hint) || undefined,
      durationMs,
      commandExecution: payload.commandExecution === 'host' || payload.commandExecution === 'sandbox' ? payload.commandExecution : undefined
    }
  }
  const itemId = text(item.id) || text(payload.itemId)
  if (itemId && item.type === 'grokProgress' && event.kind === 'item/completed' && text(item.text)) {
    const previous = find('progress', itemId)
    return previous
      ? update(previous, { text: text(item.text) })
      : { ...row('progress', text(item.text), 'completed'), itemId }
  }
  if (itemId && event.kind === 'item/commandExecution/outputDelta') {
    const previous = find('command', itemId)
    return previous ? update(previous, {}) : undefined
  }
  if (itemId && (item.type === 'piReasoning' || event.kind === 'item/piReasoning/delta')) {
    const previous = find('reasoning', itemId)
    const delta = event.kind === 'item/piReasoning/delta'
    const status = text(item.status) || (event.kind === 'item/completed' ? 'completed' : 'inProgress')
    const body = typeof item.text === 'string' ? item.text : (previous?.text ?? '') + (delta ? text(payload.delta) : '')
    const durationMs = typeof item.durationMs === 'number' ? item.durationMs : previous?.durationMs
    return previous
      ? update(previous, { text: body, status, durationMs })
      : { ...row('reasoning', body, status), itemId, durationMs }
  }
  if (itemId && item.type === 'piCompaction') {
    const kind = 'tool'
    const previous = find(kind, itemId)
    const status = text(item.status) || (event.kind === 'item/started' ? 'inProgress' : 'completed')
    const body = text(item.text)
    const details = { operation: 'compact' }
    return previous
      ? update(previous, { text: body, status, ...details })
      : { ...row(kind, body, status), itemId, ...details }
  }
  if (itemId && (event.kind === 'item/agentMessage/delta' || item.type === 'agentMessage')) {
    const previous = find('message', itemId)
    const delta = event.kind === 'item/agentMessage/delta'
    const body = sdkText ?? (delta ? (previous?.text ?? '') + text(payload.delta) : text(item.text))
    const status = delta ? '' : 'completed'
    const valid = event.kind === 'item/completed' ? assistantCitations(item.citations) : []
    const citations = valid.length ? valid : undefined
    return previous
      ? update(previous, { text: body, status, citations })
      : { ...row('message', body, status), itemId, citations }
  }
  if (item.type === 'commandExecution' && itemId) {
    const status = text(item.status) || (event.kind === 'item/started' ? 'inProgress' : 'completed')
    const previous = find('command', itemId)
    if (event.kind === 'item/started' && previous && ['completed', 'failed', 'cancelled', 'canceled', 'interrupted', 'stopped'].includes(previous.status)) return
    const details: Partial<JobActivity> = { status }
    if (item.commandExecution === 'host' || item.commandExecution === 'sandbox') details.commandExecution = item.commandExecution
    if (typeof item.exitCode === 'number') details.exitCode = item.exitCode
    const signal = objectValue(item.terminationSignal)
    if (typeof signal.number === 'number' && Number.isInteger(signal.number) && signal.number > 0) {
      details.terminationSignal = { number: signal.number, name: text(signal.name) || undefined }
    }
    if (Array.isArray(item.commandDiagnostics)) {
      details.commandDiagnostics = item.commandDiagnostics.flatMap((entry: unknown) => {
        const diagnostic = objectValue(entry)
        const code = text(diagnostic.code)
        const message = text(diagnostic.message)
        return code && message ? [{ code, message, hint: text(diagnostic.hint) }] : []
      })
    }
    return previous
      ? update(previous, details)
      : { ...row('command', text(item.command), status), itemId, ...details }
  }
  if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    const paths = item.changes.map((change: unknown) => text(objectValue(change).path)).filter(Boolean)
    return {
      ...row('files', paths.join('\n'), text(item.status) || 'completed'),
      itemId,
      projectId: text(item.projectId) || undefined,
      path: text(item.reviewPath) || undefined,
      operation: text(item.operation) || undefined
    }
  }
  const error = text(payload.message) || text(objectValue(payload.error).message)
  if (['error', 'failed', 'progressError', 'unsupportedRequest'].includes(event.kind)) {
    return row('error', error || '运行遇到问题', text(payload.status))
  }
  if (error && ['status', 'stateChanged', 'finished'].includes(event.kind)) {
    return row('error', error, text(payload.status))
  }
}
