import { WorkbenchError } from '../../../protocol.js'
import type { AgentExecutionPort, AgentProbeResult, AgentSandboxMode, AgentTurnRequest, ChannelCollaborationCapabilities } from '../types.js'
import { startEditServer } from './edit-server.js'

const denied = (reason: string): never => { throw new WorkbenchError('FORBIDDEN', reason, 403) }

/** An isolated ACP model must actually enumerate the authenticated loopback MCP.
 * This disposable server has no files, cannot be armed, and never receives a prompt. */
export async function probeMcp(host: 'opencode', open: (descriptor: Record<string, unknown>) => Promise<void>) {
  const server = await startEditServer({
    root: '', host, readOnly: true, allowFileTools: false,
    onFileWritten: () => denied('检测会话不能写入文件。'),
  })
  try {
    await open(server.descriptor())
    return server.toolsListed === true
  } finally { await server.close() }
}

export function isolatedReady(host: 'opencode' | 'mcode', probe?: AgentProbeResult | null,
  options?: { readonly sandboxMode?: AgentSandboxMode }) {
  const status = probe?.status
  return !!(status?.host === host && status.available && status.version && status.executable &&
    status.model?.provider && status.model.id && !status.legacyReadOnly && !status.issue &&
    status.controlledToolsReady && probe?.runtimeIdentity && (options?.sandboxMode !== 'required' || status.sandboxReady))
}

export function checkCollaboration(req: AgentTurnRequest, caps?: ChannelCollaborationCapabilities) {
  const scope = req.collaboration
  const server = req.editServer
  if (server?.channelHomeTools && (req.purpose !== 'bot-round' || req.delivery || req.automatedMatter ||
      !req.verifyRecipient || !req.hasProjectCheckout || !server.allowFileTools || scope?.role === 'expert' ||
      scope?.role === 'summary' || server.channelHomeTools.length !== 1 || server.channelHomeTools[0].name !== 'channel_home'))
    denied('当前轮次未授权频道工程读取。')
  if (!scope) {
    const observationOnly = req.purpose === 'bot-round' && !req.delivery && !req.automatedMatter &&
      server?.delegationTools?.length === 1 && server.delegationTools[0]?.name === 'report_playbook_observation'
    if ((server?.delegationTools && !observationOnly) || (server?.controlledHost && !req.delivery)) denied('本轮未获准使用频道工具。')
    return
  }
  const names = server?.delegationTools?.map(t => t.name) ?? []
  const allowed = new Set(['read_delegation_result'])
  if (caps?.delegate && scope.role === 'coordinator') {
    for (const name of ['delegate_to_bot', 'list_delegate_bots', 'cancel_delegation', 'follow_up_delegation']) allowed.add(name)
  }
  if (!caps || !server || req.purpose !== 'bot-round' || req.delivery || !scope.channelId || req.automatedMatter ||
      !req.verifyRecipient || server.controlledHost || server.readOnly !== req.readOnly || server.workspaceFileTools || server.homeWorkspaceTools || server.setupTools ||
      !['coordinator','member','expert','summary'].includes(scope.role) ||
      (scope.role === 'coordinator' && !caps.coordinate) ||
      (scope.role === 'member' && !caps.receiveDelegation) ||
      (scope.role === 'expert' && (names.length || !req.readOnly || req.hasProjectCheckout || server.allowFileTools)) ||
      (scope.role === 'summary' && (!caps.receiveSummary || !req.readOnly)) ||
      (!req.readOnly && !caps.managedWorkspaceWrite) ||
      names.length !== scope.tools.length || new Set(names).size !== names.length ||
      names.some((name, i) => !allowed.has(name) || scope.tools[i] !== name)) {
    denied('频道协作已停用或本轮角色、工具与授权不符。')
  }
}

export async function checkAutomatedMatter(port: AgentExecutionPort, req: AgentTurnRequest) {
  if (!req.automatedMatter) return
  checkCollaboration(req, port.channelCollaboration)
  const server = req.editServer
  if (!req.collaboration || !server || server.controlledHost || req.delivery || req.extensionPolicy !== 'none' ||
      req.sandboxMode !== (port.automatedSandboxMode ?? 'off') || req.sessionId || req.sessionFile ||
      req.sessionRef || req.sessionsDir || req.workingDir || req.images?.length || req.explorationDeadline != null ||
      server.readOnly !== req.readOnly || server.subagentTools || server.interactiveTools || server.structuredInputTools || server.verifierTools || server.gitTools || server.wordDocumentTools ||
      server.cuaTools || server.ocrTools || (!req.hasProjectCheckout && server.allowFileTools) ||
      !port.automation?.isolatedExecution || !(req.readOnly ? port.automation.readOnly : port.automation.candidateWrite) ||
      (port.requiresExplicitModel && !req.model)) {
    denied('自动事项只能使用独立会话和本轮授权的工作台工具。')
  }
  const probe = await port.probe({ dataDir: req.dataDir, selectedModel: req.model, signal: req.signal })
  if (!port.isIsolatedReady(probe, { sandboxMode: req.sandboxMode }) || probe.status.host !== port.hostId ||
      (req.model && (probe.status.model?.provider !== req.model.provider || probe.status.model.id !== req.model.id))) {
    denied('当前模型或隔离运行时尚未就绪。')
  }
  req.signal?.throwIfAborted()
  req.verifyRecipient?.()
}

/** Only a delivery-owned, single-root edit server can drive automatic execution.
 * It never receives personal workspaces, host extensions, or conversation state. */
export function checkAutomation(req: AgentTurnRequest) {
  const automated = req.purpose === 'delivery' || req.purpose === 'mandate'
  const server = req.editServer
  if (!automated && !req.delivery) return false
  if (!automated || !req.delivery || req.collaboration || !req.hasProjectCheckout || !req.model ||
      req.extensionPolicy !== 'none' || req.sandboxMode === 'required' || req.sessionId || req.sessionFile ||
      req.sessionRef || req.sessionsDir || req.workingDir || req.images?.length || req.explorationDeadline != null || !server?.allowFileTools ||
      server.controlledHost !== req.purpose || server.readOnly !== req.readOnly ||
      server.workspaceFileTools || server.homeWorkspaceTools || server.channelHomeTools || server.delegationTools || server.subagentTools || server.setupTools ||
      server.wordDocumentTools || server.cuaTools || server.ocrTools || server.gitTools ||
      (server.verifierTools && (req.purpose !== 'mandate' || req.readOnly))) {
    denied('本次交付的候选目录、独立会话或工具授权不符。')
  }
  return true
}

export function controlledHint(prefix: string, mode: import('../types.js').AgentToolHintMode) {
  const names = ['list_files','read']
  if (mode === 'mandate_subturn' || mode === 'mandate_implement' || mode === 'delivery_writable') names.push('edit','write')
  if (mode === 'mandate_subturn') names.push('run_verifier','ask_bot_question')
  if (mode === 'delivery_search_readonly') names.push('search_memory_and_history','read_project_wiki','read_skill')
  return '仅使用本轮已列出的受控工具 ' + names.map(name => prefix + name).join('、') +
    '。路径使用目标内相对路径，遵守本轮允许范围。禁止调用原生命令、设备工具或原生子代理。'
}
