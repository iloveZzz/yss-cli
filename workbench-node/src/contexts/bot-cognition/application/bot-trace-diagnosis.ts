import type { ElementNode } from '@openuidev/lang-core'
import type { Response } from 'express'
import { createOpenUiOrchestrator, OpenUiGenerationError } from '../../../kernel/openui/orchestrator.js'
import type { OpenUiSceneDefinition } from '../../../kernel/openui/scene-contract.js'
import { OpenUiStreamHub } from '../../../kernel/openui/stream-hub.js'
import { filterPlainSuggestions, validateAnchoredBriefText } from '../../../kernel/openui/validator.js'
import type { OpenUiModelExecutionPort } from '../../../kernel/ports/openui-ports.js'
import { opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { traceDiagnosisSubmitSchema } from '../../../protocol/contracts/openui-analysis.js'
import type { OpenUiModelMetrics } from '../../../protocol/openui/core.js'
import {
  TRACE_DIAGNOSIS_CATEGORIES,
  serializeTraceDiagnosisOpenUi,
  traceDiagnosisCategorySchema,
  traceDiagnosisComponentSchemas,
  type AnchoredTraceFinding,
  type TraceDiagnosisBlock,
  type TraceDiagnosisCategory,
  type TraceDiagnosisFacts,
  type TraceDiagnosisPlan,
  type TraceDiagnosisResult,
  type TraceDiagnosisRun,
  type TraceDiagnosisStepSummary,
} from '../../../protocol/openui/bot-trace-diagnosis.js'
import type { ModelRow } from '../../../store.js'
import type { TraceViewerAccess } from './local-bot-trace.js'

const MAX_CONTEXT_STEPS = 60
const STEP_REF_RE = /^e([1-9][0-9]*)$/
const fingerprint = (value: unknown) => sha256(JSON.stringify(value))

interface InflightDiagnosis {
  hash: string
  basisKey: string
  stepCount: number
  promise: Promise<void>
  preview?: TraceDiagnosisPlan
}

interface StoredDiagnosis {
  hash: string
  result: TraceDiagnosisResult
}

interface FailedDiagnosis {
  hash: string
  until: number
  message: string
  model?: OpenUiModelMetrics
}

function asObj(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

function isPolicyDeniedStep(step: ModelRow): boolean {
  const err = typeof step.error === 'string' ? step.error : ''
  const detail = typeof step.errorDetail === 'string' ? step.errorDetail : ''
  const code = typeof step.code === 'string'
    ? step.code
    : (typeof step.errorCode === 'string' ? step.errorCode : '')
  const outcome = typeof step.outcome === 'string'
    ? step.outcome
    : (typeof step.state === 'string' ? step.state : '')
  return outcome === 'denied' || /403|FORBIDDEN|POLICY|DENIED|sensitive_denylist|拒访|禁止|红线/i.test(`${code} ${err} ${detail}`)
}

function buildTraceContext(facts: TraceDiagnosisFacts) {
  const prioritized = [...facts.steps]
    .sort((a, b) => {
      const aErr = a.state === 'failed' || a.isPolicyBlock ? 1 : 0
      const bErr = b.state === 'failed' || b.isPolicyBlock ? 1 : 0
      if (bErr !== aErr) return bErr - aErr
      return b.durationMs - a.durationMs
    })
    .slice(0, MAX_CONTEXT_STEPS)

  const stepRefToId = new Map<string, string>()
  const steps = prioritized.map((s, idx) => {
    const ref = 'e' + (idx + 1)
    stepRefToId.set(ref, s.id)
    return {
      ref,
      kind: s.kind,
      state: s.state,
      ms: s.durationMs,
      title: s.title.slice(0, 72),
      ...(s.isPolicyBlock ? { policyBlock: true } : {}),
      ...(s.errorSummary ? { err: s.errorSummary.slice(0, 100) } : {}),
    }
  })

  return {
    stepRefToId,
    payload: {
      host: facts.host,
      hostCapabilities: facts.hostCapabilities,
      live: facts.live,
      totalDurationMs: facts.totalDurationMs,
      stepCount: facts.stepCount,
      errorCount: facts.errorCount,
      policyBlockCount: facts.policyBlockCount,
      hostCompacted: facts.hostCompacted,
      contextUsageRatio: facts.contextUsageRatio,
      restrictedProjectAccess: facts.restrictedProjectAccess,
      steps,
    },
  }
}

export const botTraceDiagnosisOpenUiScene: OpenUiSceneDefinition<TraceDiagnosisFacts, TraceDiagnosisPlan> = {
  sceneId: 'bot_trace_diagnosis',
  rootComponent: 'TraceDiagnosisBoard',
  prosePolicy: 'anchored_brief_prose',
  sizeLimit: 10_240,
  timeoutMs: 45_000,
  components: [
    { name: 'TraceDiagnosisBoard', description: 'Ordered container for Bot round trace diagnosis blocks.', props: traceDiagnosisComponentSchemas.TraceDiagnosisBoard },
    { name: 'TraceDiagnosisSummary', description: 'Root-cause category + up to 3 brief anchored findings citing verified eN step refs.', props: traceDiagnosisComponentSchemas.TraceDiagnosisSummary },
    { name: 'CriticalPathSteps', description: 'Key slow or failing steps to highlight on the waterfall.', props: traceDiagnosisComponentSchemas.CriticalPathSteps },
    { name: 'ToolFailureCluster', description: 'Clustered view of tool errors vs policy blocks.', props: traceDiagnosisComponentSchemas.ToolFailureCluster },
    { name: 'ContextImpactCard', description: 'Context compaction, injection, and window watermark card.', props: traceDiagnosisComponentSchemas.ContextImpactCard },
    { name: 'TraceActionSuggestions', description: 'Up to 2 short sanitized follow-up fix suggestions.', props: traceDiagnosisComponentSchemas.TraceActionSuggestions },
  ],

  buildPrompt(question: string, facts: TraceDiagnosisFacts, previous?: TraceDiagnosisPlan): string {
    const { payload } = buildTraceContext(facts)
    return [
      '你是 Bot 单轮执行追踪的智能排障视图编排器。请基于已脱敏的追踪事实选择受控组件与参数。',
      '关键规则：1) 仅引用给定 steps 中的 ref（e1..eN），严禁虚构步骤或凭据；2) 若 hostCapabilities.hasCost/hasCache 为 false，切勿抱怨或编造费用/缓存缺失；3) TraceDiagnosisSummary 的每条 findings 必须是 ≤80 字纯中文短句（禁 URL/标记）且必须绑定至少 1 个真实 eN 锚点。',
      '追踪事实：' + JSON.stringify(payload),
      '排障问题：' + JSON.stringify(question),
      ...(previous?.openui ? ['原诊断视图（可省略未变语句）：\n' + previous.openui] : []),
      '仅输出紧凑 OpenUI Lang 赋值语句，用短变量名(s/p/f/c/a)，省略尾部 null，严禁重复组件：',
      'root = TraceDiagnosisBoard([s, ...])',
      'TraceDiagnosisSummary(category, findings) category∈' + JSON.stringify(TRACE_DIAGNOSIS_CATEGORIES) + ', findings=[{"text":"≤80字短句","stepIds":["e1"]}]',
      'CriticalPathSteps(stepIds, focusStepId?)',
      'ToolFailureCluster(groupBy?, highlightStepIds?) groupBy∈["kind","error"]',
      'ContextImpactCard(showCompaction?, showReadOnlyTools?)',
      ...(facts.restrictedProjectAccess
        ? ['（当前存在受限工程权限，禁止输出 TraceActionSuggestions）']
        : ['TraceActionSuggestions(items)（按需 1-2 条 ≤100 字纯文本脱敏修复建议，无URL/密钥）']),
      '例: root = TraceDiagnosisBoard([s, p, f, a])',
      's = TraceDiagnosisSummary("tool_failure_chain", [{"text":"命令执行连续失败触发重试，拖长总耗时。","stepIds":["e1","e2"]}])',
      'p = CriticalPathSteps(["e1","e2"], "e1")',
      'f = ToolFailureCluster("kind", ["e1"])',
      'a = TraceActionSuggestions(["先检查测试命令退出码原因并只跑失败用例"])',
    ].join('\n')
  },

  validateRoot(root: ElementNode, facts: TraceDiagnosisFacts, _question: string, previous: TraceDiagnosisPlan | undefined, partial: boolean) {
    const errors: string[] = []
    const rawChildren = root.props.children
    if (!Array.isArray(rawChildren)) {
      return { ok: false, errors: ['TraceDiagnosisBoard 参数必须是组件引用数组。'] }
    }

    const { stepRefToId } = buildTraceContext(facts)
    const validStepIds = new Set(facts.steps.map(s => s.id))

    const resolveStep = (raw: string): string | undefined => {
      const m = STEP_REF_RE.exec(raw)
      if (m) return stepRefToId.get(raw)
      if (previous?.openui && validStepIds.has(raw)) return raw
      return undefined
    }

    const resolveStepList = (value: unknown, field: string, max: number): string[] => {
      if (!Array.isArray(value)) {
        errors.push(`${field} 必须是步骤引用数组。`)
        return []
      }
      const out: string[] = []
      for (const entry of value) {
        if (typeof entry !== 'string') {
          errors.push(`${field} 包含非字符串步骤引用。`)
          continue
        }
        const resolved = resolveStep(entry.trim())
        if (!resolved) {
          errors.push(`${field} 引用 "${entry}" 不在当前轮可核验步骤白名单中。`)
          continue
        }
        if (!out.includes(resolved)) out.push(resolved)
      }
      return out.slice(0, max)
    }

    const blocks: TraceDiagnosisBlock[] = []
    const seen = new Set<string>()
    let boundary = false

    for (const child of rawChildren) {
      if (!child || typeof child !== 'object' || (child as ElementNode).type !== 'element') {
        if (!partial) errors.push('TraceDiagnosisBoard 子项必须是已定义组件。')
        continue
      }
      const node = child as ElementNode
      if (partial && node.partial) continue
      if (seen.has(node.typeName)) {
        errors.push(`组件 ${node.typeName} 重复出现。`)
        continue
      }
      seen.add(node.typeName)
      const props = node.props ?? {}

      switch (node.typeName) {
        case 'TraceDiagnosisSummary': {
          const parsedCat = traceDiagnosisCategorySchema.safeParse(props.category)
          if (!parsedCat.success) {
            errors.push(`TraceDiagnosisSummary.category "${String(props.category)}" 不在受控故障类型枚举中。`)
            break
          }
          const category: TraceDiagnosisCategory = parsedCat.data
          if (category === 'out_of_scope') boundary = true
          const rawFindings = Array.isArray(props.findings) ? props.findings : []
          const findings: AnchoredTraceFinding[] = []
          for (const rawItem of rawFindings.slice(0, 3)) {
            const item = asObj(rawItem)
            const checked = validateAnchoredBriefText(item.text, item.stepIds, resolveStep, { maxLength: 80, maxAnchors: 4 })
            if (!checked.ok) {
              errors.push(`TraceDiagnosisSummary.findings: ${checked.error}`)
              continue
            }
            findings.push({ text: checked.text, stepIds: checked.anchors })
          }
          if (!boundary && !findings.length && facts.steps.length > 0) {
            errors.push('TraceDiagnosisSummary 必须提供至少 1 条带有效步骤锚点的短句归因。')
            break
          }
          blocks.push({ type: 'TraceDiagnosisSummary', category, findings })
          break
        }
        case 'CriticalPathSteps': {
          const stepIds = resolveStepList(props.stepIds, 'CriticalPathSteps.stepIds', 12)
          if (!stepIds.length) {
            errors.push('CriticalPathSteps 至少需要 1 个有效步骤引用。')
            break
          }
          let focusStepId: string | undefined
          if (typeof props.focusStepId === 'string' && props.focusStepId.trim()) {
            focusStepId = resolveStep(props.focusStepId.trim())
            if (!focusStepId) errors.push(`CriticalPathSteps.focusStepId "${props.focusStepId}" 无效。`)
          }
          blocks.push({ type: 'CriticalPathSteps', stepIds, ...(focusStepId ? { focusStepId } : {}) })
          break
        }
        case 'ToolFailureCluster': {
          const groupBy = props.groupBy === 'kind' || props.groupBy === 'error' ? props.groupBy : undefined
          const highlightStepIds = props.highlightStepIds != null
            ? resolveStepList(props.highlightStepIds, 'ToolFailureCluster.highlightStepIds', 12)
            : undefined
          blocks.push({
            type: 'ToolFailureCluster',
            ...(groupBy ? { groupBy } : {}),
            ...(highlightStepIds?.length ? { highlightStepIds } : {}),
          })
          break
        }
        case 'ContextImpactCard': {
          const showCompaction = typeof props.showCompaction === 'boolean' ? props.showCompaction : undefined
          const showReadOnlyTools = typeof props.showReadOnlyTools === 'boolean' ? props.showReadOnlyTools : undefined
          blocks.push({
            type: 'ContextImpactCard',
            ...(showCompaction !== undefined ? { showCompaction } : {}),
            ...(showReadOnlyTools !== undefined ? { showReadOnlyTools } : {}),
          })
          break
        }
        case 'TraceActionSuggestions': {
          // Single invalid suggestion is stripped without failing the whole diagnosis; suppressed when project access is restricted.
          if (facts.restrictedProjectAccess) break
          const items = filterPlainSuggestions(props.items, { maxItems: 2, maxLength: 100 })
          if (items.length) blocks.push({ type: 'TraceActionSuggestions', items })
          break
        }
        default:
          errors.push(`未知或不允许的组件 "${node.typeName}"。`)
      }
    }

    if (errors.length) return { ok: false, errors }
    if (!blocks.length) return { ok: false, errors: ['TraceDiagnosisBoard 至少需要 1 个有效业务组件。'] }

    return {
      ok: true,
      plan: {
        blocks,
        openui: serializeTraceDiagnosisOpenUi(blocks),
        ...(boundary ? { boundary: true } : {}),
      },
    }
  },
}

/**
 * Phase 3b application service: BotTraceDialog smart diagnosis (FR-07 / AC-11~AC-13).
 * Always reads through `readTrace(conversationId, jobId, viewer)` to guarantee cross-session isolation & FR-15 redaction.
 */
export class BotTraceDiagnosisService {
  private readonly controller = new AbortController()
  private readonly streamHub = new OpenUiStreamHub()
  private readonly pending = new Map<string, InflightDiagnosis>()
  private readonly completed = new Map<string, StoredDiagnosis>()
  private readonly failed = new Map<string, FailedDiagnosis>()
  private readonly runOpenUi: ReturnType<typeof createOpenUiOrchestrator<TraceDiagnosisFacts, TraceDiagnosisPlan>>

  constructor(
    private readonly dataDir: string,
    private readonly readTrace: (conversationId: string, jobId: string, viewer?: TraceViewerAccess) => ModelRow,
    private readonly canTriggerFixForConversation: (conversationId: string) => boolean,
    private readonly modelPort: OpenUiModelExecutionPort,
  ) {
    this.runOpenUi = createOpenUiOrchestrator(botTraceDiagnosisOpenUiScene, modelPort)
  }

  async close(): Promise<void> {
    this.streamHub.closeAll()
    this.controller.abort()
    await Promise.allSettled([...this.pending.values()].map(item => item.promise))
  }

  async facts(
    conversationId: string,
    jobId: string,
    options: { readonly readOnlySession: boolean; readonly viewer?: TraceViewerAccess; readonly signal?: AbortSignal },
  ): Promise<TraceDiagnosisFacts> {
    const convId = opaqueId.parse(conversationId)
    const id = opaqueId.parse(jobId)
    const trace = this.readTrace(convId, id, options.viewer)
    const totalDurationMs = typeof trace.duration === 'number' && Number.isFinite(trace.duration) ? Math.round(trace.duration) : 0
    const rawSteps = Array.isArray(trace.steps) ? trace.steps.map(asObj) : []
    const steps: TraceDiagnosisStepSummary[] = rawSteps.map(step => {
      const startMs = typeof step.start === 'number' && Number.isFinite(step.start) ? step.start : null
      const endMs = typeof step.end === 'number' && Number.isFinite(step.end) ? step.end : null
      const durationMs = typeof step.duration === 'number' && Number.isFinite(step.duration)
        ? Math.max(0, Math.round(step.duration))
        : startMs !== null
          ? Math.max(0, Math.round((endMs ?? totalDurationMs) - startMs))
          : 0
      const rawState = typeof step.outcome === 'string' && step.outcome.trim()
        ? step.outcome.trim()
        : typeof step.state === 'string' && step.state.trim()
          ? step.state.trim()
          : (endMs === null ? 'running' : 'completed')
      return {
        id: String(step.id ?? ''),
        title: String(step.title ?? step.kind ?? '步骤'),
        kind: String(step.kind ?? 'tool'),
        state: rawState,
        durationMs,
        isPolicyBlock: isPolicyDeniedStep(step),
        ...(typeof step.error === 'string' && step.error.trim() ? { errorSummary: step.error.trim().slice(0, 120) } : {}),
      }
    }).filter(s => !!s.id)

    const runtimeObj = asObj(trace.runtime)
    const jobObj = asObj(trace.job)
    const host = typeof runtimeObj.host === 'string' && runtimeObj.host.trim()
      ? runtimeObj.host.trim()
      : typeof trace.runtimeHost === 'string' && trace.runtimeHost.trim()
        ? trace.runtimeHost.trim()
        : typeof jobObj.agentHost === 'string' && jobObj.agentHost.trim()
          ? jobObj.agentHost.trim()
          : typeof asObj(jobObj.bot).host === 'string'
            ? String(asObj(jobObj.bot).host)
            : 'unknown'
    const capsRaw = asObj(runtimeObj.capabilities ?? trace.capabilities)
    const hostCapabilities = {
      hasCost: Boolean(capsRaw.costUsage ?? capsRaw.hasCost ?? trace.usage),
      hasCache: Boolean(capsRaw.cacheUsage ?? capsRaw.hasCache ?? asObj(trace.usage).cacheRead != null),
      hasToolDetails: capsRaw.hasToolDetails !== false,
    }
    const ctxUsage = asObj(trace.contextUsage)
    const contextUsageRatio = typeof ctxUsage.ratio === 'number' && Number.isFinite(ctxUsage.ratio)
      ? Math.round(ctxUsage.ratio * 1000) / 1000
      : null
    const restrictedProjectAccess = Boolean(options.viewer?.restricted || asObj(trace.viewerAccess).restricted || trace.restricted)
    const live = trace.terminal !== true
    const errorCount = steps.filter(s => s.state === 'failed' && !s.isPolicyBlock).length
    const policyBlockCount = steps.filter(s => s.isPolicyBlock).length
    const hostCompacted = trace.hostCompacted === true

    const modelInfo = await this.modelPort.inspectEffectiveModel({ signal: options.signal }).catch(() => ({
      envOverride: null,
      settingsModel: null,
      resolved: null,
    }))

    const canTriggerLocalFix = !options.readOnlySession && !restrictedProjectAccess && this.canTriggerFixForConversation(convId)
    const basisKey = fingerprint([
      convId,
      id,
      steps.length,
      totalDurationMs,
      errorCount,
      policyBlockCount,
      hostCompacted,
      restrictedProjectAccess,
      steps.map(s => [s.id, s.state, s.durationMs]),
    ])

    const hasSteps = steps.length > 0
    const generation = hasSteps && Boolean(modelInfo.resolved)
    const problem = !hasSteps
      ? '当前轮次尚无已采集的执行步骤，等待步骤到达后即可发起智能诊断。'
      : !modelInfo.resolved
        ? '当前暂无可用的 OpenUI 编排模型，请继续使用左侧瀑布与右侧检查器排障。'
        : undefined

    return {
      conversationId: convId,
      jobId: id,
      basisKey,
      stepCount: steps.length,
      live,
      host,
      hostCapabilities,
      totalDurationMs,
      errorCount,
      policyBlockCount,
      hostCompacted,
      contextUsageRatio,
      restrictedProjectAccess,
      canTriggerLocalFix,
      steps,
      generation,
      ...(problem ? { problem } : {}),
    }
  }

  private key(conversationId: string, jobId: string, requestId: string): string {
    return fingerprint([conversationId, jobId, requestId])
  }

  async submit(
    conversationId: string,
    jobId: string,
    raw: unknown,
    options: { readonly readOnlySession: boolean; readonly viewer?: TraceViewerAccess; readonly signal: AbortSignal },
  ) {
    const input = traceDiagnosisSubmitSchema.parse(raw ?? {})
    const facts = await this.facts(conversationId, jobId, options)
    const hash = fingerprint([conversationId, jobId, input])
    const key = this.key(facts.conversationId, facts.jobId, input.id)
    const prior = this.completed.get(key) ?? this.pending.get(key) ?? this.failed.get(key)
    if (prior) {
      if (prior.hash !== hash) throw new WorkbenchError('CONFLICT', '请求标识已用于另一项智能诊断。', 409)
      return { accepted: true }
    }
    if (!facts.generation) {
      throw new WorkbenchError('CONFLICT', facts.problem || '当前轮次暂不可发起智能诊断。', 409)
    }
    if (facts.basisKey !== input.basisKey) {
      throw new WorkbenchError('CONFLICT', '追踪快照已更新，请刷新后重新诊断。', 409)
    }
    if (this.pending.size >= 4) throw new WorkbenchError('TOO_BUSY', '正在处理多项智能诊断，请稍后重试。', 429)

    const previous = input.previous ? this.completed.get(this.key(facts.conversationId, facts.jobId, input.previous))?.result : undefined
    const previousPlan = previous?.basisKey === facts.basisKey ? previous.plan : undefined
    const run: InflightDiagnosis = { hash, basisKey: facts.basisKey, stepCount: facts.stepCount, promise: Promise.resolve() }
    this.pending.set(key, run)
    run.promise = this.execute(key, run, input.id, input.question, facts, previousPlan)
    return { accepted: true }
  }

  private async execute(
    key: string,
    run: InflightDiagnosis,
    requestId: string,
    question: string,
    facts: TraceDiagnosisFacts,
    previous?: TraceDiagnosisPlan,
  ) {
    const signal = this.controller.signal
    try {
      const generated = await this.runOpenUi({
        dataDir: this.dataDir,
        question,
        facts,
        previous,
        signal,
        preview: plan => {
          if (!previous && !signal.aborted) {
            run.preview = plan
            if (plan) {
              this.streamHub.publishPreview(key, { type: 'preview', requestId, basisKey: run.basisKey, plan })
            }
          }
        },
        onCorrecting: attempt => {
          if (!signal.aborted) {
            run.preview = undefined
            this.streamHub.publishEvent(key, { type: 'correcting', requestId, basisKey: run.basisKey, attempt })
          }
        },
      })

      const result: TraceDiagnosisResult = {
        id: requestId,
        basisKey: run.basisKey,
        stepCount: run.stepCount,
        createdAt: new Date().toISOString(),
        question,
        plan: generated.plan,
        model: generated.model,
      }
      signal.throwIfAborted()
      this.completed.set(key, { hash: run.hash, result })
      if (this.completed.size > 64) {
        const oldest = this.completed.keys().next().value
        if (oldest) this.completed.delete(oldest)
      }
      this.streamHub.finish(key, { type: 'complete', requestId, basisKey: run.basisKey, result })
    } catch (cause) {
      if (!signal.aborted) {
        const metrics = cause instanceof OpenUiGenerationError ? cause.metrics : undefined
        const message = cause instanceof WorkbenchError ? cause.message : '本次智能诊断未完成，请继续使用原始瀑布时间轴排障。'
        this.failed.set(key, { hash: run.hash, until: Date.now() + 30 * 60_000, message, ...(metrics ? { model: metrics } : {}) })
        this.streamHub.finish(key, { type: 'failed', requestId, basisKey: run.basisKey, message, ...(metrics ? { model: metrics } : {}) })
      }
    } finally {
      this.pending.delete(key)
    }
  }

  run(conversationId: string, jobId: string, requestId: string, viewer?: TraceViewerAccess): TraceDiagnosisRun {
    // Re-verify conversation/job ownership on every read.
    this.readTrace(opaqueId.parse(conversationId), opaqueId.parse(jobId), viewer)
    const key = this.key(conversationId, jobId, opaqueId.parse(requestId))
    const done = this.completed.get(key)
    if (done) return { state: 'complete', result: done.result }
    const inflight = this.pending.get(key)
    if (inflight) return { state: 'pending', basisKey: inflight.basisKey, ...(inflight.preview ? { preview: inflight.preview } : {}) }
    const fail = this.failed.get(key)
    if (fail) return { state: 'failed', message: fail.message, ...(fail.model ? { model: fail.model } : {}) }
    throw new WorkbenchError('NOT_FOUND', '当前无法查阅该智能诊断记录。', 404)
  }

  attachStream(
    conversationId: string,
    jobId: string,
    requestId: string,
    response: Response,
    checkActive: () => boolean,
    viewer?: TraceViewerAccess,
  ): void {
    this.readTrace(opaqueId.parse(conversationId), opaqueId.parse(jobId), viewer)
    const id = opaqueId.parse(requestId)
    const key = this.key(conversationId, jobId, id)
    const done = this.completed.get(key)
    if (done) {
      this.streamHub.attach(key, response, {
        checkActive,
        terminalFrame: { type: 'complete', requestId: id, basisKey: done.result.basisKey, result: done.result },
      })
      return
    }
    const fail = this.failed.get(key)
    if (fail) {
      this.streamHub.attach(key, response, {
        checkActive,
        terminalFrame: { type: 'failed', requestId: id, message: fail.message, ...(fail.model ? { model: fail.model } : {}) },
      })
      return
    }
    const inflight = this.pending.get(key)
    if (!inflight) throw new WorkbenchError('NOT_FOUND', '当前无法查阅该智能诊断记录。', 404)
    this.streamHub.attach(key, response, {
      checkActive,
      ...(inflight.preview ? { initialFrame: { type: 'preview', requestId: id, basisKey: inflight.basisKey, plan: inflight.preview } } : {}),
    })
  }
}
