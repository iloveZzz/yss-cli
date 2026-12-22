import { roundTiming } from './rounds/round-timing.js'
import { explorationTrace } from './trace-exploration.js'
import { correlateRetrievals } from './trace-retrieval.js'
import { contextTrace } from './rounds/context-trace.js'
import { terminalJobStatus } from '../../../kernel/storage/history.js'
import { readJob } from '../../../kernel/storage/local-activities.js'
import { asArray, asObject, epochMs, failureLabel, toolTitle, type TraceStep } from './local-bot-prompt.js'
import {
  isMeaninglessErrorText,
  normalizeTraceErrorSummary,
  redactTraceText,
  summarizeInlineText,
  TRACE_DETAIL_MAX_CHARS,
} from '../domain/trace-redaction.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

export interface TraceViewerAccess {
  restricted?: boolean
  reason?: string | null
}

interface HostCapabilityProfile {
  hostLabel: string
  capabilities: {
    tokenUsage: boolean
    cacheUsage: boolean
    costUsage: boolean
    perCallModelSteps: boolean
  }
}

const HOST_CAPABILITY_PROFILES: Record<string, HostCapabilityProfile> = {
  pi: {
    hostLabel: 'Pi',
    capabilities: {
      tokenUsage: true,
      cacheUsage: true,
      costUsage: true,
      perCallModelSteps: true,
    },
  },
  dsh: {
    hostLabel: 'DSH',
    capabilities: {
      tokenUsage: false,
      cacheUsage: false,
      costUsage: false,
      perCallModelSteps: false,
    },
  },
  grok: {
    hostLabel: 'Grok（历史只读）',
    capabilities: {
      tokenUsage: false,
      cacheUsage: false,
      costUsage: false,
      perCallModelSteps: false,
    },
  },
}

const DEFAULT_HOST_PROFILE: HostCapabilityProfile = {
  hostLabel: '历史/未知宿主',
  capabilities: {
    tokenUsage: false,
    cacheUsage: false,
    costUsage: false,
    perCallModelSteps: false,
  },
}

const SCOPED_READONLY_TOOLS = new Set([
  'search_memory_and_history', 'read_project_wiki', 'read_skill',
])

const POLICY_DENIAL_CODES = new Set([
  'host_permission_denied',
  'permission_denied',
  'policy_denied',
  'forbidden',
  'path_outside_scope',
  'protected_path',
  'unsafe_path',
  'read_only',
  'project_read_only',
  'gui_disabled',
  'out_of_whitelist_app',
  'out_of_whitelist_origin',
  'non_http_or_file_url',
  'redirect_or_cross_origin_blocked',
  'sensitive_denylist',
  'personal_browser_blocked',
  'self_automation_blocked',
  'secure_text_field_blocked',
  'desktop_or_unrestricted_blocked',
  'clipboard_blocked',
  'quit_or_kill_blocked',
  'g2_native_chrome_or_unsupported_tool',
  'run_steps_foreground_blocked',
  'run_script_fail_closed',
  'launch_app_args_or_url_blocked',
  'upload_protected_or_invalid_file',
  'mid_turn_widening_blocked',
  'level_insufficient',
])

