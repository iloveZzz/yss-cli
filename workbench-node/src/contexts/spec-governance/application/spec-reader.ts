import { EvidenceReferences, recordFields, versionRecord } from '../../../protocol/evidence-references.js'
import { readdirSync } from 'node:fs'
import { posix } from 'node:path'
import { z } from 'zod'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { evidenceStages, type SpecEvidence, type SpecReader } from '../../../protocol/spec-reader.js'
import type { ModelRow } from '../../../store.js'
import { documentTitle, metadataBlock } from '../domain/spec-governance-helpers.js'
import { historicalArtifactFile } from '../infrastructure/local-artifacts.js'
import { answerFact, legacyFacts } from '../infrastructure/legacy-facts.js'
import { resolveGitHistoricalText } from '../infrastructure/spec-ledger.js'
import { getRoot, specMetadata, type Workbench } from '../infrastructure/workbench.js'
import { fragments, scopeVersion } from './spec-scope.js'
import type { LedgerScopeEvent } from '../domain/spec-ledger-types.js'
import { readObservations } from './reader-observations.js'
import { readerResources } from './reader-resources.js'
import { expandClauseReferences } from '../domain/spec-clauses-parser.js'
import { questionView } from './local-questions.js'
import { readClauses } from './reader-clauses.js'

export { specMetadata }
export { retireLocalRecords } from '../infrastructure/legacy-facts.js'

const value = z.string().trim().min(1).max(16384)
const statement = z.object({
  ...recordFields,
  observation: value, stages: z.array(z.enum(evidenceStages)).min(1).max(8),
  clauses: z.array(value).max(500).default([]), scenario: value.optional(), version: value.optional(),
  actor: value.optional(), at: value.optional(), action: value.optional(), environment: value.optional(),
  limits: value.optional(), kind: value.optional(), specId: value.optional(), sourcePath: value.optional(),
  source: value.optional(), original: value.optional(),
})
const decoder = new TextDecoder('utf-8', { fatal: true })
function text(v: unknown) { return typeof v === 'string' && v.trim() ? v : undefined }
function factId(...parts: unknown[]) { return sha256(JSON.stringify(parts)) }

// Only a referenced document or an explicit delivery source can establish provenance. Never
// search neighbouring repositories, follow URLs, or use AC mentions in an index as observations.
function statements(view: SpecReader, body: string, source: string, reverse: boolean, links: EvidenceReferences, owner: string) {
  const blocks = source.endsWith('.json') ? [body] : readObservations(view, body, source)
  for (const block of blocks) {
    let raw: unknown
    try { raw = JSON.parse(block) }
    catch {
      if (!reverse) view.notices.push(source + ' · 记录格式无法核实。')
      continue
    }
    for (const input of Array.isArray(raw) ? raw : [raw]) {
      const parsed = statement.safeParse(input)
      if (!parsed.success) {
        if (!reverse) view.notices.push(source + ' · 记录格式无法核实。')
        continue
      }
      const { specId, sourcePath, scenario, source: label, original, kind, recordId, references, ...record } = parsed.data
      if (specId && specId !== view.specId || sourcePath && sourcePath !== view.sourcePath) continue
      if (source !== view.sourcePath && /(?:^|[-/])spec\.md$/i.test(source) && !specId && !sourcePath) continue
      if (reverse && (!specId || !record.version || (!record.clauses.length && !scenario && !versionRecord(record.stages, kind)))) continue
      const fact = { ...record, source: label ? source + ' · ' + label : source, action: record.action ?? scenario,
        kind: kind ? '原件标注 · ' + kind : '原件记载' }
      const id = reverse && recordId ? factId(owner, source, parsed.data) : factId(source, parsed.data)
      const item = { ...fact, id, original: original ?? JSON.stringify({ ...parsed.data, references: undefined }, null, 2) }
      links.add(item, owner, recordId, references)
      view.evidence.push(item)
    }
  }
}

