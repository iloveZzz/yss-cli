import { historyField, newSpec, registrationKey } from './spec-registrations.js'
import { documentTitle, metadataBlock, registrationTitle, withdrawnSpec } from '../domain/spec-governance-helpers.js'
import { acceptedClauses, verifiedScopeHead } from '../application/spec-scope.js'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { confirmationMatchesCaptured, artifactFile, confirmationHistory, capturedPrimary, materialDigest, observedWithArchivedMaterials, type CapturedFile } from './local-artifacts.js'
import { contentQuestion, inspectQuestions, questionView } from '../application/local-questions.js'
import {
  resolveRenameChain,
  type LedgerAnomaly,
  type LedgerConfirmEvent,
  type RenameChainResolution,
} from '../domain/spec-ledger-types.js'
import {
  listPendingLedgerEvents,
  readRepoLedger,
  type LedgerPendingItem,
  type RepoLedgerSnapshot,
} from './spec-ledger.js'
import { checkedReceipt, ledgerEvidence } from './ledger-recovery.js'
import { inside, missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { isDefaultWorkbenchDataDir } from '../../../kernel/instance-registry.js'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import {
  builtPrototypePath, isPrototypeAsset, prototypeDigest, readPrototype, readPrototypeFile, resolvePrototypeEntry,
} from '../application/prototype-files.js'
import { extractJobProjectIds } from '../../../kernel/storage/local-recovery-disposal.js'
import { deleteProjectData } from '../../../kernel/storage/project-deletion.js'
import { listJobRows } from '../../../kernel/storage/job-rows.js'
import { newId, parseJson, type ModelRow, type WorkbenchStore } from '../../../store.js'

const shortText = z.string().trim().min(1).max(200)
const localPath = z.string().min(1).max(4096)
const resourceUsage = z.enum(['confirm', 'reference'])
const resource = z.object({
  kind: z.enum(['supplement', 'prototype', 'interaction', 'other']),
  targetType: z.enum(['local', 'web']),
  label: z.string(),
  target: z.string(),
  usage: resourceUsage.optional(),
  clauses: z.array(shortText).max(500).optional().catch(undefined),
  version: shortText.optional().catch(undefined),
})
const disposition = z.enum(['registered', 'archived', 'removed'])
const actions = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addProject'), rootPath: localPath, name: shortText.nullish() }).strict(),
  z.object({ kind: z.literal('addSpec'), projectId: identifier, sourcePath: localPath }).strict(),
  z.object({ kind: z.literal('updateProject'), projectId: identifier, name: shortText, rootPath: localPath, active: z.boolean() }).strict(),
  z.object({ kind: z.literal('deleteProject'), projectId: identifier }).strict(),
  z.object({ kind: z.literal('setProjectDisposition'), projectId: identifier, disposition }).strict(),
])
const mutation = z.object({
  expectedRevision: z.int().nonnegative(), expectedTarget: z.string().nullish(),
  requestId: identifier, action: z.record(z.string(), z.unknown()),
}).strict()
const sourceResource = resource.extend({ target: z.string().refine(value => !!value.trim()) })
const metadata = z.object({
  schemaVersion: z.literal(1),
  scope: z.string(),
  contentStatus: z.enum(['draft', 'ready']).optional(),
  resources: z.array(sourceResource).max(100).optional(),
  questions: z.array(contentQuestion).max(100)
    .refine(items => new Set(items.map(item => item.id)).size === items.length).optional(),
})

export function specMetadata(text: string) {
  const block = text.match(metadataBlock)
  return block ? metadata.parse(parseJson(block[1])) : undefined
}

// A few historical documents used "research" for a supplementary report. Keep
// that compatibility limited to reading. Registration and approval stay strict.
const readingMetadata = metadata.extend({
  resources: z.array(sourceResource.extend({
    kind: z.preprocess(value => value === 'research' ? 'supplement' : value, resource.shape.kind),
  })).max(100).optional(),
})
export function readerMetadata(text: string): ReturnType<typeof specMetadata> {
  // Never pick the first of several competing sets of attachments.
  if ((text.match(/<!--\s*yss-spec\b/g)?.length ?? 0) > 1) return
  const block = text.match(metadataBlock)
  return block ? readingMetadata.parse(parseJson(block[1])) : undefined
}

// The offline reader also accepts a conventional main document. The
// fallback defines its scope only. It is never a confirmation in itself.
function candidateMetadata(path: string, text: string) {
  const declared = specMetadata(text)
  if (declared || /<!--\s*yss-spec/.test(text) || withdrawnSpec(text)) return declared
  if (path.startsWith('docs/spec/') && /(?:^|[/-])spec\.md$/i.test(path))
    return metadata.parse({ schemaVersion: 1, scope: '完整主文档 ' + path })
}

function ambiguousApproval(context: SpecLedgerContext) {
  const latest = context.confirmations.at(-1)
  return context.renameChain.ambiguous || context.anomalies.length > 0 || !!latest &&
    (context.confirmations.some(e => e.createdAt === latest.createdAt &&
      (e.scope !== latest.scope || (e.normalizedDigest ?? e.artifactDigest) !== (latest.normalizedDigest ?? latest.artifactDigest))) ||
     context.ledger.scopes?.some(e => context.renameChain.paths.has(e.specPath) && e.createdAt === latest.createdAt))
}

function sortedObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedObject)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => [key, sortedObject(child)]))
}

function legacyMutationDigest(action: z.infer<typeof actions>, input: z.infer<typeof mutation>): string {
  if (action.kind === 'addProject') {
    return sha256(JSON.stringify([{ kind: action.kind, rootPath: action.rootPath, name: input.action.name ?? null }, input.expectedTarget ?? null]))
  }
  const payload = action.kind === 'addSpec'
    ? { kind: action.kind, projectId: action.projectId, sourcePath: action.sourcePath }
    : action
  return sha256(JSON.stringify([payload, input.expectedTarget ?? null]))
}

function mutationDigest(action: z.infer<typeof actions>, expectedTarget: string | null | undefined) {
  return sha256(JSON.stringify(sortedObject(expectedTarget == null ? action : [action, expectedTarget])))
}

const finishedJobs = new Set(['completed', 'succeeded', 'failed', 'canceled', 'cancelled', 'interrupted', 'stopped'])

function notFound(message: string): WorkbenchError {
  return new WorkbenchError('NOT_FOUND', message, 404)
}

export function absoluteDirectory(raw: string): string {
  if (!isAbsolute(raw)) throw new WorkbenchError('INVALID_INPUT', '请选择工程的绝对路径。')
  const path = realpathSync(raw)
  if (!lstatSync(path).isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '工程位置不是目录。')
  return path
}

export function getRoot(project: ModelRow): string {
  const root = absoluteDirectory(String(project.rootPath))
  if (resolve(String(project.rootPath)) !== root) {
    throw new WorkbenchError('UNSAFE_PATH', '原工程目录已变更，请重新核对。')
  }
  return root
}

export { projectFile } from '../../../kernel/app-paths.js'

export { documentTitle, registrationTitle, registrationKey, withdrawnSpec }

function markdown(root: string, relative: string) {
  if (!['.md', '.markdown'].includes(extname(relative).toLowerCase())) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台规格须使用 Markdown。')
  }
  const path = projectFile(root, relative)
  const bytes = readLocal(path, 2 * 1024 * 1024)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  return { text, bytes, digest: sha256(bytes), modifiedAt: lstatSync(path).mtime.toISOString() }
}

