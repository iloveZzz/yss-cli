import type { ModelRow } from '../../../store.js'
import { parseSpecClauses } from '../domain/spec-clauses-parser.js'
import { historicalArtifactFile, manifest } from '../infrastructure/local-artifacts.js'
import { resolveGitHistoricalText } from '../infrastructure/spec-ledger.js'
import { getRoot, type Workbench } from '../infrastructure/workbench.js'

type FileRef = { path: string, sha256: string, kind: string, normalizedSha256?: string }
type Version = { digest: string, scope: string, files: FileRef[], confirmationId?: string }
export type DeliveryDelta = {
  specId: string
  from: string
  to: string
  kind: 'same' | 'materials' | 'rules' | 'unknown' | 'unadopted'
  files: { path: string, before?: string, after?: string, status: 'added' | 'removed' | 'modified' }[]
  clauses: string[]
  reason?: string
  baseConfirmationId?: string
}
type Content = ReturnType<Workbench['specView']>['content']

function clauseTexts(text: string) {
  const parsed = parseSpecClauses(text)
  const lines = text.split(/\r?\n/)
  const all = [...parsed.frs, ...parsed.acs].sort((a,b) => a.line - b.line)
  return new Map(all.map((row, i) => [row.id, 'normalizedFingerprint' in row ? row.normalizedFingerprint
    : lines.slice(row.line - 1, (all[i + 1]?.line ?? lines.length + 1) - 1).join('\n').trim()]))
}

// Compare individual confirmed manifests. A raw Markdown hash alone cannot prove
// which prototype, attachments or scope were authorized.
export function deliveryVersions(w: Workbench, spec: ModelRow, content: Content) {
  const adopted = content.adoptedScope?.digest ?? String(content.confirmedVersion?.artifactDigest ?? '')
  const cache = new Map<string, DeliveryDelta>()
  const confirmed = (digest: string): Version | undefined => {
    const row = content.confirmations.find(c => c.artifactDigest === digest || c.normalizedDigest === digest)
    if (!row) return
    const confirmationId = String(row.id)
    const files = Array.isArray(row.ledgerFiles) ? row.ledgerFiles as FileRef[] :
      manifest(w.store, confirmationId).snapshot?.files
    if (files?.length) return { digest, scope: String(row.scope), files, confirmationId }
  }
  const primaryText = (v: Version, file: FileRef) => {
    if (!v.confirmationId || v.digest === content.artifactDigest) {
      const src = w.source(String(spec.id))
      if (src.digest === file.sha256) return src.text
    }
    if (v.confirmationId) {
      try {
        const saved = historicalArtifactFile(w.store, v.confirmationId, { path: file.path })
        if (saved.sha256 === file.sha256) return saved.bytes.toString('utf8')
      } catch { /* ledger-only source, try a verified Git blob */ }
    }
    return resolveGitHistoricalText(getRoot(w.project(String(spec.projectId))), file.path, file.sha256, file.normalizedSha256)?.toString('utf8')
  }
  function compare(from: string, disk = false): DeliveryDelta {
    const to = disk ? content.artifactDigest ?? '' : adopted
    const result: DeliveryDelta = { specId: String(spec.id), from, to, kind: 'unknown', files: [], clauses: [] }
    const unknown = (reason: string) => ({ ...result, reason })
    if (!from || !to || content.ledger.renameAmbiguous || content.ledger.anomalies.length) return unknown('采用依据缺失或账本归属待核实。')
    if (!disk && from === to) return { ...result, kind: 'same' }
    if (content.adoptedScope) return unknown('请按已采用的条款核对影响范围。')
    try {
      const before = confirmed(from)
      const after = disk ? w.captureVersion(spec, getRoot(w.project(String(spec.projectId)))) : confirmed(to)
      if (!before || !after || after.digest !== to) return unknown('无法取得完整的版本材料清单。')
      result.baseConfirmationId = before.confirmationId
      const old = new Map(before.files.map(f => [f.path, f]))
      const next = new Map(after.files.map(f => [f.path, f]))
      for (const path of new Set([...old.keys(), ...next.keys()])) {
        const a = old.get(path), b = next.get(path)
        if (a && b && a.kind === b.kind && (a.sha256 === b.sha256 ||
          (a.normalizedSha256 && a.normalizedSha256 === b.normalizedSha256))) continue
        result.files.push({ path, before: a?.sha256, after: b?.sha256, status: !a ? 'added' : !b ? 'removed' : 'modified' })
      }
      const [a, otherA] = before.files.filter(f => f.kind === 'spec')
      const [b, otherB] = after.files.filter(f => f.kind === 'spec')
      if (!a || !b || otherA || otherB) return unknown('主规格来源待核实。')
      if (a.sha256 !== b.sha256 && !(a.normalizedSha256 && a.normalizedSha256 === b.normalizedSha256)) {
        const left = primaryText(before, a), right = primaryText(after, b)
        if (!left || !right) return unknown('历史正文缺失，无法核对条款影响。')
        const prev = clauseTexts(left), current = clauseTexts(right)
        result.clauses = [...new Set([...prev.keys(), ...current.keys()])].filter(id => prev.get(id) !== current.get(id))
        result.kind = 'rules'
        result.reason = '主规格正文已变化。'
      } else if (before.scope !== after.scope || a.path !== b.path) {
        result.kind = 'rules'
        result.reason = '采用范围或主规格路径已变化。'
      } else if (result.files.length) result.kind = 'materials'
      else if (before.digest === after.digest) result.kind = 'same'
      else return unknown('版本不同，无法确认变化来源。')
      return result
    } catch { return unknown('历史材料不完整或当前来源不可读。') }
  }
  return {
    adopted,
    disk: content.hasUnadoptedChanges ? { ...compare(adopted, true), kind: 'unadopted' as const } : undefined,
    task(from: string) {
      if (!cache.has(from)) cache.set(from, compare(from))
      return cache.get(from)!
    },
  }
}