function resolveHostProfile(rawHost: unknown): { host: string | null, profile: HostCapabilityProfile } {
  const normalized = typeof rawHost === 'string' && rawHost.trim() ? rawHost.trim().toLowerCase() : null
  if (!normalized) return { host: null, profile: DEFAULT_HOST_PROFILE }
  return {
    host: normalized,
    profile: HOST_CAPABILITY_PROFILES[normalized] ?? {
      ...DEFAULT_HOST_PROFILE,
      hostLabel: normalized.toUpperCase(),
    },
  }
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeToolSource(value: unknown): TraceStep['source'] {
  if (value === 'workbench' || value === 'builtin' || value === 'extension') return value
  return null
}

/** Build step/timeline trace for a normal Bot round (`GET /api/bots/:id/rounds/:job/trace`). */
export function buildBotRoundTrace(
  store: WorkbenchStore,
  conversationId: string,
  jobId: string,
  viewer?: TraceViewerAccess,
): ModelRow {
  const convId = opaqueId.parse(conversationId)
  const id = opaqueId.parse(jobId)
  const job = readJob(store, id, true)
  const bot = asObject(job.bot)
  if ((job.kind !== 'botRound' && job.kind !== 'bot') || bot.conversationId !== convId) {
    throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
  }

  const restricted = viewer?.restricted === true
  const restrictionReason = restricted
    ? (viewer?.reason || '当前查阅权限受限，已收起受限工程命令输出与目标路径细节。')
    : null

  const origin = epochMs(job.createdAt) ?? Date.now()
  const timing = roundTiming(epochMs(job.agentStartedAt))
  const cutoff = store.lastEventId(id)
  let duration = 0
  let partial = false
  const steps = new Map<string, TraceStep>()
  const reasoningBuffers = new Map<string, { text: string, start: number }>()
  const openStructuredWaits: string[] = []
  let plan: unknown[] = []
  const questions = new Map<string, ModelRow>()
  const homeCommands = new Map<string, ModelRow>()
  let usage: ModelRow | null = null
  const usageTimeline: ModelRow[] = []
  const context = contextTrace(restricted)
  const retrievalKeys = new Map<string, string>()
  const readOnlyToolCalls: ModelRow[] = []
  const guiEvidence: ModelRow[] = []
  let model: { provider: string, id: string } | null = null
  let runtimeHostRaw: string | null = typeof bot.host === 'string' && bot.host.trim() ? bot.host.trim() : null
  let runtimeVersion: string | null = null
  let thinkingLevel: string | null = null
  let sandboxMode: string | null = null
  let configReadOnly: boolean | null = null

  const updateStep = (
    at: number,
    activity: {
      id: string
      kind: TraceStep['kind']
      title: string
      eventStatus: string
      code?: unknown
      exitCode?: number | null
      errorMessage?: string
      errorDetail?: string
      questionId: string | null
      source?: TraceStep['source']
      operation?: string | null
      toolCallId?: string | null
      target?: string | null
      detail?: string | null
      masked?: boolean
      truncated?: boolean
      waitType?: TraceStep['waitType']
      waitResolution?: TraceStep['waitResolution']
      charCount?: number | null
      forceDenied?: boolean
    },
  ) => {
    const normalizedCode = typeof activity.code === 'string' ? activity.code.trim().toLowerCase() : ''
    const isPolicyDenial = activity.forceDenied === true || (
      activity.eventStatus === 'failed'
      && activity.kind === 'tool'
      && typeof activity.operation === 'string'
      && (normalizedCode === 'host_permission_denied' || SCOPED_READONLY_TOOLS.has(activity.operation) || activity.operation.startsWith('cua_') ||
        (['pi', 'opencode', 'mcode'].includes(runtimeHostRaw ?? '') && ['read', 'write', 'edit', 'list_files', 'read_word_document', 'write_word_document'].includes(activity.operation)))
      && Boolean(normalizedCode)
      && POLICY_DENIAL_CODES.has(normalizedCode)
    )
    const finished: TraceStep['outcome'] =
      isPolicyDenial
        ? 'denied'
        : activity.eventStatus === 'completed'
          ? 'completed'
          : activity.eventStatus === 'failed'
            ? 'failed'
            : activity.eventStatus === 'stopped' || activity.eventStatus === 'canceled'
              ? 'stopped'
              : null

    let errorSummary: string | null = null
    let errorDetail: string | null = null
    let exitCode: number | null = typeof activity.exitCode === 'number' && Number.isFinite(activity.exitCode)
      ? activity.exitCode
      : null
    let masked = Boolean(activity.masked)
    let truncated = Boolean(activity.truncated)

    if (finished === 'failed' || finished === 'denied') {
      const normalized = normalizeTraceErrorSummary(
        activity.errorMessage,
        isPolicyDenial && !normalizedCode ? '本轮权限策略不允许此操作。' : failureLabel(activity.code),
      )
      errorSummary = normalized.summary
      errorDetail = normalized.detail
      if (exitCode === null && normalized.exitCode !== null) exitCode = normalized.exitCode
      masked ||= normalized.masked
      truncated ||= normalized.truncated

      if (activity.errorDetail && !isMeaninglessErrorText(activity.errorDetail)) {
        const cleanDetail = redactTraceText(activity.errorDetail, TRACE_DETAIL_MAX_CHARS)
        errorDetail = cleanDetail.text
        masked ||= cleanDetail.masked
        truncated ||= cleanDetail.truncated
      }
    }

    const errorCode = typeof activity.code === 'string' && activity.code.trim()
      ? activity.code.trim()
      : (isPolicyDenial ? 'policy_denied' : null)

    const existing = steps.get(activity.id)
    if (!existing) {
      steps.set(activity.id, {
        id: activity.id,
        kind: activity.kind,
        title: activity.title,
        start: at,
        end: finished ? at : null,
        outcome: finished,
        error: errorSummary,
        errorDetail,
        errorCode,
        exitCode,
        masked,
        truncated,
        questionId: activity.questionId,
        source: activity.source ?? null,
        operation: activity.operation ?? null,
        toolCallId: activity.toolCallId ?? null,
        target: activity.target ?? null,
        detail: activity.detail ?? null,
        waitType: activity.waitType ?? null,
        waitResolution: activity.waitResolution ?? null,
        charCount: activity.charCount ?? null,
      })
      return
    }
    if (activity.title.length > existing.title.length) {
      existing.title = activity.title
    }
    if (activity.source && !existing.source) existing.source = activity.source
    if (activity.operation && !existing.operation) existing.operation = activity.operation
    if (activity.target && !existing.target) { existing.target = activity.target; existing.title = activity.title }
    if (activity.detail) existing.detail = activity.detail
    if (activity.waitType && !existing.waitType) existing.waitType = activity.waitType
    if (activity.waitResolution) existing.waitResolution = activity.waitResolution
    if (typeof activity.charCount === 'number') existing.charCount = activity.charCount
    if (masked) existing.masked = true
    if (truncated) existing.truncated = true

    if (existing.end !== null && !activity.forceDenied) return
    if (finished) {
      existing.end = existing.end ?? Math.max(at, existing.start)
      existing.outcome = finished
      if (finished === 'failed' || finished === 'denied') {
        existing.error = errorSummary
        if (errorDetail) existing.errorDetail = errorDetail
        if (errorCode) existing.errorCode = errorCode
        if (exitCode !== null) existing.exitCode = exitCode
      }
    }
  }

  const finalizeReasoning = (itemId: string, at: number, explicitText?: string, outcomeStatus = 'completed') => {
    const buf = reasoningBuffers.get(itemId)
    const rawText = typeof explicitText === 'string' && explicitText.trim()
      ? explicitText
      : (buf?.text ?? '')
    const startAt = buf?.start ?? at
    reasoningBuffers.delete(itemId)
    if (!rawText.trim() && !steps.has(`reasoning-${itemId}`)) return
    const inline = summarizeInlineText(rawText, 96)
    const cleanDetail = redactTraceText(rawText.trim(), TRACE_DETAIL_MAX_CHARS)
    updateStep(startAt, {
      id: `reasoning-${itemId}`,
      kind: 'reasoning',
      title: inline.text ? `思考过程 · ${inline.text}` : '思考过程',
      eventStatus: 'running',
      questionId: null,
      detail: cleanDetail.text || null,
      masked: inline.masked || cleanDetail.masked,
      truncated: cleanDetail.truncated,
      charCount: rawText.length,
    })
    updateStep(Math.max(at, startAt), {
      id: `reasoning-${itemId}`,
      kind: 'reasoning',
      title: inline.text ? `思考过程 · ${inline.text}` : '思考过程',
      eventStatus: outcomeStatus,
      questionId: null,
      detail: cleanDetail.text || null,
      masked: inline.masked || cleanDetail.masked,
      truncated: cleanDetail.truncated,
      charCount: rawText.length,
    })
  }

  const children = explorationTrace(id, restricted)
  let cursor = 0
  while (cursor < cutoff) {
    const page = store.eventsThrough(id, cursor, cutoff)
    if (!page.length) break
    for (const evt of page) {
      const createdMs = epochMs(evt.createdAt)
      const at = createdMs !== null ? Math.max(0, createdMs - origin) : duration
      const p = evt.payload
      children.collect(evt.kind, p, at)

      if (evt.kind === 'finished' && p.status === 'interrupted' && asObject(p.error).code === 'INTERRUPTED') {
        partial = true
        continue
      }
      // A recovery interruption above records detection time, not the actual stop.
      timing.record(evt.kind, p, createdMs)
      duration = Math.max(duration, at)

      switch (evt.kind) {
        case 'agentDispatching':
        case 'finished':
          // Outer request envelope is reflected in header/duration; no longer emitted as a waterfall row (FR-04 / P1-6).
          break
        case 'botSteerStatus':
          if (typeof p.steerId === 'string') {
            updateStep(at, {
              id: 'guide-' + p.steerId,
              kind: 'wait',
              title: p.status === 'consumed' ? '轮中引导已进入模型处理'
                : p.status === 'unused' ? '轮中引导未使用，已保留原文' : '轮中引导处理结果待核对',
              eventStatus: p.status === 'consumed' ? 'completed' : 'stopped',
              source: 'workbench', questionId: null,
            })
          }
          break
        case 'botModelCall':
          if (typeof p.index === 'number') {
            updateStep(at, {
              id: `model-${p.index}`,
              kind: 'model',
              title: '模型调用 · 第 ' + (p.index + 1) + ' 次',
              code: p.errorCode,
              errorMessage: !restricted && typeof p.error === 'string' ? p.error : undefined,
              detail: typeof p.hasOutput === 'boolean' ? [
                p.doneSeen || p.finishReasonSeen ? '阶段：结束核对' : p.hasOutput ? '阶段：响应传输' : '阶段：等待有效输出',
                p.hasOutput ? '已收到有效输出' : '未收到有效输出',
                p.finishReasonSeen ? '有结束原因' : '无结束原因',
                p.doneSeen ? '已收到 [DONE]' : '未收到 [DONE]',
              ].join(' · ') : null,
              eventStatus: typeof p.status === 'string' ? p.status : '',
              questionId: null,
            })
          }
          break
        case 'item/piReasoning/delta': {
          const itemId = typeof p.itemId === 'string' && p.itemId ? p.itemId : 'default'
          const delta = typeof p.delta === 'string' ? p.delta : ''
          const prev = reasoningBuffers.get(itemId)
          if (!prev) {
            reasoningBuffers.set(itemId, { text: delta, start: at })
            const inline = summarizeInlineText(delta, 96)
            updateStep(at, {
              id: `reasoning-${itemId}`,
              kind: 'reasoning',
              title: inline.text ? `思考过程 · ${inline.text}` : '思考过程',
              eventStatus: 'running',
              questionId: null,
              masked: inline.masked,
              charCount: delta.length,
            })
          } else {
            prev.text += delta
            const step = steps.get(`reasoning-${itemId}`)
            if (step && step.end === null) {
              const inline = summarizeInlineText(prev.text, 96)
              const cleanDetail = redactTraceText(prev.text.trim(), TRACE_DETAIL_MAX_CHARS)
              step.title = inline.text ? `思考过程 · ${inline.text}` : '思考过程'
              step.detail = cleanDetail.text || null
              step.charCount = prev.text.length
              step.masked = Boolean(step.masked || inline.masked || cleanDetail.masked)
              step.truncated = Boolean(step.truncated || cleanDetail.truncated)
            }
          }
          break
        }
        case 'item/completed': {
          const item = asObject(p.item)
          if (item.type === 'piReasoning' && typeof item.id === 'string' && item.id) {
            const text = typeof item.text === 'string' ? item.text : undefined
            const status = typeof item.status === 'string' ? item.status : 'completed'
            finalizeReasoning(item.id, at, text, status)
          }
          break
        }
        case 'piReasoning': {
          const itemId = typeof p.id === 'string' && p.id ? p.id : `r-${evt.id}`
          const text = typeof p.text === 'string' ? p.text : ''
          const status = typeof p.status === 'string' ? p.status : 'completed'
          finalizeReasoning(itemId, at, text, status)
          break
        }
        case 'botToolStarted':
        case 'botToolCompleted':
        case 'botToolFinished':
        case 'piTool':
          if (typeof p.id === 'string' && p.id) {
            if (typeof p.retrievalKey === 'string') retrievalKeys.set(p.id, p.retrievalKey)
            const s = evt.kind === 'botToolStarted'
              ? 'running'
              : evt.kind === 'botToolCompleted'
                ? 'completed'
                : (typeof p.status === 'string' ? p.status : '')
            const rawDetail = typeof p.displayPath === 'string' && p.displayPath.trim()
              ? p.displayPath.trim()
              : (typeof p.message === 'string' && p.message.trim() ? p.message.trim() : '')
            const cleanTarget = rawDetail
              ? (restricted ? { text: '[受限路径已收起]', masked: true, truncated: false } : redactTraceText(rawDetail, 220))
              : null
            const operation = typeof p.operation === 'string' && p.operation.trim()
              ? p.operation.trim()
              : (typeof p.name === 'string' && p.name.trim() ? p.name.trim() : null)
            const baseTitle = toolTitle(operation)
            updateStep(at, {
              id: `tool-${p.id}`,
              kind: 'tool',
              title: cleanTarget?.text ? `${baseTitle} · ${cleanTarget.text}` : baseTitle,
              eventStatus: s,
              code: p.errorCode,
              exitCode: asFiniteNumber(p.exitCode) ?? null,
              errorMessage: !restricted && typeof p.error === 'string' && p.error.trim() ? p.error.trim() : undefined,
              errorDetail: !restricted && typeof p.errorDetail === 'string' && p.errorDetail.trim() ? p.errorDetail.trim() : undefined,
              questionId: null,
              source: normalizeToolSource(p.source),
              operation,
              toolCallId: String(p.id),
              target: cleanTarget?.text ?? null,
              masked: cleanTarget?.masked,
              truncated: cleanTarget?.truncated,
            })
          }
          break
        case 'botGitPushed':
        case 'botGitPushFailed':
        case 'botGitUncertain':
        case 'botGitCommitted':
        case 'botGitReconciled':
        case 'botGitFailed': {
          const push = evt.kind.startsWith('botGitPush')
          const success = evt.kind === 'botGitPushed' || evt.kind === 'botGitCommitted' || (evt.kind === 'botGitReconciled' && p.published === true)
          const text = success ? [p.remote ?? p.project, p.branch, p.sha, p.message, ...(Array.isArray(p.files) ? p.files : []),
            ...(typeof p.remaining === 'number' ? ['未提交文件数 ' + p.remaining] : [])].filter(Boolean).join('\n')
            : String(p.reason ?? '已核对，未发布本地提交。')
          const detail = restricted ? null : redactTraceText(text, TRACE_DETAIL_MAX_CHARS)
          updateStep(at, {
            id: 'local-commit-' + evt.id, kind: 'tool', operation: push ? 'git_push' : 'git_commit', questionId: null,
            title: push ? (success ? '已核验远端推送' : '推送失败') : success ? '已核验本地提交' : '未提交，文件已保留', eventStatus: success ? 'completed' : 'failed',
            detail: detail?.text, masked: restricted || detail?.masked, truncated: detail?.truncated,
          })
          break
        }
        case 'homeCommandStarted':
        case 'homeCommandFinished':
          if (typeof p.commandId === 'string') {
            const rawArgv = Array.isArray(p.argv) ? p.argv.map(v => String(v)) : []
            let cmdMasked = false
            let cmdTruncated = false
            const redactedArgv = rawArgv.map((arg) => {
              const r = redactTraceText(arg, 240)
              cmdMasked ||= r.masked
              cmdTruncated ||= r.truncated
              return r.text
            })
            const rawReason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : undefined
            const redactedReason = rawReason ? redactTraceText(rawReason, 240) : null
            if (redactedReason) {
              cmdMasked ||= redactedReason.masked
              cmdTruncated ||= redactedReason.truncated
            }
            const rawOutput = typeof p.output === 'string' ? p.output : undefined
            let output: string | undefined
            if (rawOutput && !restricted) {
              const tail = rawOutput.length > 6000 ? rawOutput.slice(-6000) : rawOutput
              const redactedOut = redactTraceText(tail, TRACE_DETAIL_MAX_CHARS)
              output = redactedOut.text
              cmdMasked ||= redactedOut.masked
              cmdTruncated ||= redactedOut.truncated || rawOutput.length > 6000
            }
            homeCommands.set(p.commandId, {
              commandId: p.commandId,
              project: typeof p.project === 'string' ? p.project : '',
              checkout: restricted ? '[受限路径已收起]' : (typeof p.checkout === 'string' ? p.checkout : ''),
              branch: typeof p.branch === 'string' ? p.branch : null,
              head: typeof p.head === 'string' ? p.head : '',
              argv: redactedArgv,
              at,
              status: evt.kind === 'homeCommandStarted' ? 'running' : p.code === 0 ? 'completed' : 'failed',
              code: asFiniteNumber(p.code) ?? null,
              ...(redactedReason ? { reason: redactedReason.text } : {}),
              ...(output !== undefined ? { output } : {}),
              ...(restricted ? { restricted: true } : {}),
              masked: cmdMasked,
              truncated: cmdTruncated,
            })
          }
          break
        case 'piPlan':
          if (Array.isArray(p.steps)) plan = p.steps
          break
        case 'inputRequested': {
          const req = asObject(p.request)
          const method = typeof req.protocolMethod === 'string' ? req.protocolMethod : ''
          const requestId = typeof p.requestId === 'string' && p.requestId ? p.requestId : ''
          if (method === 'bot/askQuestion' && requestId) {
            const reqParams = asObject(req.params)
            const question = asArray(reqParams.questions)[0]
            const promptText = question && typeof question.question === 'string' ? question.question : null
            if (promptText) {
              const options = asArray(question?.options)
                .filter(opt => typeof opt.label === 'string')
                .map(opt => ({ label: String(opt.label) }))
              questions.set(requestId, {
                id: requestId,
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
            const cleanPrompt = promptText ? redactTraceText(promptText, 400) : null
            updateStep(at, {
              id: `wait-${requestId}`,
              kind: 'wait',
              title: cleanPrompt?.text ? `等待用户答复 · ${summarizeInlineText(cleanPrompt.text, 72).text}` : '等待用户答复',
              eventStatus: 'running',
              questionId: promptText ? requestId : null,
              detail: cleanPrompt?.text ?? null,
              masked: cleanPrompt?.masked,
              truncated: cleanPrompt?.truncated,
              waitType: 'question',
              waitResolution: 'pending',
            })
          } else if (method === 'bot/askStructuredInput' && requestId) {
            const reqParams = asObject(req.params)
            const q0 = asArray(reqParams.questions)[0]
            const cardTitle = q0 && typeof q0.question === 'string' ? q0.question : ''
            const cardReason = typeof reqParams.reason === 'string' ? reqParams.reason : ''
            const summaryRaw = [cardTitle, cardReason].filter(Boolean).join(' — ')
            const cleanDetail = summaryRaw ? redactTraceText(summaryRaw, 400) : null
            openStructuredWaits.push(requestId)
            updateStep(at, {
              id: `wait-${requestId}`,
              kind: 'wait',
              title: cardTitle ? `等待结构化输入 · ${summarizeInlineText(cardTitle, 72).text}` : '等待结构化输入',
              eventStatus: 'running',
              questionId: requestId,
              detail: cleanDetail?.text ?? null,
              masked: cleanDetail?.masked,
              truncated: cleanDetail?.truncated,
              waitType: 'structuredInput',
              waitResolution: 'pending',
            })
          } else if (method === 'bot/requestWrite' && requestId) {
            const approval = asObject(req.params)
            const targetPath = typeof approval.path === 'string' ? approval.path : ''
            const project = typeof approval.project === 'string' ? approval.project : ''
            const action = approval.pushTarget ? '推送' : approval.action === 'commit' ? '本地提交' : approval.action === 'write' ? '写入' : '编辑'
            const detailRaw = restricted
              ? `${project || '绑定工程'} · ${action}目标（权限受限已收起）`
              : [project, `${action} ${targetPath}`.trim()].filter(Boolean).join(' · ')
            const cleanDetail = detailRaw ? redactTraceText(detailRaw, 300) : null
            updateStep(at, {
              id: `wait-${requestId}`,
              kind: 'wait',
              title: cleanDetail?.text ? `等待写入确认 · ${summarizeInlineText(cleanDetail.text, 72).text}` : '等待写入确认',
              eventStatus: 'running',
              questionId: requestId,
              target: restricted ? '[受限路径已收起]' : (targetPath || null),
              detail: cleanDetail?.text ?? null,
              masked: cleanDetail?.masked || restricted,
              truncated: cleanDetail?.truncated,
              waitType: 'writeApproval',
              waitResolution: 'pending',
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
              waitType: 'question',
              waitResolution: 'answered',
            })
          }
          break
        case 'inputResolved': {
          const requestId = typeof p.requestId === 'string' && p.requestId ? p.requestId : null
          if (requestId && steps.has(`wait-${requestId}`)) {
            const existing = steps.get(`wait-${requestId}`)!
            if (existing.waitType === 'structuredInput') {
              const idx = openStructuredWaits.indexOf(requestId)
              if (idx >= 0) openStructuredWaits.splice(idx, 1)
              updateStep(at, {
                id: `wait-${requestId}`,
                kind: 'wait',
                title: existing.title,
                eventStatus: 'completed',
                questionId: requestId,
                waitType: 'structuredInput',
                waitResolution: 'answered',
              })
            }
          } else if (p.structured === true && openStructuredWaits.length > 0) {
            const reqId = openStructuredWaits.shift()!
            const existing = steps.get(`wait-${reqId}`)
            if (existing) {
              updateStep(at, {
                id: `wait-${reqId}`,
                kind: 'wait',
                title: existing.title,
                eventStatus: 'completed',
                questionId: reqId,
                waitType: 'structuredInput',
                waitResolution: 'answered',
              })
            }
          }
          break
        }
        case 'botWriteApproval': {
          const requestId = typeof p.requestId === 'string' && p.requestId ? p.requestId : ''
          const status = typeof p.status === 'string' ? p.status : ''
          if (requestId && steps.has(`wait-${requestId}`)) {
            const existing = steps.get(`wait-${requestId}`)!
            // FR-04 / P1-6: User choosing "继续只读" (denied) is a normal decision, NOT a trace failure.
            const eventStatus = status === 'invalidated' ? 'stopped' : 'completed'
            const waitResolution: TraceStep['waitResolution'] =
              status === 'approved'
                ? 'approved'
                : status === 'denied'
                  ? 'denied'
                  : status === 'invalidated'
                    ? 'invalidated'
                    : 'closed'
            const note = typeof p.message === 'string' && p.message.trim()
              ? redactTraceText(p.message.trim(), 240).text
              : null
            updateStep(at, {
              id: `wait-${requestId}`,
              kind: 'wait',
              title: existing.title,
              eventStatus,
              questionId: requestId,
              detail: note ? `${existing.detail ? `${existing.detail}\n` : ''}${note}` : existing.detail,
              waitType: 'writeApproval',
              waitResolution,
            })
          }
          break
        }
        case 'botGuiPolicyDenied': {
          const toolName = typeof p.toolName === 'string' ? p.toolName : 'cua_tool'
          const redlineCode = typeof p.redlineCode === 'string' ? p.redlineCode : 'policy_denied'
          const reason = typeof p.reason === 'string' ? redactTraceText(p.reason, 240).text : '命中受控桌面控制安全红线，已被工作台硬拒绝。'
          const stepId = typeof p.stepId === 'string' && p.stepId ? p.stepId : `gui-denied-${evt.id}`
          updateStep(at, {
            id: stepId,
            kind: 'tool',
            title: `${toolTitle(toolName)}（策略拒访）`,
            eventStatus: 'failed',
            code: redlineCode,
            errorMessage: reason,
            errorDetail: typeof p.argsSummary === 'string' ? `拦截红线：${redlineCode}\n参数摘要：${p.argsSummary}\n原因：${reason}` : `拦截红线：${redlineCode}\n原因：${reason}`,
            questionId: null,
            source: 'workbench',
            operation: toolName,
            forceDenied: true,
          })
          break
        }
        case 'botGuiApproval': {
          const requestId = typeof p.requestId === 'string' && p.requestId ? p.requestId : `gui-wait-${evt.id}`
          const kind = p.kind === 'human_browser_handoff' ? 'guiHandoff' : p.kind === 'cross_boundary_upload' ? 'guiUpload' : 'guiForeground'
          const status = typeof p.status === 'string' ? p.status : 'waiting'
          const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim()
            : kind === 'guiHandoff' ? '人工浏览器接管 · 登录/认证' : kind === 'guiUpload' ? '等待确认跨边界文件上传' : '等待单次切前台审批'
          const detailRaw = typeof p.detail === 'string' && p.detail.trim() ? p.detail.trim() : null
          const cleanDetail = detailRaw ? redactTraceText(detailRaw, TRACE_DETAIL_MAX_CHARS) : null
          const eventStatus = status === 'waiting' ? 'running' : (status === 'invalidated' || status === 'timed_out') ? 'stopped' : 'completed'
          const waitResolution: TraceStep['waitResolution'] =
            status === 'approved' ? 'approved' : status === 'denied' ? 'denied' : status === 'timed_out' ? 'timedOut' : status === 'invalidated' ? 'invalidated' : 'pending'
          updateStep(at, {
            id: `wait-${requestId}`,
            kind: 'wait',
            title,
            eventStatus,
            questionId: requestId,
            detail: restricted && cleanDetail?.text ? cleanDetail.text.replace(/\/(?:Users|home|private|var|tmp)\/[^\s，。；]+/g, '[已脱敏路径]') : (cleanDetail?.text ?? null),
            masked: Boolean(cleanDetail?.masked || restricted),
            truncated: cleanDetail?.truncated,
            waitType: kind,
            waitResolution,
          })
          break
        }
        case 'botGuiRuntimePermissionLost': {
          const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : '运行期缺失 macOS 系统权限，已安全中止并释放租约。'
          updateStep(at, { id: `gui-tcc-lost-${evt.id}`, kind: 'tool', title: '运行期缺失系统权限已中止', eventStatus: 'stopped', code: 'RUNTIME_TCC_PERMISSION_LOST', errorMessage: reason, questionId: null, source: 'workbench', operation: typeof p.toolName === 'string' ? p.toolName : 'cua_permissions' })
          break
        }
        case 'botGuiEvidence': {
          const rawAction = typeof p.actionSummary === 'string' ? redactTraceText(p.actionSummary, 240).text : ''
          const capturedAtMs = typeof p.capturedAt === 'string' ? epochMs(p.capturedAt) : null
          const evAt = capturedAtMs !== null ? Math.max(0, capturedAtMs - origin) : at
          const normalizedMediaRefs = Array.isArray(p.mediaRefs)
            ? p.mediaRefs.map((raw) => {
                const item = asObject(raw)
                const refMs = typeof item.capturedAt === 'string' ? epochMs(item.capturedAt) : null
                return {
                  ...item,
                  at: refMs !== null ? Math.max(0, refMs - origin) : evAt,
                }
              })
            : undefined
          guiEvidence.push({
            at: evAt,
            id: typeof p.id === 'string' ? p.id : `ev-${evt.id}`,
            jobId: id,
            ...(typeof p.toolCallId === 'string' && p.toolCallId ? { toolCallId: p.toolCallId } : {}),
            ...(typeof p.capturedAt === 'string' && p.capturedAt ? { capturedAt: p.capturedAt } : {}),
            toolName: typeof p.toolName === 'string' ? p.toolName : '',
            actionSummary: rawAction,
            outcome: typeof p.outcome === 'string' ? p.outcome : 'confirmed',
            route: typeof p.route === 'string' ? p.route : undefined,
            visionSent: typeof p.visionSent === 'boolean' ? p.visionSent : undefined,
            visionReason: typeof p.visionReason === 'string' ? p.visionReason : undefined,
            redlineCode: typeof p.redlineCode === 'string' ? p.redlineCode : undefined,
            recordedPartial: p.recordedPartial === true,
            videoInactiveReason: typeof p.videoInactiveReason === 'string' ? p.videoInactiveReason : undefined,
            // FR-06.2 / RQ4: DSH readonly hides raw screenshots/click images/video links!
            ...(!restricted
              ? {
                  stepId: typeof p.stepId === 'string' ? p.stepId : undefined,
                  stepCount: typeof p.stepCount === 'number' ? p.stepCount : undefined,
                  scenario: typeof p.scenario === 'string' ? redactTraceText(p.scenario,120).text : undefined,
                  detail: typeof p.detail === 'string' ? redactTraceText(p.detail,240).text : undefined,
                  captureMode:p.captureMode, observation:p.observation, revision:p.revision,
                  actionExecuted:p.actionExecuted, assertion:p.assertion, timingsMs:p.timingsMs, clickPoint:p.clickPoint,
                  beforeImageFile: typeof p.beforeImageFile === 'string' ? p.beforeImageFile : undefined,
                  afterImageFile: typeof p.afterImageFile === 'string' ? p.afterImageFile : undefined,
                  clickImageFile: typeof p.clickImageFile === 'string' ? p.clickImageFile : undefined,
                  videoFile: typeof p.videoFile === 'string' ? p.videoFile : undefined,
                  mediaRefs: normalizedMediaRefs,
                  downloads: Array.isArray(p.downloads) ? p.downloads : undefined,
                }
              : { mediaHiddenForReadonly: true }),
          })
          break
        }
        case 'acpContextUsage':
        case 'botContextReduced':
        case 'botContextInjection':
        case 'hostCompactionState':
        case 'botContextExcerpt':
        case 'hostCompacted':
          context.record(evt.kind, p, at)
          break
        case 'botReadOnlyToolCall': {
          const rawTool = typeof p.tool === 'string' ? p.tool : ''
          const rawQuery = typeof p.query === 'string' ? p.query : undefined
          const rawTarget = typeof p.target === 'string' ? p.target : undefined
          const rawReason = typeof p.reason === 'string' ? p.reason : undefined
          const cleanQuery = !restricted && rawQuery ? redactTraceText(rawQuery, 200) : null
          const cleanTarget = rawTarget
            ? (restricted ? { text: '[受限目标已收起]', masked: true, truncated: false } : redactTraceText(rawTarget, 220))
            : null
          const cleanReason = !restricted && rawReason ? redactTraceText(rawReason, 240) : null
          readOnlyToolCalls.push({
            ...(typeof p.retrievalKey === 'string' ? { retrievalKey: p.retrievalKey } : {}),
            ...(typeof p.toolCallId === 'string' && p.toolCallId ? { toolCallId: p.toolCallId } : {}),
            at,
            tool: rawTool,
            scope: typeof p.scope === 'string' ? p.scope : '',
            hitCount: asFiniteNumber(p.hitCount) ?? 0,
            denied: p.denied === true,
            ...(cleanQuery ? { query: cleanQuery.text } : {}),
            ...(cleanTarget ? { target: cleanTarget.text } : {}),
            ...(cleanReason ? { reason: cleanReason.text } : {}),
            ...(restricted ? { restricted: true } : {}),
            masked: Boolean(cleanQuery?.masked || cleanTarget?.masked || cleanReason?.masked),
          })
          break
        }
        case 'piUsage': {
          const turn = asObject(p.turn)
          if (Object.keys(turn).length > 0) {
            const rawCost = asFiniteNumber(turn.cost)
            const snapshot: ModelRow = {
              reportedAt: at,
              ...(asFiniteNumber(turn.input) !== undefined ? { input: asFiniteNumber(turn.input) } : {}),
              ...(asFiniteNumber(turn.output) !== undefined ? { output: asFiniteNumber(turn.output) } : {}),
              ...(asFiniteNumber(turn.cacheRead) !== undefined ? { cacheRead: asFiniteNumber(turn.cacheRead) } : {}),
              ...(asFiniteNumber(turn.cacheWrite) !== undefined ? { cacheWrite: asFiniteNumber(turn.cacheWrite) } : {}),
              ...(asFiniteNumber(turn.total) !== undefined ? { tokens: asFiniteNumber(turn.total) } : {}),
              ...(rawCost !== undefined && (rawCost > 0 || (rawCost === 0 && turn.costFromProvider === true)) ? { costUsd: rawCost } : {}),
            }
            usage = snapshot
            usageTimeline.push(snapshot)
          }
          break
        }
        case 'acpConfiguration':
          if (typeof p.host === 'string' && p.host.trim()) runtimeHostRaw = p.host.trim()
          if (typeof p.version === 'string' && p.version.trim()) runtimeVersion = p.version.trim()
          if (typeof p.thinkingLevel === 'string' && p.thinkingLevel.trim()) thinkingLevel = p.thinkingLevel.trim()
          if (typeof p.sandboxMode === 'string' && p.sandboxMode.trim()) sandboxMode = p.sandboxMode.trim()
          if (typeof p.readOnly === 'boolean') configReadOnly = p.readOnly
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

  correlateRetrievals(readOnlyToolCalls, [...steps.values()], retrievalKeys)

  const terminal = terminalJobStatus(String(job.status ?? ''))
  if (terminal) {
    const stopped = ['canceled', 'cancelled', 'stopped'].includes(String(job.status))
    const interrupted = job.status === 'interrupted' || job.status === 'recoveryRequired'
    if (job.status !== 'interrupted') {
      const updatedMs = epochMs(job.updatedAt)
      if (updatedMs !== null) {
        duration = Math.max(duration, updatedMs - origin)
      }
    }
    // Close any unclosed reasoning buffers cleanly at terminal.
    for (const [itemId] of [...reasoningBuffers.entries()]) {
      finalizeReasoning(itemId, duration, undefined, stopped || interrupted ? 'stopped' : 'completed')
    }
    for (const step of steps.values()) {
      if (step.end !== null) continue
      if (stopped) {
        step.end = duration
        step.outcome = 'stopped'
        if (step.kind === 'wait') step.waitResolution = 'stopped'
      } else {
        if (step.kind === 'wait' && step.waitResolution === 'pending') {
          step.waitResolution = interrupted ? 'invalidated' : 'closed'
        }
        step.outcome = 'unknown'
        partial = true
      }
    }
    for (const q of questions.values()) {
      if (q.state !== 'open') continue
      q.state = 'closed'
      q.closeReason = interrupted ? 'interrupted' : stopped ? 'stopped' : 'unanswered'
    }
  } else {
    duration = Math.max(duration, Date.now() - origin)
  }

  if (steps.size > 0 && ![...steps.values()].some(s => s.kind === 'model')) {
    partial = true
  }

  const { host, profile } = resolveHostProfile(runtimeHostRaw)
  const accessMode = typeof bot.accessMode === 'string' && bot.accessMode
    ? bot.accessMode
    : (bot.edit === true ? 'fullAccess' : (configReadOnly === true ? 'readOnly' : null))

  const sortedSteps = [...steps.values()].sort((a, b) => a.start - b.start)
  const sortedQuestions = [...questions.values()].sort((a, b) => Number(a.eventId ?? 0) - Number(b.eventId ?? 0))

  return {
    job,
    terminal,
    timing: timing.snapshot(terminal),
    duration,
    partial,
    steps: sortedSteps,
    plan,
    questions: sortedQuestions,
    model,
    runtime: {
      host,
      hostLabel: profile.hostLabel,
      version: runtimeVersion,
      thinkingLevel,
      accessMode,
      sandboxMode,
      capabilities: {
        tokenUsage: profile.capabilities.tokenUsage || usage !== null,
        cacheUsage: profile.capabilities.cacheUsage || typeof usage?.cacheRead === 'number',
        costUsage: profile.capabilities.costUsage || typeof usage?.costUsd === 'number',
        perCallModelSteps: profile.capabilities.perCallModelSteps,
      },
    },
    viewerAccess: {
      restricted,
      reason: restrictionReason,
    },
    usage,
    usageTimeline,
    ...context.snapshot(),
    ...children.snapshot(),
    readOnlyToolCalls,
    guiEvidence,
    homeCommands: [...homeCommands.values()].slice(-20).map(command => (
      terminal && command.status === 'running' && command.background !== true
        ? { ...command, status: 'unknown' }
        : command
    )),
  }
}
