import type { BotPermission } from '../../../protocol/contracts/bot-access.js'
import { assertAssignedCoordinator } from './channel-member-skills.js'
import { channelTemplateSummary } from './channel-template.js'
import { cliDefaultSkills, type CliBundleCatalogSnapshot } from './bundle-profiles-port.js'
import { initialSource } from './skill-composition.js'
import type { BotAvatarChoice } from '../../../protocol/bot-avatar.js'
import { WorkbenchError } from '../../../protocol.js'
import { type BotProfile } from '../../../protocol/contracts/bot-profiles.js'
import {
  channelFolderName, channelSeatCanEdit, coordinatorScenarioId,
  findSetupScenarioPreset,
  type SetupScenarioExample,
  type SetupScenarioPreset,
} from '../../../protocol/contracts/bot-setup-scenarios.js'

export interface ExistingAssistantRef {
  readonly id: string
  readonly name: string
  readonly title: string
  readonly scenarioId?: string
  readonly version?: number
  readonly optionsRevision?: number
  readonly boundProjectId?: string | null
  readonly canCoordinate?: boolean
  readonly canReceive?: boolean
  readonly profile: BotProfile
  readonly avatar?: BotAvatarChoice
}

export interface ExistingChannelRef {
  readonly id: string
  readonly name: string
}

export interface ExistingFolderRef {
  readonly id: string
  readonly name: string
}

export interface AvailableSkillCandidate {
  readonly id: string
  readonly name: string
  readonly source: string
  readonly available?: boolean
  readonly fingerprint?: string
  readonly projectId: string | null
}

export type ChannelMemberReuseStatus = 'reuse_unique' | 'reuse_ambiguous' | 'create_new'

export interface PlannedChannelMemberReuse {
  readonly roleScenarioId: string
  readonly roleName: string
  readonly cliProfile: BotProfile
  readonly duty: string
  readonly status: ChannelMemberReuseStatus
  readonly matchedAssistants: readonly ExistingAssistantRef[]
  readonly selectedAssistantId: string | null
  readonly selectedAssistantName: string
  readonly createName: string | null
  readonly defaultMember: boolean
}

export interface ChannelReusePlan {
  readonly folderAction: 'reuse_existing' | 'create_new' | 'none'
  readonly folderId: string | null
  readonly folderName: string | null
  readonly members: readonly PlannedChannelMemberReuse[]
  readonly reuseCount: number
  readonly ambiguousCount: number
  readonly createCount: number
}

export interface ScenarioRuntimeSelection {
  readonly host?: 'pi' | 'dsh' | 'mcode' | 'opencode'
  readonly model?: { readonly provider: string; readonly id: string } | null
  readonly thinkingLevel?: string
}

export interface ScenarioPlanInput {
  readonly preset: SetupScenarioPreset
  readonly customName?: string | null
  readonly projectId?: string | null
  readonly runtime?: ScenarioRuntimeSelection | null
  readonly activeAssistants: readonly ExistingAssistantRef[]
  readonly activeChannels: readonly ExistingChannelRef[]
  readonly folders: readonly ExistingFolderRef[]
  readonly bundleCatalog: CliBundleCatalogSnapshot | null
  readonly skillCandidates: readonly AvailableSkillCandidate[]
  readonly starterCaseId?: string
  readonly coordinatorRole?: string
  readonly defaultRole?: string
  readonly unassignedRoles?: readonly string[]
  readonly memberProjects?: Readonly<Record<string, string>>
  readonly channelHosts?: readonly string[]
  readonly memberRuntimes?: Readonly<Record<string, ScenarioRuntimeSelection>>
  readonly memberPermissions?: Readonly<Record<string, BotPermission>>
  readonly memberOverrides?: Readonly<Record<string, string>>
  readonly reuseExistingMembers?: boolean
}

export interface ScenarioProposalPlan {
  readonly title: string
  readonly summary: string
  readonly operations: Record<string, unknown>[]
  readonly primaryKind: 'assistant' | 'channel'
  readonly primaryName: string
  readonly folderName: string | null
  readonly reusePlan: ChannelReusePlan | null
  readonly resolvedSkills: readonly { requested: string; skillId: string | null; source: string | null }[]
}

