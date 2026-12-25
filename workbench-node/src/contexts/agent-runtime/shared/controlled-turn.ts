import { WorkbenchError } from '../../../protocol.js'
import type { AgentExecutionPort, AgentTurnRequest, ChannelCollaborationCapabilities } from '../types.js'

const denied = (reason: string): never => { throw new WorkbenchError('FORBIDDEN', reason, 403) }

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
