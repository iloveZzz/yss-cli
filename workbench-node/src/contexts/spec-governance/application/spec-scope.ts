import { sha256, WorkbenchError } from '../../../protocol.js'
import { getRoot, projectFile, readLocal } from '../../../kernel/app-paths.js'
import type { ModelRow } from '../../../store.js'
import { resolveGitHistoricalText } from '../infrastructure/spec-ledger.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import type { WorkbenchStore } from '../../../store.js'
import type { AuthorityAcRecord } from '../domain/spec-clauses-model.js'
import type { RenameChainResolution } from '../domain/spec-ledger-types.js'
import { canonicalLedgerJson, type LedgerScopeEvent } from '../domain/spec-ledger-types.js'
import { type TableRows, parseSpecClauses, clauseFingerprint, normalizeClauseText } from '../domain/spec-clauses-parser.js'

interface ScopeReader {
  store: Pick<WorkbenchStore, 'readArtifactBlob'>
  project(id: string): ModelRow
  source(id: string): { text: string }
  specLedgerContext(
    spec: ModelRow,
    root: string,
  ): {
    ledger: RepoLedgerSnapshot
    renameChain: RenameChainResolution
    confirmations: ModelRow[]
    anomalies: unknown[]
  }
}

export type ScopePart = LedgerScopeEvent['parts'][number]
export type Material = LedgerScopeEvent['materials'][number]
export type Fragment = { id: string; kind: 'fr' | 'ac'; text: string; refs: string[]; line: number }
export function fragments(text: string, tables?: TableRows) {
  const parsed = parseSpecClauses(text, tables)
  const lines = text.replace(/<!--[\s\S]*?-->/g, (value) => value.replace(/[^\r\n]/g, '')).split(/\r?\n/)
  const rows = [...parsed.frs, ...parsed.acs].sort((a, b) => a.line - b.line)
  const parts = new Map<string, Fragment>()
  for (const [i, row] of rows.entries()) {
    if ('rawRowText' in row) {
      parts.set(row.id, { id: row.id, kind: 'ac', text: row.rawRowText, line: row.line, refs: row.frRefs })
      continue
    }
    let end = row.line
    if (row.sourceKind === 'heading' || row.sourceKind === 'boldParagraph') {
      const depth = lines[row.line - 1]?.match(/^#+/)?.[0].length ?? 6
      const until = (rows[i + 1]?.line ?? lines.length + 1) - 1
      while (end < until && (lines[end]!.match(/^(#+)\s/)?.[1].length ?? 7) > depth) end++
    }
    const body = lines
      .slice(row.line - 1, end)
      .join('\n')
      .trimEnd()
    const refs = [...new Set(body.match(/\bFR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+\b/g) ?? [])].filter((id) => id !== row.id)
    parts.set(row.id, { id: row.id, kind: 'fr', text: body, refs, line: row.line })
  }
  return { parts, parsed }
}

export function scopeVersion(parts: ScopePart[]) {
  return sha256(
    canonicalLedgerJson(parts.map(({ line: _line, source: _source, ...r }) => r).sort((a, b) => a.id.localeCompare(b.id))),
  )
}

export function scopeHead(w: ScopeReader, spec: ModelRow, version?: string) {
  const root = getRoot(w.project(String(spec.projectId)))
  const ctx = w.specLedgerContext(spec, root)
  const events = (ctx.ledger.scopes ?? []).filter((e) => ctx.renameChain.paths.has(e.specPath))
  const full = ctx.confirmations.at(-1)
  return verifiedScopeHead(events, full, ctx.renameChain.ambiguous || !!ctx.anomalies.length, version)
}

export function verifiedScopeHead(events: LedgerScopeEvent[], full: {createdAt?:unknown} | undefined, conflict:boolean, version?:string) {
  if (!events.length) return
  const candidates = events
    .filter((e) => (version ? e.version === version : !full || e.createdAt > String(full.createdAt)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const head = candidates.at(-1)
  if (!head) return
  if (
    conflict ||
    head.version !== scopeVersion(head.parts) ||
    head.materials.some(({ key, ...x }) => key !== sha256(canonicalLedgerJson(x))) ||
    new Set(head.parts.map((p) => p.id)).size !== head.parts.length ||
    (!version && candidates.some((e) => e.version !== head.version && !candidates.some((c) => c.parent === e.version)))
  ) {
    throw new WorkbenchError('CONFLICT', '采用范围存在冲突或无法核实，请核对原版本和来源。', 409)
  }
  return head
}

/** Reconstitute accepted fragments only. Never substitute a changed paragraph for a missing original. */
export function acceptedClauses(w: ScopeReader, spec: ModelRow, version?: string) {
  const head = scopeHead(w, spec, version)
  if (!head) return
  const root = getRoot(w.project(String(spec.projectId)))
  const current = fragments(w.source(String(spec.id)).text).parts
  const unavailable = new Set<string>()
  const changed: string[] = []
  const payload = new Map<string, string>()
  const restoredSources = new Map<string, Map<string, Fragment>>()
  const materialState = new Map<string, boolean>()
  let linked: Material[] | undefined
  for (const m of head.materials) {
    try {
      const actual = sha256(readLocal(projectFile(root, m.path), 16 * 1024 * 1024))
      const known =
        m.inputs.length > 0 &&
        m.inputs.every((input) => sha256(readLocal(projectFile(root, input.path), 16 * 1024 * 1024)) === input.sha256)
      // A new bundle alone is not proof of a different page, or evidence of equivalence.
      // Require an actual controlled build and the unchanged page, components and runtime inputs.
      let verified = actual === m.sha256
      if (!verified && known) {
        linked ??= (w.specLedgerContext(spec, root).ledger.scopes ?? []).flatMap((e) => e.materials)
        verified = linked.some(
          ({ key, ...updated }) =>
            !!updated.build &&
            updated.path === m.path &&
            updated.sha256 === actual &&
            key === sha256(canonicalLedgerJson(updated)),
        )
      }
      materialState.set(m.key, verified && (!m.inputs.length || known))
    } catch {
      materialState.set(m.key, false)
    }
  }
  for (const part of head.parts) {
    const now = current.get(part.id)
    if (now && sha256(now.text) === part.hash) payload.set(part.id, now.text)
    else {
      changed.push(part.id)
      try {
        const restored = w.store.readArtifactBlob(part.hash, part.bytes)
        if (sha256(restored) === part.hash) payload.set(part.id, Buffer.from(restored).toString('utf8'))
      } catch {
        // Restore the verified clause from Git only if the entire historical source matches.
        if (part.source) {
          if (!restoredSources.has(part.source)) {
            const old = resolveGitHistoricalText(root, head.specPath, part.source)
            restoredSources.set(
              part.source,
              old && sha256(old) === part.source ? fragments(old.toString('utf8')).parts : new Map(),
            )
          }
          const clause = restoredSources.get(part.source)?.get(part.id)
          if (clause && sha256(clause.text) === part.hash) payload.set(part.id, clause.text)
        }
      }
    }
    if (!payload.has(part.id) || part.materials.some((k) => !materialState.get(k))) unavailable.add(part.id)
  }
  const ids = new Set(head.parts.map((p) => p.id))
  for (const key of current.keys()) if (!ids.has(key)) changed.push(key)
  const deps = new Map(head.parts.map((p) => [p.id, p.refs]))
  const dependents = new Map<string, string[]>()
  for (const [id, refs] of deps)
    for (const ref of refs) {
      if (!ids.has(ref)) unavailable.add(id)
      const items = dependents.get(ref) ?? []
      items.push(id)
      dependents.set(ref, items)
    }
  for (const key of unavailable) for (const id of dependents.get(key) ?? []) unavailable.add(id)
  const text = head.parts
    .filter((p) => !unavailable.has(p.id))
    .map((p) => payload.get(p.id))
    .join('\n\n')
  const rules = new Map(
    head.parts.map((p) => [p.id, { id: p.id, kind: p.kind, line: p.line, refs: p.refs, text: payload.get(p.id) ?? '' }]),
  )
  const clauses = head.parts
    .filter((p) => p.kind === 'ac')
    .map((p) => ({
      id: p.id,
      rule: payload.get(p.id) ?? '',
      frRefs: p.refs,
      line: p.line,
      conditionDigest: businessCondition({ id: p.id, rule: payload.get(p.id) ?? '', frRefs: p.refs }, rules),
    }))
  return {
    digest: head.version,
    decision: head.decision,
    scope: head.parts.map((p) => p.id).join('、'),
    sourceDigest: sha256(text),
    text,
    clauses,
    unavailable: [...unavailable],
    changed,
  }
}
export function acceptedSource(w: ScopeReader, spec: ModelRow, version: string) {
  const accepted = acceptedClauses(w, spec, version)
  return accepted && !accepted.unavailable.length ? accepted.text : undefined
}

export function normalizedBusinessText(text: string) {
  return normalizeClauseText(text)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/[ \t]*\|[ \t]*/g, '|')
}

// Keep the archive's old row fingerprint separate. A new condition includes the
// entire outcome and the actual, transitive rules that constrain the operation.
export function businessCondition(row: { id: string; rule: string; frRefs: string[] }, rules: Map<string, Fragment>) {
  const refs = new Set(row.frRefs)
  for (const id of refs) for (const other of rules.get(id)?.refs ?? []) refs.add(other)
  const inputs = [...refs].sort().map((id) => [id, normalizedBusinessText(rules.get(id)?.text ?? '')])
  return sha256(canonicalLedgerJson([row.id, normalizedBusinessText(row.rule), inputs]))
}

export function projectAdoptedScope(
  local: NonNullable<ReturnType<typeof acceptedClauses>>,
  authority: Map<string, AuthorityAcRecord>,
  personal: boolean,
) {
  const adoptedFingerprints = new Map<string, string>()
  const adoptedSummaries = new Map<string, string>()
  for (const c of local.clauses) {
    adoptedFingerprints.set(c.id, clauseFingerprint(c.rule))
    adoptedSummaries.set(c.id, c.rule)
    if (personal)
      authority.set(c.id, {
        id: c.id,
        rawState: 'noEvidenceSource',
        bucket: 'noEvidenceSource',
        required: true,
        excluded: false,
        ruleText: c.rule,
        evidenceCount: 0,
      })
  }
  return {
    adoptedFingerprints,
    adoptedSummaries,
    adoptedScope: local.scope,
    adoptedSpecDigest: local.digest,
    effectiveSpecDigestDrifted: local.changed.length > 0 || local.unavailable.length > 0,
    materialOnlyDrifted: false,
  }
}