export function resolveDeduplicatedName(desiredName: string, existingNames: readonly string[]): string {
  const base = desiredName.trim() || '未命名场景'
  const used = new Set(existingNames.map(name => name.trim().toLowerCase()).filter(Boolean))
  if (!used.has(base.toLowerCase())) return base
  let suffix = 2
  while (used.has(`${base} ${suffix}`.toLowerCase())) {
    suffix += 1
  }
  return `${base} ${suffix}`
}

export function pickSkillIdsForPreset(
  defaultSkills: readonly string[],
  cliProfile: BotProfile,
  candidates: readonly AvailableSkillCandidate[],
  boundProjectId?: string | null,
): {
  readonly resolvedIds: string[]
  readonly resolvedDetails: Array<{ requested: string; skillId: string | null; source: string | null }>
} {
  const resolvedIds: string[] = []
  const resolvedDetails: Array<{ requested: string; skillId: string | null; source: string | null }> = []
  const seenIds = new Set<string>()

  for (const requested of defaultSkills) {
    const chosen = initialSource(requested,boundProjectId,cliProfile,candidates)
    if (!chosen) {
      resolvedDetails.push({ requested, skillId: null, source: null })
      continue
    }
    resolvedDetails.push({ requested, skillId: chosen.id, source: chosen.source })
    if (!seenIds.has(chosen.id)) {
      seenIds.add(chosen.id)
      resolvedIds.push(chosen.id)
    }
  }
  return { resolvedIds, resolvedDetails }
}

export function analyzeChannelReuse(
  preset: SetupScenarioPreset,
  activeAssistants: readonly ExistingAssistantRef[],
  folders: readonly ExistingFolderRef[],
  memberOverrides?: Readonly<Record<string, string>>,
  reuseExistingMembers = preset.id === 'channel-rnd-delivery',
  channelName = preset.name,
): ChannelReusePlan {
  const targetFolderName = channelFolderName(channelName, folders.map(folder => folder.name))
  const reservedNames = new Set(activeAssistants.map(a => a.name.trim().toLowerCase()))
  const assignedIds = new Set<string>()
  const members: PlannedChannelMemberReuse[] = []

  for (const member of preset.members ?? []) {
    const memberPreset = findSetupScenarioPreset(member.scenarioId)
    const cliProfile: BotProfile = memberPreset?.cliProfile ?? 'custom'
    const roleName = memberPreset?.name ?? member.scenarioId
    const coordinator = member.scenarioId === coordinatorScenarioId
    const matchedAssistants = activeAssistants.filter(a => {
      if (coordinator) return a.canCoordinate === true
      if (a.profile !== cliProfile || a.canReceive === false) return false
      if (a.scenarioId) return a.scenarioId === member.scenarioId
      if (preset.id === 'channel-rnd-delivery' && a.canReceive === true) return true
      return a.name === roleName && !!memberPreset?.title && a.title === memberPreset.title
    })
    // A reused coordinator is explicitly chosen and becomes read-only in this channel only.
    if (coordinator) matchedAssistants.sort((a, b) =>
      Number(b.scenarioId === coordinatorScenarioId) - Number(a.scenarioId === coordinatorScenarioId))
    const availableMatches = matchedAssistants.filter(a => !assignedIds.has(a.id))
    const override = memberOverrides?.[member.scenarioId]?.trim()
    const isDefaultMember = preset.defaultMemberScenarioId === member.scenarioId

    if (override && override !== '__create__') {
      const chosen = availableMatches.find(a => a.id === override)
      if (!chosen) throw new WorkbenchError('CONCURRENT_CHANGE', '成员已变化、职责不符或重复选择，请重新核对“' + roleName + '”。', 409)
      if (chosen) {
        assignedIds.add(chosen.id)
        members.push({
          roleScenarioId: member.scenarioId,
          roleName,
          cliProfile,
          duty: member.duty,
          status: 'reuse_unique',
          matchedAssistants,
          selectedAssistantId: chosen.id,
          selectedAssistantName: chosen.name,
          createName: null,
          defaultMember: isDefaultMember,
        })
        continue
      }
    }

    if (!coordinator && reuseExistingMembers && override !== '__create__' && availableMatches.length === 1) {
      const only = availableMatches[0]!
      assignedIds.add(only.id)
      members.push({
        roleScenarioId: member.scenarioId,
        roleName,
        cliProfile,
        duty: member.duty,
        status: 'reuse_unique',
        matchedAssistants,
        selectedAssistantId: only.id,
        selectedAssistantName: only.name,
        createName: null,
        defaultMember: isDefaultMember,
      })
      continue
    }

    if (!coordinator && reuseExistingMembers && override !== '__create__' && availableMatches.length > 1) {
      members.push({
        roleScenarioId: member.scenarioId,
        roleName,
        cliProfile,
        duty: member.duty,
        status: 'reuse_ambiguous',
        matchedAssistants,
        selectedAssistantId: null,
        selectedAssistantName: '',
        createName: null,
        defaultMember: isDefaultMember,
      })
      continue
    }

    const createName = resolveDeduplicatedName(roleName, [...reservedNames])
    reservedNames.add(createName.toLowerCase())
    members.push({
      roleScenarioId: member.scenarioId,
      roleName,
      cliProfile,
      duty: member.duty,
      status: 'create_new',
      matchedAssistants,
      selectedAssistantId: null,
      selectedAssistantName: createName,
      createName,
      defaultMember: isDefaultMember,
    })
  }

  return {
    folderAction: 'create_new',
    folderId: null,
    folderName: targetFolderName,
    members,
    reuseCount: members.filter(m => m.status === 'reuse_unique').length,
    ambiguousCount: members.filter(m => m.status === 'reuse_ambiguous').length,
    createCount: members.filter(m => m.status === 'create_new').length,
  }
}

