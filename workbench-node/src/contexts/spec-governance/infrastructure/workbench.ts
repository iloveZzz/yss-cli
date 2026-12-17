import { documentTitle, metadataBlock, registrationTitle, withdrawnSpec } from '../domain/spec-governance-helpers.js'
import { acceptedClauses } from '../application/spec-scope.js'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { artifactFile, confirmationHistory, capturedPrimary, materialDigest, observedWithArchivedMaterials, saveSnapshot, type CapturedFile } from './local-artifacts.js'
import { activeQuestionLeafIds, checkQuestionResponse, contentQuestion, inspectQuestions, questionAction, questionView } from '../application/local-questions.js'
import {
  deterministicLedgerConfirmId,
  resolveRenameChain,
  type LedgerAnomaly,
  type LedgerConfirmEvent,
  type LedgerQuestionDecisionEvent,
  type LedgerRenameEvent,
  type RenameChainResolution,
} from '../domain/spec-ledger-types.js'
import {
  clearPendingLedgerEvent,
  listPendingLedgerEvents,
  readRepoLedger,
  resolveLedgerActor,
  writeLedgerEvent,
  type PendingLedgerRecord, type LedgerPendingItem,
  type RepoLedgerSnapshot,
} from './spec-ledger.js'
import { checkedReceipt, ledgerEvidence, reconcileLedger, settleLedger, stageLedger } from './ledger-recovery.js'
import { inside, missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { isDefaultWorkbenchDataDir } from '../../../kernel/instance-registry.js'
import { digest, identifier, lifecycleStages, sha256, WorkbenchError, workStatuses } from '../../../protocol.js'
import {
  builtPrototypePath, isPrototypeAsset, prototypeDigest, readPrototype, readPrototypeFile, resolvePrototypeEntry,
} from '../application/prototype-files.js'
import { extractJobProjectIds } from '../../../kernel/storage/local-recovery-disposal.js'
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
})
const resources = z.array(resource.strict().extend({ label: shortText, target: localPath })).max(100)
const disposition = z.enum(['registered', 'archived', 'removed'])
const stage = z.enum(['unmarked', ...lifecycleStages])
const stageProgress = z.enum(['unmarked', 'doing', 'blocked', 'done', 'skipped'])
const editableSpec = z.object({
  sourcePath: localPath, title: shortText, stage, status: z.enum(workStatuses),
  nextAction: z.string().max(16_384), blocker: z.string().max(16_384), notes: z.string().max(65_536),
  resources, active: z.boolean(),
})
const actions = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addProject'), rootPath: localPath, name: shortText.nullish() }).strict(),
  z.object({ kind: z.literal('addSpec'), projectId: identifier, sourcePath: localPath }).strict(),
  z.object({ kind: z.literal('visitSpec'), specId: identifier }).strict(),
  z.object({ kind: z.literal('updateProject'), projectId: identifier, name: shortText, rootPath: localPath, active: z.boolean() }).strict(),
  z.object({ kind: z.literal('setProjectDisposition'), projectId: identifier, disposition }).strict(),
  editableSpec.extend({ kind: z.literal('editSpec'), specId: identifier }).strict(),
  z.object({ kind: z.literal('setStageRecord'), specId: identifier, stage: z.enum(lifecycleStages),
    progress: stageProgress, note: z.string().max(16_384), resources }).strict(),
  z.object({
    kind: z.literal('advanceSpec'),
    specId: identifier,
    stage: stage.optional(),
    status: z.enum(workStatuses).optional(),
    nextAction: z.string().max(16_384).optional(),
    blocker: z.string().max(16_384).optional(),
    notes: z.string().max(65_536).optional(),
    stageRecord: z.object({
      stage: z.enum(lifecycleStages),
      progress: stageProgress.optional(),
      note: z.string().max(16_384).optional(),
    }).strict().optional(),
  }).strict(),
  questionAction,
  z.object({ kind: z.literal('confirmContent'), specId: identifier, scope: z.string().min(1).max(16_384),
    artifactDigest: digest }).strict(),
  z.object({ kind: z.literal('exportSpecLedger'), specId: identifier }).strict(),
  z.object({ kind: z.literal('retryLedgerFlush'), specId: identifier }).strict(),
])
const mutation = z.object({
  expectedRevision: z.int().nonnegative(), expectedTarget: z.string().nullish(),
  requestId: identifier, action: z.record(z.string(), z.unknown()),
}).strict()
const metadata = z.object({
  schemaVersion: z.literal(1),
  scope: z.string(),
  contentStatus: z.enum(['draft', 'ready']).optional(),
  resources: z.array(resource).max(100).optional(),
  questions: z.array(contentQuestion).max(100)
    .refine(items => new Set(items.map(item => item.id)).size === items.length).optional(),
})

export function specMetadata(text: string) {
  const block = text.match(metadataBlock)
  return block ? metadata.parse(parseJson(block[1])) : undefined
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

function validateResources(value: z.infer<typeof resources>) {
  const seen = new Set<string>()
  for (const entry of value) {
    if (entry.targetType === 'local') {
      if (/[:\\\0]/.test(entry.target) || entry.target.split('/').some(part => ['.', '..', '', '.git'].includes(part.toLowerCase())))
        throw new WorkbenchError('UNSAFE_PATH', '关联文件须位于已登记的工程内。')
    } else {
      const url = URL.parse(entry.target)
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        throw new WorkbenchError('INVALID_INPUT', '关联网页须为不含凭据的 HTTP 或 HTTPS 链接。')
    }
    const key = JSON.stringify([entry.targetType, entry.target])
    if (seen.has(key)) throw new WorkbenchError('INVALID_INPUT', '关联来源不能重复。')
    seen.add(key)
  }
}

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

export { documentTitle, registrationTitle, withdrawnSpec }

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

function historyField(before: ModelRow | null, after: ModelRow) {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => before?.[key] !== value)
    .map(([key, value]) => [key, { before: before?.[key] ?? null, after: value }]))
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

