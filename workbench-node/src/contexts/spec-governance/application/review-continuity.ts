import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import type { projectProof } from './project-proof.js'

export type Pin = { entry: string; head: string; digest: string }
export type Origin = { pin: Pin; key: string }
export type MeasurementOrigin = Origin & { partition?: string; checked: string; testSet?: string; working?: string }
export type Checkout = { key: string; repository?: string; root?: string; branch?: string | null; inventory?: { status: string[]; recent?: Set<string>; changes: Map<string, string[]> } }
type Proof = NonNullable<ReturnType<typeof projectProof>>
type Check = Proof['operations'][number]['checks'][number]

// The source spec and its cited Markdown are compared by the reader. A Git
// advance in that repository is neutral only for these same readable paths.
export function referencePin(current: Pin | undefined, checkout: Checkout | undefined, paths: Set<string>, origin?: Origin) {
  if (!origin || !current || current.digest === origin.pin.digest || checkout?.key !== origin.key) return current
  const delta = checkout.inventory?.changes.get(origin.pin.head)
  return delta?.every(path => paths.has(path)) ? origin.pin : current
}

const source = /^src\/(?:[^/]+\/)+[^/]+\.(?:vue|[cm]?[jt]sx?|svelte)$/
const entry = /(?:^|\/)(?:index|main|bootstrap|setup|config|routes?|router|plugins?|env)(?:[./]|$)/i
const localModule = (path: string) => source.test(path) && !entry.test(path)
const test = /^tests?\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/
const auxiliary = /^(?:README\.md|docs\/.+\.md|\.gitlab-ci\.yml|\.gitlab\/(?:README\.md|(?:scripts|tests)\/[^/]+\.py)|\.github\/workflows\/[^/]+\.ya?ml)$/

// Keep a compact commitment to how the original export split its inputs.
// Neither newly claimed dependencies nor an unlisted runtime change can
// make an earlier measurement portable. Shared files remain unconditional.
export function dependencyPartition(proof: Proof) {
  const local = new Map<string, Set<string>>()
  const common = new Set(proof.files.map(f => f.path))
  const sources = new Map<string, Set<string>>()
  for (const op of proof.operations) {
    if (op.scope === '本地交互' && !op.peers?.length) {
      for (const check of op.checks) {
        const files = [...proof.files, ...op.files ?? [], ...check.files ?? []]
        sources.set(check.clause, new Set(files.map(f => f.path).filter(path => path.startsWith('src/'))))
      }
    }
    for (const check of op.checks) for (const { path } of [...op.files ?? [], ...check.files ?? []]) {
      if (op.scope !== '本地交互' || op.peers?.length || !localModule(path) && !test.test(path)) {
        common.add(path)
        continue
      }
      const owners = local.get(path) ?? new Set<string>()
      owners.add(check.clause)
      local.set(path, owners)
    }
  }
  const digest = sha256(JSON.stringify([proof.files, proof.operations.map(op => [op.id, op.scope, op.peers, op.files,
    op.checks.map(c => [c.clause, c.recordId, c.sha256, c.files])])]))
  return { digest, local, common, sources }
}

type Partition = ReturnType<typeof dependencyPartition>
type History = { paths: Set<string>; shared: Map<string, string[]> }
type Declaration = { project: string; version: string; git?: MeasurementOrigin }

// A focused recheck omits untouched siblings. Recognise local inputs only
// from the exact partition already confirmed for every owning AC here.
// This conveys no authority to inherit any result.
export function retainInputs(history: History | undefined, partition: Partition,
  declarations: Map<string, Declaration>, project: string, version: string, checkout: Checkout, head: string) {
  const result = history ?? { paths: new Set<string>(), shared: new Map<string, string[]>() }
  const { digest, common, local, sources } = partition
  const confirmed = (id: string) => {
    const r = declarations.get(id)
    const git = r?.git
    return r?.project === project && r.version === version && git?.partition === digest &&
      git.key === checkout.key && [git.pin.head, git.checked].every(base =>
        base === head || checkout.inventory?.changes.has(base))
  }
  for (const [path, owners] of local)
    if (!common.has(path) && [...owners].every(confirmed)) result.paths.add(path)
  // A path declared by another check cannot silently cover this check.
  for (const [id, files] of sources) {
    if (!confirmed(id)) continue
    result.shared.set(id, [...files].filter(path => common.has(path) || (local.get(path)?.size ?? 0) > 1))
  }
  return result
}