function serializeCases(examples: readonly SetupScenarioExample[]): {
  suggestedPrompts: string[]
  suggestedCases: SetupScenarioExample[]
} {
  const sliced = examples.slice(0, 3)
  return {
    suggestedPrompts: sliced.map(item => item.prompt.slice(0, 800)),
    suggestedCases: sliced.map(item => ({
      ...(item.caseId ? { caseId: item.caseId } : {}),
      title: item.title.slice(0, 128),
      prompt: item.prompt.slice(0, 800),
      expectedOutcome: item.expectedOutcome.slice(0, 400),
    })),
  }
}

export function validateUnassignedRoles(templateId: string, input: Pick<ScenarioPlanInput, 'unassignedRoles' | 'memberProjects' | 'memberPermissions' | 'coordinatorRole'>) {
  const roles = input.unassignedRoles ?? []
  if (new Set(roles).size !== roles.length || roles.some(role => templateId !== 'channel-rnd-delivery' ||
      !['backend-engineer', 'frontend-engineer'].includes(role) || input.memberProjects?.[role]))
    throw new WorkbenchError('INVALID_INPUT', '仅研发协作频道的前后端岗位可以未分配，不能重复或同时指定工程。')
  assertAssignedCoordinator(roles.includes(input.coordinatorRole ?? coordinatorScenarioId))
  if (roles.some(role => (input.memberPermissions?.[role] ?? 'readOnly') !== 'readOnly'))
    throw new WorkbenchError('FORBIDDEN', '未分配工程的岗位仅允许只读。', 403)
}

// Use the same default seats for the preview, its digest and the committed proposal.
export function scenarioCoordinatorRole(preset: SetupScenarioPreset, plan: ChannelReusePlan,
  input: Pick<ScenarioPlanInput, 'coordinatorRole' | 'memberOverrides' | 'unassignedRoles'> = {}) {
  if (input.coordinatorRole) return input.coordinatorRole
  if (preset.id !== 'channel-rnd-delivery' || input.memberOverrides?.[coordinatorScenarioId]) return coordinatorScenarioId
  const candidate = plan.members.find(m => m.roleScenarioId !== coordinatorScenarioId &&
    !input.unassignedRoles?.includes(m.roleScenarioId) && m.matchedAssistants.some(a => a.id === m.selectedAssistantId && a.canCoordinate))
  return candidate?.roleScenarioId ?? preset.defaultMemberScenarioId ?? coordinatorScenarioId
}