function confirmationMatchesCaptured(
  record: ModelRow,
  scope: string,
  captured: { digest: string, normalizedDigest: string, inputs?: Array<{ path: string, sha256: string }>, files?: CapturedFile[] },
  currentSourcePath?: string,
): boolean {
  if (record.scope !== scope) return false
  if (record.artifactDigest === captured.digest) return true
  if (record.artifactDigest === captured.normalizedDigest) return true
  if (typeof record.normalizedDigest === 'string' && record.normalizedDigest === captured.normalizedDigest) return true
  // FR-05 / Q11: If confirmation was recorded under an earlier path in a verified rename chain,
  // re-verify cryptographic equality with the renamed main spec path mapped to currentSourcePath
  // (supporting both non-prototype files and prototype asset bundles).
  if (currentSourcePath && typeof record._ledgerSpecPath === 'string' && record._ledgerSpecPath !== currentSourcePath && Array.isArray(record.ledgerFiles)) {
    const files = record.ledgerFiles as Array<{ path: string, sha256: string, normalizedSha256?: string, isText?: boolean, kind: string }>
    const rawInputs: Array<{ path: string, sha256: string }> = []
    const normInputs: Array<{ path: string, sha256: string }> = []
    for (const f of files) {
      if (f.kind === 'prototype') continue
      const mappedPath = f.path === record._ledgerSpecPath ? currentSourcePath : f.path
      rawInputs.push({ path: mappedPath, sha256: f.sha256 })
      normInputs.push({ path: mappedPath, sha256: f.isText && f.normalizedSha256 ? f.normalizedSha256 : f.sha256 })
    }
    const protoFiles = files.filter(f => f.kind === 'prototype')
    if (protoFiles.length > 0) {
      // Match prototype entries against captured inputs (entry paths in captured.inputs whose files are prototype assets)
      const protoEntryPaths = (captured.inputs ?? [])
        .map(inp => inp.path)
        .filter(entryPath => protoFiles.some(f => isPrototypeAsset(entryPath, f.path)))
      if (!protoEntryPaths.length) return false
      for (const entryPath of protoEntryPaths) {
        const bundle = protoFiles.filter(f => isPrototypeAsset(entryPath, f.path))
        if (!bundle.length) return false
        rawInputs.push({ path: entryPath, sha256: prototypeDigest(bundle.map(f => ({ path: f.path, sha256: f.sha256 }))) })
        normInputs.push({
          path: entryPath,
          sha256: prototypeDigest(bundle.map(f => ({ path: f.path, sha256: f.isText && f.normalizedSha256 ? f.normalizedSha256 : f.sha256 }))),
        })
      }
    }
    const byPath = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))
    rawInputs.sort(byPath)
    normInputs.sort(byPath)
    if (materialDigest(scope, rawInputs) === captured.digest || materialDigest(scope, normInputs) === captured.normalizedDigest) {
      return true
    }
  }
  return false
}