function projectView(record: ModelRow) {
  try {
    getRoot(record)
    return { record, sourceDirectories: [], available: true, message: null }
  } catch {
    return { record, sourceDirectories: [], available: false, message: '原工程目录不可读，请重新核对。' }
  }
}

export interface MaterialChangeItem {
  target: string
  kind: 'changed' | 'sharedUpdated' | 'dependencyReview' | 'unavailable' | 'historyUnavailable'
  reason: string
  confirmedDigest: string | null
  observedDigest: string | null
}

interface SpecLedgerContext {
  ledger: RepoLedgerSnapshot
  renameChain: RenameChainResolution
  confirmations: ModelRow[]
  ledgerConfirmations: LedgerConfirmEvent[]
  responses: ModelRow[]
  anomalies: LedgerAnomaly[]
  tamperedQuestionIds: Set<string>
  pendingEvents: LedgerPendingItem[]
  pendingResponseIds: Set<string>
}

function resolvedResources(spec: ModelRow, metadata: ReturnType<typeof specMetadata>, root?: string, authorize?: (path:string)=>void) {
  const knownTargets = new Set(z.array(z.string()).parse(spec.sourceResourceTargets ?? []))
  const personal = z.array(resource).parse(spec.resources ?? [])
    .filter(record => !knownTargets.has(`${record.targetType}:${record.target}`))
  const declared = metadata ? metadata.resources ?? [] : z.array(resource).parse(spec.inferredResources ?? [])
  const resolved = new Map<string, z.infer<typeof resource>>()
  const explicitReferenceTargets = new Set<string>()

  for (const record of [...personal, ...declared]) {
    let target = record.target
    if (record.targetType === 'local' && record.usage !== 'reference') authorize?.(target)
    if (root && record.usage !== 'reference' && record.targetType === 'local' && record.kind === 'prototype' && builtPrototypePath(target)) {
      try { target = resolvePrototypeEntry(root, target, authorize).path } catch { /* Preserve the link and report its health. */ }
    }
    const key = `${record.targetType}:${target}`
    if (record.usage === 'reference') {
      explicitReferenceTargets.add(key)
      explicitReferenceTargets.add(`${record.targetType}:${record.target}`)
    }
    resolved.set(key, { ...record, target })
  }

  const sourcePath = String(spec.sourcePath)
  const conventional = sourcePath.match(/(?:^|\/)([^/]+)\/\1-spec\.md$/)
  if (root && conventional) {
    const key = conventional[1]
    if (![...resolved.values()].some(record => record.kind === 'interaction')) {
      const target = sourcePath.slice(0, -'-spec.md'.length) + '-interaction.md'
      authorize?.(target)
      try {
        if (!resolved.has('local:' + target) && !explicitReferenceTargets.has('local:' + target) && !specMetadata(markdown(root, target).text)) {
          resolved.set('local:' + target, { kind: 'interaction', targetType: 'local', target, label: '交互说明' })
        }
      } catch { /* An optional convention does not register an absent or invalid document. */ }
    }
    if (![...resolved.values()].some(record => record.kind === 'prototype')) {
      const directory = `prototypes/${key}`
      const source = directory + '/index.html'
      authorize?.(source)
      authorize?.(directory + '/dist/index.html')
      try {
        const { path: target } = resolvePrototypeEntry(root, directory + '/dist/index.html')
        if (!resolved.has('local:' + target) && !explicitReferenceTargets.has('local:' + target) && !explicitReferenceTargets.has('local:' + source)) {
          resolved.set('local:' + target, { kind: 'prototype', targetType: 'local', target, label: '高保真交互原型' })
        }
      } catch {
        try {
          if (!resolved.has('local:' + source) && !explicitReferenceTargets.has('local:' + source) && lstatSync(projectFile(root, source)).isFile()) {
            resolved.set('local:' + source, { kind: 'prototype', targetType: 'local', target: source, label: '高保真交互原型' })
          }
        } catch { /* There is no conventional prototype entry. */ }
      }
    }
  }
  return resolved
}

export function captureMaterials(root: string, spec: ModelRow, source: Pick<ReturnType<typeof markdown>, 'bytes' | 'digest'>,
  meta: z.infer<typeof metadata>, scope: string, authorize?: (path:string)=>void) {
  const sourcePath = String(spec.sourcePath)
  const primary = Buffer.from(source.bytes)
  const primaryFile = artifactFile(sourcePath, source.digest, 'spec', primary)
  const files = new Map([[sourcePath, primaryFile]])
  const inputs = [{ path: sourcePath, sha256: primaryFile.sha256 }]
  const normalizedInputs = [{ path: sourcePath, sha256: primaryFile.isText && primaryFile.normalizedSha256 ? primaryFile.normalizedSha256 : primaryFile.sha256 }]
  let totalBytes = primary.length
  const maxBytes = 48 * 1024 * 1024
  for (const item of resolvedResources(spec, meta, root, authorize).values()) {
    // FR-02 & Q9: Explicit reference resources (both local and web) are excluded from confirmation digest.
    if (item.usage === 'reference') continue
    if (item.targetType !== 'local') {
      throw new WorkbenchError('NOT_READY', `${item.label}：外部资料需要关联本地快照。`, 409)
    }
    if (item.target === sourcePath) {
      throw new WorkbenchError('NOT_READY', `${item.label}：主规格已纳入本轮确认范围。`, 409)
    }
    try {
      let captured: CapturedFile[]
      if (item.kind === 'prototype') {
        const bundle = readPrototype(root, item.target, maxBytes, authorize)
        captured = [...bundle.files].map(([path, bytes]) => artifactFile(path, sha256(bytes), item.kind, bytes))
        inputs.push({ path: bundle.entry, sha256: prototypeDigest(captured) })
        normalizedInputs.push({
          path: bundle.entry,
          sha256: prototypeDigest(captured.map(f => ({
            path: f.path,
            sha256: f.isText && f.normalizedSha256 ? f.normalizedSha256 : f.sha256,
          }))),
        })
      } else {
        const bytes = readLocal(projectFile(root, item.target), 16 * 1024 * 1024)
        const fileEntry = artifactFile(item.target, sha256(bytes), item.kind, bytes)
        captured = [fileEntry]
        inputs.push({ path: fileEntry.path, sha256: fileEntry.sha256 })
        normalizedInputs.push({
          path: fileEntry.path,
          sha256: fileEntry.isText && fileEntry.normalizedSha256 ? fileEntry.normalizedSha256 : fileEntry.sha256,
        })
      }
      for (const file of captured) {
        const prior = files.get(file.path)
        if (prior && prior.sha256 !== file.sha256) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '材料在读取时发生变化，请重新读取。', 409)
        }
        if (prior?.kind === 'prototype') continue
        if (!prior) totalBytes += file.size
        if (totalBytes > maxBytes) throw new WorkbenchError('INVALID_INPUT', '规格材料超过可保存的范围。', 413)
        files.set(file.path, file)
      }
    } catch (cause) {
      if (cause instanceof WorkbenchError) {
        throw new WorkbenchError(cause.code, `${item.label}：${cause.message}`, cause.status)
      }
      const reason = missing(cause) ? '关联文件缺失。' : '关联文件不可读。'
      throw new WorkbenchError('NOT_READY', `${item.label}：${reason}`, 409)
    }
  }
  const byPath = (left: { path: string }, right: { path: string }) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))
  inputs.sort(byPath)
  normalizedInputs.sort(byPath)
  return {
    scope,
    digest: materialDigest(scope, inputs),
    normalizedDigest: materialDigest(scope, normalizedInputs),
    inputs,
    files: [...files.values()].sort(byPath),
  }
}



