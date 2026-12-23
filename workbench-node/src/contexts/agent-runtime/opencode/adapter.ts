import { checkAutomatedMatter, checkAutomation, checkCollaboration, controlledHint, isolatedReady } from '../shared/controlled-turn.js'
import { channelCollaboration, controlledAutomation, noNativeSubagent } from '../types.js'
import { acpToolEvents } from '../shared/tool-diagnostics.js'
import { watch, type FSWatcher } from 'node:fs'
import { WorkbenchError } from '../../../protocol.js'
import { object } from '../shared/acp-stdio.js'
import { acpCompactionStatus } from '../shared/compaction.js'
import type {
  AgentCanonicalTool, AgentToolHintMode, AgentExecutionPort, AgentModelListInput, AgentSteerInput, AgentSteerResult,
  AgentTurnRequest, AgentTurnResult, PreparedSessionHandle,
} from '../types.js'
import { connect, option, select } from './acp.js'
import { probe } from './catalog.js'
import { childSessionGuard } from './child-session.js'
import { changed, configDirectory, digest, executable, unavailable, validateTarget } from './profile.js'
import { openRelay } from './relay.js'

type Steer = (input: AgentSteerInput) => Promise<AgentSteerResult>
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

export class OpenCodeAdapter implements AgentExecutionPort {
  readonly contextBoundary = 'unknown' as const
  readonly automation = controlledAutomation
  readonly nativeSubagent = noNativeSubagent
  get channelCollaboration() {
    return process.env.YSS_OPENCODE_CHANNELS === '0' ? undefined : channelCollaboration
  }
  readonly tracksWorkspaceWrites = true
  readonly supportsWorkspaceFiles = true
  readonly hostId = 'opencode' as const
  readonly displayName = 'OpenCode'
  readonly ordinaryOnly = true
  readonly requiresExplicitModel = true
  readonly supportsUserImages = true
  readonly supportsMidTurnSteer = true
  readonly setupToolsGuideOnly = true
  readonly setupProbePolicy = 'idleSelectedModel' as const
  readonly conversationHistoryOnly = true
  readonly unavailableMessage = 'OpenCode 未就绪，请核对主机、专用配置和所选模型。'
  readonly configChangedMessage = 'OpenCode 接收方已变化，请核对原配置。'
  readonly probe = probe
  readonly validateTarget = validateTarget
  private readonly active = new Map<string, Steer>()
  private readonly unsupported = new Set<string>()

  steerAvailability(runId: string) {
    return this.unsupported.has(runId) ? 'unsupported' : this.active.has(runId) ? 'ready' : 'starting'
  }
  private readonly unconsumed = new Map<string, AgentSteerInput[]>()

  readonly isIsolatedReady = isolatedReady.bind(null, 'opencode')
  resolveDefaultModel() { return null }
  resolveToolName(tool: AgentCanonicalTool) {
    return 'yss_' + (tool === 'search' || tool === 'grep' ? 'search_files' : tool)
  }
  formatToolHint(mode: AgentToolHintMode) { return controlledHint('yss_', mode) }
  async listModels(input: AgentModelListInput) {
    const { status, models } = await probe(input)
    return { host: this.hostId, models, legacyReadOnly: false, configDir: status.configDir, version: status.version,
      errorCategory: models.length ? null : status.errorCategory,
      message: !models.length || status.issue === 'partial_catalog' ? status.message ?? undefined : undefined }
  }
  // Rebuild only from YSS-visible history. Native sessions may retain images,
  // stale MCP registrations, or private material whose grant expired.
  prepareSession(): PreparedSessionHandle {
    return { host: this.hostId, available: false, sessionId: null, sessionFile: null, sessionRef: null }
  }
  async steerActiveRun(runId: string, input: AgentSteerInput) {
    const steer = this.active.get(runId)
    if (!steer) throw new WorkbenchError('CONFLICT', '本轮尚未就绪或已结束，请核对原轮。', 409)
    return steer(input)
  }
  drainUnconsumedSteers(runId: string) {
    const pending = this.unconsumed.get(runId) ?? []
    this.unconsumed.delete(runId)
    return pending
  }

