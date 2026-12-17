import { sha256, WorkbenchError } from '../../../protocol.js'
import { cliDefaultSkills, type CliBundleCatalogSnapshot } from '../domain/bundle-profiles-port.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'
import { bundleOnlySkills } from '../domain/channel-member-skills.js'
import type { SetupOperation } from '../domain/setup-schema.js'
import { parseBotAssistantOptions } from './admin/admin-types-and-options.js'
import { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import { compositionFor, creationSkillPreview, discoverAssistantSkillsWithContent, initialComposition, type DiscoveredBotSkill } from './admin/skill-discovery-service.js'

type CreateAssistant = Extract<SetupOperation, { kind: 'create_assistant' }>

// The server pins expanded CLI defaults. An explicitly supplied [] stays empty, including
// when an older stored proposal is replayed. Never infer user intent from a scenario ID.
export function creationSelection(
  op: CreateAssistant, useDefaults: boolean, catalog: CliBundleCatalogSnapshot | null | undefined,
  candidates: Map<string, DiscoveredBotSkill>, expected?: string, preselected = false,
) {
  if (!useDefaults && !expected) {
    return { refs: op.skills, pending: [...new Set(op.pendingSkills)], defaultSelectionDigest: undefined }
  }
  const scope = op.projectBindingId ?? op.skillProjectId ?? null
  const group = initialComposition(op.profile, scope, [...candidates.values()], cliDefaultSkills(op.profile, catalog))
  const { items, digest } = creationSkillPreview(group)
  const refs = items.flatMap(item => item.id ? [item.id] : [])
  const pending = items.flatMap(item => item.id ? [] : [item.name])
  const defaultSelectionDigest = sha256(JSON.stringify([op.profile, scope, digest]))
  const changed = (expected && defaultSelectionDigest !== expected) ||
    JSON.stringify(op.skills) !== JSON.stringify(refs) ||
    JSON.stringify(op.pendingSkills ?? []) !== JSON.stringify(pending)
  if ((expected || preselected) && changed) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'CLI 默认技能、来源或版本已变化，请重新预览后创建。', 409)
  }
  return { refs, pending, defaultSelectionDigest }
}

// A channel can target a project without changing each assistant's private project binding.
export function resolveNewMemberScopes(operations: SetupOperation[]) {
  const channels = operations.filter(op => op.kind === 'create_channel')
  for (const op of operations) {
    if (op.kind !== 'create_assistant' || op.projectBindingId || op.skillProjectId) continue
    const name = op.name.toLowerCase()
    const projects = new Set(channels.flatMap(channel => {
      if (!channel.memberNames.some(member => member.toLowerCase() === name)) return []
      if (channel.unassignedMemberRefs?.some(ref => ref.toLowerCase() === 'name:' + name)) return []
      const target = Object.entries(channel.memberProjects ?? {}).find(([key]) => key.toLowerCase() === 'name:' + name)?.[1]
        ?? channel.mainProjectId
      return target ? [target] : []
    }))
    if (projects.size > 1) throw new WorkbenchError('CONFLICT', op.name + ' 有多个目标工程，请明确首次核对技能的工程。', 409)
    for (const project of projects) op.skillProjectId = project
  }
}

export function reusedSkillPreview(
  workbench: Workbench, id: string, profile: string, projectId: string | null,
  catalog?: CliBundleCatalogSnapshot | null, unassigned = false,
) {
  const options = parseBotAssistantOptions(new BotDirectoryRepository(workbench.store).find('botAssistantOptions', id))
  if (unassigned) options.skillComposition = bundleOnlySkills(compositionFor(options, profile))
  const rows = discoverAssistantSkillsWithContent(workbench, options, projectId,
    projectId ? getRoot(workbench.project(projectId)) : null, profile, null, true, undefined, catalog)
  return rows.filter(row => row.assigned).map(row => ({
    name: row.name, id: row.available ? row.id : undefined, fingerprint: row.fingerprint,
    manualOnly: !!row.manualOnly, status: row.status,
  }))
}

export function assertReusedSkills(
  workbench: Workbench, pins: Record<string, string> | undefined, catalog: CliBundleCatalogSnapshot | null | undefined,
  operations: SetupOperation[], profiles: Map<string, string>,
) {
  if (!pins) return
  for (const op of operations) {
    if (op.kind !== 'create_channel') continue
    for (const id of op.memberIds) {
      const unassigned = op.unassignedMemberRefs?.includes('id:' + id)
      const project = unassigned ? null : op.memberProjects?.['id:' + id] ?? op.memberProjects?.[id] ?? op.mainProjectId ?? null
      const profile = profiles.get(id)
      if (!profile || pins[id] !== sha256(JSON.stringify([profile, project, reusedSkillPreview(workbench, id, profile, project, catalog, unassigned)])))
        throw new WorkbenchError('CONCURRENT_CHANGE', '复用成员的工程、技能来源或版本已变化，请重新预览。', 409)
    }
  }
}

// Project checkout preparation may yield to another writer; check both default and explicit pins afterwards.
export function verifyNewSkillSources(
  operations: SetupOperation[], catalog: CliBundleCatalogSnapshot | null | undefined,
  candidates: Map<string, DiscoveredBotSkill>,
) {
  for (const op of operations) {
    if (op.kind !== 'create_assistant') continue
    if (op.defaultSelectionDigest) creationSelection(op, false, catalog, candidates, op.defaultSelectionDigest)
    for (const id of op.skills) {
      const row = candidates.get(id)
      if (!row?.available || op.skillVersions?.[id] !== row.fingerprint || !!row.manualOnly !== !!op.manualSkills?.includes(id))
        throw new WorkbenchError('CONCURRENT_CHANGE', '工程准备期间技能来源或版本已变化，请重新预览。', 409)
    }
  }
}

export function validateSelection(
  candidates: Map<string, DiscoveredBotSkill>,
  refs: readonly string[], idx: number, profile: string, scope: string | null, versions?: Record<string,string>,
) {
  const names = new Map<string,string>()
  const pool = [...candidates.values()].filter(s => s.projectId ? s.projectId === scope :
    profile === 'custom' || s.id.startsWith('bundle:' + profile + '/'))
  for (const ref of refs) {
    const exact = pool.find(s => s.id === ref)
    const matched = pool.filter(s => s.name === ref)
    const row = exact ?? (matched.length === 1 ? matched[0] : undefined)
    if (!row?.available) throw new WorkbenchError('CONFLICT', '子操作 #' + (idx + 1) + '：请为「' + ref + '」指定当前范围内唯一可用的来源。' + matched.map(s => s.id).join('、'),409)
    const prior = names.get(row.name)
    if (prior && prior !== row.id) throw new WorkbenchError('CONFLICT','「' + row.name + '」只能选择一个来源，请从 ' + prior + '、' + row.id + ' 中选择。', 409)
    if (versions?.[row.id] && versions[row.id] !== row.fingerprint)
      throw new WorkbenchError('CONFLICT','技能版本已变化，请刷新提案。',409)
    names.set(row.name,row.id)
  }
  return [...names.values()]
}
