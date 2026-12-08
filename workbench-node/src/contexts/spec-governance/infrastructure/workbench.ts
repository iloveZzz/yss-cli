import { lstatSync, realpathSync } from 'node:fs'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { artifactFile, materialDigest, observedWithArchivedMaterials, saveSnapshot, type CapturedFile } from './local-artifacts.js'
import { checkQuestionResponse, contentQuestion, inspectQuestions, questionAction, questionView } from '../application/local-questions.js'
import { inside, missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { digest, identifier, lifecycleStages, sha256, WorkbenchError, workStatuses } from '../../../protocol.js'
import {
  builtPrototypePath, isPrototypeAsset, prototypeDigest, readPrototype, readPrototypeFile, resolvePrototypeEntry,
} from '../application/prototype-files.js'
import { listJobRows } from '../../../kernel/storage/job-rows.js'
import { newId, parseJson, type ModelRow, type WorkbenchStore } from '../../../store.js'

const shortText = z.string().trim().min(1).max(200)
const localPath = z.string().min(1).max(4096)
const resource = z.object({
  kind: z.enum(['supplement', 'prototype', 'interaction', 'other']),
  targetType: z.enum(['local', 'web']), label: z.string(), target: z.string(),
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
  questionAction,
  z.object({ kind: z.literal('confirmContent'), specId: identifier, scope: z.string().min(1).max(16_384),
    artifactDigest: digest }).strict(),
])
const mutation = z.object({
  expectedRevision: z.int().nonnegative(), expectedTarget: z.string().nullish(),
  requestId: identifier, action: z.record(z.string(), z.unknown()),
}).strict()
const metadataBlock = /<!--\s*yss-spec\s+([\s\S]*?)-->/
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
  // The Rust receipt hashes the serialized Action enum in field order, paired with its target version.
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

function markdown(root: string, relative: string) {
  if (!['.md', '.markdown'].includes(extname(relative).toLowerCase())) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台规格须使用 Markdown。')
  }
  const path = projectFile(root, relative)
  const bytes = readLocal(path, 2 * 1024 * 1024)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  return { text, digest: sha256(bytes), modifiedAt: lstatSync(path).mtime.toISOString() }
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
      guard = { questionDigest: question.digest, responseId: response?.id ?? null }
      return { token: sha256(JSON.stringify(sortedObject({ values, guard }))), values, question }
    }
    return { values, token: sha256(JSON.stringify(sortedObject({ values, guard }))) }
  }

  source(id: string) {
    const spec = this.spec(id)
    const project = this.project(String(spec.projectId))
    const sourcePath = String(spec.sourcePath)
    return { specId: id, sourcePath, ...markdown(getRoot(project), sourcePath), readAt: new Date().toISOString() }
  }

  private question(specId: string, questionId: string) {
    const meta = specMetadata(this.source(specId).text)
    const candidate = meta?.questions?.find(question => question.id === questionId)
    if (!candidate) throw notFound('问题已从原规格移除或不存在。')
    return questionView(candidate, this.store.questionResponses(specId))
  }

  requestMaterial(specId: string) {
    const spec = this.spec(specId)
    const project = this.project(String(spec.projectId))
    const source = this.source(specId)
    const view = this.specView(spec, this.store.rows('confirmations'))
    const questions = view.content.questions.map(item => ({
      ...item, usage: item.state === 'pendingWriteback' ? 'copyAnswer' : item.state,
    }))
    return { specId, projectRoot: project.rootPath, sourcePath: source.sourcePath, sourceDigest: source.digest,
      readAt: source.readAt, questions, history: questions.flatMap(item => item.history), text: [
        '# ' + spec.title, '', '主规格  ' + source.sourcePath, '已声明范围  ' + (view.content.scope || '尚未声明'),
        '', ...questions.filter(item => item.state !== 'resolved').map(item => '- ' + item.question.id + '  ' + item.question.title),
      ].join('\n'),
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
    for (const record of [...personal, ...declared]) {
      let target = record.target
      if (root && record.targetType === 'local' && record.kind === 'prototype' && builtPrototypePath(target)) {
        try { target = resolvePrototypeEntry(root, target).path } catch { /* Preserve the link and report its health. */ }
      }
      resolved.set(`${record.targetType}:${target}`, { ...record, target })
    }
    const sourcePath = String(spec.sourcePath)
    const conventional = sourcePath.match(/(?:^|\/)([^/]+)\/\1-spec\.md$/)
    if (root && conventional) {
      const key = conventional[1]
      if (![...resolved.values()].some(record => record.kind === 'interaction')) {
        const target = sourcePath.slice(0, -'-spec.md'.length) + '-interaction.md'
        try {
          if (!resolved.has('local:' + target) && !specMetadata(markdown(root, target).text)) {
            resolved.set('local:' + target, { kind: 'interaction', targetType: 'local', target, label: '交互说明' })
          }
        } catch { /* An optional convention does not register an absent or invalid document. */ }
      }
      if (![...resolved.values()].some(record => record.kind === 'prototype')) {
        const directory = `prototypes/${key}`
        const source = directory + '/index.html'
        try {
          const { path: target } = resolvePrototypeEntry(root, directory + '/dist/index.html')
          if (!resolved.has('local:' + target)) {
            resolved.set('local:' + target, { kind: 'prototype', targetType: 'local', target, label: '高保真交互原型' })
          }
        } catch {
          try {
            if (!resolved.has('local:' + source) && lstatSync(projectFile(root, source)).isFile()) {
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
    if (path === sourcePath) return artifactFile(path, source.digest, 'spec', Buffer.from(source.text, 'utf8'))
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
    return { scope: captured.scope, digest: observed, text: source.bytes.toString('utf8') }
  }

  private captureSpecVersion(spec: ModelRow, root: string, observed?: {
    source: ReturnType<typeof markdown>
    meta: z.infer<typeof metadata>
    questionReview: ReturnType<typeof inspectQuestions>
  }, mode: 'candidate' | 'archive' = 'candidate') {
    if (inside(root, this.store.directory)) throw new WorkbenchError('UNSAFE_PATH', '工程包含工作台数据目录。', 403)
    const sourcePath = String(spec.sourcePath)
    const source = observed?.source ?? markdown(root, sourcePath)
    const meta = observed?.meta ?? specMetadata(source.text)
    if (!meta || !meta.scope.trim() || meta.contentStatus !== 'ready' ||
        (source.text.match(/<!-- yss-spec/g)?.length ?? 0) !== 1 ||
        mode === 'candidate' && this.store.extensionById('specMaterialReview', String(spec.id))) {
      throw new WorkbenchError('NOT_READY', '此候选尚无法核对该规格的现行采用版本。', 409)
    }
    const { scope, blockers } = observed?.questionReview ??
      inspectQuestions(meta.scope, meta.questions ?? [], this.store.questionResponses(String(spec.id)))
    if (blockers.length) throw new WorkbenchError('NOT_READY', blockers.join('\n'), 409)
    const primary = Buffer.from(source.text, 'utf8')
    const files = new Map([[sourcePath, artifactFile(sourcePath, source.digest, 'spec', primary)]])
    const inputs = [{ path: sourcePath, sha256: source.digest }]
    let totalBytes = primary.length
    const maxBytes = 48 * 1024 * 1024
    for (const item of this.resolvedResources(spec, meta, root).values()) {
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
        } else {
          const bytes = readLocal(projectFile(root, item.target), 16 * 1024 * 1024)
          captured = [artifactFile(item.target, sha256(bytes), item.kind, bytes)]
          inputs.push(captured[0])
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
    return { scope, digest: materialDigest(scope, inputs), inputs, files: [...files.values()].sort(byPath) }
  }

  adoptedVersion(spec: ModelRow, root: string): string {
    const captured = this.captureVersion(spec, root)
    const confirmation = this.store.latestConfirmation(String(spec.id))
    if (confirmation?.scope !== captured.scope || confirmation?.artifactDigest !== captured.digest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '当前资料与原采用版本不一致，请先独立核对。', 409)
    }
    return captured.digest
  }

  snapshot(filter?: string) {
    const catalog = this.catalog()
    const sources = filter ? [this.spec(filter)] : catalog.specs
    const projects = catalog.projects.map(projectView)
    const confirmations = this.store.rows('confirmations')
    return {
      ...catalog, projects,
      specs: sources.map(record => this.specView(record, confirmations)),
      history: this.store.rows('history'),
      tasks: this.store.rows('tasks').map(record => ({ record, resources: [] })),
      stageRecords: this.store.rows('stage_records'), progress: {},
    }
  }

  specView(record: ModelRow, confirmations: ModelRow[]) {
    const historical = confirmations.filter(item => item.specId === record.id)
    const responses = this.store.questionResponses(String(record.id))
    let sourceHealth = 'available'
    let sourceMessage: string | null = null
    let sourceModifiedAt: string | null = null
    const blockers: string[] = []
    let canConfirm = false
    let scope = ''
    let status = 'unmarked'
    let metadataError: string | null = null
    let meta: ReturnType<typeof specMetadata>
    let questions: ReturnType<typeof questionView>[] = []
    let currentDigest: string | null = null
    let root: string | undefined
    try {
      root = getRoot(this.project(String(record.projectId)))
      const source = markdown(root, String(record.sourcePath))
      sourceModifiedAt = source.modifiedAt
      const block = source.text.match(metadataBlock)
      if (block) {
        try {
          meta = metadata.parse(parseJson(block[1]))
          const questionReview = inspectQuestions(meta.scope, meta.questions ?? [], responses)
          scope = questionReview.scope
          questions = questionReview.questions
          blockers.push(...questionReview.blockers)
          status = meta.contentStatus ? 'draft' : 'unmarked'
          if (meta.contentStatus === 'ready' && !blockers.length) {
            try {
              const captured = this.captureSpecVersion(record, root, { source, meta, questionReview })
              currentDigest = captured.digest
              const adopted = historical.at(-1)
              if (adopted?.artifactDigest === currentDigest && adopted.scope === scope) {
                status = 'confirmed'
              } else if (record.active === true && this.project(String(record.projectId)).active === true) {
                status = 'ready'
                canConfirm = true
              }
            } catch (cause) {
              blockers.push(cause instanceof WorkbenchError ? cause.message : '当前来源或关联材料的采用状态待核对。')
            }
          }
        } catch {
          metadataError = '规格元数据无法核对。'
        }
      }
    } catch (error) {
      sourceHealth = missing(error) ? 'missing' : 'unreadable'
      sourceMessage = '规格来源不可读，已保存的登记和历史仍可查看。'
    }
    const availableRoot = root && !inside(root, this.store.directory) ? root : undefined
    const resources = Array.from(this.resolvedResources(record, meta, availableRoot).values(), record => {
      if (record.targetType === 'web') return { record, health: 'external', message: null }
      try {
        if (!availableRoot) throw new Error()
        if (record.kind === 'prototype') resolvePrototypeEntry(availableRoot, record.target)
        else if (!lstatSync(projectFile(availableRoot, record.target)).isFile()) throw new Error()
        return { record, health: 'available', message: null }
      } catch (cause) {
        const health = missing(cause) ? 'missing'
          : cause instanceof WorkbenchError && cause.code === 'UNSUPPORTED_FORMAT' ? 'unsupported' : 'unreadable'
        return { record, health, message: cause instanceof WorkbenchError ? cause.message : '关联文件待核对。' }
      }
    })
    const problem = resources.find(item => item.health !== 'available' && item.health !== 'external')
    const sourceFailure = sourceMessage ?? metadataError
    const sourceProblem = sourceFailure
      ? { message: sourceFailure }
      : problem ? { message: problem.message!, resourcePath: problem.record.target } : undefined
    return {
      record, sourceHealth, sourceMessage, sourceProblem, sourceModifiedAt, resources, progress: null,
      content: {
        status, scope, metadataError, questions, artifactDigest: currentDigest, confirmations: historical,
        observedArtifactDigest: currentDigest, confirmedVersion: historical.at(-1), canConfirm, blockers,
        needsReconfirmation: historical.length > 0 && canConfirm,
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
    const request = z.object({ root: localPath, source: localPath, requestId: identifier }).strict().parse(input)
    if (!isAbsolute(request.root)) throw new WorkbenchError('INVALID_INPUT', '请选择工程的绝对路径。')
    let rootPath = resolve(request.root)
    try { rootPath = realpathSync(rootPath) } catch (error) {
      if (!missing(error)) throw error
    }
    const fingerprint = sha256(JSON.stringify(['register', rootPath, request.source]))
    return this.store.mutate(request.requestId, fingerprint, undefined, () => {
      if (absoluteDirectory(rootPath) !== rootPath || inside(rootPath, this.store.directory)) {
        throw new WorkbenchError('UNSAFE_PATH', '工程目录身份已改变或包含工作台数据目录。')
      }
      const source = markdown(rootPath, request.source)
      const at = new Date().toISOString()
      const { project } = this.ensureProject(rootPath, undefined, at)
      if (!project.active) throw new WorkbenchError('CONFLICT', '该工程已停用。', 409)
      const projectId = project.id
      const prior = this.store.rows('specs').find(spec => spec.projectId === projectId && spec.sourcePath === request.source)
      if (prior) return { changed: false, result: { projectId, specId: prior.id, taskIds: [], viewId: null } }
      const record = this.newSpec(projectId, request.source, source.text, at)
      this.store.saveSpec(record)
      this.store.appendHistory({ id: newId(), projectId, specId: record.id, taskId: null, lifecycleStage: null, at, changes: historyField(null, record) })
      return { changed: true, result: { projectId, specId: record.id, taskIds: [], viewId: null } }
    })
  }

  private newSpec(projectId: string, sourcePath: string, document: string, time: string) {
    const title = document.match(/^#\s+(.+)$/m)?.[1].trim() || basename(sourcePath)
    return {
      id: newId(), projectId, sourcePath, title: title.slice(0, 200), stage: 'unmarked', status: 'unmarked',
      nextAction: '', blocker: '', notes: '', resources: [], active: true, createdAt: time, updatedAt: time, lastVisitedAt: null,
    }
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
    return fingerprint === receipt.requestDigest
      ? { found: true, matches: true, result: receipt.result }
      : { found: true, matches: false }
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
    const fingerprint = mutationDigest(action, request.expectedTarget)
    return this.store.mutate(request.requestId, fingerprint, byTarget ? undefined : request.expectedRevision, () => {
      if (byTarget && this.editableTarget({ action }).token !== request.expectedTarget)
        throw new WorkbenchError('CONCURRENT_CHANGE', '编辑对象已变化，请重新核对后保存。', 409)
      const time = new Date().toISOString()
      const mutation = (projectId: string, specId: string | null, before: ModelRow | null, after: ModelRow, lifecycleStage: string | null = null) => {
        const changed = !isDeepStrictEqual(before, after)
        if (changed) this.store.appendHistory({ id: newId(), projectId, specId, taskId: null, lifecycleStage,
          at: time, changes: historyField(before, after) })
        return { changed, result: { projectId, specId, taskIds: [], viewId: null } }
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
        const record = this.newSpec(action.projectId, action.sourcePath, source.text, time)
        this.store.saveSpec(record)
        return mutation(action.projectId, record.id, null, record)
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
        return mutation(after.id, null, before, after)
      }
      const before = this.spec(action.specId)
      const projectId = String(before.projectId)
      if (action.kind === 'confirmContent') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        this.assertProjectIdle(String(project.rootPath))
        const captured = this.captureVersion(before, getRoot(project))
        if (captured.scope !== action.scope || captured.digest !== action.artifactDigest)
          throw new WorkbenchError('CONCURRENT_CHANGE', '来源或确认范围已改变，请重新核对。', 409)
        const prior = this.store.latestConfirmation(action.specId)
        if (prior?.scope === captured.scope && prior.artifactDigest === captured.digest)
          return { changed: false, result: { projectId, specId: action.specId, taskIds: [], viewId: null, confirmation: prior } }
        const record = { id: newId(), specId: action.specId, scope: captured.scope,
          artifactDigest: captured.digest, createdAt: time }
        saveSnapshot(this.store, record, captured)
        this.store.saveConfirmation(record)
        const { result } = mutation(projectId, action.specId, null, record)
        return { changed: true, result: { ...result, confirmation: record } }
      }
      if (action.kind === 'respondQuestion') {
        const project = this.project(projectId)
        if (project.active !== true || before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        this.assertProjectIdle(String(project.rootPath))
        const { question } = this.question(action.specId, action.questionId)
        checkQuestionResponse(question, action)
        const { kind: _kind, responseKind, ...fields } = action
        const response = { ...fields, id: newId(), kind: responseKind, createdAt: time }
        this.store.saveQuestionResponse(response)
        this.store.saveSpec({ ...before, id: action.specId, projectId, updatedAt: time })
        const { result } = mutation(projectId, action.specId, null, response)
        return { changed: true, result: { ...result, responseId: response.id } }
      }
      if (action.kind === 'editSpec' || action.kind === 'setStageRecord') {
        const project = this.project(projectId)
        if (project.active !== true || action.kind === 'setStageRecord' && before.active !== true)
          throw new WorkbenchError('CONFLICT', '请先恢复原工程和规格。', 409)
        validateResources(action.resources)
        if (action.kind === 'setStageRecord') {
          const { kind: _kind, ...values } = action
          if (['blocked', 'skipped'].includes(action.progress) && !action.note.trim())
            throw new WorkbenchError('INVALID_INPUT', '受阻或跳过阶段必须填写说明。')
          const prior = this.store.rows('stage_records').find(row => row.specId === action.specId && row.stage === action.stage) ?? null
          if ((!prior && action.progress === 'unmarked' && !action.note && !action.resources.length) ||
              prior && Object.entries(values).every(([key, value]) => isDeepStrictEqual(prior[key], value)))
            return { changed: false, result: { projectId, specId: action.specId, taskIds: [], viewId: null } }
          const record = { ...values, updatedAt: time }
          this.store.saveStageRecord(record)
          this.store.saveSpec({ ...before, id: action.specId, projectId, updatedAt: time })
          return mutation(projectId, action.specId, prior, record, action.stage)
        }
        const { kind: _kind, specId, ...fields } = action
        if (fields.status === 'blocked' && !fields.blocker.trim())
          throw new WorkbenchError('INVALID_INPUT', '阻塞状态必须填写说明。')
        if (!['.md', '.markdown'].includes(extname(fields.sourcePath).toLowerCase()))
          throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台规格须使用 Markdown。', 422)
        if (fields.sourcePath !== before.sourcePath || fields.active !== before.active)
          this.assertProjectIdle(String(project.rootPath))
        if (fields.sourcePath !== before.sourcePath) {
          const normalized = fields.sourcePath.normalize('NFC').toLowerCase()
          const other = this.store.rows('specs').some(row => row.id !== specId && row.projectId === projectId &&
            String(row.sourcePath).normalize('NFC').toLowerCase() === normalized)
          if (other) throw new WorkbenchError('CONFLICT', '该规格文件已登记。', 409)
          markdown(getRoot(project), fields.sourcePath)
        }
        let after: ModelRow & { id: string, projectId: string } = { ...before, ...fields, id: specId, projectId }
        if (!isDeepStrictEqual(before, after)) {
          after = { ...after, updatedAt: time }
          this.store.saveSpec(after)
        }
        return mutation(projectId, specId, before, after)
      }
      const after = { ...before, id: action.specId, projectId: String(before.projectId), lastVisitedAt: time }
      this.store.saveSpec(after)
      return mutation(after.projectId, after.id, before, after)
    })
  }

  private assertProjectIdle(root: string) {
    const busy = listJobRows(this.store).some(job => !finishedJobs.has(String(job.status)) &&
      Array.isArray(job.roots) && job.roots.some(path => typeof path === 'string' && isAbsolute(path) &&
        (path === root || inside(path, root) || inside(root, path))))
    if (busy) throw new WorkbenchError('LOCKED', '该工程存在待结算作业，请处理后重试。', 409)
  }
}
