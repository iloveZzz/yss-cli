import { runtimeReview, type Endpoint, type Originals, type Runtime } from './project-runtime.js'
import { z } from 'zod'
import { digest, identifier, sha256 } from '../../../protocol.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'

const revision = z.object({
  entry: identifier, head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  branch: z.string().min(1).max(256), path: z.string().min(1).max(256), sha256: digest,
}).strict()
const contract = z.object({
  format: z.literal('yss-contract/1'), revisions: z.array(revision).min(2).max(13),
  evidence: z.array(z.object({ path: z.string().max(256), sha256: digest }).strict()).min(1).max(15),
}).strict()
type Stamp = { path: string; sha256: string }
type Source = {
  pin: { entry: string; head: string }
  checkout?: { root?: string; repository?: string; branch?: string | null; inventory?: { status: string[]; recent?: Set<string> } }
}
export type Pairing = { verify: ReturnType<typeof contractReview>; sources: Source[] }
type Check = { issue?: string; changed?: string; digest?: string; runtime?: Runtime }

// Older joint observations have no captured contract. They still need a
// current working-tree inventory, including for peers without a manifest.
export function peerWorkspaceIssue(sources: Source[], inputs: Stamp[]) {
  const allowedTests = new Set(inputs.map(f => f.path))
  for (const [i, { pin, checkout }] of sources.entries()) {
    if (!checkout?.inventory) return pin.entry + ' 的实测工作区暂不可核实。'
    const pending = checkout.inventory.status.some(row => {
      if (row.startsWith('?? .yss/spec-evidence/')) return false
      // Only an ordinary tracked edit of the root readme is documentation
      // here. An explicit input is always checked separately by its digest.
      if (/^(?: M|M ) README\.md$/.test(row)) return false
      if (i === 0 && /^\?\? tests?\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(row) && allowedTests.has(row.slice(3))) return false
      return true
    })
    if (pending) return pin.entry + ' 还有未核对的工作区变化，请确认实测时的双端版本。'
  }
}

// Optional, measured pairs. Only read a contract inside a verified checkout,
// never resolve a checkout from a path or a URL in a report.
export function contractReview(safe: (path: string) => boolean) {
  const runtime = runtimeReview(safe)
  const cache = new Map<string, { digest: string; bytes: Buffer } | undefined>()
  let remaining = 16 * 1024 * 1024
  function current(root: string, path: string) {
    const key = JSON.stringify([root, path])
    if (cache.has(key)) return cache.get(key)
    if (cache.size >= 32 || remaining <= 0 || !safe(path) || !/\.(?:json|ya?ml)$/i.test(path)) return
    cache.set(key, undefined)
    try {
      const data = readLocal(projectFile(root, path), Math.min(remaining, 2 * 1024 * 1024))
      remaining -= data.length
      if (data.length) cache.set(key, { digest: sha256(data), bytes: data })
    } catch { /* Missing or unsafe contracts cannot satisfy the check. */ }
    return cache.get(key)
  }
  return (record: unknown, sources: Source[], inputs: Stamp[], evidence: Stamp[], originals?: Originals): Check => {
    const parsed = contract.safeParse(record)
    const invalid = { issue: '请核对联调原件中的参与工程、版本、契约与业务读回。' }
    if (!parsed.success) return invalid
    const { revisions, evidence: artifacts } = parsed.data
    const expected = revisions[0].sha256
    if (revisions.length !== sources.length || new Set(revisions.map(r => r.entry)).size !== sources.length ||
        new Set(sources.map(s => s.pin.entry)).size !== sources.length || !originals && revisions.some(r => r.sha256 !== expected) ||
        artifacts.length !== evidence.length || new Set(artifacts.map(f => f.path)).size !== evidence.length ||
        !artifacts.every(a => evidence.some(f => f.path === a.path && f.sha256 === a.sha256))) return invalid
    const endpoints: Endpoint[] = []
    for (const { pin, checkout } of sources) {
      const original = revisions.find(r => r.entry === pin.entry)
      if (!original || !checkout?.root || !checkout.inventory || !checkout.branch) return invalid
      if (original.head !== pin.head || original.branch !== checkout.branch)
        return { issue: pin.entry + ' 的联调版本或分支已变，请核对双端并补验。', changed: pin.entry }
      const value = current(checkout.root, original.path)
      if (!value) return { issue: pin.entry + ' 的联调契约暂不可核实。' }
      endpoints.push({ ...original, root: checkout.root, repository: checkout.repository,
        recent: checkout.inventory.recent, bytes: value.bytes })
      if (value.digest !== original.sha256)
        return { issue: pin.entry + ' 的接口契约已变，请补验联调结果。', changed: pin.entry }
    }
    const issue = peerWorkspaceIssue(sources, inputs)
    if (issue) return { issue }
    return originals ? runtime(endpoints, inputs, artifacts, originals) : { digest: expected }
  }
}
