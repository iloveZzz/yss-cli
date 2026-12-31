import { EvidenceReferences, recordFields, versionRecord } from '../../../protocol/evidence-references.js'
import { readdirSync } from 'node:fs'
import { z } from 'zod'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { enumeratedScope, evidenceStages, unobserved, excludedClauses, type SpecEvidence, type SpecReader } from '../../../protocol/spec-reader.js'
import type { ModelRow } from '../../../store.js'
import { documentTitle } from '../domain/spec-governance-helpers.js'
import { historicalArtifactFile } from '../infrastructure/local-artifacts.js'
import { answerFact, legacyFacts } from '../infrastructure/legacy-facts.js'
import { resolveGitHistoricalText } from '../infrastructure/spec-ledger.js'
import { getRoot, readerMetadata, specMetadata, type Workbench } from '../infrastructure/workbench.js'
import { fragments, scopeVersion } from './spec-scope.js'
import type { LedgerScopeEvent } from '../domain/spec-ledger-types.js'
import { readObservations } from './reader-observations.js'
import { documentLinks, readerResources } from './reader-resources.js'
import type { ReviewReferences } from './review-references.js'
import { expandClauseReferences } from '../domain/spec-clauses-parser.js'
import { questionView } from './local-questions.js'
import { readClauses } from './reader-clauses.js'

export { readerMetadata, specMetadata }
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

// Keep the actual local origin out of serialised readers. A source label
// or an embedded "original" supplied by an author is never a file identity.
export type ProjectRecord = {
  project: string; file: string; record: string; digest: string; references: number; single: boolean
}
const origins = new WeakMap<SpecEvidence, ProjectRecord>()
export const projectRecord = (fact: SpecEvidence) => origins.get(fact)

// Only a referenced document or an explicit delivery source can establish provenance. Never
// search neighbouring repositories, follow URLs, or use AC mentions in an index as observations.
function statements(view: SpecReader, body: string, source: string, reverse: boolean, links: EvidenceReferences, owner: string, file?: string, prior?: ReadonlySet<string>) {
  let complete = true
  const blocks = source.endsWith('.json') ? [body] : readObservations(view, body, source)
  for (const block of blocks) {
    let raw: unknown
    try { raw = JSON.parse(block) }
    catch {
      complete = false
      if (!reverse) view.notices.push(source + ' · 记录格式无法核实。')
      continue
    }
    for (const input of Array.isArray(raw) ? raw : [raw]) {
      const parsed = statement.safeParse(input)
      if (!parsed.success) {
        if (reverse && input?.specId === view.specId && (input?.version === view.version || prior?.has(input?.version)) &&
            Array.isArray(input.stages) && input.stages.includes('verification')) complete = false
        if (!reverse) view.notices.push(source + ' · 记录格式无法核实。')
        continue
      }
      const { specId, sourcePath, scenario, source: label, original, kind, recordId, references, ...record } = parsed.data
      if (specId && specId !== view.specId || sourcePath && sourcePath !== view.sourcePath) continue
      if (source !== view.sourcePath && !specId && !sourcePath) {
        const notice = source + ' · 独立记录未注明所属规格，无法作为本稿证据。'
        if (!reverse && !view.notices.includes(notice)) view.notices.push(notice)
        continue
      }
      if (reverse && !attributable(parsed.data)) continue
      if (record.stages.includes('verification') && unobserved(record.observation)) {
        record.stages = record.stages.filter(stage => stage !== 'verification')
        if (!record.stages.length) record.stages = ['spec']
      }
      const omitted = excludedClauses([scenario, record.observation, record.limits].join(' '))
      record.clauses = record.clauses.filter(id => !omitted.has(id))
      const fact = { ...record, source: label ? source + ' · ' + label : source, scenario,
        kind: kind ? '原件标注 · ' + kind : '原件记载' }
      if (/^(业务决定|条款决定|整稿决定|原决定|decision)$/.test(kind ?? '')) {
        const missing = [!record.actor && '决定人', !record.at && '时间', !record.version && '适用版本',
          !record.clauses.length && !scenario && kind !== '整稿决定' && '适用范围'].filter(Boolean)
        if (missing.length) {
          fact.kind = '正文记载'
          fact.stages = ['spec']
          fact.limits = [record.limits, '未注明' + missing.join('、') + '，仅供回看原文。'].filter(Boolean).join(' · ')
        }
      }
      const id = reverse && recordId ? factId(owner, source, parsed.data) : factId(source, parsed.data)
      const item = { ...fact, id, original: original ?? JSON.stringify({ ...parsed.data, references: undefined }, null, 2) }
      if (reverse && file && specId && recordId && record.version)
        origins.set(item, { project: owner, file, record: recordId, digest: sha256(JSON.stringify(input)),
          references: references?.length ?? 0, single: parsed.data.clauses.length === 1 })
      links.add(item, owner, recordId, references)
      view.evidence.push(item)
    }
  }
  return complete
}

