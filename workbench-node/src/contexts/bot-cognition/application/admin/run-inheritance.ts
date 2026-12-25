import { isLegacyReadOnlyHost } from '../../../agent-runtime/index.js'
import { isDeepStrictEqual } from 'node:util'
import type { ModelRow } from '../../../../store.js'
import { inheritedGuiFields, runFields, type RunField } from '../../../../protocol/contracts/bot-run-inheritance.js'
import { deriveDefaultConversationGuiControlConfig } from '../../../execution-sandbox/index.js'
import type { StoredOptions } from './admin-types-and-options.js'

export function projectOf(conv: ModelRow): string | null {
  return String((conv.checkout as ModelRow)?.projectId ?? (conv.unavailableProject as ModelRow)?.id ?? '') || null
}

export function targetOf(runtime: unknown) {
  const r = runtime as ModelRow | undefined
  return { host: r?.host, model: r?.model ?? null }
}

export function hasContext(conv: ModelRow, count: number) {
  return Boolean(count || conv.handoffSource || conv.branchSource || conv.handoffSummary ||
    (Array.isArray(conv.branchHistory) && conv.branchHistory.length) || isLegacyReadOnlyHost(String(targetOf(conv.runtime).host)))
}

export function runValues(conv: ModelRow, options: StoredOptions) {
  const gui = (conv.guiControl ?? deriveDefaultConversationGuiControlConfig(options.guiControl)) as ModelRow
  return {
    project: projectOf(conv), runtime: targetOf(conv.runtime), thinkingLevel: (conv.runtime as ModelRow)?.thinkingLevel,
    permission: conv.permission ?? options.permission,
    sandboxMode: conv.sandboxMode ?? 'off',
    ...Object.fromEntries(inheritedGuiFields.map(k => [k, gui?.[k]])),
  } as Record<RunField, unknown>
}

export function different(a: unknown, b: unknown) {
  // Persisted JSON omits optional properties, including those in native app entries.
  if (isDeepStrictEqual(a ?? null, b ?? null)) return false
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return true
  return !isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)))
}

export function runInheritance(conv: ModelRow, owner: ModelRow, options: StoredOptions, roundCount: number) {
  const binding = options.projectBinding
  const defaults = {
    project: binding.enabled ? binding.projectId : null,
    runtime: (owner.settings as ModelRow).runtime as ModelRow,
    permission: options.permission,
    sandboxMode: options.defaultSandbox ? 'required' : 'off',
    guiControl: deriveDefaultConversationGuiControlConfig(options.guiControl),
  }
  const prior = runValues(conv, options)
  const next = runValues({ ...defaults, checkout: { projectId: defaults.project } }, options)
  const legacy = !Array.isArray(conv.runOverrides)
  const used = hasContext(conv, roundCount)
  const untouched = !used && !conv.version && !(conv.draft as ModelRow)?.version && !conv.grant && !conv.downgradedFromFullAccess
  const overrides = new Set(runFields.filter(k => Array.isArray(conv.runOverrides) && conv.runOverrides.includes(k)))
  // A stored value may have been chosen explicitly, even when equal to its parent.
  if (conv.permission != null) overrides.add('permission')
  const pending: RunField[] = []
  const automatic: RunField[] = []
  for (const key of runFields) {
    if (overrides.has(key)) continue
    if (!different(prior[key], next[key])) continue
    if ((legacy && !untouched) || (used && (key === 'project' || key === 'runtime'))) pending.push(key)
    else automatic.push(key)
  }
  const needsSync = !!automatic.length || (!pending.length && legacy)
  return {
    assistantVersion: Number(owner.version ?? 0), optionsRevision: options.revision,
    defaults, overrides: [...overrides], pending, automatic, needsSync, used, legacy,
  }
}

export type RunInheritance = ReturnType<typeof runInheritance>

export function applyDefaults(conv: ModelRow, plan: RunInheritance) {
  const { defaults, overrides } = plan
  const gui = { ...defaults.guiControl, ...conv.guiControl as ModelRow } as ModelRow
  for (const key of inheritedGuiFields) if (!overrides.includes(key)) gui[key] = defaults.guiControl[key]
  const runtime = { ...(overrides.includes('runtime') ? conv.runtime as ModelRow : defaults.runtime) }
  const levelSource = overrides.includes('thinkingLevel') ? conv.runtime as ModelRow : defaults.runtime
  // A retired host's model-specific level must not cross the context boundary.
  runtime.thinkingLevel = isLegacyReadOnlyHost(String(levelSource?.host)) && runtime.host !== levelSource?.host
    ? undefined : levelSource?.thinkingLevel
  return {
    runtime, guiControl: gui, runOverrides: overrides,
    sandboxMode: overrides.includes('sandboxMode') ? conv.sandboxMode : defaults.sandboxMode,
    permission: overrides.includes('permission') ? conv.permission : null,
  }
}

export function resolveOverrides(
  before: ModelRow, after: ModelRow, options: StoredOptions, plan: RunInheritance,
  choices: Partial<Record<RunField, 'keep' | 'follow'>>,
) {
  const prior = runValues(before, options)
  const selected = runValues(after, options)
  const overrides = new Set(plan.overrides)
  for (const key of runFields) {
    if (key === 'permission' && !choices[key]) {
      if (after.permission == null) overrides.delete(key)
      else overrides.add(key)
    } else if (choices[key] === 'follow') overrides.delete(key)
    else if (choices[key] === 'keep' || different(prior[key], selected[key])) overrides.add(key)
  }
  return [...overrides]
}

// Branches and handoffs preserve explicit restrictions, including any automatic GUI narrowing.
export function childOverrides(source: ModelRow, child: ModelRow, options: StoredOptions) {
  const overrides = source.runOverrides
  if (!Array.isArray(overrides)) return undefined
  const before = runValues(source, options)
  const after = runValues(child, options)
  return runFields.filter(key => overrides.includes(key) || different(before[key], after[key]))
}
