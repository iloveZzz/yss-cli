import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'

const binding = z.object({
  scope: z.string().nullable(),
  id: z.string(),
  fingerprint: z.string(),
  sourceFingerprint: z.string().optional(),
  resources: z.record(z.string(), z.string()).optional(),
  manualOnly: z.boolean().optional(),
  legacy: z.boolean().optional(),
})
const assignment = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
  origin: z.enum(['template', 'user', 'migration']),
  bindings: z.array(binding),
  pending: z.string().optional(),
})
const compositionSchema = z.object({
  version: z.literal(2),
  revision: z.int().nonnegative(),
  mode: z.enum(['inherit', 'independent']),
  items: z.array(assignment),
})
export type SkillComposition = z.infer<typeof compositionSchema>
export type SkillAssignment = z.infer<typeof assignment>
export type SkillBinding = z.infer<typeof binding>
export interface SkillCandidate {
  id: string
  name: string
  fingerprint: string
  manualOnly?: boolean
  sourceFingerprint?: string
  referenceDigests?: Record<string, string>
  assetDigests?: Record<string, string>
  available: boolean
}
export const skillEdit = z
  .object({
    name: z.string().trim().min(1).max(512),
    enabled: z.boolean(),
    id: z.string().min(1).max(768).optional(),
    fingerprint: z.string().length(64).optional(),
    importName: z.string().trim().min(1).max(128).optional(),
  })
  .strict()
export const compositionChange = z
  .object({
    action: z.literal('skillComposition'),
    projectId: identifier.nullable(),
    channelId: identifier.optional(),
    mode: z.enum(['inherit', 'independent']),
    revision: z.int().nonnegative(),
    edits: z.array(skillEdit).max(512),
  })
  .strict()

export function emptyComposition(mode: SkillComposition['mode'] = 'independent'): SkillComposition {
  return { version: 2, revision: 0, mode, items: [] }
}
export function readComposition(raw: unknown): SkillComposition | undefined {
  if (raw === undefined) return
  const result = compositionSchema.safeParse(raw)
  // Corrupt/unknown versions never fall through to legacy discovery.
  if (!result.success || new Set(result.data.items.map((i) => i.name)).size !== result.data.items.length)
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '技能组合格式无效，请从有效备份恢复。')
  return result.data
}

export function bindSkill(
  group: SkillComposition,
  name: string,
  scope: string | null,
  source: SkillCandidate | undefined,
  enabled: boolean,
  origin: SkillAssignment['origin'] = 'user',
) {
  let item = group.items.find((row) => row.name === name)
  if (!item) {
    item = { name, enabled, origin, bindings: [] }
    group.items.push(item)
  }
  item.enabled = enabled
  if (!source) return
  if (source.name !== name || !source.available || source.id.startsWith('user/'))
    throw new WorkbenchError('CONFLICT', '技能来源不可用，请重新核对。', 409)
  item.origin = origin
  delete item.pending
  item.bindings = item.bindings.filter((b) => b.scope !== scope)
  item.bindings.push({
    scope,
    id: source.id,
    fingerprint: source.fingerprint,
    manualOnly: !!source.manualOnly,
    sourceFingerprint: source.sourceFingerprint,
    resources: { ...source.referenceDigests, ...source.assetDigests },
  })
}

export function initialSource<T extends { id: string; name: string; available?: boolean }>(
  name: string,
  scope: string | null | undefined,
  profile: string,
  candidates: readonly T[],
): T | undefined {
  const matched = candidates.filter((c) => c.name === name)
  const local = scope ? matched.filter((c) => c.id.startsWith('project:' + scope + '/')) : []
  const pool = local.length ? local : matched.filter((c) => c.id.startsWith('bundle:' + profile + '/'))
  return pool.length === 1 && pool[0]!.available !== false ? pool[0] : undefined
}

type Legacy = Record<string, { name?: string; enabled: boolean; fingerprint: string }>
export function migrateSkills(choices: Legacy, defaults: readonly string[], originalProject: string | null): SkillComposition {
  const group = emptyComposition()
  const byName = new Map<string, Array<SkillBinding & { enabled: boolean }>>()
  for (const [id, choice] of Object.entries(choices)) {
    const name = (typeof choice?.name === 'string' && choice.name.trim()) || id.split('/').at(-1) || id || '未知来源'
    const scope = id.startsWith('project:') ? id.slice(8).split('/')[0]! : originalProject
    const entries = byName.get(name) ?? []
    entries.push({
      id,
      scope,
      fingerprint: typeof choice?.fingerprint === 'string' ? choice.fingerprint : '',
      enabled: choice?.enabled === true,
      legacy: true,
    })
    byName.set(name, entries)
  }
  for (const [name, entries] of byName) {
    const enabled = entries.some((e) => e.enabled)
    // Multiple historical pins in the same scope are evidence, never a tie to break by scan order.
    const bindings = entries
      .filter((e) => !enabled || e.enabled)
      .map(({ id, scope, fingerprint, legacy }) => ({ id, scope, fingerprint, legacy }))
    group.items.push({ name, enabled, origin: 'migration', bindings })
  }
  for (const name of defaults) {
    if (!byName.has(name))
      group.items.push({ name, enabled: true, origin: 'migration', bindings: [], pending: '旧版默认项，待核对来源' })
  }
  return group
}

export function scopedBindings(item: SkillAssignment, scope: string | null) {
  return item.bindings.filter((b) => b.scope === scope)
}

// Legacy readers get a projection only. All new writes target the composition.
export function legacyChoices(group: SkillComposition): Legacy {
  return Object.fromEntries(
    group.items.flatMap((item) =>
      item.bindings.map((b) => [
        b.id,
        {
          name: item.name,
          fingerprint: b.fingerprint,
          enabled: item.enabled && scopedBindings(item, b.scope).length === 1 && !b.id.startsWith('user/'),
        },
      ]),
    ),
  )
}
