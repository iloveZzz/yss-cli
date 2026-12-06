import { lstatSync, realpathSync } from 'node:fs'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { inside, missing, readLocal } from './paths.js'
import { identifier, sha256, WorkbenchError } from './protocol.js'
import { newId, parseJson, type ModelRow, type WorkbenchStore } from './store.js'

const shortText = z.string().trim().min(1).max(200)
const localPath = z.string().min(1).max(4096)
const actions = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addProject'), rootPath: localPath, name: shortText.nullish() }).strict(),
  z.object({ kind: z.literal('addSpec'), projectId: identifier, sourcePath: localPath }).strict(),
  z.object({ kind: z.literal('visitSpec'), specId: identifier }).strict(),
])
const mutation = z.object({
  expectedRevision: z.int().nonnegative(), expectedTarget: z.string().nullish(),
  requestId: identifier, action: z.record(z.string(), z.unknown()),
}).strict()
const metadataBlock = /<!--\s*yss-spec\s+([\s\S]*?)-->/
const resource = z.object({
  kind: z.enum(['supplement', 'prototype', 'interaction', 'other']),
  targetType: z.enum(['local', 'web']),
  label: z.string(),
  target: z.string(),
})
const metadata = z.object({
  schemaVersion: z.literal(1),
  scope: z.string(),
  contentStatus: z.enum(['draft', 'ready']).optional(),
  resources: z.array(resource).max(100).optional(),
  questions: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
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
    : { kind: action.kind, specId: action.specId }
  return sha256(JSON.stringify([payload, input.expectedTarget ?? null]))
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

export function projectFile(root: string, relative: string): string {
  if (relative.includes('\\') || relative.includes(':') || relative.includes('\0') ||
      relative.split('/').some(part => part === '' || part === '.' || part === '..' || part === '.git')) {
    throw new WorkbenchError('UNSAFE_PATH', '工作台文件须在已登记工程内。')
  }
  const path = resolve(root, relative)
  const canonical = realpathSync(path)
  if (!inside(root, canonical) || canonical !== path) {
    throw new WorkbenchError('UNSAFE_PATH', '文件路径越界或发生改变。')
  }
  return path
}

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

  source(id: string) {
    const spec = this.spec(id)
    const project = this.project(String(spec.projectId))
    const sourcePath = String(spec.sourcePath)
    return { specId: id, sourcePath, ...markdown(getRoot(project), sourcePath), readAt: new Date().toISOString() }
  }

  adoptedVersion(spec: ModelRow, root: string): string {
    const sourcePath = String(spec.sourcePath)
    const source = markdown(root, sourcePath)
    const meta = specMetadata(source.text)
    if (!meta || !meta.scope.trim() || meta.contentStatus !== 'ready' ||
        (source.text.match(/<!-- yss-spec/g)?.length ?? 0) !== 1 ||
        (meta.questions?.length ?? 0) > 0 ||
        this.store.extensionById('specMaterialReview', String(spec.id))) {
      throw new WorkbenchError('NOT_READY', '此候选尚无法核对该规格的现行采用版本。', 409)
    }
    const knownTargets = new Set(z.array(z.string()).parse(spec.sourceResourceTargets ?? []))
    const personal = z.array(resource).parse(spec.resources ?? [])
      .filter(record => !knownTargets.has(`${record.targetType}:${record.target}`))
    const merged = new Map([...personal, ...(meta.resources ?? [])].map(record => [`${record.targetType}:${record.target}`, record]))
    const conventional = sourcePath.match(/(?:^|\/)([^/]+)\/\1-spec\.md$/)
    if (conventional) {
      const key = conventional[1]
      for (const path of [
        `${sourcePath.slice(0, sourcePath.lastIndexOf('/'))}/${key}-interaction.md`,
        `prototypes/${key}/dist/index.html`, `prototypes/${key}/index.html`,
      ]) {
        try {
          lstatSync(resolve(root, path))
          throw new WorkbenchError('NOT_READY', '此候选尚无法复核自动关联的交互或原型。', 409)
        } catch (error) {
          if (!missing(error)) throw error
        }
      }
    }
    const inputs = [[sourcePath, source.digest]]
    for (const item of merged.values()) {
      if (item.targetType !== 'local' || item.kind === 'prototype' || item.target === sourcePath) {
        throw new WorkbenchError('NOT_READY', '此候选尚无法复核关联原型或外部资料。', 409)
      }
      inputs.push([item.target, sha256(readLocal(projectFile(root, item.target), 16 * 1024 * 1024))])
    }
    inputs.sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
    const fingerprint = sha256(JSON.stringify([meta.scope, inputs]) + '\n')
    const confirmation = this.store.latestConfirmation(String(spec.id))
    if (confirmation?.scope !== meta.scope || confirmation?.artifactDigest !== fingerprint) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '当前资料与原采用版本不一致，请先独立核对。', 409)
    }
    return fingerprint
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
    const storedResources = z.array(resource).safeParse(record.resources ?? [])
    let sourceHealth = 'available'
    let sourceMessage: string | null = null
    let sourceModifiedAt: string | null = null
    const blockers = ['此候选支持查看历史确认，当前版本确认仍须在已支持的入口办理。']
    let scope = ''
    let status = 'unmarked'
    let metadataError: string | null = null
    let declared: z.infer<typeof resource>[] = []
    let questions: unknown[] = []
    let currentDigest: string | null = null
    let root: string | undefined
    try {
      root = getRoot(this.project(String(record.projectId)))
      const source = markdown(root, String(record.sourcePath))
      sourceModifiedAt = source.modifiedAt
      const block = source.text.match(metadataBlock)
      if (block) {
        try {
          const meta = metadata.parse(parseJson(block[1]))
          scope = meta.scope
          status = meta.contentStatus ?? 'unmarked'
          declared = meta.resources ?? []
          questions = (meta.questions ?? []).map(question => ({
            question: { ...question, resolution: question.resolution ?? '', appliedDecisionId: question.appliedDecisionId ?? null },
            digest: '', state: question.status === 'open' ? 'open' : 'responseUnverified', response: null,
            history: responses.filter(item => item.questionId === question.id)
              .map(response => ({ response, reason: '迁入的历史答复，适用范围待核对。' })).reverse(),
          }))
          if (historical.length) {
            try {
              currentDigest = this.adoptedVersion(record, root)
              status = 'confirmed'
            } catch {
              blockers.push('当前来源或关联材料的采用状态待核对。')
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
    const resources = new Map([...declared, ...(storedResources.success ? storedResources.data : [])]
      .map(record => [record.target, record]))
    return {
      record, sourceHealth, sourceMessage, sourceModifiedAt, progress: null,
      resources: Array.from(resources.values(), record => {
        if (record.targetType === 'web') return { record, health: 'external', message: null }
        try {
          if (!root || !lstatSync(projectFile(root, record.target)).isFile()) throw new Error()
          return { record, health: 'available', message: null }
        } catch {
          return { record, health: 'unreadable', message: '关联文件待核对。' }
        }
      }),
      content: {
        status, scope, metadataError, questions, artifactDigest: currentDigest, confirmations: historical,
        confirmedVersion: historical.at(-1), canConfirm: false, blockers, needsReconfirmation: false,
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
      : request.expectedTarget == null ? sha256(JSON.stringify(sortedObject(action.data))) : null
    return fingerprint === receipt.requestDigest
      ? { found: true, matches: true, result: receipt.result }
      : { found: true, matches: false }
  }

  command(input: unknown) {
    const request = mutation.parse(input)
    const parse = actions.safeParse(request.action)
    if (!parse.success) {
      if (typeof request.action.kind === 'string' && !['addProject','addSpec','visitSpec'].includes(request.action.kind)) {
        throw new WorkbenchError('NOT_IMPLEMENTED', '这个工作台操作尚未迁移。', 501)
      }
      throw parse.error
    }
    const previous = this.matchReceipt(request.requestId, request)
    if (previous.found) {
      if (previous.matches) return previous.result
      throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
    }
    if (request.expectedTarget != null) {
      throw new WorkbenchError('NOT_IMPLEMENTED', '此候选尚不支持目标版本写入。', 501)
    }
    const action = parse.data
    const fingerprint = sha256(JSON.stringify(sortedObject(action)))
    return this.store.mutate(request.requestId, fingerprint, request.expectedRevision, () => {
      const time = new Date().toISOString()
      const mutation = (projectId: string, specId: string | null, before: ModelRow | null, after: ModelRow) => {
        this.store.appendHistory({ id: newId(), projectId, specId, taskId: null, lifecycleStage: null, at: time, changes: historyField(before, after) })
        return { changed: true, result: { projectId, specId, taskIds: [], viewId: null } }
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
      const before = this.spec(action.specId)
      const after = { ...before, id: action.specId, projectId: String(before.projectId), lastVisitedAt: time }
      this.store.saveSpec(after)
      return mutation(after.projectId, after.id, before, after)
    })
  }
}
