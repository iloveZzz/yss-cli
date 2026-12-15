import type { ModelRow } from '../../../../store.js'
import type { Workbench } from '../../../spec-governance/index.js'
import type { CliBundleCatalogSnapshot } from '../../domain/bundle-profiles-port.js'
import { asArray, type StoredOptions } from './admin-types-and-options.js'
import { compositionFor, PROFILE_DEFAULT_SKILLS, selectedBindingIds, skillCatalog } from './skill-discovery-service.js'

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

/** Old choices are authoritative. Sessions may verify a default but never grant an unrelated skill. */
export function normalizeHistory(
  workbench: Workbench,
  bundle: CliBundleCatalogSnapshot | null | undefined,
  id: string,
  opts: StoredOptions,
  settings: ModelRow,
  evidence?: { proposals: ModelRow[]; sessions: ModelRow[]; snapshots: ModelRow[] },
  allowDiscovery = true,
) {
  const profile = String(settings.profile ?? 'custom')
  const applied =
    evidence?.proposals.flatMap((record) => {
      if (record.status !== 'applied' || !Array.isArray(record.operations)) return []
      const entity = asArray(record.appliedEntities).find((e) => e.id === id && e.action === 'created')
      if (!entity) return []
      const op = asObject(record.operations[Number(entity.opIndex)])
      return op.kind === 'create_assistant' ? [op] : []
    }) ?? []
  // A persisted scenario (including an explicit empty one) never receives current profile defaults.
  const group = compositionFor(opts, settings.scenarioId || applied.length ? 'custom' : profile)
  if (applied.length === 1) {
    const op = applied[0]!
    for (const sid of Array.isArray(op.skills) ? op.skills : []) {
      if (typeof sid !== 'string') continue
      const name = sid.split('/').at(-1)!
      if (!name || group.items.some((i) => i.name === name || i.bindings.some((b) => b.id === sid))) continue
      const digest = asObject(op.skillVersions)[sid]
      group.items.push({
        name,
        enabled: true,
        origin: 'migration',
        pending: '历史提案未记录可验证版本',
        bindings:
          typeof digest === 'string' ? [{ id: sid, scope: opts.projectBinding.projectId, fingerprint: digest, legacy: true }] : [],
      })
    }
  }
  // Only recover an absent version for an existing explicit pin. Never resurrect
  // a removed assignment or infer its source from an old snapshot.
  const prior = evidence?.snapshots
    .filter((s) => s.targetKind === 'assistant' && s.targetId === id)
    .map((s) => asObject(asObject(s.snapshot).options)) ?? []
  for (const item of group.items) {
    for (const pin of item.bindings) {
      if (pin.fingerprint || !pin.id.includes('/') || pin.id.startsWith('user/')) continue
      const versions = new Set<string>()
      for (const snapshot of prior) {
        const choice = asObject(asObject(snapshot.skills)[pin.id])
        if (!pin.id.startsWith('project:') && (asObject(snapshot.projectBinding).projectId ?? null) !== pin.scope) continue
        if (choice.enabled === item.enabled && typeof choice.fingerprint === 'string' && choice.fingerprint)
          versions.add(choice.fingerprint)
      }
      if (versions.size === 1) pin.fingerprint = [...versions][0]!
    }
  }
  const history = evidence?.sessions.filter((s) => s.assistantId === id).flatMap((s) => asArray(s.seenSkills)) ?? []
  if (!settings.scenarioId && !applied.length) {
    for (const name of PROFILE_DEFAULT_SKILLS[profile] ?? []) {
      if (history.some((s) => s.name === name) && !group.items.some((i) => i.name === name))
        group.items.push({ name, enabled: true, origin: 'migration', bindings: [], pending: '旧版默认项，待核对来源' })
    }
  }
  if (!allowDiscovery) return group
  const scope = opts.projectBinding.projectId
  for (const item of group.items.filter((i) => !i.bindings.length && i.pending === '旧版默认项，待核对来源')) {
    const matches = history.filter(
      (s) =>
        s.name === item.name &&
        typeof s.id === 'string' &&
        typeof s.fingerprint === 'string' &&
        (s.id.startsWith('bundle:' + profile + '/') || (scope && s.id.startsWith('project:' + scope + '/'))),
    )
    if (matches.length && new Set(matches.map((m) => m.id + '@' + m.fingerprint)).size === 1)
      item.bindings.push({ scope, id: String(matches[0]!.id), fingerprint: String(matches[0]!.fingerprint), legacy: true })
  }
  for (const pid of new Set(group.items.flatMap((i) => i.bindings.map((b) => b.scope)))) {
    const rows = skillCatalog(workbench, opts, pid, null, profile, null, undefined, bundle, selectedBindingIds(group, pid))
    for (const item of group.items) {
      for (const pin of item.bindings.filter((b) => b.scope === pid)) {
        const row = rows.find((r) => r.id === pin.id && r.name === item.name)
        if (!row?.available || ![16, 64].includes(pin.fingerprint.length)) continue
        if (row.fingerprint.startsWith(pin.fingerprint) || row.sourceFingerprint?.startsWith(pin.fingerprint)) {
          pin.fingerprint = row.fingerprint
          pin.manualOnly = !!row.manualOnly
          pin.sourceFingerprint = row.sourceFingerprint
          pin.resources = { ...row.referenceDigests, ...row.assetDigests }
          delete pin.legacy
          delete item.pending
        }
      }
    }
  }
  return group
}