export function buildScenarioProposalPlan(input: ScenarioPlanInput): ScenarioProposalPlan {
  validateUnassignedRoles(input.preset.id, input)
  const { preset, customName, projectId, runtime, activeAssistants, activeChannels, folders, skillCandidates } = input
  const cleanRuntime = runtime?.host ? { host: runtime.host, model: runtime.model ?? null, thinkingLevel: runtime.thinkingLevel } : undefined
  const trimmedCustom = customName?.trim()
  if (input.starterCaseId && (preset.kind !== 'channel' ||
      !preset.examples.some(example => example.caseId === input.starterCaseId))) {
    throw new WorkbenchError('INVALID_INPUT', '起步案例与模板不匹配，请重新选择。')
  }

  if (preset.kind === 'assistant') {
    const primaryName = trimmedCustom || resolveDeduplicatedName(preset.name, activeAssistants.map(a => a.name))
    const picked = pickSkillIdsForPreset(cliDefaultSkills(preset.cliProfile, input.bundleCatalog), preset.cliProfile, skillCandidates, projectId)
    const { suggestedPrompts, suggestedCases } = serializeCases(preset.examples)
    const createOp: Record<string, unknown> = {
      scenarioId: preset.id,
      kind: 'create_assistant',
      name: primaryName,
      title: preset.title,
      profile: preset.cliProfile,
      instruction: preset.instruction,
      ...(cleanRuntime ? { runtime: cleanRuntime } : {}),
      skills: picked.resolvedIds,
      skillVersions: Object.fromEntries(skillCandidates.filter(c=>c.fingerprint && picked.resolvedIds.includes(c.id)).map(c=>[c.id,c.fingerprint!])),

      permission: 'readOnly',
      pendingSkills: picked.resolvedDetails.filter(r=>!r.skillId).map(r=>r.requested),
      ...(projectId ? { projectBindingId: projectId } : {}),
      suggestedPrompts,
      suggestedCases,
    }
    return {
      title: `创建${primaryName}`,
      summary: `基于 CLI Profile「${preset.cliProfile}」新建只读助手「${primaryName}」，启用 ${picked.resolvedIds.length} 项 CLI 默认技能并附带 ${suggestedCases.length} 个起步案例。`,
      operations: [createOp],
      primaryKind: 'assistant',
      primaryName,
      folderName: null,
      reusePlan: null,
      resolvedSkills: picked.resolvedDetails,
    }
  }

  const primaryName = trimmedCustom || resolveDeduplicatedName(preset.name, activeChannels.map(c => c.name))
  const reusePlan = analyzeChannelReuse(preset, activeAssistants, folders, input.memberOverrides,
    input.reuseExistingMembers, primaryName)
  const folderRef = { folderName: reusePlan.folderName! }
  const operations: Record<string, unknown>[] = [{ kind: 'create_folder', name: folderRef.folderName }]

  const answerRole = input.defaultRole ?? preset.defaultMemberScenarioId
  const hostRole = scenarioCoordinatorRole(preset, reusePlan, input)
  const roles = reusePlan.members.filter(m => hostRole === coordinatorScenarioId || m.roleScenarioId !== coordinatorScenarioId)
  const seats = new Map(roles.map(m => [m.roleScenarioId, m]))
  const host = seats.get(hostRole)
  if (!host || !answerRole || !seats.has(answerRole) || roles.some(m => m.status === 'reuse_ambiguous')) {
    throw new WorkbenchError('INVALID_INPUT','请核对默认答复、协调员及所有有多个候选的成员。')
  }
  for (const key of [...Object.keys(input.memberRuntimes ?? {}), ...Object.keys(input.memberPermissions ?? {})]) {
    const seat = seats.get(key)
    if (!seat || seat.selectedAssistantId) throw new WorkbenchError('CONFLICT','只可为本批新建成员设置运行时及权限。',409)
  }
  const ref = (role: string) => {
    const seat = seats.get(role)
    if (!seat) throw new WorkbenchError('INVALID_INPUT','所选工程或起步案例对应的成员已变化。')
    return seat.selectedAssistantId ? 'id:' + seat.selectedAssistantId : 'name:' + seat.createName
  }
  if ((!projectId && Object.keys(input.memberProjects ?? {}).length) || input.memberProjects?.[coordinatorScenarioId]) {
    throw new WorkbenchError('INVALID_INPUT', '仅在已绑定主工程时可为专业成员指定工程。')
  }
  const memberProjects = Object.fromEntries(Object.entries(input.memberProjects ?? {}).map(([role,pid]) => [ref(role),pid]))
  const memberIds: string[] = []
  const memberNames: string[] = []
  const memberDuties: Record<string, string> = {}
  const resolvedSkills: Array<{ requested: string; skillId: string | null; source: string | null }> = []
  let defaultAssistantId: string | undefined
  let defaultAssistantName: string | undefined

  for (const member of roles) {
    if (member.selectedAssistantId) {
      memberIds.push(member.selectedAssistantId)
      memberDuties[member.selectedAssistantId] = member.duty
      if (member.roleScenarioId === answerRole) defaultAssistantId = member.selectedAssistantId
      continue
    }
    const createName = member.createName ?? member.selectedAssistantName
    const memberPreset = findSetupScenarioPreset(member.roleScenarioId)
    const memberProfile = memberPreset?.cliProfile ?? member.cliProfile
    const skillProjectId = input.unassignedRoles?.includes(member.roleScenarioId)
      ? null : input.memberProjects?.[member.roleScenarioId] ?? projectId ?? null
    const editable = channelSeatCanEdit(preset.id, member.roleScenarioId, memberProfile, skillProjectId)
    const permission = input.memberPermissions?.[member.roleScenarioId] ?? (editable ? 'fullAccess' : 'readOnly')
    if (!editable && permission !== 'readOnly') {
      throw new WorkbenchError('FORBIDDEN', member.roleName + '仅允许只读。', 403)
    }
    const seatRuntime = input.memberRuntimes?.[member.roleScenarioId] ?? cleanRuntime
    if (seatRuntime?.host && !input.channelHosts?.includes(seatRuntime.host)) throw new WorkbenchError('INVALID_INPUT', member.roleName + '：请选择支持频道协作的运行时。')
    const picked = pickSkillIdsForPreset(
      cliDefaultSkills(memberProfile, input.bundleCatalog),
      memberProfile,
      skillCandidates,
      skillProjectId,
    )
    resolvedSkills.push(...picked.resolvedDetails)
    const memberExamples = serializeCases(memberPreset?.examples ?? [])
    operations.push({
      kind: 'create_assistant',
      scenarioId: member.roleScenarioId,
      skillProjectId,
      ...(skillProjectId ? { projectBindingId: skillProjectId } : {}),
      name: createName,
      title: memberPreset?.title ?? '',
      profile: memberProfile,
      instruction: memberPreset?.instruction ?? '',
      runtime: seatRuntime,
      skills: picked.resolvedIds,
      skillVersions: Object.fromEntries(skillCandidates.filter(c=>c.fingerprint && picked.resolvedIds.includes(c.id)).map(c=>[c.id,c.fingerprint!])),

      permission,
      pendingSkills: picked.resolvedDetails.filter(r=>!r.skillId).map(r=>r.requested),
      ...folderRef,
      suggestedPrompts: memberExamples.suggestedPrompts,
      suggestedCases: memberExamples.suggestedCases,
    })
    memberNames.push(createName)
    memberDuties[createName] = member.duty
    if (member.roleScenarioId === answerRole) defaultAssistantName = createName
  }

  // Display names follow the actual seats. Only the stable references below select recipients.
  const channelExamples = serializeCases(preset.examples.map(example => ({
    ...example,
    prompt: example.prompt.split('@').map((part, index) => {
      const seat = index && roles.find(m => part.startsWith(m.roleName))
      return seat ? (seat.selectedAssistantName || seat.createName) + part.slice(seat.roleName.length) : part
    }).join('@'),
  })))
  const channel = {
    kind: 'create_channel',
    ...(input.starterCaseId ? { starterCaseId: input.starterCaseId } : {}),
    ...(host.selectedAssistantId ? { coordinatorId: host.selectedAssistantId } : { coordinatorName: host.createName }),
    dedicatedCoordinator: hostRole === coordinatorScenarioId,
    channelReadOnly: preset.id === 'channel-review-qa',
    ...(projectId ? { mainProjectId: projectId } : {}),
    memberProjectDefault: 'channel',
    memberProjects,
    ...(input.unassignedRoles?.length ? { unassignedMemberRefs: input.unassignedRoles.map(ref) } : {}),
    name: primaryName,
    title: preset.title,
    purpose: preset.purpose ?? preset.description,
    expectedDelivery: preset.expectedDelivery ?? '',
    instruction: preset.instruction,
    memberIds,
    memberNames,
    memberDuties,
    ...(defaultAssistantId ? { defaultAssistantId } : defaultAssistantName ? { defaultAssistantName } : {}),
    ...folderRef,
    suggestedPrompts: channelExamples.suggestedPrompts,
    suggestedCases: channelExamples.suggestedCases.map((example, i) => ({
      ...example, recipientRefs: preset.examples[i]?.recipientRoles?.map(ref),
    })),
  }
  operations.push(channel)

  return {
    title: `创建${primaryName}`,
    summary: channelTemplateSummary(channel, operations),
    operations,
    primaryKind: 'channel',
    primaryName,
    folderName: reusePlan.folderName,
    reusePlan,
    resolvedSkills,
  }
}