export const deliveryDirectory = '.yss/spec-evidence'
// Inventory a checkout only when it can supply a manifest. No file bodies
// are opened by this probe. The reader still validates the full set below.
export function hasProjectProof(root: string) {
  try {
    return readdirSync(projectFile(root, deliveryDirectory), { withFileTypes: true })
      .some(file => file.isFile() && file.name.endsWith('.proof.json'))
  } catch { return false }
}

function* deliveryDocuments(project: ModelRow, incomplete?: () => void) {
  // An opt-in export directory in an authorized project, not a crawl of personal material.
  const dir = deliveryDirectory
  let files: string[]
  let root: string
  try {
    root = getRoot(project)
    files = readdirSync(projectFile(root, dir), { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith('.json')).map(f => f.name)
  } catch { return }
  if (files.length > 500) incomplete?.()
  for (const name of files.sort().slice(0, 500)) {
    try {
      const path = dir + '/' + name
      const body = decoder.decode(readLocal(projectFile(root, path), 512 * 1024))
      yield { source: project.name + ' · ' + path, body, file: name }
    } catch { incomplete?.() }
  }
}

export function deliveryFiles(view: SpecReader, project: ModelRow, links: EvidenceReferences,
  proof?: (file: string, body: string) => void, prior?: ReadonlySet<string>) {
  // Readers may still show the readable subset. A partial inventory cannot
  // rule out a later failure and cannot substantiate adoption.
  let complete = true
  for (const { source, body, file } of deliveryDocuments(project, () => { complete = false })) {
    // Earlier exports can legitimately be named *.proof.json. Parse those
    // as normal records too. A manifest itself has no observation or stages.
    if (file.endsWith('.proof.json')) proof?.(file.slice(0, -'.proof.json'.length) + '.json', body)
    if (!statements(view, body, source, true, links, String(project.id), proof ? file : undefined, prior)) complete = false
  }
  return complete
}

function attributable(record: z.infer<typeof statement>) {
  return record.specId && record.version &&
    (record.clauses.length || record.scenario || versionRecord(record.stages, record.kind))
}

// Preserve only fingerprints of records which this reader would accept. A single
// export can serve many specs, and a change to one must not invalidate the others.
export function deliveryIndex(project: ModelRow) {
  const index = new Map<string, { path?: string, digest: string }[]>()
  for (const { source, body } of deliveryDocuments(project)) {
    let raw: unknown
    try { raw = JSON.parse(body) } catch { continue }
    for (const input of Array.isArray(raw) ? raw : [raw]) {
      const parsed = statement.safeParse(input)
      if (!parsed.success || !attributable(parsed.data)) continue
      const id = parsed.data.specId!
      const rows = index.get(id) ?? []
      rows.push({ path: parsed.data.sourcePath, digest: factId(source, parsed.data) })
      index.set(id, rows)
    }
  }
  return index
}

export function readPrimaryEvidence(view: SpecReader, links = new EvidenceReferences()) {
  statements(view, view.text!, view.sourcePath!, false, links, view.projectId!)
  links.resolve()
}

export type CitationObserver = (path: string, digest?: string, prototype?: boolean) => void

/** Keep the source readable, but tell both local and team readers why its materials are incomplete. */
export function readSourceMetadata(view: SpecReader, body: string) {
  if (!/<!--\s*yss-spec\b/.test(body)) return
  let reason = '无法读取 yss-spec 来源块，请核对 JSON 格式和结束标记'
  try {
    const meta = readerMetadata(body)
    if (meta) return meta
    if ((body.match(/<!--\s*yss-spec\b/g)?.length ?? 0) > 1)
      reason = '检测到多个 yss-spec 来源块，未采用其中的资源，请核对并保留一份'
  } catch (error) {
    if (error instanceof z.ZodError) {
      const problem = error.issues[0]
      const field = problem?.path.join('.')
      reason = '规格元数据无法完整读取'
      if (field === 'resources' && problem?.code === 'too_big') reason += '，来源资源最多可列 100 项'
      else if (field) reason += '，请核对 ' + field.replace(/\.(\d+)(?=\.|$)/g, '[$1]')
    }
  }
  if (view.mentions) view.mentionCoverage = 'partial'
  view.notices.push(reason + '。正文仍可阅读，修正来源后再核对版本。')
}

export function citations(view: SpecReader, workbench: Workbench, root: string, links: EvidenceReferences,
  interactionOnly: boolean, observe?: CitationObserver, review?: ReviewReferences) {
  const body = view.text!
  const paths = new Set<string>()
  let meta: ReturnType<typeof specMetadata>
  try {
    meta = readSourceMetadata(view, body)
    if (!observe) readerResources(view, root, meta)
    if (interactionOnly) delete view.attachments
    for (const entry of meta?.resources ?? []) {
      if (entry.targetType === 'local' && entry.target && !entry.target.endsWith('/')) paths.add(entry.target)
    }
  } catch {
    if (view.mentions) view.mentionCoverage = 'partial'
    view.notices.push('规格元数据无法完整读取，正文仍可阅读。')
  }
  const documents = documentLinks(view.sourcePath!, body)
  for (const { path } of documents) {
    if (!path.startsWith('.')) paths.add(path)
  }
  readPrimaryEvidence(view, links)
  if (view.mentions && paths.size > 100) view.mentionCoverage = 'partial'
  if (paths.size > 100) view.notices.push('本次只核对前 100 个本地引用，其余请在原文查看。')
  for (const path of [...paths].slice(0, 100)) {
    if (path === view.sourcePath || path.split('/').some(s => s.startsWith('.'))) continue
    if (interactionOnly && !view.inline?.some(item => item.path === path && item.kind === 'interaction')) continue
    try {
      if (!observe) projectFile(root, path)
      if (/\.(md|markdown|evidence\.json)$/i.test(path)) {
        const original = workbench.document(view.specId, path, { interactionOnly })
        observe?.(path, original.digest)
        if (review && !/(?:^|[-/])spec\.md$/i.test(path) && /\.(?:md|markdown)$/i.test(path))
          review.capture(view, path, original.text, documents, meta?.resources ?? [])
        // An explicitly referenced Wiki baseline is context, never a new
        // observation, sign-off or activation of the historical specification.
        const baselines = meta?.resources?.filter(item => item.kind === 'supplement' && item.usage === 'reference' &&
          item.targetType === 'local' && item.target === path && /(?:^|\/)wiki\/.*\.(?:md|markdown)$/i.test(path))
        if (baselines?.length) {
          if (!observe) {
            const versions = new Set(baselines.map(b => b.version))
            const label = baselines[0].label || documentTitle(original.text) || path
            const declared = new Set(baselines.flatMap(b => b.clauses ?? []))
            const clauses = [...view.frs, ...view.acs].filter(c => declared.has(c.id)).map(c => c.id)
            const limits = versions.size === 1 && versions.has(original.digest) ? '与引用版本一致，仅作变更依据。' :
              '知识库版本有差异或未注明，请先核对原规则。当前稿和采用范围保持不变。'
            view.evidence.push({ id: 'citation:' + factId(path), stages: ['research'], kind: '引用文档',
              title: label, source: path, target: path, clauses, observation: label, version: original.digest, limits })
          }
          continue
        }
        if (!observe && !/(?:^|[-/])spec\.md$/i.test(path) && /\.(?:md|markdown)$/i.test(path)) {
          const label = meta?.resources?.find(row => row.target === path)?.label || documentTitle(original.text) || path
          view.evidence.push({ id: 'citation:' + factId(path), stages: ['research'], kind: '引用文档',
            title: label, source: path, target: path, clauses: [], observation: label, version: sha256(original.text),
            limits: '仅说明正文引用的文档。内容版本按本次读取标识，采用范围以原稿为准。' })
        }
        statements(view, original.text, path, false, links, view.projectId!)
      } else if (observe) {
        const prototype = /\.html?$/i.test(path) && meta?.resources?.some(row =>
          row.targetType === 'local' && row.target === path && row.kind === 'prototype')
        observe(path, undefined, prototype)
      }
    } catch {
      if (view.mentions && /\.(md|markdown)$/i.test(path)) view.mentionCoverage = 'partial'
      review?.unavailable.add(path)
      observe?.(path, 'unreadable')
      if (!view.notices.includes('无法读取引用 · ' + path)) view.notices.push('无法读取引用 · ' + path)
    }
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

// Resolve today's readable source against the same verified scope as the
// Spec detail. A historical decision or a task alone cannot establish adoption.
function adoption(view: SpecReader, workbench: Workbench, spec: ModelRow): SpecReader['adoption'] {
  const { content, sourceDigest, sourceHealth } = workbench.specView(spec, workbench.store.rows('confirmations'))
  if (sourceHealth !== 'available' || sourceDigest !== view.version || content.metadataError ||
      content.ledger.renameAmbiguous || content.ledger.anomalies.length) return { kind: 'unknown' }
  const scope = content.adoptedScope
  if (scope) {
    const visible = new Set([...view.frs, ...view.acs].map(c => c.id))
    const changed = new Set(scope.changed)
    const unavailable = new Set(scope.unavailable)
    return {
      kind: 'partial',
      current: scope.ids.filter(id => visible.has(id) && !changed.has(id) && !unavailable.has(id)),
      changed: scope.ids.filter(id => visible.has(id) && changed.has(id)),
      unavailable: scope.ids.filter(id => visible.has(id) && unavailable.has(id)),
      omitted: scope.ids.filter(id => !visible.has(id)).length,
    }
  }
  if (content.status === 'confirmed' && !content.ledger.frozenLegacyConfirmed) return { kind: 'whole' }
  if (content.blockers.length) return { kind: 'unknown' }
  return { kind: content.confirmations.length ? 'previous' : 'draft' }
}

function readAdoption(view: SpecReader, workbench: Workbench, spec: ModelRow,
  ctx: ReturnType<Workbench['specLedgerContext']>): NonNullable<SpecReader['adoption']> {
  if (ctx.renameChain.ambiguous || ctx.anomalies.length || !view.version) return { kind: 'unknown' }
  if (!ctx.confirmations.length && !ctx.ledger.scopes?.some(e => ctx.renameChain.paths.has(e.specPath)))
    return { kind: 'draft' }
  try { return adoption(view, workbench, spec) ?? { kind: 'unknown' } }
  catch { return { kind: 'unknown' } }
}

// Recommendations only. Keep explicit selection and existing run controls intact.
export function defaultClauses(view: SpecReader, workbench: Workbench) {
  try {
    const spec = workbench.spec(view.specId)
    const root = getRoot(workbench.project(String(spec.projectId)))
    const scope = readAdoption(view, workbench, spec, workbench.specLedgerContext(spec, root))
    if (scope.kind === 'draft' || scope.kind === 'whole') return
    if (scope.kind !== 'partial') return []
    const adopted = new Set(scope.current)
    return view.acs.filter(ac => adopted.has(ac.id) && ac.frRefs?.length &&
      ac.frRefs.every(id => adopted.has(id))).map(ac => ac.id)
  } catch { return [] }
}

function decisions(view: SpecReader, workbench: Workbench, spec: ModelRow, root: string,
  questions: ReturnType<typeof citations>) {
  const ctx = workbench.specLedgerContext(spec, root)
  const { ledger, renameChain, confirmations, responses, anomalies, tamperedQuestionIds, pendingResponseIds } = ctx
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
      const enumerated = scope.split(/[、，,；;\n]/).filter(part => enumeratedScope.test(part))
      const refs = expandClauseReferences(enumerated.join('、'), view.frs.map(c => c.id), view.acs.map(c => c.id))
      answer.clauses = [...view.frs, ...view.acs].filter(c => refs.frIds.includes(c.id) || refs.acIds.includes(c.id)).map(c => c.id)
    }
    view.evidence.push(answer)
  }
  const history = (ledger.scopes ?? []).filter(item => renameChain.paths.has(item.specPath))
  view.adoption = readAdoption(view, workbench, spec, ctx)
  const scopes = history.filter(item =>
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

export function localReader(workbench: Workbench, specId: string, allowed: Set<string>, withEvidence = true, links = new EvidenceReferences(), interactionOnly = false, review?: ReviewReferences) {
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
  view.mentions = []
  view.mentionCoverage = view.text ? 'complete' : 'partial'
  let questions: ReturnType<typeof citations>
  if (view.text) {
    view.evidence.push({ id: 'text:' + view.version, stages: ['spec'], kind: '规格正文',
      source: view.sourcePath!, observation: view.title, version: view.version, clauses: [] })
    questions = citations(view, workbench, getRoot(project), links, interactionOnly, undefined, review)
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
