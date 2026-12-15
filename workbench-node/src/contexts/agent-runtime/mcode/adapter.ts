import { acpToolEvents } from '../shared/tool-diagnostics.js'
import { acpCompactionStatus } from '../shared/compaction.js'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import type {
  MemoryAnalysisPurpose, AgentCanonicalTool, AgentExecutionPort, AgentModelListInput, AgentSteerInput, AgentSteerResult,
  AgentTurnRequest, AgentTurnResult, PreparedSessionHandle, SessionPrepareInput,
} from '../types.js'
import { connect } from './acp.js'
import { modelsFor, probe } from './catalog.js'
import { changed, digest, executable, object, prepareProfile, privateDir, unavailable, validateTarget } from './profile.js'

const sessionPattern = /^mvs_[a-z0-9-]{12,80}$/i
const count = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null
type Steer = (input: AgentSteerInput) => Promise<AgentSteerResult>

export class MiniMaxCodeAdapter implements AgentExecutionPort {
  readonly tracksWorkspaceWrites = true
  readonly hostId = 'mcode' as const
  readonly displayName = 'MiniMax Code'
  readonly supportsUserImages = true
  readonly supportsMidTurnSteer = true
  readonly requiresExplicitModel = true
  readonly ordinaryOnly = true
  readonly setupProbePolicy = 'idleSelectedModel' as const
  readonly unavailableMessage = 'MiniMax Code 未就绪，请核对程序、专用配置和所选模型。'
  readonly configChangedMessage = 'MiniMax Code 接收方变化，请核对原配置。'
  readonly probe = probe
  readonly validateTarget = validateTarget
  private readonly active = new Map<string, Steer>()

  isIsolatedReady() { return false }
  supportsMemoryAnalysis(purpose: MemoryAnalysisPurpose) {
    return purpose === 'memory-distill' || purpose === 'memory-tidy'
  }
  resolveDefaultModel() { return null }
  resolveToolName(tool: AgentCanonicalTool) {
    return 'mcp__yss__' + (tool === 'search' || tool === 'grep' ? 'search_files' : tool)
  }
  formatToolHint() { return '仅允许 YSS 受控工具，不能执行终端命令、操作桌面或浏览器，也不能委派。' }
  async listModels(input: AgentModelListInput) {
    const { status, models } = await probe(input)
    return {
      host: this.hostId, models, legacyReadOnly: false, configDir: status.configDir,
      version: status.version, errorCategory: models.length ? null : status.errorCategory,
      message: models.length ? undefined : status.message ?? undefined,
    }
  }
  prepareSession(input: SessionPrepareInput): PreparedSessionHandle {
    const id = input.sessionId
    let sessionId: string | null = null
    if (id && sessionPattern.test(id) && input.model && input.dataDir) {
      const identity = digest([input.model.provider, input.model.id])
      const root = join(input.sessionsDir, identity)
      const profile = input.model.provider.startsWith('MiniMax-OAuth@')
        ? join(input.dataDir, 'minimax-code/oauth') : join(root, 'data')
      try {
        if (existsSync(join(root, id)) && existsSync(join(profile, 'v2/sqlite/runtime-state.sqlite')) &&
            readFileSync(join(input.sessionsDir, id), 'utf8') === identity) sessionId = id
      } catch { /* Missing native state requires a clean reconstruction from YSS history. */ }
    }
    return { host: this.hostId, available: !!sessionId, sessionId, sessionFile: null, sessionRef: sessionId }
  }
  async steerActiveRun(runId: string, input: AgentSteerInput) {
    const steer = this.active.get(runId)
    if (!steer) throw new WorkbenchError('CONFLICT', '本轮尚未就绪或已结束，请核对原轮。', 409)
    return steer(input)
  }

