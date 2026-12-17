import { WorkbenchError } from '../../../protocol.js'
import { readComposition, scopedBindings, type SkillComposition } from './skill-composition.js'

type Row = Record<string, unknown>
function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

export function memberUnassigned(settings: Row | null | undefined, id: string) {
  return Array.isArray(settings?.unassignedMemberIds) && settings.unassignedMemberIds.includes(id)
}

export function assertAssignedCoordinator(unassigned: boolean) {
  if (unassigned)
    throw new WorkbenchError('INVALID_INPUT', '未分配工程的成员不能兼任协调员，请先分配工程或另选协调员。')
}

// A reused assistant keeps its private pins. Only reviewed, project-free bundle bindings may run here.
export function bundleOnlySkills(group: SkillComposition): SkillComposition {
  return { ...group, items: group.items.map(item => {
    const pins = scopedBindings(item, null)
    const bindings = pins.every(pin => pin.id.startsWith('bundle:')) ? pins : []
    return { ...item, bindings }
  }) }
}

export function memberAdditions(settings: Row | undefined, id: string) {
  return readComposition(record(settings?.memberSkillAdditions)[id])
}

/** Only fill missing pins. A later per-assistant disable or explicit source always wins. */
export function memberSkillGroup(settings: Row | undefined, id: string, projectId: string | null,
  base: SkillComposition): SkillComposition {
  const channel = readComposition(settings?.skillComposition)
  if (memberUnassigned(settings, id)) return bundleOnlySkills(channel?.mode === 'independent' ? channel : base)
  if (channel?.mode === 'independent') return channel
  if (!projectId || !settings) return base
  const delta = memberAdditions(settings, id)
  if (!delta) return base
  const merged = structuredClone(base)
  for (const addition of delta.items) {
    const bindings = scopedBindings(addition, projectId)
    if (!bindings.length || !addition.enabled) continue
    const item = merged.items.find(i => i.name === addition.name)
    if (!item) merged.items.push({ ...addition, bindings })
    else if (item.enabled && !scopedBindings(item, projectId).length && !item.pending) item.bindings.push(...bindings)
  }
  return merged
}

export function memberPrototypeAllowed(settings: Row | undefined, id: string, projectId: string | null) {
  return Boolean(!memberUnassigned(settings, id) && projectId && record(settings?.memberPrototypeProjects)[id] === projectId)
}
export function withMemberPreview<T extends {allowProjectPrototypePreview?: boolean}>(gui: T, settings: Row | undefined,
  id: string, projectId: string | null): T {
  return memberPrototypeAllowed(settings, id, projectId) ? { ...gui, allowProjectPrototypePreview: true } : gui
}

/** Never accept privileged fields from ordinary channel edits or restore grants after removal. */
export function retainedMemberSettings(before: Row, members: string[], projects: Row, unassigned = before.unassignedMemberIds) {
  const oldProjects = record(before.memberProjects)
  const keep = new Set(members)
  const unassignedMemberIds = members.filter(id => Array.isArray(unassigned) && unassigned.includes(id) && !projects[id])
  // Pins carry their own project ID. A change of responsible project must never
  // apply a previous project's version to the new checkout.
  const subset = (key: string) => Object.entries(record(before[key])).filter(([id]) => keep.has(id))
  return {
    unassignedMemberIds,
    memberSkillAdditions: Object.fromEntries(subset('memberSkillAdditions')),
    memberPrototypeProjects: Object.fromEntries(subset('memberPrototypeProjects').filter(([id, grant]) =>
      !unassignedMemberIds.includes(id) && (projects[id] === oldProjects[id] || projects[id] === grant))),
    memberSkillHistory: before.memberSkillHistory,
  }
}