// A conventional source may still exist, or be restored later. Only explicit registration
// should put it back in the catalog. Keep the exclusion scoped to this project and path.
export class Workbench {
  constructor(readonly store: WorkbenchStore) {}

  project(id: string): ModelRow {
    const record = this.store.find('projects', id)
    if (!record) throw notFound('工程未登记。')
    return record
  }

  projectDirectoryStatus(id: string) {
    const { record, available, message } = projectView(this.project(id))
    return { rootPath: record.rootPath, available, message }
  }

  spec(id: string): ModelRow {
    const record = this.store.find('specs', id)
    if (!record) throw notFound('规格未登记。')
    return record
  }

  catalog() {
    return {
      revision: this.store.revision(), readAt: new Date().toISOString(),
      projects: this.store.rows('projects'), specs: this.store.rows('specs'),
      savedViews: this.store.rows('saved_views'),
    }
  }

  specLedgerContext(
    spec: ModelRow,
    root?: string,
    localConfirmations?: ModelRow[],
    ledgerCache?: Map<string, RepoLedgerSnapshot>,
  ): SpecLedgerContext {
    const specId = String(spec.id)
    const sourcePath = String(spec.sourcePath)
    const pendingEvents = listPendingLedgerEvents(this.store, specId)
    const pendingResponseIds = new Set(
      pendingEvents
        .filter(item => !item.event || item.event.kind === 'questionDecision')
        .map(item => item.id),
    )

    const ownLocalConfirmations: ModelRow[] = (localConfirmations ?? this.store.rows('confirmations'))
      .filter(item => item.specId === specId)
      .map(item => ({ ...item, _source: 'local' }))
    const ownLocalResponses: ModelRow[] = this.store.questionResponses(specId)
      .map(item => ({ ...item, _source: 'local' }))

    if (!root) {
      return {
        ledger: {
          confirmations: [], decisions: [], renames: [], anomalies: [],
          tamperedIds: new Set(), tamperedQuestionKeys: new Set(), tamperedConfirmSpecPaths: new Set(),
        },
        renameChain: { paths: new Set([sourcePath]), ambiguous: false },
        confirmations: ownLocalConfirmations,
        ledgerConfirmations: [],
        responses: ownLocalResponses,
        anomalies: [],
        tamperedQuestionIds: new Set(),
        pendingEvents,
        pendingResponseIds,
      }
    }

    let ledger = ledgerCache?.get(root)
    if (!ledger) {
      ledger = readRepoLedger(root)
      ledgerCache?.set(root, ledger)
    }
    const registeredPaths = new Set(
      this.store.rows('specs')
        .filter(row => row.projectId === spec.projectId)
        .map(row => String(row.sourcePath)),
    )
    const renameChain = resolveRenameChain(sourcePath, ledger.renames, registeredPaths)
    const matchedPaths = renameChain.paths

    const matchedLedgerConfirmations = ledger.confirmations.filter(item => matchedPaths.has(item.specPath))
    const history = confirmationHistory(specId, ownLocalConfirmations, matchedLedgerConfirmations, ledger.tamperedIds,
      (ledger.scopes ?? []).filter(s=>matchedPaths.has(s.specPath)).map(s=>s.createdAt))

    const responseById = new Map<string, ModelRow>()
    for (const row of ownLocalResponses) {
      if (ledger.tamperedIds.has(String(row.id))) continue
      responseById.set(String(row.id), row)
    }
    for (const item of ledger.decisions) {
      if (!matchedPaths.has(item.specPath)) continue
      const existing = responseById.get(item.id)
      responseById.set(item.id, {
        ...(existing ?? {}),
        id: item.id,
        specId,
        questionId: item.questionId,
        questionDigest: item.questionDigest,
        kind: item.responseKind,
        answer: item.answer,
        reason: item.reason,
        impact: item.impact,
        excludedScope: item.excludedScope,
        reviewAt: item.reviewAt,
        reviewWhen: item.reviewWhen,
        reviewUtcOffsetMinutes: item.reviewUtcOffsetMinutes,
        parentIds: item.parentIds,
        actor: item.actor,
        ...(item.origin ? {origin:item.origin} : {}),
        createdAt: item.createdAt,
        _source: existing ? 'both' : 'ledger',
      })
    }
    const mergedResponses = [...responseById.values()].sort((a, b) =>
      String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
      String(a.id ?? '').localeCompare(String(b.id ?? '')))

    const tamperedQuestionIds = new Set<string>()
    for (const key of ledger.tamperedQuestionKeys) {
      const sep = key.lastIndexOf('::')
      if (sep < 0) continue
      const pathPart = key.slice(0, sep)
      const qId = key.slice(sep + 2)
      if (matchedPaths.has(pathPart)) tamperedQuestionIds.add(qId)
    }

    const anomalies = ledger.anomalies.filter(item => !item.specPath || matchedPaths.has(item.specPath))
    return {
      ledger,
      renameChain,
      confirmations: history,
      ledgerConfirmations: matchedLedgerConfirmations,
      responses: mergedResponses,
      anomalies,
      tamperedQuestionIds,
      pendingEvents,
      pendingResponseIds,
    }
  }

  source(id: string) {
    const spec = this.spec(id)
    const project = this.project(String(spec.projectId))
    const sourcePath = String(spec.sourcePath)
    const md = markdown(getRoot(project), sourcePath)
    return { specId: id, sourcePath, text: md.text, digest: md.digest, modifiedAt: md.modifiedAt, readAt: new Date().toISOString() }
  }