export function deliveryFiles(view: SpecReader, project: ModelRow, links: EvidenceReferences) {
  // An opt-in export directory in an authorized project, not a crawl of personal material.
  const dir = '.yss/spec-evidence'
  let files: string[]
  let root: string
  try {
    root = getRoot(project)
    files = readdirSync(projectFile(root, dir), { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith('.json')).map(f => f.name)
  } catch { return }
  for (const name of files.sort().slice(0, 500)) {
    try {
      const path = dir + '/' + name
      const body = decoder.decode(readLocal(projectFile(root, path), 512 * 1024))
      statements(view, body, project.name + ' · ' + path, true, links, String(project.id))
    } catch { /* An unrelated or inaccessible export must not disclose its existence. */ }
  }
}

function citations(view: SpecReader, workbench: Workbench, root: string, links: EvidenceReferences) {
  const body = view.text!
  const paths = new Set<string>()
  let meta: ReturnType<typeof specMetadata>
  try {
    meta = specMetadata(body)
    readerResources(view, root, meta)
    for (const entry of meta?.resources ?? []) {
      if (entry.targetType === 'local' && entry.target) paths.add(entry.target)
    }
    if (!meta && /<!--\s*yss-spec/.test(body)) throw new Error()
  } catch { view.notices.push('规格元数据无法完整读取，正文仍可阅读。') }
  const content = body.replace(/^\s*\x60{3}[\s\S]*?^\s*\x60{3}/gm, '').replace(metadataBlock, '')
  for (const link of content.matchAll(/(?<!!)\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    try {
      const path = decodeURIComponent(link[1]!.split('#')[0]!)
      if (!path || path.startsWith('/') || /[:\\]/.test(path)) continue
      const to = posix.join(posix.dirname(view.sourcePath!), path)
      if (!to.startsWith('../') && !to.startsWith('.')) paths.add(to)
    } catch { /* Broken URIs are isolated to the link. */ }
  }
  statements(view, body, view.sourcePath!, false, links, view.projectId!)
  for (const path of [...paths].slice(0, 100)) {
    if (path === view.sourcePath || path.split('/').some(s => s.startsWith('.'))) continue
    try {
      projectFile(root, path)
      if (/\.(md|markdown|evidence\.json)$/i.test(path)) {
        const original = workbench.document(view.specId, path)
        statements(view, original.text, path, false, links, view.projectId!)
      }
    } catch { view.notices.push('无法读取引用 · ' + path) }
  }
  return meta?.questions
}

// A scope snapshot carries forward prior clauses. Only attribute the change to this actor.
function decisionParts(item: LedgerScopeEvent, history: LedgerScopeEvent[]) {
  const prior = history.filter(p => p.version === item.parent && p.id !== item.id && p.createdAt <= item.createdAt)
  const parts = item.parts.filter(part => !part.inherited && !prior.some(p => p.parts.some(old =>
    old.id === part.id && old.hash === part.hash && old.condition === part.condition &&
    JSON.stringify(old.refs) === JSON.stringify(part.refs) && JSON.stringify(old.materials) === JSON.stringify(part.materials))))
  return { parts, inheritedUnclear: !!item.parent && !prior.length && !item.parts.some(p => p.inherited) }
}

function decisions(view: SpecReader, workbench: Workbench, spec: ModelRow, root: string,
  questions: ReturnType<typeof citations>) {
  const { ledger, renameChain, confirmations, responses, anomalies, tamperedQuestionIds, pendingResponseIds } = workbench.specLedgerContext(spec, root)
  if (renameChain.ambiguous || anomalies.length) view.notices.push('部分原始决定的归属或内容无法核实。')
  if (renameChain.ambiguous) return
  // The original answer stays on its own version. Only an unchanged, explicitly
  // applied decision may supply clause identifiers, never a suggested answer.
  const applied = new Map<string, string>()
  for (const question of questions ?? []) {
    if (question.kind !== 'decision' || !question.appliedDecisionId || question.status !== 'resolved') continue
    const result = questionView(question, responses, { tamperedQuestionIds, pendingLedgerResponseIds: pendingResponseIds })
    if (result.state === 'resolved' && !result.pendingLedgerFlush && result.response?.id === question.appliedDecisionId &&
        result.response.questionDigest === result.digest) applied.set(question.appliedDecisionId, question.affectedScope)
  }
  for (const row of responses) {
    const answer = answerFact(row)
    if (!answer || ledger.tamperedIds.has(String(row.id))) continue
    const scope = applied.get(String(row.id))
    if (scope) {
      answer.limits = [scope, answer.limits].filter(Boolean).join(' · ')
      // Leave free prose and exclusions as quotations, not automatic links.
      const enumerated = scope.split(/[、，,；;\n]/).filter(part => /^\s*(?:FR|AC)-[A-Z0-9-]+(?:\s*[～~至]\s*(?:(?:FR|AC)-)?[A-Z0-9-]+)?\s*$/.test(part))
      const refs = expandClauseReferences(enumerated.join('、'), view.frs.map(c => c.id), view.acs.map(c => c.id))
      answer.clauses = [...view.frs, ...view.acs].filter(c => refs.frIds.includes(c.id) || refs.acIds.includes(c.id)).map(c => c.id)
    }
    view.evidence.push(answer)
  }
  const scopes = (ledger.scopes ?? []).filter(item => renameChain.paths.has(item.specPath) &&
    !ledger.tamperedIds.has(item.id) && scopeVersion(item.parts) === item.version)
  for (const item of scopes) {
    const { parts, inheritedUnclear } = decisionParts(item, scopes)
    const clauses = parts.map(p => p.id)
    if (!clauses.length && !item.exclusions.length) continue
    view.evidence.push({
      id: 'scope:' + item.id, stages: ['spec'], clauses, version: item.origin?.sourceDigest ?? item.version,
      observation: clauses.length ? (inheritedUnclear ? '原记录范围 · ' : '认可范围 · ') + clauses.join('、') : '原决定列明排除范围',
      actor: inheritedUnclear ? undefined : item.actor, at: item.createdAt,
      source: item.specPath + ' · ' + item.id, kind: '条款决定',
      limits: [inheritedUnclear && '无法区分继承条款，不能认定为该次新增认可。',
        ...item.exclusions.map(e => '排除 ' + e.id + ' · ' + e.reason)].filter(Boolean).join(' · ') || undefined,
    })
  }
  for (const item of confirmations) {
    const id = String(item.id)
    if (ledger.tamperedIds.has(id) || !text(item.scope)) continue
    const saved = ledger.confirmations.find(c => c.id === id)
    const path = saved?.specPath ?? view.sourcePath!
    const file = saved?.files.find(f => f.path === path)
    const version = file?.sha256 ?? text(item.digest) ?? text(item.artifactDigest)
    view.evidence.push({
      id: 'decision:' + id, stages: ['spec'], clauses: [], kind: '整稿决定', version,
      observation: String(item.scope), source: path + ' · ' + id, at: text(item.createdAt),
      actor: text(item.actor) ?? saved?.actor, limits: !file ? '版本按原确认材料摘要标识。' : undefined,
    })
  }
}

export function readDecisionSource(workbench: Workbench, specId: string, factId: string) {
  const spec = workbench.spec(specId)
  const root = getRoot(workbench.project(String(spec.projectId)))
  const { ledger, renameChain, confirmations } = workbench.specLedgerContext(spec, root)
  if (factId.startsWith('scope:') && !renameChain.ambiguous) {
    const scopes = (ledger.scopes ?? []).filter(item => renameChain.paths.has(item.specPath) &&
      !ledger.tamperedIds.has(item.id) && scopeVersion(item.parts) === item.version)
    const scope = scopes.find(item => 'scope:' + item.id === factId)
    if (!scope) return
    const { parts } = decisionParts(scope, scopes)
    if (!parts.length) return
    const sources = new Map<string, ReturnType<typeof fragments>['parts']>()
    try {
      const current = workbench.source(specId)
      sources.set(current.digest, fragments(current.text).parts)
    } catch { /* Only exact retained clauses may be returned. */ }
    const excerpts = []
    for (const part of parts) {
      let literal: string | undefined
      try { literal = decoder.decode(workbench.store.readArtifactBlob(part.hash, part.bytes)) }
      catch {
        if (!part.source) return
        if (!sources.has(part.source)) {
          const historical = resolveGitHistoricalText(root, scope.specPath, part.source)
          if (!historical || sha256(historical) !== part.source) return
          sources.set(part.source, fragments(decoder.decode(historical)).parts)
        }
        literal = sources.get(part.source)?.get(part.id)?.text
      }
      if (!literal || sha256(literal) !== part.hash) return
      excerpts.push(literal)
    }
    return { text: excerpts.join('\n\n'), version: scope.origin?.sourceDigest ?? scope.version }
  }
  const row = confirmations.find(item => 'decision:' + item.id === factId)
  if (!row || renameChain.ambiguous || ledger.tamperedIds.has(String(row.id))) return
  const saved = ledger.confirmations.find(c => c.id === row.id)
  const path = saved?.specPath ?? String(spec.sourcePath)
  const file = saved?.files.find(f => f.path === path)
  let bytes: Buffer | null = null
  try { bytes = historicalArtifactFile(workbench.store, String(row.id), { path }).bytes } catch { /* try exact Git object below */ }
  if (!bytes && file) {
    try {
      const current = workbench.source(specId)
      if (current.digest === file.sha256) bytes = Buffer.from(current.text)
    } catch { /* current source is not mandatory */ }
    bytes ??= resolveGitHistoricalText(root, path, file.sha256)
  }
  if (!bytes || file && sha256(bytes) !== file.sha256) return
  return { text: decoder.decode(bytes), version: sha256(bytes) }
}

export function localReader(workbench: Workbench, specId: string, allowed: Set<string>, withEvidence = true, links = new EvidenceReferences()) {
  const spec = workbench.spec(specId)
  const projectId = String(spec.projectId)
  const project = workbench.project(projectId)
  const view: SpecReader = {
    specId, projectId, projectName: String(project.name), sourcePath: String(spec.sourcePath),
    title: String(spec.title), frs: [], acs: [], evidence: [], notices: [],
  }
  try {
    const source = workbench.source(specId)
    view.text = source.text
    view.version = source.digest
    view.title = documentTitle(source.text) || view.title
    Object.assign(view, readClauses(source.text))
  } catch { view.notices.push('主规格原文暂不可读。') }
  if (!withEvidence) return view
  let questions: ReturnType<typeof citations>
  if (view.text) {
    view.evidence.push({ id: 'text:' + view.version, stages: ['spec'], kind: '规格正文',
      source: view.sourcePath!, observation: view.title, version: view.version, clauses: [] })
    questions = citations(view, workbench, getRoot(project), links)
    links.resolve()
  }
  try { decisions(view, workbench, spec, getRoot(project), questions) }
  catch { view.notices.push('原工程的决定暂时无法读取。') }
  try {
    const seen = new Set(view.evidence.map(item => item.id))
    for (const row of legacyFacts(workbench.store, specId, projectId)) {
      if (row.specId === specId && !seen.has(row.fact.id) && row.projects.every(id => allowed.has(id)))
        view.evidence.push(row.fact)
    }
  } catch { view.notices.push('部分本机原始依据无法核实。') }
  return view
}