// A conventional source may still exist, or be restored later. Only explicit registration
// should put it back in the catalog. Keep the exclusion scoped to this project and path.
export function registrationKey(projectId: string, sourcePath: string) {
  return sha256(JSON.stringify([projectId, sourcePath.normalize('NFD').toLowerCase()]))
}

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
    const history = confirmationHistory(specId, ownLocalConfirmations, matchedLedgerConfirmations, ledger.tamperedIds)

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

  editableTarget(input: unknown) {
    const request = z.object({ action: z.object({ kind: z.enum(['editSpec', 'setStageRecord', 'respondQuestion']),
      specId: identifier, stage: stage.optional(), questionId: identifier.optional(),
    }).passthrough() }).strict().parse(input).action
    const spec = this.spec(request.specId)
    let values: ModelRow
    let guard: ModelRow
    if (request.kind === 'editSpec') {
      const project = this.project(String(spec.projectId))
      values = Object.fromEntries(Object.keys(editableSpec.shape).map(key => [key, spec[key] ?? null]))
      guard = { projectActive: project.active, projectRoot: project.rootPath }
    } else if (request.kind === 'setStageRecord') {
      const scope = z.enum(lifecycleStages).parse(request.stage)
      const prior = this.store.rows('stage_records').find(row => row.specId === spec.id && row.stage === scope)
      values = { specId: spec.id, stage: scope, progress: prior?.progress ?? 'unmarked',
        note: prior?.note ?? '', resources: prior?.resources ?? [] }
      guard = { active: spec.active }
    } else {
      const question = this.question(request.specId, identifier.parse(request.questionId))
      const response = question.response
      values = { responseKind: response?.kind ?? 'answer', answer: response?.answer ?? '', reason: response?.reason ?? '',
        impact: response?.impact ?? '', excludedScope: response?.excludedScope ?? '', reviewAt: response?.reviewAt ?? '',
        reviewWhen: response?.reviewWhen ?? '', reviewUtcOffsetMinutes: response?.reviewUtcOffsetMinutes ?? 0 }
      guard = {
        questionDigest: question.digest,
        responseId: response?.id ?? null,
        conflictLeafIds: question.conflictEntries.map(item => String(item.id)),
      }
      return { token: sha256(JSON.stringify(sortedObject({ values, guard }))), values, question }
    }
    return { values, token: sha256(JSON.stringify(sortedObject({ values, guard }))) }
  }

  source(id: string) {
    const spec = this.spec(id)
    const project = this.project(String(spec.projectId))
    const sourcePath = String(spec.sourcePath)
    const md = markdown(getRoot(project), sourcePath)
    return { specId: id, sourcePath, text: md.text, digest: md.digest, modifiedAt: md.modifiedAt, readAt: new Date().toISOString() }
  }

  private question(specId: string, questionId: string) {
    const spec = this.spec(specId)
    const root = getRoot(this.project(String(spec.projectId)))
    const meta = specMetadata(markdown(root, String(spec.sourcePath)).text)
    const candidate = meta?.questions?.find(question => question.id === questionId)
    if (!candidate) throw notFound('问题已从原规格移除或不存在。')
    const ledgerCtx = this.specLedgerContext(spec, root)
    return questionView(candidate, ledgerCtx.responses, {
      tamperedQuestionIds: ledgerCtx.tamperedQuestionIds,
      pendingLedgerResponseIds: ledgerCtx.pendingResponseIds,
    })
  }

  requestMaterial(specId: string, options?: { hideHostPaths?: boolean }) {
    const spec = this.spec(specId)
    const project = this.project(String(spec.projectId))
    const source = this.source(specId)
    const view = this.specView(spec, this.store.rows('confirmations'))
    const questions = view.content.questions.map(item => ({
      ...item, usage: item.state === 'pendingWriteback' ? 'copyAnswer' : item.state,
    }))
    const pendingFlush = view.content.ledger.pendingFlushCount > 0
    const hideHostPaths = options?.hideHostPaths === true
    const dataDir = this.store.directory
    const databaseId = this.store.databaseId
    const isDefaultDataDir = isDefaultWorkbenchDataDir(dataDir)
    const quotedDataDir = process.platform === 'win32'
      ? `"${dataDir.replace(/"/g, '\\"')}"`
      : `'${dataDir.replace(/'/g, "'\\''")}'`
    const lines = [
      '# ' + spec.title,
      '',
      ...(hideHostPaths ? [] : [`项目根目录  ${project.rootPath}`]),
      '主规格  ' + source.sourcePath,
      'Spec ID  ' + specId,
      ...(hideHostPaths
        ? []
        : [
            isDefaultDataDir
              ? `工作台数据目录（--data-dir）  ${dataDir}（默认目录；后续工作台命令可沿用 --data-dir ${quotedDataDir}）`
              : `工作台数据目录（--data-dir）  ${dataDir}（非默认自定义目录；后续工作台命令请务必沿用 --data-dir ${quotedDataDir}）`,
          ]),
      '已声明范围  ' + (view.content.scope || '尚未声明'),
    ]
    for (const entry of view.content.ledger.evidence) {
      if (entry.reason) lines.push(`账本事件 ${entry.id}  ${entry.reason}`)
    }
    if (pendingFlush) {
      lines.push('', '警告：该规格存在尚未写入仓库账本（.yss/spec-ledger/）的本机答复或确认记录，提交 Git 前请先完成「重试落盘」，避免他机出现答复待核对。')
    }
    lines.push('', ...questions.filter(item => item.state !== 'resolved').map(item => '- ' + item.question.id + '  ' + item.question.title))
    const { content } = view
    const confirmation = content.confirmedVersion
    if (confirmation && !content.adoptedScope) lines.push('最近采用范围  ' + confirmation.scope, '采用材料摘要  ' + confirmation.artifactDigest)
    if (content.hasUnadoptedChanges) lines.push('磁盘修改尚未纳入。沿用已采用范围，核实具体差异和授权后再变更。')
    for (const entry of questions) {
      if (entry.state === 'pendingWriteback' && entry.response)
        lines.push('待回写  ' + entry.question.id + ' · 关联答复 ' + entry.response.id + '，保留原答复，无需重问。')
    }
    const confirmationImpact = content.needsReconfirmation ? '历史材料或依赖需要核对。'
      : content.hasUnadoptedChanges ? '磁盘修改尚未纳入。'
      : content.ledger.frozenLegacyConfirmed ? '当前确认沿用历史冻结快照。' : null
    return {
      specId,
      ...(hideHostPaths ? {} : { projectRoot: project.rootPath, dataDir, databaseId, isDefaultDataDir }),
      sourcePath: source.sourcePath,
      sourceDigest: source.digest,
      ledgerEvidence: content.ledger.evidence,
      readAt: source.readAt, pendingLedgerFlush: pendingFlush, questions, history: questions.flatMap(item => item.history),
      contentStatus: content.status, observedArtifactDigest: content.observedArtifactDigest,
      confirmation: confirmation ? { id: confirmation.id, scope: confirmation.scope, createdAt: confirmation.createdAt,
        artifactDigest: confirmation.artifactDigest, source: confirmation._source,
        appliesTo: content.adoptedScope || content.status !== 'confirmed' ? 'historical' : content.ledger.frozenLegacyConfirmed ? 'frozen' : 'observed',
      } : null,
      needsReconfirmation: content.needsReconfirmation, hasUnadoptedChanges: content.hasUnadoptedChanges, confirmationImpact, materialChanges: content.materialChanges,
      text: lines.join('\n'),
    }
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

  document(id: string, sourcePath: string) {
    const project = this.project(String(this.spec(id).projectId))
    const root = getRoot(project)
    if (inside(root, this.store.directory) || sourcePath.split('/').some(part => part.toLowerCase() === '.git')) {
      throw new WorkbenchError('UNSAFE_PATH', '无法在该位置读取规格文档。', 403)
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

  private resolvedResources(spec: ModelRow, metadata: ReturnType<typeof specMetadata>, root?: string) {
    const knownTargets = new Set(z.array(z.string()).parse(spec.sourceResourceTargets ?? []))
    const personal = z.array(resource).parse(spec.resources ?? [])
      .filter(record => !knownTargets.has(`${record.targetType}:${record.target}`))
    const declared = metadata ? metadata.resources ?? [] : z.array(resource).parse(spec.inferredResources ?? [])
    const resolved = new Map<string, z.infer<typeof resource>>()
    const explicitReferenceTargets = new Set<string>()

    for (const record of [...personal, ...declared]) {
      let target = record.target
      if (root && record.targetType === 'local' && record.kind === 'prototype' && builtPrototypePath(target)) {
        try { target = resolvePrototypeEntry(root, target).path } catch { /* Preserve the link and report its health. */ }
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
        try {
          if (!resolved.has('local:' + target) && !explicitReferenceTargets.has('local:' + target) && !specMetadata(markdown(root, target).text)) {
            resolved.set('local:' + target, { kind: 'interaction', targetType: 'local', target, label: '交互说明' })
          }
        } catch { /* An optional convention does not register an absent or invalid document. */ }
      }
      if (![...resolved.values()].some(record => record.kind === 'prototype')) {
        const directory = `prototypes/${key}`
        const source = directory + '/index.html'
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

  previewPrototype(id: string, requested: string) {
    const spec = this.spec(id)
    const root = getRoot(this.project(String(spec.projectId)))
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const source = markdown(root, String(spec.sourcePath))
    const resources = this.resolvedResources(spec, specMetadata(source.text), root)
    const linked = (path: string) => resources.get('local:' + path)?.kind === 'prototype'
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
    const resources = this.resolvedResources(spec, specMetadata(source.text), root)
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
  }, _mode: 'candidate' | 'archive' = 'candidate') {
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const sourcePath = String(spec.sourcePath)
    const source = observed?.source ?? markdown(root, sourcePath)
    const meta = observed?.meta ?? specMetadata(source.text)
    if (!meta || !meta.scope.trim() || meta.contentStatus !== 'ready' ||
        (source.text.match(/<!-- yss-spec/g)?.length ?? 0) !== 1) {
      throw new WorkbenchError('NOT_READY', '主规格尚未声明可确认的内容状态和确认范围。', 409)
    }
    const personalResources = z.array(resource).safeParse(spec.resources ?? [])
    if (
      meta.resources?.some(item => item.targetType === 'local' && item.target === sourcePath && item.usage === 'reference') ||
      (personalResources.success && personalResources.data.some(item => item.targetType === 'local' && item.target === sourcePath && item.usage === 'reference'))
    ) {
      throw new WorkbenchError('INVALID_INPUT', '主规格正文不可声明为参考资料。', 400)
    }
    const ledgerCtx = observed ? undefined : this.specLedgerContext(spec, root)
    const { scope, blockers } = observed?.questionReview ??
      inspectQuestions(meta.scope, meta.questions ?? [], ledgerCtx?.responses ?? this.store.questionResponses(String(spec.id)), {
        tamperedQuestionIds: ledgerCtx?.tamperedQuestionIds,
        pendingLedgerResponseIds: ledgerCtx?.pendingResponseIds,
      })
    if (blockers.length) throw new WorkbenchError('NOT_READY', blockers.join('\n'), 409)
    const primary = Buffer.from(source.bytes)
    const primaryFile = artifactFile(sourcePath, source.digest, 'spec', primary)
    const files = new Map([[sourcePath, primaryFile]])
    const inputs = [{ path: sourcePath, sha256: primaryFile.sha256 }]
    const normalizedInputs = [{ path: sourcePath, sha256: primaryFile.isText && primaryFile.normalizedSha256 ? primaryFile.normalizedSha256 : primaryFile.sha256 }]
    let totalBytes = primary.length
    const maxBytes = 48 * 1024 * 1024
    for (const item of this.resolvedResources(spec, meta, root).values()) {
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
          const bundle = readPrototype(root, item.target, maxBytes)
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

  capturedPrimary(specId: string, version: string, digest: string) {
    return capturedPrimary(this.store, specId, version, digest)
  }

  adoptedVersion(spec: ModelRow, root: string): string {
    const captured = this.captureVersion(spec, root)
    const ledgerCtx = this.specLedgerContext(spec, root)
    const sourcePath = String(spec.sourcePath)
    const confirmation = ledgerCtx.confirmations.at(-1)
    if (!confirmation || !confirmationMatchesCaptured(confirmation, captured.scope, captured, sourcePath)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '当前资料与原采用版本不一致，请先独立核对。', 409)
    }
    return String(confirmation.artifactDigest)
  }

  snapshot(filter?: string, progressBySpecId?: Record<string, unknown>) {
    const catalog = this.catalog()
    const sources = filter ? [this.spec(filter)] : catalog.specs
    const projects = catalog.projects.map(projectView)
    const confirmations = this.store.rows('confirmations')
    const progress = progressBySpecId ?? {}
    const ledgerCache = new Map<string, RepoLedgerSnapshot>()
    return {
      ...catalog, projects,
      specs: sources.map(record => {
        const view = this.specView(record, confirmations, ledgerCache)
        const specProgress = progress[String(record.id)] ?? null
        return { ...view, progress: specProgress }
      }),
      history: this.store.rows('history'),
      tasks: this.store.rows('tasks').map(record => ({ record, resources: [] })),
      stageRecords: this.store.rows('stage_records'),
      progress,
    }
  }

  specView(record: ModelRow, confirmations: ModelRow[], ledgerCache?: Map<string, RepoLedgerSnapshot>) {
    const specId = String(record.id)
    let root: string | undefined
    let sourceHealth = 'available'
    let sourceMessage: string | null = null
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
      const block = source.text.match(metadataBlock)
      if (block) {
        try {
          meta = metadata.parse(parseJson(block[1]))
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
            if (meta.contentStatus === 'ready' && !blockers.length) {
              try {
                const captured = this.captureSpecVersion(record, root, { source, meta, questionReview })
                capturedForExport = captured
                currentDigest = captured.digest
                observedNormalizedDigest = captured.normalizedDigest
                const matched = historical.at(-1)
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
                  if (!recoveredByFrozen && record.active === true && this.project(String(record.projectId)).active === true) {
                    status = 'ready'
                    canConfirm = true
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

    const resources = Array.from(this.resolvedResources(record, meta, availableRoot).values(), resRecord => {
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
    let adoptedScope: {scope:string,digest:string,unavailable:string[],changed:string[]}|undefined
    if (ledgerCtx.ledger.scopes?.some(e=>ledgerCtx.renameChain.paths.has(e.specPath))) {
      try {
        const accepted=acceptedClauses(this,record)
        if (accepted) {
          const {scope,digest,unavailable,changed}=accepted
          adoptedScope={scope,digest,unavailable,changed}
        }
      } catch {
        blockers.push('本轮采用范围或必要材料无法核对。')
        canConfirm=false
      }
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
      record, sourceHealth, sourceMessage, sourceProblem, sourceModifiedAt, resources, progress: null as unknown,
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
      const prior = this.store.rows('specs').find(spec => spec.projectId === projectId && spec.sourcePath === request.source)
      if (prior) {
        if (prior.active !== true) {
          throw new WorkbenchError('CONFLICT', '该规格已停用，请先从原入口恢复。', 409)
        }
        const nextTitle = (source.text.match(/^#\s+(.+)$/m)?.[1].trim() || basename(request.source)).slice(0, 200)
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
      const record = this.newSpec(projectId, request.source, source.text, at)
      this.store.saveSpec(record)
      this.store.appendHistory({ id: newId(), projectId, specId: record.id, taskId: null, lifecycleStage: null, at, changes: historyField(null, record) })
      return { changed: true, result: { projectId, specId: record.id, title: record.title, registered: true, refreshed: false, taskIds: [], viewId: null } }
    })
  }

  stageRecords(specId: string) {
    return this.store.rows('stage_records')
      .filter(row => row.specId === specId)
      .map(row => ({
        stage: String(row.stage),
        progress: String(row.progress ?? 'unmarked'),
        note: String(row.note ?? ''),
        resources: Array.isArray(row.resources) ? row.resources : [],
        updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
      }))
  }

  private newSpec(projectId: string, sourcePath: string, document: string, time: string) {
    const title = document.match(/^#\s+(.+)$/m)?.[1].trim() || basename(sourcePath)
    return {
      id: newId(), projectId, sourcePath, title: title.slice(0, 200), stage: 'unmarked', status: 'unmarked',
      nextAction: '', blocker: '', notes: '', resources: [], active: true, createdAt: time, updatedAt: time, lastVisitedAt: null,
    }
  }

  autoRegisterSpecs(
    projectId: string,
    entries: ReadonlyArray<{ readonly sourcePath: string, readonly text: string }>,
  ): { readonly registeredCount: number, readonly specIds: string[] } {
    if (!entries.length) return { registeredCount: 0, specIds: [] }
    return this.store.mutateExtension(() => {
      const parent = this.store.find('projects', projectId)
      if (!parent || parent.active !== true || (parent.disposition ?? 'registered') !== 'registered') {
        return { changed: false, result: { registeredCount: 0, specIds: [] } }
      }
      const existingKeys = new Set(
        this.store.rows('specs')
          .filter(spec => spec.projectId === projectId)
          .map(spec => String(spec.sourcePath).normalize('NFD').toLowerCase()),
      )
      const time = new Date().toISOString()
      const specIds: string[] = []
      for (const entry of entries) {
        const key = entry.sourcePath.normalize('NFD').toLowerCase()
        if (existingKeys.has(key) || this.store.hasExtension('specAutoExclusion', registrationKey(projectId, key))) continue
        existingKeys.add(key)
        const record = this.newSpec(projectId, entry.sourcePath, entry.text, time)
        this.store.saveSpec(record)
        this.store.appendHistory({
          id: newId(),
          projectId,
          specId: record.id,
          taskId: null,
          lifecycleStage: null,
          at: time,
          changes: historyField(null, record),
        })
        specIds.push(record.id)
      }
      return {
        changed: specIds.length > 0,
        result: { registeredCount: specIds.length, specIds },
      }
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
    const result = 'specId' in action.data && typeof action.data.specId === 'string'
      ? this.checkedReceipt(action.data.specId, receipt.result) : receipt.result
    return { found: true, matches: true, result }
  }

  command(input: unknown) {
    const request = mutation.parse(input)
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
    const byTarget = request.expectedTarget != null
    if (byTarget && action.kind !== 'editSpec' && action.kind !== 'setStageRecord' && action.kind !== 'respondQuestion')
      throw new WorkbenchError('INVALID_INPUT', '此操作使用工作台版本校验。')

    // Major #9: Pre-resolve Git actor OUTSIDE SQLite BEGIN IMMEDIATE write lock to avoid blocking busy_timeout.
    let preResolvedActor = 'local-user'
    if (
      action.kind === 'confirmContent' ||
      action.kind === 'respondQuestion' ||
      action.kind === 'exportSpecLedger' ||
      action.kind === 'editSpec'
    ) {
      try {
        const specRow = this.store.find('specs', action.specId)
        if (specRow) {
          const projRow = this.store.find('projects', String(specRow.projectId))
          if (projRow) preResolvedActor = resolveLedgerActor(getRoot(projRow))
        }
      } catch { /* Fallback to local-user if project unavailable; validation inside mutate will handle it. */ }
    }

    const postCommitFlushes: PendingLedgerRecord[] = []
    const stage = (input: Parameters<typeof stageLedger>[1]) => postCommitFlushes.push(stageLedger(this.store, input))
    const fingerprint = mutationDigest(action, request.expectedTarget)
    const outcome = this.store.mutate(request.requestId, fingerprint, byTarget ? undefined : request.expectedRevision, () => {
      if (byTarget && this.editableTarget({ action }).token !== request.expectedTarget)
        throw new WorkbenchError('CONCURRENT_CHANGE', '编辑对象已变化，请重新核对后保存。', 409)
      const time = new Date().toISOString()
      const mutationResult = (projectId: string, specId: string | null, before: ModelRow | null, after: ModelRow, lifecycleStage: string | null = null) => {
        const changed = !isDeepStrictEqual(before, after)
        if (changed) this.store.appendHistory({ id: newId(), projectId, specId, taskId: null, lifecycleStage,
          at: time, changes: historyField(before, after) })
        return { changed, result: { changed, projectId, specId, taskIds: [], viewId: null,
          ...(postCommitFlushes[0] ? { ledgerEventId: postCommitFlushes[0].id } : {}) } }
      }
      if (action.kind === 'addProject') {
        const rootPath = absoluteDirectory(action.rootPath)
        const { project, created } = this.ensureProject(rootPath, action.name ?? undefined, time)
        if (!project.active) throw new WorkbenchError('CONFLICT', '该工程已停用，请先从原入口恢复。', 409)
        return { changed: created, result: { projectId: project.id, specId: null, taskIds: [], viewId: null } }
      }
      if (action.kind === 'addSpec') {
        const parent = this.project(action.projectId)
        if (!parent.active) throw new WorkbenchError('CONFLICT', '该工程已停用。', 409)
        const source = markdown(getRoot(parent), action.sourcePath)
        const old = this.store.rows('specs').find(spec => spec.projectId === action.projectId && spec.sourcePath === action.sourcePath)
        if (old) return { changed: false, result: { projectId: parent.id, specId: old.id, taskIds: [], viewId: null } }
        this.store.deleteExtensionInTx('specAutoExclusion', registrationKey(action.projectId, action.sourcePath))
        const record = this.newSpec(action.projectId, action.sourcePath, source.text, time)
        this.store.saveSpec(record)
        return mutationResult(action.projectId, record.id, null, record)
      }
      if (action.kind === 'updateProject' || action.kind === 'setProjectDisposition') {
        const before = this.project(action.projectId)
        const root = String(before.rootPath)
        let after: ModelRow & { id: string } = { ...before, id: action.projectId }
        if (action.kind === 'setProjectDisposition') {
          this.assertProjectIdle(root)
          after = { ...after, disposition: action.disposition, active: action.disposition === 'registered' }
        } else {
          if (action.active && before.disposition && before.disposition !== 'registered')
            throw new WorkbenchError('CONFLICT', '请从产品工程恢复该项目。', 409)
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
      const before = this.spec(action.specId)
      const projectId = String(before.projectId)

      if (action.kind === 'confirmContent') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        const root = getRoot(project)
        this.assertProjectIdle(root)
        const captured = this.captureVersion(before, root)
        if (captured.scope !== action.scope || (captured.digest !== action.artifactDigest && captured.normalizedDigest !== action.artifactDigest))
          throw new WorkbenchError('CONCURRENT_CHANGE', '来源或确认范围已改变，请重新核对。', 409)
        const ledgerCtx = this.specLedgerContext(before, root)
        if (ledgerCtx.renameChain.ambiguous) {
          throw new WorkbenchError('CONFLICT', ledgerCtx.renameChain.reason || '主规格存在改名归属歧义，请先人工核对后再确认。', 409)
        }
        if (ledgerCtx.anomalies.some(item => item.kind === 'tamperedId')) {
          throw new WorkbenchError('CONFLICT', '仓库账本存在同标识篡改隔离记录，请先人工核查后再确认。', 409)
        }
        const prior = ledgerCtx.confirmations.at(-1)
        if (prior && confirmationMatchesCaptured(prior, captured.scope, captured, String(before.sourcePath))) {
          return { changed: false, result: { projectId, specId: action.specId, taskIds: [], viewId: null, confirmation: prior } }
        }
        // Blocker #2: Use unique event ID per host confirmation so parallel offline confirmations
        // never collide on filename in Git; read-side confirmationDedupeKey performs idempotent dedupe.
        const confirmId = newId()
        const record = {
          id: confirmId,
          specId: action.specId,
          scope: captured.scope,
          artifactDigest: captured.digest,
          normalizedDigest: captured.normalizedDigest,
          createdAt: time,
        }
        saveSnapshot(this.store, record, captured)
        this.store.saveConfirmation(record)
        // FR-01: Supersede/archive legacy specMaterialReview when user confirms a new version.
        this.store.deleteExtensionInTx('specMaterialReview', action.specId)
        const ledgerEvent: LedgerConfirmEvent = {
          schemaVersion: 1,
          kind: 'confirm',
          id: confirmId,
          specPath: String(before.sourcePath),
          scope: captured.scope,
          artifactDigest: captured.digest,
          normalizedDigest: captured.normalizedDigest,
          files: captured.files.map(f => ({
            path: f.path,
            kind: f.kind,
            size: f.size,
            sha256: f.sha256,
            normalizedSha256: f.normalizedSha256,
            isText: f.isText,
          })),
          actor: preResolvedActor,
          createdAt: time,
        }
        stage({ root, projectId, specId: action.specId, event: ledgerEvent, at: time })
        const { result } = mutationResult(projectId, action.specId, null, record)
        return { changed: true, result: { ...result, confirmation: record } }
      }

      if (action.kind === 'respondQuestion') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        const root = getRoot(project)
        this.assertProjectIdle(root)
        const { question } = this.question(action.specId, action.questionId)
        checkQuestionResponse(question, action)
        const ledgerCtx = this.specLedgerContext(before, root)
        if (ledgerCtx.renameChain.ambiguous || ledgerCtx.tamperedQuestionIds.has(action.questionId))
          throw new WorkbenchError('CONFLICT', '问题归属或历史答复无法核实。', 409)
        const parentIds = activeQuestionLeafIds(question, ledgerCtx.responses)
        const actor = preResolvedActor
        const { kind: _kind, responseKind, ...fields } = action
        const responseId = newId()
        const response = { ...fields, id: responseId, kind: responseKind, parentIds, actor, createdAt: time }
        this.store.saveQuestionResponse(response)
        this.store.saveSpec({ ...before, id: action.specId, projectId, updatedAt: time })
        const ledgerEvent: LedgerQuestionDecisionEvent = {
          schemaVersion: 1,
          kind: 'questionDecision',
          id: responseId,
          specPath: String(before.sourcePath),
          questionId: action.questionId,
          questionDigest: action.questionDigest,
          responseKind,
          answer: action.answer,
          reason: action.reason,
          impact: action.impact,
          excludedScope: action.excludedScope,
          reviewAt: action.reviewAt,
          reviewWhen: action.reviewWhen,
          reviewUtcOffsetMinutes: action.reviewUtcOffsetMinutes,
          parentIds,
          actor,
          createdAt: time,
        }
        stage({ root, projectId, specId: action.specId, event: ledgerEvent, at: time })
        const { result } = mutationResult(projectId, action.specId, null, response)
        return { changed: true, result: { ...result, responseId: response.id } }
      }

      if (action.kind === 'exportSpecLedger') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        const root = getRoot(project)
        this.assertProjectIdle(root)
        const view = this.specView(before, this.store.rows('confirmations'))
        if (view.content.ledger.pendingFlushCount || view.content.ledger.renameAmbiguous)
          throw new WorkbenchError('CONFLICT', '请先核对待落盘事件和规格归属，再导出。', 409)
        if (view.content.ledger.frozenLegacyConfirmed) {
          throw new WorkbenchError('CONFLICT', '当前规格仅靠历史冻结快照维持确认且工作区材料已变化，请先将共用资料标为参考资料或核对最新材料重签后再导出账本。', 409)
        }
        const actor = preResolvedActor
        const exportedPaths: string[] = []
        let exportedCount = 0

        // Export active local question decisions (preserving original response IDs)
        for (const qView of view.content.questions) {
          const resp = qView.response
          if (!resp || resp._source === 'ledger' || resp._source === 'both') continue
          const event: LedgerQuestionDecisionEvent = {
            schemaVersion: 1,
            kind: 'questionDecision',
            id: String(resp.id),
            specPath: String(before.sourcePath),
            questionId: qView.question.id,
            questionDigest: String(resp.questionDigest),
            responseKind: resp.kind === 'defer' ? 'defer' : 'answer',
            answer: String(resp.answer ?? ''),
            reason: String(resp.reason ?? ''),
            impact: String(resp.impact ?? ''),
            excludedScope: String(resp.excludedScope ?? ''),
            reviewAt: String(resp.reviewAt ?? ''),
            reviewWhen: String(resp.reviewWhen ?? ''),
            reviewUtcOffsetMinutes: Number(resp.reviewUtcOffsetMinutes ?? 0),
            parentIds: Array.isArray(resp.parentIds) ? resp.parentIds.map(String) : [],
            actor: typeof resp.actor === 'string' && resp.actor ? resp.actor : actor,
            createdAt: String(resp.createdAt ?? time),
          }
          const written = writeLedgerEvent(root, event)
          clearPendingLedgerEvent(this.store, event.id)
          if (written.created) exportedCount++
          exportedPaths.push(written.path)
        }

        // Export current worktree-matching confirmation using per-record stable ID (idempotent same-host, conflict-free cross-host)
        if (view.content.status === 'confirmed' && view.content.confirmedVersion && view.content.confirmedVersion._source === 'local') {
          const captured = this.captureVersion(before, root)
          const conf = view.content.confirmedVersion
          if (!confirmationMatchesCaptured(conf, captured.scope, captured, String(before.sourcePath))) {
            throw new WorkbenchError('CONFLICT', '当前工作区材料与已确认版本不匹配，无法直接导出为跨机账本。', 409)
          }
          const stableId = deterministicLedgerConfirmId(
            String(conf.id),
            String(before.sourcePath),
            captured.scope,
            String(conf.artifactDigest),
            String(conf.createdAt ?? ''),
            actor,
          )
          const event: LedgerConfirmEvent = {
            schemaVersion: 1,
            kind: 'confirm',
            id: stableId,
            specPath: String(before.sourcePath),
            scope: captured.scope,
            artifactDigest: String(conf.artifactDigest),
            normalizedDigest: captured.normalizedDigest,
            files: captured.files.map(f => ({
              path: f.path,
              kind: f.kind,
              size: f.size,
              sha256: f.sha256,
              normalizedSha256: f.normalizedSha256,
              isText: f.isText,
            })),
            actor,
            createdAt: String(conf.createdAt ?? time),
          }
          const written = writeLedgerEvent(root, event)
          clearPendingLedgerEvent(this.store, String(conf.id))
          clearPendingLedgerEvent(this.store, stableId)
          if (written.created) exportedCount++
          exportedPaths.push(written.path)
        }

        return {
          changed: exportedCount > 0,
          result: { projectId, specId: action.specId, taskIds: [], viewId: null, exportedCount, paths: exportedPaths },
        }
      }

      if (action.kind === 'retryLedgerFlush') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        const root = getRoot(project)
        this.assertProjectIdle(root)
        const pending = listPendingLedgerEvents(this.store, action.specId)
        let flushedCount = 0
        const errors: Array<{ id: string, message: string }> = []
        const paths: string[] = []
        for (const item of pending) {
          if (!item.event) { errors.push({ id: item.id, message: item.errorMessage }); continue }
          const result = settleLedger(this.store, item, true)
          if (result.written) {
            flushedCount++
            paths.push(result.path)
          } else errors.push({ id: item.id, message: result.errorMessage })
        }
        return {
          changed: flushedCount > 0,
          result: {
            projectId,
            specId: action.specId,
            taskIds: [],
            viewId: null,
            flushedCount,
            remainingCount: errors.length,
            paths,
            errors,
          },
        }
      }

      if (action.kind === 'advanceSpec') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        const root = getRoot(project)
        this.assertProjectIdle(root)

        if (this.specLedgerContext(before, root).renameChain.ambiguous)
          throw new WorkbenchError('CONFLICT', '规格路径归属有歧义，请先核实。', 409)
        const nextStage = action.stage ?? String(before.stage ?? 'unmarked')
        const nextStatus = action.status ?? String(before.status ?? 'unmarked')
        const nextAction = action.nextAction ?? String(before.nextAction ?? '')
        const nextBlocker = action.blocker ?? String(before.blocker ?? '')
        const nextNotes = action.notes ?? String(before.notes ?? '')

        if (nextStatus === 'blocked' && !nextBlocker.trim())
          throw new WorkbenchError('INVALID_INPUT', '阻塞状态必须填写说明。')

        let anyChanged = false
        let specAfter: ModelRow & { id: string, projectId: string } = {
          ...before,
          id: action.specId,
          projectId,
          stage: nextStage,
          status: nextStatus,
          nextAction,
          blocker: nextBlocker,
          notes: nextNotes,
        }
        const specDiff = !isDeepStrictEqual(before, specAfter)

        let stageChanged = false
        let stagePrior: ModelRow | null = null
        let stageAfter: (ModelRow & { specId: string, stage: string }) | null = null
        if (action.stageRecord) {
          stagePrior = this.store.rows('stage_records')
            .find(row => row.specId === action.specId && row.stage === action.stageRecord!.stage) ?? null
          const priorResources = Array.isArray(stagePrior?.resources) ? stagePrior.resources : []
          const nextRecValues = {
            specId: action.specId,
            stage: action.stageRecord.stage,
            progress: action.stageRecord.progress ?? stageProgress.parse(stagePrior?.progress ?? 'unmarked'),
            note: action.stageRecord.note ?? String(stagePrior?.note ?? ''),
            resources: priorResources,
          }
          if (['blocked', 'skipped'].includes(nextRecValues.progress) && !nextRecValues.note.trim())
            throw new WorkbenchError('INVALID_INPUT', '受阻或跳过阶段必须填写说明。')
          const isNoopStage =
            (!stagePrior && nextRecValues.progress === 'unmarked' && !nextRecValues.note && !priorResources.length) ||
            (stagePrior !== null && Object.entries(nextRecValues).every(([key, value]) => isDeepStrictEqual(stagePrior![key], value)))
          if (!isNoopStage) {
            stageChanged = true
            stageAfter = { ...nextRecValues, updatedAt: time }
          }
        }

        if (specDiff || stageChanged) {
          anyChanged = true
          specAfter = { ...specAfter, updatedAt: time }
          this.store.saveSpec(specAfter)
          if (specDiff) {
            this.store.appendHistory({
              id: newId(), projectId, specId: action.specId, taskId: null, lifecycleStage: null,
              at: time, changes: historyField(before, specAfter),
            })
          }
          if (stageChanged && stageAfter) {
            this.store.saveStageRecord(stageAfter)
            this.store.appendHistory({
              id: newId(), projectId, specId: action.specId, taskId: null, lifecycleStage: stageAfter.stage,
              at: time, changes: historyField(stagePrior, stageAfter),
            })
          }
        }
        return { changed: anyChanged, result: {
          changed: anyChanged, scope: 'local', projectId, specId: action.specId, taskIds: [], viewId: null,
          originalSource: before.sourcePath, rootDigest: sha256(root),
        } }
      }

      if (action.kind === 'editSpec' || action.kind === 'setStageRecord') {
        const project = this.project(projectId)
        if (project.active !== true || (action.kind === 'setStageRecord' && before.active !== true) ||
            (action.kind === 'editSpec' && before.active !== true && action.active !== true))
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        validateResources(action.resources)
        const root = getRoot(project)
        this.assertProjectIdle(root)
        if (action.kind === 'setStageRecord') {
          const { kind: _kind, ...values } = action
          if (['blocked', 'skipped'].includes(action.progress) && !action.note.trim())
            throw new WorkbenchError('INVALID_INPUT', '受阻或跳过阶段必须填写说明。')
          const prior = this.store.rows('stage_records').find(row => row.specId === action.specId && row.stage === action.stage) ?? null
          if ((!prior && action.progress === 'unmarked' && !action.note && !action.resources.length) ||
              prior && Object.entries(values).every(([key, value]) => isDeepStrictEqual(prior[key], value)))
            return { changed: false, result: { changed: false, projectId, specId: action.specId, taskIds: [], viewId: null } }
          const record = { ...values, updatedAt: time }
          this.store.saveStageRecord(record)
          this.store.saveSpec({ ...before, id: action.specId, projectId, updatedAt: time })
          return mutationResult(projectId, action.specId, prior, record, action.stage)
        }
        const { kind: _kind, specId, ...fields } = action
        if (fields.resources.some(item => item.targetType === 'local' && item.target === fields.sourcePath && item.usage === 'reference'))
          throw new WorkbenchError('INVALID_INPUT', '主规格文件不能标记为仅参考资料。')
        if (fields.status === 'blocked' && !fields.blocker.trim())
          throw new WorkbenchError('INVALID_INPUT', '阻塞状态必须填写说明。')
        if (!['.md', '.markdown'].includes(extname(fields.sourcePath).toLowerCase()))
          throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台规格须使用 Markdown。', 422)
        if (fields.sourcePath !== before.sourcePath) {
          const normalized = fields.sourcePath.normalize('NFC').toLowerCase()
          const other = this.store.rows('specs').some(row => row.id !== specId && row.projectId === projectId &&
            String(row.sourcePath).normalize('NFC').toLowerCase() === normalized)
          if (other) throw new WorkbenchError('CONFLICT', '该规格文件已登记。', 409)
          markdown(root, fields.sourcePath)
          const renameEvent: LedgerRenameEvent = {
            schemaVersion: 1,
            kind: 'renameSpec',
            id: newId(),
            fromPath: String(before.sourcePath),
            toPath: fields.sourcePath,
            actor: preResolvedActor,
            createdAt: time,
          }
          stage({ root, projectId, specId, event: renameEvent, at: time })
        }
        let after: ModelRow & { id: string, projectId: string } = { ...before, ...fields, id: specId, projectId }
        if (!isDeepStrictEqual(before, after)) {
          after = { ...after, updatedAt: time }
          this.store.saveSpec(after)
        }
        return mutationResult(projectId, specId, before, after)
      }
      const after = { ...before, id: action.specId, projectId: String(before.projectId), lastVisitedAt: time }
      this.store.saveSpec(after)
      return mutationResult(after.projectId, after.id, before, after)
    })

    const item = postCommitFlushes[0]
    if (!item) return outcome
    try {
      const ledgerFlush = this.store.mutateExtension(() => ({ changed: false, result: settleLedger(this.store, item, true) }))
      return { ...outcome, ledgerFlush }
    } catch {
      return { ...outcome, ledgerFlush: { written: false, path: null, errorMessage: '本机已保存，落盘状态待核实。' } }
    }
  }
  reconcileLedger(canVerify?: (id: string) => Promise<boolean>) { return reconcileLedger(this.store, canVerify) }

  assertProjectIdle(root: string) {
    const project = this.store.rows('projects').find(row => row.rootPath === root)
    const busy = listJobRows(this.store).some(job => !finishedJobs.has(String(job.status)) && (
      (project && extractJobProjectIds(job).includes(String(project.id))) ||
      (Array.isArray(job.roots) && job.roots.some(path => typeof path === 'string' && isAbsolute(path) &&
        (path === root || inside(path, root) || inside(root, path))))))
    if (busy) throw new WorkbenchError('LOCKED', '该工程存在待结算作业，请处理后重试。', 409)
  }
}
