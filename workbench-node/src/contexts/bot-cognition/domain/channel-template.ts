import { assertAssignedCoordinator } from './channel-member-skills.js'
import { WorkbenchError } from '../../../protocol.js'
import { channelFolderName, channelSeatCanEdit, findSetupScenarioPreset } from '../../../protocol/contracts/bot-setup-scenarios.js'
import type { SetupOperation, StoredBotSetupProposal } from './setup-schema.js'

export function channelTemplateSummary(
  channel: { name: string, memberIds: string[], suggestedCases: unknown[] },
  operations: readonly Record<string, unknown>[],
) {
  const seats = operations.filter(op => op.kind === 'create_assistant')
  const full = seats.filter(op => op.permission === 'fullAccess').length
  const ask = seats.filter(op => op.permission === 'requestEdit').length
  return `搭建协作频道「${channel.name}」（复用 ${channel.memberIds.length} 人，新建 ${seats.length} 人，其中 ${full} 人完全访问、${ask} 人先询问，含 ${channel.suggestedCases.length} 个协作案例）。`
}

// Template provenance comes only from the scenario service or the stored proposal, never from a model's operations.
export function validateChannelTemplate(
  operations: SetupOperation[], folderNames: string[], templateId?: string, pinned?: StoredBotSetupProposal,
) {
  if (!templateId) {
    if (operations.some(op => op.kind === 'create_assistant' && op.permission === 'fullAccess' ||
      op.kind === 'create_channel' && (op.memberProjectDefault || op.unassignedMemberRefs?.length))) {
      throw new WorkbenchError('FORBIDDEN', '请在频道模板中核对成员及完全访问权限。', 403)
    }
    return
  }
  const preset = findSetupScenarioPreset(templateId)
  const channel = operations.find(op => op.kind === 'create_channel')
  const original = pinned?.operations.find(op => op.kind === 'create_channel')
  const folder = operations.find(op => op.kind === 'create_folder')
  const creates = operations.filter(op => op.kind === 'create_assistant')
  const conflict = () => new WorkbenchError('CONFLICT', '频道模板、成员或负责工程已变化，请回到频道编排重新核对。', 409)
  if (!channel || !folder || preset?.kind !== 'channel' || operations.length !== creates.length + 2 ||
      channel.memberProjectDefault !== 'channel' || channel.folderId || channel.folderName !== folder.name ||
      folder.name !== channelFolderName(channel.name, folderNames) ||
      !!channel.channelReadOnly !== (templateId === 'channel-review-qa') ||
      creates.length !== channel.memberNames.length || (!channel.mainProjectId && Object.keys(channel.memberProjects ?? {}).length)) {
    throw conflict()
  }
  const refs = new Set([...channel.memberIds.map(id => 'id:' + id), ...channel.memberNames.map(name => 'name:' + name)])
  const unassigned = new Set(channel.unassignedMemberRefs)
  assertAssignedCoordinator(unassigned.has(channel.coordinatorId ? 'id:' + channel.coordinatorId : 'name:' + channel.coordinatorName))
  const wasUnassigned = (ref: string) => original?.unassignedMemberRefs?.includes(ref) ?? false
  if (Object.keys(channel.memberProjects ?? {}).some(ref => !refs.has(ref) || unassigned.has(ref)) ||
      unassigned.size !== (channel.unassignedMemberRefs?.length ?? 0) ||
      [...unassigned].some(ref => templateId !== 'channel-rnd-delivery' || !refs.has(ref))) throw conflict()
  if (pinned && (!original || original.mainProjectId !== channel.mainProjectId ||
      original.dedicatedCoordinator !== channel.dedicatedCoordinator || original.coordinatorId !== channel.coordinatorId ||
      JSON.stringify(original.memberIds) !== JSON.stringify(channel.memberIds) ||
      original.memberNames.length !== channel.memberNames.length ||
      channel.memberIds.some(id => wasUnassigned('id:' + id) !== unassigned.has('id:' + id) ||
        original.memberProjects?.['id:' + id] !== channel.memberProjects?.['id:' + id]))) throw conflict()
  for (const op of creates) {
    const role = op.scenarioId
    const noProject = unassigned.has('name:' + op.name)
    const target = noProject ? undefined : channel.memberProjects?.['name:' + op.name] ?? channel.mainProjectId
    if (noProject && (op.projectFolders.length || !['backend-engineer', 'frontend-engineer'].includes(role ?? ''))) throw conflict()
    if (!role || !preset.members?.some(m => m.scenarioId === role) ||
        findSetupScenarioPreset(role)?.cliProfile !== op.profile || op.folderId || op.folderName !== folder.name ||
        !channel.memberNames.includes(op.name) || op.projectBindingId !== target ||
        (op.skillProjectId ?? undefined) !== target) throw conflict()
    const prior = pinned?.operations.find(p => p.kind === 'create_assistant' && p.scenarioId === role)
    if (pinned && (prior?.kind !== 'create_assistant' || prior.projectBindingId !== target ||
        wasUnassigned('name:' + prior.name) !== noProject ||
        (original?.coordinatorName === prior.name) !== (channel.coordinatorName === op.name) ||
        original?.memberProjects?.['name:' + prior.name] !== channel.memberProjects?.['name:' + op.name])) throw conflict()
    if (op.permission !== 'readOnly' && !channelSeatCanEdit(templateId, role, op.profile, target)) {
      throw new WorkbenchError('FORBIDDEN', op.name + '：此成员仅允许只读。', 403)
    }
  }
  return channelTemplateSummary(channel, operations)
}
