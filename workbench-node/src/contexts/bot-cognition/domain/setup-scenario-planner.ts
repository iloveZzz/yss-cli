import { type BotProfile } from '../../../protocol/contracts/bot-profiles.js'
import {
  findSetupScenarioPreset,
  type SetupScenarioExample,
  type SetupScenarioPreset,
} from '../../../protocol/contracts/bot-setup-scenarios.js'

export interface ExistingAssistantRef {
  readonly id: string
  readonly name: string
  readonly title: string
  readonly profile: BotProfile
  readonly avatar?: { readonly icon?: string; readonly tint?: string } | null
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
  readonly host?: 'pi' | 'dsh' | 'mcode'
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
  readonly skillCandidates: readonly AvailableSkillCandidate[]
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

function scoreSkillCandidate(
  candidate: AvailableSkillCandidate,
  cliProfile: BotProfile,
  boundProjectId: string | null | undefined,
): number {
  if (boundProjectId && candidate.projectId === boundProjectId) return 0
  if (candidate.id === `bundle:${cliProfile}/${candidate.name}`) return 1
  if (candidate.source === 'project' && !boundProjectId) return 2
  if (candidate.id.startsWith('bundle:')) return 3
  if (candidate.source === 'user') return 4
  return 5
}

export function pickSkillIdsForPreset(
  recommendedSkills: readonly string[],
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

  for (const requested of recommendedSkills) {
    const matches = candidates
      .filter(candidate => candidate.name === requested)
      .sort((a, b) => scoreSkillCandidate(a, cliProfile, boundProjectId) - scoreSkillCandidate(b, cliProfile, boundProjectId))
    const chosen = matches[0]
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
  reuseExistingMembers = true,
): ChannelReusePlan {
  const targetFolderName = preset.folderName?.trim() || null
  const matchedFolder = targetFolderName
    ? folders.find(f => f.name.trim().toLowerCase() === targetFolderName.toLowerCase()) ?? null
    : null
  const folderAction: ChannelReusePlan['folderAction'] = !targetFolderName
    ? 'none'
    : matchedFolder
      ? 'reuse_existing'
      : 'create_new'

  const reservedNames = new Set(activeAssistants.map(a => a.name.trim().toLowerCase()))
  const assignedIds = new Set<string>()
  const members: PlannedChannelMemberReuse[] = []

  for (const member of preset.members ?? []) {
    const memberPreset = findSetupScenarioPreset(member.scenarioId)
    const cliProfile: BotProfile = memberPreset?.cliProfile ?? 'custom'
    const roleName = memberPreset?.name ?? member.scenarioId
    const matchedAssistants = activeAssistants.filter(a => a.profile === cliProfile)
    const availableMatches = matchedAssistants.filter(a => !assignedIds.has(a.id))
    const override = memberOverrides?.[member.scenarioId]?.trim()
    const isDefaultMember = preset.defaultMemberScenarioId === member.scenarioId

    if (override && override !== '__create__') {
      const chosen = activeAssistants.find(a => a.id === override && !assignedIds.has(a.id))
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

    if (reuseExistingMembers && override !== '__create__' && availableMatches.length === 1) {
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

    if (reuseExistingMembers && override !== '__create__' && availableMatches.length > 1) {
      const first = availableMatches[0]!
      assignedIds.add(first.id)
      members.push({
        roleScenarioId: member.scenarioId,
        roleName,
        cliProfile,
        duty: member.duty,
        status: 'reuse_ambiguous',
        matchedAssistants,
        selectedAssistantId: first.id,
        selectedAssistantName: first.name,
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
    folderAction,
    folderId: matchedFolder?.id ?? null,
    folderName: matchedFolder?.name ?? targetFolderName,
    members,
    reuseCount: members.filter(m => m.status === 'reuse_unique' || m.status === 'reuse_ambiguous').length,
    ambiguousCount: members.filter(m => m.status === 'reuse_ambiguous').length,
    createCount: members.filter(m => m.status === 'create_new').length,
  }
}

function serializeCases(examples: readonly SetupScenarioExample[]): {
  suggestedPrompts: string[]
  suggestedCases: Array<{ title: string; prompt: string; expectedOutcome: string }>
} {
  const sliced = examples.slice(0, 3)
  return {
    suggestedPrompts: sliced.map(item => item.prompt.slice(0, 800)),
    suggestedCases: sliced.map(item => ({
      title: item.title.slice(0, 128),
      prompt: item.prompt.slice(0, 800),
      expectedOutcome: item.expectedOutcome.slice(0, 400),
    })),
  }
}

export function buildScenarioProposalPlan(input: ScenarioPlanInput): ScenarioProposalPlan {
  const { preset, customName, projectId, runtime, activeAssistants, activeChannels, folders, skillCandidates } = input
  const cleanRuntime = runtime?.host ? { host: runtime.host, model: runtime.model ?? null, thinkingLevel: runtime.thinkingLevel } : undefined
  const trimmedCustom = customName?.trim()

  if (preset.kind === 'assistant') {
    const primaryName = trimmedCustom || resolveDeduplicatedName(preset.name, activeAssistants.map(a => a.name))
    const picked = pickSkillIdsForPreset(preset.recommendedSkills, preset.cliProfile, skillCandidates, projectId)
    const { suggestedPrompts, suggestedCases } = serializeCases(preset.examples)
    const createOp: Record<string, unknown> = {
      kind: 'create_assistant',
      name: primaryName,
      title: preset.title,
      profile: preset.cliProfile,
      instruction: preset.instruction,
      ...(cleanRuntime ? { runtime: cleanRuntime } : {}),
      skills: picked.resolvedIds,
      permission: 'readOnly',
      includeBundleSkills: true,
      ...(projectId ? { projectBindingId: projectId } : {}),
      suggestedPrompts,
      suggestedCases,
    }
    return {
      title: `创建${primaryName}`,
      summary: `基于 CLI Profile「${preset.cliProfile}」新建只读助手「${primaryName}」，启用 ${picked.resolvedIds.length} 项推荐技能并附带 ${suggestedCases.length} 个起步案例。`,
      operations: [createOp],
      primaryKind: 'assistant',
      primaryName,
      folderName: null,
      reusePlan: null,
      resolvedSkills: picked.resolvedDetails,
    }
  }

  const reusePlan = analyzeChannelReuse(
    preset,
    activeAssistants,
    folders,
    input.memberOverrides,
    input.reuseExistingMembers ?? true,
  )
  const primaryName = trimmedCustom || resolveDeduplicatedName(preset.name, activeChannels.map(c => c.name))
  const operations: Record<string, unknown>[] = []

  if (reusePlan.folderAction === 'create_new' && reusePlan.folderName) {
    operations.push({
      kind: 'create_folder',
      name: reusePlan.folderName,
    })
  }

  const folderRef = reusePlan.folderAction === 'reuse_existing' && reusePlan.folderId
    ? { folderId: reusePlan.folderId }
    : reusePlan.folderAction === 'create_new' && reusePlan.folderName
      ? { folderName: reusePlan.folderName }
      : {}

  const memberIds: string[] = []
  const memberNames: string[] = []
  const memberDuties: Record<string, string> = {}
  const resolvedSkills: Array<{ requested: string; skillId: string | null; source: string | null }> = []
  let defaultAssistantId: string | undefined
  let defaultAssistantName: string | undefined

  for (const member of reusePlan.members) {
    if (member.selectedAssistantId) {
      memberIds.push(member.selectedAssistantId)
      memberDuties[member.selectedAssistantId] = member.duty
      if (member.defaultMember) defaultAssistantId = member.selectedAssistantId
      continue
    }
    const createName = member.createName ?? member.selectedAssistantName
    const memberPreset = findSetupScenarioPreset(member.roleScenarioId)
    const memberProfile = memberPreset?.cliProfile ?? member.cliProfile
    const picked = pickSkillIdsForPreset(
      memberPreset?.recommendedSkills ?? [],
      memberProfile,
      skillCandidates,
      projectId,
    )
    resolvedSkills.push(...picked.resolvedDetails)
    const memberExamples = serializeCases(memberPreset?.examples ?? [])
    operations.push({
      kind: 'create_assistant',
      name: createName,
      title: memberPreset?.title ?? '',
      profile: memberProfile,
      instruction: memberPreset?.instruction ?? '',
      ...(cleanRuntime ? { runtime: cleanRuntime } : {}),
      skills: picked.resolvedIds,
      permission: 'readOnly',
      includeBundleSkills: true,
      ...(projectId ? { projectBindingId: projectId } : {}),
      ...folderRef,
      suggestedPrompts: memberExamples.suggestedPrompts,
      suggestedCases: memberExamples.suggestedCases,
    })
    memberNames.push(createName)
    memberDuties[createName] = member.duty
    if (member.defaultMember) defaultAssistantName = createName
  }

  const channelExamples = serializeCases(preset.examples)
  operations.push({
    kind: 'create_channel',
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
    suggestedCases: channelExamples.suggestedCases,
  })

  return {
    title: `创建${primaryName}`,
    summary: `搭建协作频道「${primaryName}」（复用 ${reusePlan.reuseCount} 个在用角色，新建 ${reusePlan.createCount} 个只读角色，并配置 ${channelExamples.suggestedCases.length} 个协作案例）。`,
    operations,
    primaryKind: 'channel',
    primaryName,
    folderName: reusePlan.folderName,
    reusePlan,
    resolvedSkills,
  }
}