  async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const { model, dataDir, signal, editServer } = req
    const setupGuide = req.purpose === 'bot-setup-guide'
    const analysis = req.purpose === 'memory-distill' || req.purpose === 'memory-tidy'
    if (analysis && (!req.readOnly || req.hasProjectCheckout || req.workingDir || req.images?.length ||
        req.sessionId || req.sessionFile || req.sessionRef || req.sessionsDir || editServer ||
        req.extensionPolicy !== 'none' || req.model?.provider.startsWith('MiniMax-OAuth@'))) {
      throw unavailable('记忆分析必须使用独立配置与一次性零工具会话。')
    }
    if ((!analysis && !setupGuide && req.purpose !== 'bot-round' && req.purpose !== 'assistant-preview') ||
        (req.purpose === 'assistant-preview' && (editServer || !req.readOnly || req.sessionId || req.sessionsDir)) ||
        process.platform !== 'darwin' || process.arch !== 'arm64' || req.delivery ||
        req.sandboxMode === 'required' || editServer?.delegationTools || editServer?.cuaTools ||
        editServer?.homeWorkspaceTools || editServer?.verifierTools) {
      throw unavailable('本轮要求超出 MiniMax Code 支持的 Bot 能力。')
    }
    if (setupGuide && (
      !req.readOnly || req.hasProjectCheckout || req.workingDir || req.images?.length ||
      req.sessionId || req.sessionFile || req.sessionRef || req.sessionsDir ||
      !editServer?.setupTools || editServer.allowFileTools || editServer.wordDocumentTools ||
      editServer.interactiveTools || editServer.readonlyRetrievalTools || editServer.ocrTools
    )) {
      throw unavailable('搭建引导仅支持受控配置盘点、提案和结构化答复。')
    }
    if (!model) throw unavailable('请先选择 MiniMax Code 模型。')
    const source = validateTarget(dataDir, model)
    const exe = executable()
    if (!exe) throw unavailable(this.unavailableMessage)
    const native = source.native + '/' + model.id
    const identity = digest([model.provider, model.id])
    const root = req.sessionsDir ? privateDir(join(req.sessionsDir, identity)) : mkdtempSync(join(req.privateCwd, 'mcode-'))
    const resume = req.sessionId
    if (resume && (!req.sessionsDir || !sessionPattern.test(resume) || !existsSync(join(root, resume)))) throw changed()
    let conn: ReturnType<typeof connect> | undefined
    let monitor: NodeJS.Timeout | undefined
    let events = Promise.resolve()
    let endPendingModel: ((error: unknown) => void) | undefined
    let evidenceError: WorkbenchError | undefined
    const configDigest = analysis ? digest(source.config) : null
    const verify = () => {
      signal?.throwIfAborted()
      const current = validateTarget(dataDir, model)
      if (analysis && digest(current.config) !== configDigest) throw changed()
    }
    try {
      const profile = prepareProfile(join(root, 'data'), source, native, analysis)
      const client = conn = connect(exe, root, profile, signal, analysis)
      if (client.pid) req.onProcessSpawned?.({ pid: client.pid, pgid: client.pid })
      const { version, steer } = await client.initialize()
      const session = await client.rpc(resume ? 'session/resume' : 'session/new', {
        ...(resume ? { sessionId: resume } : {}), cwd: client.cwd,
        mcpServers: editServer ? [editServer.descriptor()] : [],
      })
      const sid = String(session.sessionId ?? resume ?? '')
      if (!sessionPattern.test(sid) || (resume && sid !== resume)) throw changed()
      const choice = modelsFor(session, source).find(x => x.id === model.id)
      if (!choice || (req.images?.length && choice.vision !== 'supported')) throw changed()
      const selected = await client.rpc('session/set_model', { sessionId: sid, modelId: native })
      if (object(selected.models).currentModelId !== native) throw changed()
      if (!Array.isArray(selected.configOptions) ||
          !selected.configOptions.some(x => x.id === 'permissionMode' && x.currentValue === 'default')) {
        throw unavailable('MiniMax Code 未启用受控工具权限，已阻止发送。')
      }
      if (req.thinkingLevel) {
        if (!choice.levels.includes(req.thinkingLevel)) throw changed()
        const opts = await client.rpc('session/set_config_option', {
          sessionId: sid, configId: 'thinkingEffort', value: req.thinkingLevel,
        })
        if (!Array.isArray(opts.configOptions) || !opts.configOptions.some(x => x.id === 'thinkingEffort' && x.currentValue === req.thinkingLevel)) throw changed()
      }
      await req.onConfiguration?.({
        host: this.hostId, provider: model.provider, model: model.id, version, thinkingLevel: req.thinkingLevel ?? null,
        readOnly: req.readOnly !== false, extensionPolicy: 'none', sandboxMode: 'off', runtimeIdentity: identity,
      })
      let text = ''
      let used: number | null = null
      let size: number | null = null
      let hostCompacted = false
      const itemId = 'msg-' + req.runId
      const toolEvent = acpToolEvents('mcp__yss__', editServer?.retrievalKey)
      const emit = (kind: string, payload: Record<string, unknown>) => {
        events = events.then(async () => {
          if (evidenceError) return
          try { await req.onEvent?.(kind, payload) } catch {
            evidenceError = unavailable('工作台无法保存本轮执行证据，请先核对原轮结果。')
            editServer?.disarm()
            client.fail(evidenceError)
          }
        })
      }
      client.listen(sid, u => {
        const kind = u.sessionUpdate
        if (analysis && ((kind === 'current_mode_update' && u.currentModeId !== 'default') ||
            (kind === 'current_model_update' && u.currentModelId !== native) ||
            (kind === 'config_option_update' && Array.isArray(u.configOptions) &&
              u.configOptions.some(o => (o.id === 'model' && o.currentValue !== native) ||
                (o.id === 'permissionMode' && o.currentValue !== 'default'))))) {
          evidenceError = changed()
          client.fail(evidenceError)
          return
        }
        const compaction = acpCompactionStatus(u)
        const delta = object(u.content).text
        if (kind === 'agent_message_chunk' && typeof delta === 'string') {
          text += delta
          req.onText?.(delta)
          emit('item/agentMessage/delta', { itemId, delta })
        } else if (kind === 'usage_update') {
          used = count(u.used)
          size = count(u.size)
          emit('acpContextUsage', { used, size })
        } else if (compaction) {
          emit('hostCompactionState', { host: this.hostId, status: compaction })
          if (compaction === 'completed') {
            hostCompacted = true
            used = null
            emit('hostCompacted', { host: this.hostId })
          }
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          const event = toolEvent(u)
          if (event) emit('piTool', event)
        }
      })
      if (!analysis) this.active.set(req.runId, async input => {
        verify()
        if (!steer) return { accepted: false, steerId: input.steerId, disposition: 'unsupported_host' }
        const ack = await client.rpc('mcode/session/steer', { sessionId: sid, text: input.text, clientRequestId: input.requestId })
        if (ack.mode !== 'steered') throw unavailable('轮中指令送达待核对，不能自动重发或入队。')
        return { accepted: true, steerId: input.steerId, disposition: 'steered' }
      })
      verify()
      // Resuming a 0.8.8 session replays earlier image bytes. Invalidate the
      // resume marker before sending, including when this image turn is aborted.
      if (req.images?.length && resume) rmSync(join(root, resume), { force: true })
      monitor = setInterval(() => {
        try { verify() } catch { editServer?.disarm(); client.fail(changed()) }
      }, 500)
      verify()
      editServer?.arm()
      emit('botModelCall', { index: 0, status: 'running' })
      endPendingModel = error => {
        const canceled = signal?.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const known = error instanceof WorkbenchError && ['AUTH_FAILED', 'CONCURRENT_CHANGE'].includes(error.code)
        emit('botModelCall', { index: 0, status: canceled ? 'stopped' : 'failed',
          ...(!canceled ? {
            errorCode: known ? error.code.toLowerCase() : 'host_ended_early',
            error: known ? error.message : 'MiniMax Code 未确认完整结果，请核对原轮。',
          } : {}) })
      }
      const result = await client.rpc('session/prompt', {
        sessionId: sid, prompt: [{ type: 'text', text: req.prompt }, ...req.images ?? []],
      }, 30 * 60_000)
      this.active.delete(req.runId)
      client.assertNoTools()
      client.unlisten()
      editServer?.disarm()
      verify()
      const actual = object(object(object(result._meta)['minimax-code/turn']).model)
      if (actual.providerId !== source.native || actual.modelId !== model.id.split('#')[0]) throw changed()
      if (result.stopReason !== 'end_turn') throw unavailable('MiniMax Code 未完整结束，已保留产生的结果。')
      const usage = object(result.usage)
      endPendingModel = undefined
      emit('botModelCall', { index: 0, status: 'completed', inputTokens: count(usage.inputTokens), outputTokens: count(usage.outputTokens) })
      if (text) emit('item/completed', { item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text } })
      await events
      if (evidenceError) throw evidenceError
      await client.rpc('session/close', { sessionId: sid }, 2000).catch(() => {})
      client.assertNoTools()
      verify()
      if (req.sessionsDir && !req.images?.length) {
        writeFileSync(join(root, sid), '', { mode: 0o600 })
        writeFileSync(join(req.sessionsDir, sid), identity, { mode: 0o600 })
      }
      return {
        host: this.hostId, sessionId: sid, sessionFile: null, sessionRef: sid, text, model,
        stopReason: result.stopReason, thinkingLevel: req.thinkingLevel ?? null, stderrTail: '',
        tokensUsed: count(usage.totalTokens), outputTokens: count(usage.outputTokens),
        latestContextUsed: used, latestContextSize: size, hostCompacted,
      }
    } catch (e) {
      endPendingModel?.(e)
      if (e instanceof WorkbenchError) throw e
      throw unavailable('MiniMax Code 无法完成请求，请核对专用配置与原轮结果。')
    } finally {
      clearInterval(monitor)
      this.active.delete(req.runId)
      editServer?.disarm()
      await conn?.close()
      await events
      req.onProcessExited?.(true)
      await editServer?.waitSettled(2000)
      if (!req.sessionsDir) rmSync(root, { recursive: true, force: true })
      else if (!source.oauthDir) rmSync(join(root, 'data/config.yaml'), { force: true })
    }
  }
}