  async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const { model, editServer, dataDir, signal, runId } = req
    const automated = checkAutomation(req)
    if (req.automatedMatter) await checkAutomatedMatter(this, req)
    else checkCollaboration(req, this.channelCollaboration)
    const preview = req.purpose === 'assistant-preview'
    const setupGuide = req.purpose === 'bot-setup-guide'
    if ((!automated && !preview && !setupGuide && req.purpose !== 'bot-round') || req.sessionRef || req.sessionFile || req.sessionId ||
        (preview && (!req.readOnly || editServer || req.images?.length || req.hasProjectCheckout || req.workingDir || req.sessionsDir)) ||
        req.sandboxMode === 'required' || (!setupGuide && editServer?.setupTools) || (!automated && editServer?.verifierTools) ||
        editServer?.cuaTools || editServer?.homeWorkspaceTools || (editServer?.workspaceFileTools && (req.purpose !== 'bot-round' || setupGuide || editServer.allowFileTools)) || editServer?.ocrTools) {
      throw unavailable('本轮要求超出 OpenCode 普通 Bot 的能力。')
    }
    if (setupGuide && (
      !req.readOnly || req.hasProjectCheckout || req.workingDir || req.images?.length || req.sessionsDir ||
      !editServer?.setupTools || !editServer.structuredInputTools || editServer.allowFileTools ||
      editServer.wordDocumentTools || editServer.interactiveTools || editServer.readonlyRetrievalTools
    )) {
      throw unavailable('搭建引导仅支持受控配置盘点、提案和结构化答复。')
    }
    if (!model) throw unavailable('请先选择 OpenCode 服务和模型。')
    const target = validateTarget(dataDir, model)
    if (automated && !this.isIsolatedReady(await this.probe({ dataDir, selectedModel: model, signal }))) {
      throw unavailable('OpenCode 自动任务要求已核对的独立模型和受控工具。')
    }
    const exe = executable()
    if (!exe) throw unavailable(this.unavailableMessage)
    if (target.free && !(await probe({ dataDir, selectedModel: model, signal })).status.available) throw changed()
    const verify = () => {
      signal?.throwIfAborted()
      if (req.collaboration && !this.channelCollaboration) throw changed()
      req.verifyRecipient?.()
      validateTarget(dataDir, model)
    }
    let client: ReturnType<typeof connect> | undefined
    let failure: WorkbenchError | undefined
    let monitor: NodeJS.Timeout | undefined
    let observer: FSWatcher | undefined
    let events = Promise.resolve()
    const fail = (error: WorkbenchError) => {
      failure ??= error
      editServer?.disarm()
      client?.fail(failure)
    }
    const emit = (kind: string, payload: Record<string, unknown>) => {
      events = events.then(async () => {
        if (failure && kind !== 'nativeExploration' && kind !== 'botModelCall' && kind !== 'botSteerStatus' && kind !== 'piTool') return
        try { await req.onEvent?.(kind, payload) } catch { fail(unavailable('工作台无法保存执行证据，请先核对原轮。')) }
      })
    }
    const pending = new Map<string, AgentSteerInput>()
    const accepted = new Set<string>()
    const attempts = new Map<string, Set<number>>()
    const relay = await openRelay(req, target, verify, (ids, index, state) => {
      for (const steerId of ids) {
        const input = pending.get(steerId)
        if (!input) continue
        const calls = attempts.get(steerId) ?? new Set<number>()
        if (state === 'sending') {
          calls.add(index)
          attempts.set(steerId, calls)
        } else if (state === 'rejected') {
          calls.delete(index)
        } else {
          pending.delete(steerId)
          emit('botSteerStatus', { steerId, requestId: input.requestId, index, status: 'consumed' })
        }
      }
    }, fail, (index, status, evidence) => emit('botModelCall', { index, status, ...evidence }))
    try {
      const conn = client = connect(exe, signal, relay, !!editServer)
      if (conn.pid) req.onProcessSpawned?.({ pid: conn.pid, pgid: conn.pid })
      const caps = await conn.initialize(!!req.collaboration)
      if (req.images?.length && (!caps.images || target.model.vision !== 'supported')) throw changed()
      const session = await conn.rpc('session/new', { cwd: conn.cwd, mcpServers: editServer ? [editServer.descriptor()] : [] })
      const sessionId = await select(conn, session, target, req.thinkingLevel)
      if ((automated || req.collaboration) && !editServer?.toolsListed) throw unavailable('OpenCode 未完成本轮受控工具发现，请核对会话。')
      await req.onConfiguration?.({
        host: this.hostId, provider: model.provider, model: model.id, version: caps.version,
        thinkingLevel: req.thinkingLevel ?? null, readOnly: req.readOnly !== false, extensionPolicy: 'none',
        sandboxMode: 'off', runtimeIdentity: digest([exe, caps.version, model.provider, model.id]),
      })
      let text = ''
      let used: number | null = null
      let size: number | null = null
      let hostCompacted = false
      const itemId = 'msg-' + runId
      const toolEvent = acpToolEvents('yss_', editServer?.retrievalKey, editServer?.readOnly)
      conn.listen(sessionId, u => {
        const kind = u.sessionUpdate
        const delta = object(u.content).text
        const compaction = acpCompactionStatus(u)
        if ((kind === 'current_mode_update' && u.currentModeId !== 'build') ||
            (kind === 'config_option_update' && (option(u, 'model').current !== 'ysslocal/' + model.id ||
              (req.thinkingLevel && option(u, 'effort').current !== req.thinkingLevel)))) return fail(changed())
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
            used = null
            hostCompacted = true
            emit('hostCompacted', { host: this.hostId })
          }
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          const event = toolEvent(u)
          if (event) emit('piTool', event)
        }
      }, req.collaboration ? childSessionGuard(sessionId, runId, (event, error) => {
        failure = error
        editServer?.disarm()
        emit('nativeExploration', event)
      }) : undefined)
      if (!caps.steer) this.unsupported.add(runId)
      if (!automated && !req.automatedMatter && !preview && !setupGuide) this.active.set(runId, async input => {
        verify()
        const id = input.steerId
        if (!caps.steer) return { accepted: false, steerId: id, disposition: 'unsupported_host' }
        pending.set(id, input)
        const ack = await conn.rpc('_session/steering', {
          sessionId, prompt: [{ type: 'text', text: '[YSS ' + id + '] ' + input.text }],
        })
        if (ack.outcome === 'promptRequired') {
          pending.delete(id)
          return { accepted: false, steerId: id, disposition: 'no_running_turn' }
        }
        if (ack.outcome !== 'injected') throw unavailable('轮中指令送达待核对，请勿重复发送。')
        accepted.add(id)
        return { accepted: true, steerId: id, disposition: 'steered' }
      })
      verify()
      const recheck = () => {
        try { verify() } catch { fail(changed()) }
      }
      observer = watch(configDirectory(dataDir), recheck)
      observer.on('error', () => fail(changed()))
      monitor = setInterval(recheck, 1000)
      relay.arm()
      // Stop accepting tool calls synchronously, before ACP cancellation completes.
      if (editServer) signal?.addEventListener('abort', editServer.disarm, { once: true })
      editServer?.arm()
      // ACP interprets leading slashes as native commands, including on steer.
      const prompt = /^\s*\//.test(req.prompt) ? '以下是用户的普通消息：\n' + req.prompt : req.prompt
      const result = await conn.rpc('session/prompt', {
        sessionId, prompt: [{ type: 'text', text: prompt }, ...req.images ?? []],
      }, 30 * 60_000)
      this.active.delete(runId)
      this.unsupported.delete(runId)
      editServer?.disarm()
      conn.assertNoTools()
      conn.unlisten()
      verify()
      relay.seal()
      if (result.stopReason !== 'end_turn') throw new WorkbenchError('HOST_ENDED_EARLY', 'OpenCode 未完整结束，请核对原轮已产生的结果。', 503)
      const usage = object(result.usage)
      if (text) emit('item/completed', { item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text } })
      await events
      if (failure) throw failure
      return { host: this.hostId, sessionId, sessionFile: null, sessionRef: null, text, model,
        stopReason: result.stopReason, thinkingLevel: req.thinkingLevel ?? null, stderrTail: '',
        tokensUsed: count(usage.totalTokens), outputTokens: count(usage.outputTokens),
        latestContextUsed: used, latestContextSize: size, hostCompacted }
    } catch (error) {
      if (failure?.context?.nativeExit === 'unverified') throw failure
      signal?.throwIfAborted()
      if (failure) throw failure
      if (error instanceof WorkbenchError) throw error
      throw unavailable('OpenCode 无法完成请求，请核对隔离环境、专用配置与原轮结果。')
    } finally {
      observer?.close()
      clearInterval(monitor)
      this.active.delete(runId)
      this.unsupported.delete(runId)
      editServer?.disarm()
      relay.close()
      const exitError = await client?.close().catch((error: unknown) => error)
      const unused: AgentSteerInput[] = []
      for (const input of pending.values()) {
        const { steerId, requestId } = input
        const retained = accepted.has(steerId) && !attempts.get(steerId)?.size
        if (retained) unused.push(input)
        emit('botSteerStatus', { steerId, requestId, status: retained ? 'unused' : 'unknown' })
      }
      if (unused.length) this.unconsumed.set(runId, unused)
      await events
      if (editServer) signal?.removeEventListener('abort', editServer.disarm)
      const settled = await editServer?.waitSettled(2000) ?? true
      req.onProcessExited?.(!exitError && settled && failure?.context?.nativeExit !== 'unverified')
      if (exitError) throw exitError
    }
  }
}