  resolveSpecBySource(rootInput: string, sourceInput: string) {
    if (!isAbsolute(rootInput)) {
      throw new WorkbenchError('INVALID_INPUT', '请选择工程的绝对路径。')
    }
    const rootPath = absoluteDirectory(rootInput)
    if (inside(rootPath, this.store.directory)) {
      throw new WorkbenchError('UNSAFE_PATH', '工程目录不能包含工作台数据目录。')
    }
    const normalizedRel = sourceInput.replace(/\\/g, '/')
    if (
      !normalizedRel ||
      normalizedRel.startsWith('/') ||
      normalizedRel.includes(':') ||
      normalizedRel.includes('\0') ||
      normalizedRel.split('/').some(part => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')
    ) {
      throw new WorkbenchError('UNSAFE_PATH', '主规格路径须为登记工程内的安全相对路径。')
    }
    // 校验已存在路径段无符号链接（允许目标文件本身已被删除，以便继续诊断 sourceHealth: missing）
    let cur = rootPath
    for (const part of normalizedRel.split('/')) {
      cur = resolve(cur, part)
      try {
        const st = lstatSync(cur)
        if (st.isSymbolicLink()) {
          throw new WorkbenchError('UNSAFE_PATH', '主规格路径不允许包含符号链接。')
        }
      } catch (error) {
        if (error instanceof WorkbenchError) throw error
        if (!missing(error)) throw error
        break
      }
    }
    const project = this.store.rows('projects').find(row => String(row.rootPath) === rootPath)
    if (!project) {
      return { found: false as const, projectFound: false, rootPath, sourcePath: normalizedRel }
    }
    const targetKey = normalizedRel.normalize('NFC').toLowerCase()
    const spec = this.store.rows('specs').find(
      row => row.projectId === project.id && String(row.sourcePath).normalize('NFC').toLowerCase() === targetKey,
    )
    if (!spec) {
      return {
        found: false as const,
        projectFound: true,
        projectId: String(project.id),
        projectActive: project.active === true,
        rootPath,
        sourcePath: normalizedRel,
      }
    }
    return {
      found: true as const,
      specId: String(spec.id),
      projectId: String(project.id),
      projectActive: project.active === true,
      specActive: spec.active === true,
      rootPath,
      sourcePath: String(spec.sourcePath),
      title: String(spec.title ?? ''),
    }
  }

  instanceSummary() {
    const projects = this.store.rows('projects').map(row => ({
      id: String(row.id),
      rootPath: String(row.rootPath),
      active: row.active === true,
    }))
    const specs = this.store.rows('specs').map(row => ({
      id: String(row.id),
      projectId: String(row.projectId),
      sourcePath: String(row.sourcePath),
      active: row.active === true,
    }))
    return {
      dataDir: this.store.directory,
      databaseId: this.store.databaseId,
      isDefault: isDefaultWorkbenchDataDir(this.store.directory),
      projectCount: projects.filter(p => p.active).length,
      specCount: specs.filter(s => s.active).length,
      projects,
      specs,
    }
  }

  document(id: string, sourcePath: string, options?: { interactionOnly: boolean }) {
    const spec = this.spec(id)
    const project = this.project(String(spec.projectId))
    const root = getRoot(project)
    if (inside(root, this.store.directory) || sourcePath.split('/').some(part => part.startsWith('.')) ||
        !/\.(md|markdown|evidence\.json)$/i.test(sourcePath)) {
      throw new WorkbenchError('UNSAFE_PATH', '无法在该位置读取规格文档。', 403)
    }
    if (options?.interactionOnly) {
      const source = markdown(root, String(spec.sourcePath))
      const linked = resolvedResources(spec, readerMetadata(source.text), root).get('local:' + sourcePath)
      if (linked?.kind !== 'interaction') throw notFound('目标文档不可读。')
    }
    const bytes = readLocal(projectFile(root, sourcePath), 2 * 1024 * 1024)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '关联文档须使用 UTF-8 文本。', 422)
    }
    if (text.includes('\0')) throw new WorkbenchError('UNSUPPORTED_FORMAT', '关联文档须使用 UTF-8 文本。', 422)
    getRoot(project)
    return { specId: id, sourcePath, text, digest: sha256(bytes), readAt: new Date().toISOString() }
  }

  previewPrototype(id: string, requested: string) {
    const spec = this.spec(id)
    const root = getRoot(this.project(String(spec.projectId)))
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const source = markdown(root, String(spec.sourcePath))
    const resources = resolvedResources(spec, specMetadata(source.text), root)
    const linked = (path: string) => resources.get('local:' + path)?.kind === 'prototype'
    const registered = resources.get('local:' + requested)
    if (registered?.kind === 'prototype' && registered.usage === 'reference' &&
        /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(requested) && isPrototypeAsset(requested, requested)) {
      // A still grants access only to its own bytes, never its siblings.
      return { entry: requested, files: new Map([[requested, readPrototypeFile(root, requested)]]) }
    }
    if (linked(requested)) return readPrototype(root, requested)
    const built = builtPrototypePath(requested)
    if (built && linked(built) && resolvePrototypeEntry(root, requested).path === built) {
      return readPrototype(root, built)
    }
    throw notFound('只能预览此规格已关联的本地原型。')
  }

  latestArtifactFile(spec: ModelRow, root: string, path: string) {
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const sourcePath = String(spec.sourcePath)
    const source = markdown(root, sourcePath)
    if (path === sourcePath) return artifactFile(path, source.digest, 'spec', Buffer.from(source.bytes))
    const resources = resolvedResources(spec, specMetadata(source.text), root)
    const registered = resources.get('local:' + path)
    if (registered && registered.kind !== 'prototype') {
      const bytes = readLocal(projectFile(root, path), 16 * 1024 * 1024)
      return artifactFile(path, sha256(bytes), registered.kind, bytes)
    }
    for (const record of resources.values()) {
      if (record.kind !== 'prototype' || record.targetType !== 'local') continue
      const { path: entry } = resolvePrototypeEntry(root, record.target)
      if (!isPrototypeAsset(entry, path)) continue
      const bytes = readPrototypeFile(root, path)
      return artifactFile(path, sha256(bytes), 'prototype', bytes)
    }
    throw notFound('当前规格没有可直接读取的关联文件。')
  }

  captureVersion(spec: ModelRow, root: string) {
    return this.captureSpecVersion(spec, root)
  }

  observeArchivedVersion(spec: ModelRow, root: string) {
    const review = this.store.extensionById('specMaterialReview', String(spec.id))
    const saved = z.object({ observedSources: digest, input: z.object({ specId: z.string(),
      bindings: z.array(z.unknown()).nullish() }), adopted: z.record(z.string(), z.object({ digest,
      confirmationId: identifier.nullish(), binding: digest.nullish(),
    })), }).safeParse(review)
    if (review && (!saved.success || saved.data.input.specId !== spec.id || saved.data.input.bindings?.length ||
        Object.values(saved.data.adopted).some(item => item.binding))) return
    const captured = this.captureSpecVersion(spec, root, undefined, 'archive')
    const source = captured.files.find(file => file.kind === 'spec')
    if (!source) return
    const history = this.store.rows('confirmations').filter(item => item.specId === spec.id && item.scope === captured.scope)
    let observed = captured.digest
    if (!history.some(item => item.artifactDigest === observed) && history.length && (!saved.success || observed !== saved.data.observedSources)) {
      const archived = observedWithArchivedMaterials(this.store, history.at(-1)!, captured, saved.success ? saved.data.adopted : {})
      if (saved.success && !archived) return
      observed = archived ?? observed
    }
    return { scope: captured.scope, digest: observed, normalizedDigest: captured.normalizedDigest, text: source.bytes.toString('utf8') }
  }

  private captureSpecVersion(spec: ModelRow, root: string, observed?: {
    source: ReturnType<typeof markdown>
    meta: z.infer<typeof metadata>
    questionReview: ReturnType<typeof inspectQuestions>
  }, _mode: 'candidate' | 'archive' = 'candidate', authorize?: (path: string) => void, ledger?: SpecLedgerContext) {
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const sourcePath = String(spec.sourcePath)
    authorize?.(sourcePath)
    const source = observed?.source ?? markdown(root, sourcePath)
    const meta = observed?.meta ?? candidateMetadata(sourcePath, source.text)
    if (!meta || !meta.scope.trim() || meta.scope.length > 16384 || meta.contentStatus === 'draft' || withdrawnSpec(source.text) ||
        (source.text.match(/<!--\s*yss-spec/g)?.length ?? 0) > 1) {
      throw new WorkbenchError('NOT_READY', '主规格仍为草稿或没有可核对的唯一确认范围。', 409)
    }
    const personalResources = z.array(resource).safeParse(spec.resources ?? [])
    if (
      meta.resources?.some(item => item.targetType === 'local' && item.target === sourcePath && item.usage === 'reference') ||
      (personalResources.success && personalResources.data.some(item => item.targetType === 'local' && item.target === sourcePath && item.usage === 'reference'))
    ) {
      throw new WorkbenchError('INVALID_INPUT', '主规格正文不可声明为参考资料。', 400)
    }
    const ledgerCtx = observed ? undefined : ledger ?? this.specLedgerContext(spec, root)
    const { scope, blockers } = observed?.questionReview ??
      inspectQuestions(meta.scope, meta.questions ?? [], ledgerCtx?.responses ?? this.store.questionResponses(String(spec.id)), {
        tamperedQuestionIds: ledgerCtx?.tamperedQuestionIds,
        pendingLedgerResponseIds: ledgerCtx?.pendingResponseIds,
      })
    if (blockers.length) throw new WorkbenchError('NOT_READY', blockers.join('\n'), 409)
    return captureMaterials(root, spec, source, meta, scope, authorize)
  }

  capturedPrimary(specId: string, version: string, digest: string) {
    return capturedPrimary(this.store, specId, version, digest)
  }

  adoptedVersion(spec: ModelRow, root: string): string {
    return this.adoptedMaterials(spec, root).version
  }

  private adoptedMaterials(spec: ModelRow, root: string, authorize?: (path: string) => void,
      ledgerCtx = this.specLedgerContext(spec, root)) {
    const captured = this.captureSpecVersion(spec, root, undefined, 'candidate', authorize, ledgerCtx)
    const sourcePath = String(spec.sourcePath)
    const confirmation = ledgerCtx.confirmations.at(-1)
    if (ambiguousApproval(ledgerCtx) || verifiedScopeHead((ledgerCtx.ledger.scopes ?? []).filter(e =>
      ledgerCtx.renameChain.paths.has(e.specPath)), confirmation, false))
      throw new WorkbenchError('CONFLICT', '存在条款级采用或版本归属冲突，请核对本次适用范围。', 409)
    if (!confirmation || !confirmationMatchesCaptured(confirmation, captured.scope, captured, sourcePath)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '当前资料与原采用版本不一致，请先独立核对。', 409)
    }
    return { captured, version: String(confirmation.artifactDigest), ledgerCtx, confirmation }
  }

  /** Resolve an existing decision for delivery. A selected scope does not
   * adopt unrelated paragraphs or newly added prototype files. */
  deliveryMaterials(spec: ModelRow, root: string, authorize: (path: string) => void, optional: boolean) {
    const sourcePath = String(spec.sourcePath)
    authorize(sourcePath)
    const ledger = this.specLedgerContext(spec, root)
    const scopes = (ledger.ledger.scopes ?? []).filter(e => ledger.renameChain.paths.has(e.specPath))
    const full = ledger.confirmations.at(-1)
    if (ambiguousApproval(ledger))
      throw new WorkbenchError('CONFLICT', '存在多份采用版本或资料归属冲突，请核对该规格。', 409)
    const head = verifiedScopeHead(scopes, full, false)
    if (!head) {
      if (optional && !full) return
      const { captured, ledgerCtx, confirmation, version } = this.adoptedMaterials(spec, root, authorize, ledger)
      const bytes = captured.files.find(f => f.kind === 'spec')?.bytes
      if (!bytes) throw new WorkbenchError('NOT_READY', '无法核对规格原件。', 409)
      const versions = ledgerCtx.confirmations.filter(row => row.scope === captured.scope && row.artifactDigest)
      const materials = captured.inputs.map(input => ({
        kind: captured.files.find(file => file.path === input.path)?.kind ?? 'other', digest: input.sha256,
      }))
      return { text: bytes.toString('utf8'), scope: captured.scope, version, materials, ledgerCtx,
        edition: versions.findIndex(row => row.id === confirmation.id) + 1 || undefined,
        decision: String(confirmation.id), parts: undefined }
    }
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const source = markdown(root, sourcePath)
    const meta = candidateMetadata(sourcePath, source.text)
    if (!meta?.scope.trim() || meta.scope.length > 16384 || meta.contentStatus === 'draft' || (source.text.match(/<!--\s*yss-spec/g)?.length ?? 0) > 1)
      throw new WorkbenchError('NOT_READY', '主规格状态或确认范围已变化。', 409)
    const { blockers } = inspectQuestions(meta.scope, meta.questions ?? [], ledger.responses, {
      tamperedQuestionIds: ledger.tamperedQuestionIds, pendingLedgerResponseIds: ledger.pendingResponseIds,
    })
    if (blockers.length) throw new WorkbenchError('NOT_READY', blockers.join('\n'), 409)
    for (const m of head.materials) {
      authorize(m.path)
      for (const input of m.inputs) authorize(input.path)
    }
    // Freeze the already-authorized ledger and source while checking hashes.
    const selected = acceptedClauses({
      store: this.store, project: () => this.project(String(spec.projectId)), source: () => source,
      specLedgerContext: () => ledger,
    }, spec, head.version)
    const parts = new Set(head.parts.map(part => part.id))
    const changed = selected?.changed.filter(id => parts.has(id)) ?? []
    if (!selected || selected.unavailable.length || changed.length)
      throw new WorkbenchError('CONCURRENT_CHANGE', '已采用条款或关联材料需核对：' +
        [...new Set([...changed, ...selected?.unavailable ?? []])].join('、'), 409)
    return { text: source.text, scope: selected.scope, version: head.version, parts, ledgerCtx: ledger,
      edition: undefined, decision: head.id, materials: [{ kind: 'spec', digest: selected.sourceDigest },
        ...head.materials.map(m => ({ kind: 'adopted', digest: m.key }))] }
  }

  specView(record: ModelRow, confirmations: ModelRow[], ledgerCache?: Map<string, RepoLedgerSnapshot>) {
    const specId = String(record.id)
    let root: string | undefined
    let sourceHealth = 'available'
    let sourceMessage: string | null = null
    let sourceDigest: string | undefined
    let sourceTitle: string | undefined
    let sourceModifiedAt: string | null = null
    const blockers: string[] = []
    const materialChanges: MaterialChangeItem[] = []
    let canConfirm = false
    let scope = ''
    let status = 'unmarked'
    let metadataError: string | null = null
    let meta: ReturnType<typeof specMetadata>
    let questions: ReturnType<typeof questionView>[] = []
    let currentDigest: string | null = null
    let observedNormalizedDigest: string | null = null
    let confirmedVersion: ModelRow | undefined
    let frozenLegacyConfirmed = false
    let capturedForExport: ReturnType<Workbench['captureSpecVersion']> | undefined

    try {
      root = getRoot(this.project(String(record.projectId)))
    } catch {
      root = undefined
    }
    const availableRoot = root && !inside(root, this.store.directory) ? root : undefined
    const ledgerCtx = this.specLedgerContext(record, availableRoot, confirmations, ledgerCache)
    const historical = ledgerCtx.confirmations

    try {
      if (!root) root = getRoot(this.project(String(record.projectId)))
      const source = markdown(root, String(record.sourcePath))
      sourceModifiedAt = source.modifiedAt
      sourceDigest = source.digest
      sourceTitle = documentTitle(source.text)
      if (withdrawnSpec(source.text)) sourceMessage = '主规格已移出，请核对去向。原登记和历史已保留。'
      const block = source.text.match(metadataBlock)
      if (block || /<!--\s*yss-spec/.test(source.text) || candidateMetadata(String(record.sourcePath), source.text)) {
        try {
          meta = candidateMetadata(String(record.sourcePath), source.text)
          if (!meta) throw new Error('invalid spec metadata')
          const personalRes = z.array(resource).safeParse(record.resources ?? [])
          if (
            meta.resources?.some(item => item.targetType === 'local' && item.target === String(record.sourcePath) && item.usage === 'reference') ||
            (personalRes.success && personalRes.data.some(item => item.targetType === 'local' && item.target === String(record.sourcePath) && item.usage === 'reference'))
          ) {
            metadataError = '主规格正文不可声明为参考资料。'
          } else {
            const questionReview = inspectQuestions(meta.scope, meta.questions ?? [], ledgerCtx.responses, {
              tamperedQuestionIds: ledgerCtx.tamperedQuestionIds,
              pendingLedgerResponseIds: ledgerCtx.pendingResponseIds,
            })
            scope = questionReview.scope
            questions = questionReview.questions
            blockers.push(...questionReview.blockers)
            status = meta.contentStatus ? 'draft' : 'unmarked'
            if (meta.contentStatus !== 'draft' && (meta.contentStatus === 'ready' || historical.length) && !blockers.length) {
              try {
                const captured = this.captureSpecVersion(record, root, { source, meta, questionReview })
                capturedForExport = captured
                currentDigest = captured.digest
                observedNormalizedDigest = captured.normalizedDigest
                const matched = historical.at(-1)
                if (ambiguousApproval(ledgerCtx)) throw new WorkbenchError('CONFLICT', '账本或更名归属待核实，保留原采用依据。', 409)
                if (matched && confirmationMatchesCaptured(matched, scope, captured, String(record.sourcePath))) {
                  status = 'confirmed'
                  confirmedVersion = matched
                } else {
                  const legacyReview = this.store.extensionById('specMaterialReview', specId)
                  let recoveredByFrozen = false
                  if (legacyReview) {
                    try {
                      const archived = this.observeArchivedVersion(record, root)
                      const archivedMatch = archived
                        ? historical.slice(-1).find(item => item.scope === archived.scope && item.artifactDigest === archived.digest)
                        : undefined
                      if (archivedMatch) {
                        status = 'confirmed'
                        confirmedVersion = archivedMatch
                        frozenLegacyConfirmed = true
                        recoveredByFrozen = true
                        materialChanges.push({
                          target: String(record.sourcePath),
                          kind: 'sharedUpdated',
                          reason: '沿用历史冻结材料快照',
                          confirmedDigest: String(archivedMatch.artifactDigest),
                          observedDigest: currentDigest,
                        })
                      } else {
                        const reviewInput = (legacyReview.input ?? {}) as Record<string, unknown>
                        const adoptedObj = (legacyReview.adopted ?? {}) as Record<string, { binding?: unknown }>
                        const hasBindings = Array.isArray(reviewInput.bindings) && reviewInput.bindings.length > 0
                        const hasAdoptedBinding = Object.values(adoptedObj).some(item => item && item.binding != null)
                        const reviewSchemaValid = z.object({
                          observedSources: digest,
                          input: z.object({ specId: z.string() }),
                        }).safeParse(legacyReview).success
                        const latestLocal = [...historical].reverse().find(item => item._source !== 'ledger') ?? historical.at(-1)
                        const rawSnap = latestLocal ? this.store.extensionById('confirmationSnapshot', String(latestLocal.id)) : null
                        const snapValid = Boolean(rawSnap && Array.isArray(rawSnap.files) && Array.isArray(rawSnap.materials))
                        const reason = hasBindings || hasAdoptedBinding
                          ? '原历史冻结基线包含条款级绑定无法核对，核对当前最新材料后可直接确认新版以解除旧锁定。'
                          : !reviewSchemaValid
                            ? '原历史材料核实记录格式损坏无法核对，核对当前最新材料后可直接确认新版以解除旧锁定。'
                            : !rawSnap
                              ? '原历史冻结快照缺失无法核对，核对当前最新材料后可直接确认新版以解除旧锁定。'
                              : !snapValid
                                ? '原历史冻结快照内容不完整无法核对，核对当前最新材料后可直接确认新版以解除旧锁定。'
                                : null
                        if (reason) {
                          materialChanges.push({
                            target: String(record.sourcePath),
                            kind: 'historyUnavailable',
                            reason,
                            confirmedDigest: latestLocal ? String(latestLocal.artifactDigest) : null,
                            observedDigest: currentDigest,
                          })
                        }
                      }
                    } catch {
                      const latestLocal = historical.at(-1)
                      materialChanges.push({
                        target: String(record.sourcePath),
                        kind: 'historyUnavailable',
                        reason: '原历史冻结基线无法核对，核对当前最新材料后可直接确认新版以解除旧锁定。',
                        confirmedDigest: latestLocal ? String(latestLocal.artifactDigest) : null,
                        observedDigest: currentDigest,
                      })
                    }
                  }
                  if (!recoveredByFrozen && meta.contentStatus === 'ready') {
                    status = 'ready'
                    canConfirm = record.active === true && this.project(String(record.projectId)).active === true
                  }
                }
              } catch (cause) {
                blockers.push(cause instanceof WorkbenchError ? cause.message : '当前来源或关联材料的采用状态待核对。')
              }
            }
          }
        } catch {
          metadataError = '规格元数据无法核对（含非法用途属性或格式错误）。'
        }
      }
    } catch (error) {
      // An unmounted or moved project is not evidence that its Spec was removed.
      sourceHealth = root && missing(error) ? 'missing' : 'unreadable'
      sourceMessage = !root ? '工程目录不可访问，请核对工程路径。'
        : sourceHealth === 'missing' ? '未找到 Spec 主文件，已保存的登记和历史仍可查看。'
        : '规格来源不可读，已保存的登记和历史仍可查看。'
    }

    const resources = Array.from(resolvedResources(record, meta, availableRoot).values(), resRecord => {
      if (resRecord.targetType === 'web') return { record: resRecord, health: 'external', message: null }
      try {
        if (!availableRoot) throw new Error()
        if (resRecord.kind === 'prototype') resolvePrototypeEntry(availableRoot, resRecord.target)
        else if (!lstatSync(projectFile(availableRoot, resRecord.target)).isFile()) throw new Error()
        return { record: resRecord, health: 'available', message: null }
      } catch (cause) {
        const health = missing(cause) ? 'missing'
          : cause instanceof WorkbenchError && cause.code === 'UNSUPPORTED_FORMAT' ? 'unsupported' : 'unreadable'
        return { record: resRecord, health, message: cause instanceof WorkbenchError ? cause.message : '关联文件待核对。' }
      }
    })

    // FR-02: Missing/unreadable reference resources keep health warnings in resources[],
    // but do NOT produce a spec-level sourceProblem that degrades confirmed status.
    const problem = resources.find(item =>
      item.record.usage !== 'reference' && item.health !== 'available' && item.health !== 'external')
    const sourceFailure = sourceMessage ?? metadataError
    const sourceProblem = sourceFailure
      ? { message: sourceFailure }
      : problem ? { message: problem.message!, resourcePath: problem.record.target } : undefined

    // Minor #1: Deduplicate legacy local raw-byte confirmation against equivalent ledger confirmation matching current capture
    let displayConfirmations = historical
    if (capturedForExport) {
      const matchedLedger = historical.slice(-1).find(item =>
        (item._source === 'ledger' || item._source === 'both') &&
        confirmationMatchesCaptured(item, scope, capturedForExport!, String(record.sourcePath)))
      if (matchedLedger) {
        displayConfirmations = historical.filter(item =>
          item === matchedLedger ||
          !(item._source === 'local' && !item.normalizedDigest &&
            confirmationMatchesCaptured(item, scope, capturedForExport!, String(record.sourcePath))))
      }
    }

    // The on-disk candidate is independent of the adopted snapshot. A digest
    // change alone carries no request to replace the current scope.
    let adoptedScope: {scope:string,digest:string,ids:string[],unavailable:string[],changed:string[]}|undefined
    if (ledgerCtx.ledger.scopes?.some(e=>ledgerCtx.renameChain.paths.has(e.specPath))) {
      try {
        const accepted=acceptedClauses({
          store: this.store, project: id => this.project(id), source: id => this.source(id),
          specLedgerContext: () => ledgerCtx,
        },record)
        if (accepted) {
          const {scope,digest,ids,unavailable,changed}=accepted
          adoptedScope={scope,digest,ids,unavailable,changed}
        }
      } catch {
        blockers.push('本轮采用范围或必要材料无法核对。')
        canConfirm=false
      }
    }
    if (adoptedScope && status === 'confirmed') {
      status = 'ready'
      confirmedVersion = undefined
      canConfirm = record.active === true && this.project(String(record.projectId)).active === true
    }
    const hasUnadoptedChanges = adoptedScope ? adoptedScope.changed.length>0 || adoptedScope.unavailable.length>0 : displayConfirmations.length > 0 && !confirmedVersion &&
      sourceHealth === 'available' && !metadataError
    const needsReconfirmation = adoptedScope ? adoptedScope.unavailable.length>0 : hasUnadoptedChanges && canConfirm &&
      materialChanges.some(change => change.kind === 'dependencyReview' || change.kind === 'historyUnavailable')
    const hasLocalOnlyConfirmation = Boolean(
      capturedForExport && !frozenLegacyConfirmed &&
      displayConfirmations.slice(-1).some(item => item._source === 'local' && confirmationMatchesCaptured(item, scope, capturedForExport!, String(record.sourcePath))),
    )
    const hasLocalOnlyResponse = questions.some(item => item.response && item.response._source === 'local')
    const canExportLocal = !ledgerCtx.pendingEvents.length && !ledgerCtx.renameChain.ambiguous && !frozenLegacyConfirmed && (hasLocalOnlyConfirmation || hasLocalOnlyResponse) &&
      record.active === true && Boolean(availableRoot)
    const exportBlockedReason = frozenLegacyConfirmed
      ? '当前规格仅靠历史冻结快照维持确认且工作区材料已变化，请先将共用资料标为参考资料或核对最新材料重签后再导出账本。'
      : null

    return {
      record, sourceHealth, sourceMessage, sourceProblem, sourceModifiedAt, sourceTitle, sourceDigest, resources, progress: null as unknown,
      content: {
        status,
        scope,
        metadataError,
        questions,
        artifactDigest: currentDigest,
        observedArtifactDigest: currentDigest,
        normalizedArtifactDigest: observedNormalizedDigest,
        confirmations: displayConfirmations,
        adoptedScope,
        confirmedVersion: confirmedVersion ?? displayConfirmations.at(-1),
        canConfirm,
        blockers,
        needsReconfirmation,
        hasUnadoptedChanges,
        materialChanges,
        ledger: {
          pendingFlushCount: ledgerCtx.pendingEvents.length,
          pendingEvents: ledgerCtx.pendingEvents.map(({ id, failedAt, errorMessage }) => ({ id, failedAt, errorMessage })),
          evidence: ledgerEvidence(this.store, record, ledgerCtx.ledger, ledgerCtx.pendingEvents, confirmations),
          anomalies: ledgerCtx.anomalies,
          renameAmbiguous: ledgerCtx.renameChain.ambiguous,
          renameAmbiguityReason: ledgerCtx.renameChain.reason ?? null,
          renameCandidates: ledgerCtx.renameChain.candidates ?? [],
          frozenLegacyConfirmed,
          canExportLocal,
          exportBlockedReason,
        },
      },
    }
  }

  ensureProject(rootPath: string, name: string | undefined, at: string) {
    if (inside(rootPath, this.store.directory)) {
      throw new WorkbenchError('UNSAFE_PATH', '工作台数据目录不能位于登记工程内。')
    }
    const existing = this.store.rows('projects').find(record => record.rootPath === rootPath)
    if (existing) return { project: { ...existing, id: String(existing.id), active: existing.active === true }, created: false }
    const project = { id: newId(), rootPath, name: name || basename(rootPath) || rootPath,
      active: true, createdAt: at, updatedAt: at }
    this.store.saveProject(project)
    this.store.appendHistory({ id: newId(), projectId: project.id, specId: null, taskId: null,
      lifecycleStage: null, at, changes: historyField(null, project) })
    return { project, created: true }
  }

  register(input: unknown) {
    const request = z.object({
      root: localPath,
      source: localPath,
      requestId: identifier,
      refreshOnly: z.boolean().optional(),
    }).strict().parse(input)
    if (!isAbsolute(request.root)) throw new WorkbenchError('INVALID_INPUT', '请选择工程的绝对路径。')
    let rootPath = resolve(request.root)
    try { rootPath = realpathSync(rootPath) } catch (error) {
      if (!missing(error)) throw error
    }
    const fingerprint = sha256(JSON.stringify(['register', rootPath, request.source, request.refreshOnly === true]))
    return this.store.mutate(request.requestId, fingerprint, undefined, () => {
      if (absoluteDirectory(rootPath) !== rootPath || inside(rootPath, this.store.directory)) {
        throw new WorkbenchError('UNSAFE_PATH', '工程目录身份已改变或包含工作台数据目录。')
      }
      const source = markdown(rootPath, request.source)
      const at = new Date().toISOString()
      const existingProject = this.store.rows('projects').find(record => record.rootPath === rootPath)
      if (!existingProject && request.refreshOnly === true) {
        return { changed: false, result: { projectId: null, specId: null, registered: false, refreshed: false, taskIds: [], viewId: null } }
      }
      const { project } = this.ensureProject(rootPath, undefined, at)
      if (!project.active) throw new WorkbenchError('CONFLICT', '该工程已停用。', 409)
      const projectId = project.id
      const prior = this.store.rows('specs').find(spec => spec.projectId === projectId && registrationKey(projectId, String(spec.sourcePath)) === registrationKey(projectId, request.source))
      if (prior) {
        if (prior.active !== true) {
          throw new WorkbenchError('CONFLICT', '该规格已停用，请先从原入口恢复。', 409)
        }
        const nextTitle = registrationTitle(prior, source.text)
        if (nextTitle !== prior.title) {
          const updated = { ...prior, id: String(prior.id), projectId, title: nextTitle, updatedAt: at }
          this.store.saveSpec(updated)
          this.store.appendHistory({ id: newId(), projectId, specId: String(prior.id), taskId: null, lifecycleStage: null, at, changes: historyField(prior, updated) })
          return { changed: true, result: { projectId, specId: prior.id, title: nextTitle, registered: true, refreshed: true, taskIds: [], viewId: null } }
        }
        return { changed: false, result: { projectId, specId: prior.id, title: prior.title, registered: true, refreshed: true, taskIds: [], viewId: null } }
      }
      if (request.refreshOnly === true) {
        return { changed: false, result: { projectId, specId: null, registered: false, refreshed: false, taskIds: [], viewId: null } }
      }
      this.store.deleteExtensionInTx('specAutoExclusion', registrationKey(projectId, request.source))
      const record = newSpec(projectId, request.source, source.text, at)
      this.store.saveSpec(record)
      this.store.appendHistory({ id: newId(), projectId, specId: record.id, taskId: null, lifecycleStage: null, at, changes: historyField(null, record) })
      return { changed: true, result: { projectId, specId: record.id, title: record.title, registered: true, refreshed: false, taskIds: [], viewId: null } }
    })
  }

  checkedReceipt(specId: string, result: ModelRow, cache?: Map<string, RepoLedgerSnapshot>) {
    return checkedReceipt(this.store, specId, result, cache)
  }
  matchReceipt(id: string, input: unknown) {
    const request = mutation.parse(input)
    if (id !== request.requestId) throw new WorkbenchError('INVALID_INPUT', '请求 ID 与原操作不一致。')
    const receipt = this.store.mutationReceipt(id)
    if (!receipt) return { found: false }
    const action = actions.safeParse(request.action)
    if (!action.success) throw new WorkbenchError('NOT_IMPLEMENTED', '此候选只能查看这类旧请求的原回执。', 501)
    const fingerprint = receipt.legacy
      ? legacyMutationDigest(action.data, request)
      : mutationDigest(action.data, request.expectedTarget)
    if (fingerprint !== receipt.requestDigest) return { found: true, matches: false }
    return { found: true, matches: true, result: receipt.result }
  }

  command(input: unknown) {
    const request = mutation.parse(input)
    if (['visitSpec','editSpec','setStageRecord','advanceSpec','respondQuestion','confirmContent','exportSpecLedger','retryLedgerFlush'].includes(String(request.action.kind)))
      throw new WorkbenchError('GONE', 'Spec 流程操作已停用。请在原工程或会话中记录事实。', 410)
    const parse = actions.safeParse(request.action)
    if (!parse.success) {
      if (typeof request.action.kind === 'string' && !actions.options.some(schema => schema.shape.kind.value === request.action.kind)) {
        throw new WorkbenchError('NOT_IMPLEMENTED', '这个工作台操作尚未迁移。', 501)
      }
      throw parse.error
    }
    const previous = this.matchReceipt(request.requestId, request)
    if (previous.found) {
      if (previous.matches) return previous.result
      throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
    }
    const action = parse.data
    if (request.expectedTarget != null)
      throw new WorkbenchError('INVALID_INPUT', '此操作使用工作台版本校验。')
    const fingerprint = mutationDigest(action, request.expectedTarget)
    return this.store.mutate(request.requestId, fingerprint, request.expectedRevision, () => {
      const time = new Date().toISOString()
      const mutationResult = (projectId: string, specId: string | null, before: ModelRow | null, after: ModelRow, lifecycleStage: string | null = null) => {
        const changed = !isDeepStrictEqual(before, after)
        if (changed) this.store.appendHistory({ id: newId(), projectId, specId, taskId: null, lifecycleStage,
          at: time, changes: historyField(before, after) })
        return { changed, result: { changed, projectId, specId, taskIds: [], viewId: null } }
      }
      if (action.kind === 'addProject') {
        const rootPath = absoluteDirectory(action.rootPath)
        const { project, created } = this.ensureProject(rootPath, action.name ?? undefined, time)
        if (!project.active) throw new WorkbenchError('CONFLICT', '该工程已停用，请先从原入口恢复。', 409)
        return { changed: created, result: { projectId: project.id, specId: null, taskIds: [], viewId: null } }
      }
      if (action.kind === 'deleteProject') {
        const projectId = action.projectId
        const project = this.project(projectId)
        const deleted = deleteProjectData(this.store, project)
        const changed = deleted || !project.deletionPending
        if (!deleted && changed) this.store.saveProject({ ...project, id: projectId, active: false,
          disposition: 'removed', deletionPending: true, updatedAt: time })
        return { changed, result: { changed, projectId, specId: null, taskIds: [], viewId: null,
          deletionPending: !deleted } }
      }
      if (action.kind === 'addSpec') {
        const parent = this.project(action.projectId)
        if (!parent.active) throw new WorkbenchError('CONFLICT', '该工程已停用。', 409)
        const source = markdown(getRoot(parent), action.sourcePath)
        const old = this.store.rows('specs').find(spec => spec.projectId === action.projectId && spec.sourcePath === action.sourcePath)
        if (old) return { changed: false, result: { projectId: parent.id, specId: old.id, taskIds: [], viewId: null } }
        this.store.deleteExtensionInTx('specAutoExclusion', registrationKey(action.projectId, action.sourcePath))
        const record = newSpec(action.projectId, action.sourcePath, source.text, time)
        this.store.saveSpec(record)
        return mutationResult(action.projectId, record.id, null, record)
      }
      if (action.kind === 'updateProject' || action.kind === 'setProjectDisposition') {
        const before = this.project(action.projectId)
        const root = String(before.rootPath)
        let after: ModelRow & { id: string } = { ...before, id: action.projectId }
        if (action.kind === 'setProjectDisposition') {
          if (before.deletionPending && action.disposition === 'registered') delete after.deletionPending
          else this.assertProjectIdle(root)
          after = { ...after, disposition: action.disposition, active: action.disposition === 'registered' }
        } else {
          if (action.active && before.disposition && before.disposition !== 'registered')
            throw new WorkbenchError('CONFLICT', '请在「本机设置 → 工程登记」恢复该项目。', 409)
          const rootPath = action.rootPath === root ? root : absoluteDirectory(action.rootPath)
          if (inside(rootPath, this.store.directory))
            throw new WorkbenchError('UNSAFE_PATH', '工作台数据目录不能位于登记工程内。')
          if (this.store.rows('projects').some(row => row.id !== before.id && row.rootPath === rootPath))
            throw new WorkbenchError('CONFLICT', '该目录已经登记在其他工程。', 409)
          if (root !== rootPath && listPendingLedgerEvents(this.store).some(item => item.projectId === before.id && !item.rootKey))
            throw new WorkbenchError('CONFLICT', '旧账本待办缺少原目录依据，请先核实后再更换工程目录。', 409)
          if (root !== rootPath || action.active !== before.active) {
            this.assertProjectIdle(root)
            this.assertProjectIdle(rootPath)
          }
          after = { ...after, name: action.name, rootPath, active: action.active }
        }
        if (!isDeepStrictEqual(before, after)) {
          after = { ...after, updatedAt: time }
          this.store.saveProject(after)
        }
        return mutationResult(after.id, null, before, after)
      }
      throw new WorkbenchError('GONE', '旧规格操作已停用。', 410)
    })
  }

  assertProjectIdle(root: string) {
    const project = this.store.rows('projects').find(row => row.rootPath === root)
    const busy = listJobRows(this.store).some(job => !finishedJobs.has(String(job.status)) && (
      (project && extractJobProjectIds(job).includes(String(project.id))) ||
      (Array.isArray(job.roots) && job.roots.some(path => typeof path === 'string' && isAbsolute(path) &&
        (path === root || inside(path, root) || inside(root, path))))))
    if (busy) throw new WorkbenchError('LOCKED', '该工程存在待结算作业，请处理后重试。', 409)
  }
}