// Inspect pending inputs once per project. A valid HEAD does not guarantee
// that the checkout still contains only the measured code.
export function measurementWorkspace(checkout: Checkout | undefined, history: History | undefined,
  root: string, safe: (path: string) => boolean) {
  if (!checkout?.inventory) return
  const untracked: string[] = []
  const pending = checkout.inventory.status.filter(row => {
    if (row.startsWith('?? .yss/spec-evidence/')) return false
    if (!row.startsWith('?? ') || !test.test(row.slice(3))) return true
    untracked.push(row.slice(3))
    return false
  })
  // A retired sibling export need not make a previously known test look
  // newly added. Bind the exact set of paths, never just the count.
  const testSet = untracked.length ? sha256(JSON.stringify(untracked.sort())) : undefined
  const retained = history?.paths
  const omitted = (partition: Partition, clause: string) =>
    history?.shared.get(clause)?.filter(path => !partition.sources.get(clause)?.has(path)) ?? []
  const unknown = (partition: Partition) =>
    untracked.filter(path => !retained?.has(path) && !partition.local.has(path) && !partition.common.has(path))

  // A direct measurement on a dirty tree can be confirmed here, never
  // carried to another commit. Bind the original partition and the remaining
  // unclassified inputs. Listed inputs are already checked per AC.
  const cache = new Map<string, string>()
  const seals = new Map<string, { value: string; otherChanges?: string } | undefined>()
  let remaining = 12 * 1024 * 1024
  function seal(partition: Partition, missing: string[]) {
    const { digest, common, local } = partition
    const key = JSON.stringify([digest, missing])
    if (seals.has(key)) return seals.get(key)
    seals.set(key, undefined)
    const extra: string[][] = []
    const rows = [...pending, ...unknown(partition).map(path => '?? ' + path)]
    const inputs = new Map<string, string>()
    for (const row of rows) {
      const path = row.slice(3)
      if (!/^(?: M|M |\?\?|A ) /.test(row)) return
      if (common.has(path) || local.has(path) || retained?.has(path) || auxiliary.test(path)) continue
      inputs.set(path, row)
    }
    for (const path of missing) inputs.set(path, 'prior ' + path)
    for (const [path, row] of inputs) {
      if (!cache.has(path)) {
        if (cache.size >= 128 || remaining <= 0 || !safe(path)) return
        try {
          const data = readLocal(projectFile(root, path), Math.min(remaining, 2 * 1024 * 1024))
          remaining -= data.length
          cache.set(path, sha256(data))
        } catch { return }
      }
      extra.push([row, cache.get(path)!])
    }
    const otherChanges = missing.length ? '本条未列上版共用文件 ' + missing[0] +
      (missing.length > 1 ? ' 等 ' + missing.length + ' 项。' : '。') :
      extra.length ? '另有未列入原件的本地改动。' : undefined
    const value = { value: sha256(JSON.stringify([digest, extra])), otherChanges }
    seals.set(key, value)
    return value
  }
  return { pending, testSet, retained, unknown, omitted, seal }
}

export function checkMeasurement(
  pin: Pin, checkout: Checkout, partition: Partition, item: Check,
  eligible: boolean, workspace: ReturnType<typeof measurementWorkspace>, accepted: Map<string, string>,
  origin?: MeasurementOrigin, last?: MeasurementOrigin,
): { issue?: string; stamp?: MeasurementOrigin; original?: Pin; confirm?: boolean; otherChanges?: string } {
  const { inventory, key } = checkout
  // A new portable receipt starts at a clean source tree. During later
  // comparisons, a modified tracked file still has to pass the same ownership
  // check as a committed change. Conflicts, new files and partial staging do not.
  const uncertain = { issue: '工程提交或工作区变化无法限定到已核实的依赖，请先核实变化范围。' }
  const missing = workspace && partition.sources.has(item.clause) ? workspace.omitted(partition, item.clause) : []
  if (missing.length && (!eligible || origin && !origin.working))
    return { issue: '本条缺少上版共用文件 ' + missing[0] + ' 的适用依据，请先核对实测范围。' }
  if (!origin) {
    const portable = eligible && workspace && !missing.length && !workspace.pending.length && !workspace.unknown(partition).length
    const local = eligible && !portable ? workspace?.seal(partition, missing) : undefined
    if (eligible && !portable && !local) return uncertain
    return { otherChanges: local?.otherChanges, stamp: { pin, key, checked: pin.head, partition: portable ? partition.digest : undefined,
      testSet: portable ? workspace.testSet : undefined, working: local?.value } }
  }
  const previous = last ?? origin
  const stamp: MeasurementOrigin = { ...origin, checked: pin.head }
  const changed = previous.checked !== pin.head
  const same = !changed && pin.digest === origin.pin.digest
  if (same && !origin.partition) {
    if (origin.working) {
      const local = workspace?.seal(partition, missing)
      return eligible && local?.value === origin.working ? { stamp, otherChanges: local.otherChanges } : uncertain
    }
    // Older local receipts did not capture pending sources. A known test
    // or a directly checked input cannot vouch for an unknown source.
    if (eligible && (!workspace || workspace.unknown(partition).length || workspace.pending.some(row => {
      const path = row.slice(3)
      return !/^(?: M|M |\?\?) /.test(row) || !auxiliary.test(path) && !workspace.retained?.has(path) && !partition.common.has(path) &&
        !item.files?.some(f => f.path === path) && !(test.test(path) && partition.local.has(path))
    }))) return uncertain
    return { stamp }
  }
  if (!eligible || !workspace || origin.key !== key || previous.key !== key ||
      origin.partition !== partition.digest || workspace.unknown(partition).length && workspace.testSet !== origin.testSet) return uncertain
  const { pending } = workspace
  if (pending.some(row => !/^(?: M|M ) /.test(row))) return uncertain
  const delta = same ? [] : inventory?.changes.get(origin.pin.head)
  const since = changed ? inventory?.changes.get(previous.checked) : []
  if (!delta || !since) return uncertain
  for (const path of new Set([...delta, ...since, ...pending.map(row => row.slice(3))])) {
    if (partition.common.has(path) || item.files?.some(f => f.path === path))
      return { issue: '本条受测文件在提交或工作区中有变化，请补验本条。' }
    if (auxiliary.test(path)) continue
    const others = partition.local.get(path)
    if (!others?.size || others.has(item.clause) || ![...others].every(id => accepted.get(id) === origin.pin.digest)) return uncertain
  }
  return same ? { stamp } : { stamp, original: origin.pin, confirm: since.some(path => !auxiliary.test(path)) }
}
