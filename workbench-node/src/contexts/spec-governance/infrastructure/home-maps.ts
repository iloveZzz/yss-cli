import { projectRoles, registrationName, renderChannelMap, scenarioMapDigest, type ChannelHomeTarget } from './scenario-map.js'
export type { ChannelHomeTarget } from './scenario-map.js'
import { execFile } from 'node:child_process'
import { lstatSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { inside, missing, readLocal } from '../../../kernel/app-paths.js'
import { digest, identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type WorkbenchStore } from '../../../store.js'
import { historyField } from './spec-registrations.js'
import { absoluteDirectory, projectFile, type Workbench } from './workbench.js'

const aliases = {
  id: ['仓库标识', '工程标识', '标识'],
  responsibility: ['职责'],
  git: ['Git 身份', 'Git 身份与子路径', '已核实的 Git 身份'],
  documents: ['资料入口', '资料入口示意', '资料入口（路径属于所列仓）'],
  relations: ['关联', '已知关系示意', '关系与查找提示'],
  hints: ['查找提示（可选）', '查找提示'],
  access: ['托管与权限'],
}
type Column = keyof typeof aliases
type Columns = Partial<Record<Column, string>>
const keys = Object.keys(aliases) as Column[]
const columns = z.partialRecord(z.enum(keys), z.string().trim().min(1).max(200))
const localPath = z.string().min(1).max(4096)
const field = z.string().refine(value => Buffer.byteLength(value) <= 8192 && !/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(value))
const rowType = z.object({
  id: field.refine(value => value.trim().length > 0 && Buffer.byteLength(value) <= 128),
  responsibility: field, git: field, documents: field, relations: field,
  hints: field.default(''), readOnly: z.boolean().optional(),
}).strict()
const rowsType = z.array(rowType).max(256)
type HomeRow = z.infer<typeof rowType>
const importInput = z.object({
  root: localPath, sourcePath: localPath.nullish(), columnMapping: columns.nullish(), rows: rowsType.nullish(),
}).strict()
const homeType = z.object({
  id: identifier, root: localPath, name: z.string().nullish(), sourcePath: localPath, sourceDigest: digest,
  scenarioMapDigest: digest.optional(), rows: rowsType, warnings: z.array(z.string()), requiresReview: z.boolean(), importedAt: z.string(),
  removedAt: z.string().optional(),
})
type Home = z.infer<typeof homeType>
const bindingType = z.object({ entryId: z.string(), rootPath: localPath, projectId: identifier.nullish() }).strict()
const bindingRecord = z.object({
  homeId: identifier, sourceDigest: digest, rowsDigest: digest.nullish(), updatedAt: z.string(),
  bindings: z.array(bindingType.extend({ localIdentity: digest.optional() })).max(256),
})
const bindInput = z.object({
  homeId: identifier, sourceDigest: digest, bindings: z.array(bindingType).max(256),
}).strict()
const removeInput = z.object({ homeId: identifier, revision: digest }).strict()
const runGit = promisify(execFile)

function issue(message: string, entryId?: string, status = 400, code = 'INVALID_INPUT') {
  return new WorkbenchError(code, message, status, entryId ? { entryId } : undefined)
}

function relativePath(value: string) {
  return !/[:\\<>"|?*\p{Cc}]/u.test(value) && value.split('/').every(part =>
    !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && !/[ .]$/.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(part))
}

function checkoutDirectory(raw: string) {
  if (raw.split(/[\\/]/).includes('..')) throw issue('目录不能包含上级路径。')
  const path = absoluteDirectory(raw)
  const { dev, ino } = lstatSync(path, { bigint: true })
  return { raw, path, dev, ino }
}
type Directory = ReturnType<typeof checkoutDirectory>

function unchanged(directory: Directory) {
  const observed = checkoutDirectory(directory.raw)
  if (observed.path !== directory.path || observed.dev !== directory.dev || observed.ino !== directory.ino) {
    throw issue('本机目录在核对期间发生变化。', undefined, 409, 'CONCURRENT_CHANGE')
  }
}

function mapError(cause: unknown): WorkbenchError {
  const hint = missing(cause)
    ? '核对 Home 根目录及 REPOSITORIES.md 或指定的地图文件。'
    : '确认仓库地图是 Home 目录内可读的 UTF-8 文件。'
  return new WorkbenchError(cause instanceof WorkbenchError ? cause.code : 'HOME_MAP_UNREADABLE',
    missing(cause) ? '找不到仓库地图文件。' : '无法读取仓库地图。',
    cause instanceof WorkbenchError ? cause.status : missing(cause) ? 404 : 400,
    { reason: 'home_map_unreadable', hint })
}

function homeDirectory(raw: string) {
  try { return checkoutDirectory(raw) } catch (cause) { throw mapError(cause) }
}

function readMap(store: WorkbenchStore, root: Directory, sourcePath: string) {
  try {
    if (!relativePath(sourcePath)) throw issue('地图须使用 Home 内的相对路径。')
    const path = projectFile(root.path, sourcePath)
    if (inside(store.directory, path)) throw issue('工作台数据文件不能作为仓库地图。')
    const bytes = readLocal(path, 2 * 1024 * 1024)
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    unchanged(root)
    return { source, sourceDigest: sha256(bytes) }
  } catch (cause) {
    throw mapError(cause)
  }
}

function mapTitle(source: string) {
  const heading = source.split(/\r?\n/, 20).map(line => line.trim()).find(line => line.startsWith('# '))?.slice(2).trim()
  const name = heading?.replace(/(?:产品仓库地图|仓库地图)$/, '').trim() || heading
  return name && Array.from(name).length <= 128 ? name : undefined
}

function remoteUrl(raw: string) {
  const address = raw.trim().replace(/^\x60+|\x60+$/g, '')
  const scp = address.match(/^git@([^:]+):(.+)$/)
  try { return new URL(scp ? 'ssh://' + scp[1] + '/' + scp[2] : address) } catch { return undefined }
}

function hasCredentials(url: URL) {
  return !!(url.password || url.search || url.hash || (url.username && !(url.protocol === 'ssh:' && url.username === 'git')))
}

function remoteKey(raw: string) {
  const url = remoteUrl(raw)
  return url?.hostname && !hasCredentials(url)
    ? (url.host + url.pathname.replace(/\/+$/, '').replace(/\.git$/, '')).toLowerCase()
    : undefined
}

const remotes = (value: string) => value.split(/[\s\x60<>()\[\]；，;,]+/u)
export function rowRemote(row: HomeRow) {
  return remotes(row.git).map(remoteKey).find(key => key !== undefined)
}

function rowSubpath(row: HomeRow) {
  const explicit = Array.from(row.git.matchAll(/子路径[\s:：]*\x60([^\x60]*)/gu),
    ([, path]) => path.trim().replace(/\/+$/, ''))
  if (explicit.length > 1 || explicit.some(path => path !== '.' && !relativePath(path))) {
    throw issue('地图中的仓内子路径无效或不唯一。', row.id)
  }
  if (explicit.length) return explicit[0]
  const paths = row.git.split('\x60').map(path => path.trim().replace(/\/+$/, '')).filter(path =>
    path === '.' || (path.includes('/') && !/\s/.test(path) && relativePath(path)))
  return paths.length === 1 ? paths[0] : undefined
}

function cells(line: string) {
  return line.trim().replace(/^\|+|\|+$/g, '').split('|').map(cell => cell.trim().replace(/^\x60+|\x60+$/g, ''))
}

function parseTable(source: string, mapping: Columns = {}) {
  const lines = source.split(/\r?\n/)
  const rows: HomeRow[] = []
  const warnings: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trimStart().startsWith('|')) continue
    const headers = cells(lines[index])
    const column = (key: Column) => headers.findIndex(value => mapping[key] !== undefined ? mapping[key] === value : aliases[key].includes(value))
    const id = column('id')
    if (id === -1) continue
    const responsibility = column('responsibility')
    const git = column('git')
    const documents = column('documents')
    const relations = column('relations')
    if ([responsibility, git, documents, relations].includes(-1)) {
      if (mapping.id || headers[id] !== '标识' || git !== -1) warnings.push('第 ' + (index + 1) + ' 行表头需要核对字段映射。')
      continue
    }
    const hints = column('hints')
    const access = column('access')
    const separator = lines[index + 1]
    if (separator?.trimStart().startsWith('|') && cells(separator).every(value => /^[-: ]*$/.test(value))) index += 1
    while (lines[index + 1]?.trimStart().startsWith('|')) {
      index += 1
      const values = cells(lines[index])
      if (values.length !== headers.length) {
        warnings.push('第 ' + (index + 1) + ' 行列数不一致，请核对。')
        continue
      }
      rows.push({ id: values[id], responsibility: values[responsibility], git: values[git],
        documents: values[documents], relations: values[relations], hints: values[hints] ?? '',
        readOnly: values[access]?.split(/[^a-zA-Z0-9-]/).includes('read-only-ref') || undefined })
      if (rows.length > 256) throw issue('仓库地图最多导入 256 行。')
    }
  }
  if (!rows.length) warnings.push('未可靠识别仓库地图，请核对字段映射或行内容。')
  for (const row of rows) {
    if (!rowRemote(row)) warnings.push(row.id + ' 的 Git 身份需要人工核对。')
    try { rowSubpath(row) } catch { warnings.push(row.id + ' 的仓内子路径需要人工核对。') }
  }
  return { rows, warnings }
}

function checkRows(rows: HomeRow[], sourceRows: HomeRow[]) {
  const ids = new Set<string>()
  return rowsType.parse(rows).map(row => {
    if (ids.has(row.id)) throw issue('地图标识需要唯一。', row.id)
    ids.add(row.id)
    for (const candidate of remotes(row.git)) {
      const url = remoteUrl(candidate)
      if (url && hasCredentials(url)) throw issue('Git 身份不得包含凭据。', row.id)
    }
    const readOnly = row.readOnly || sourceRows.some(original => {
      if (!original.readOnly) return false
      if (original.id === row.id) return true
      const remote = rowRemote(original)
      if (!remote || remote !== rowRemote(row)) return false
      try { return rowSubpath(original) === rowSubpath(row) } catch { return false }
    })
    return { ...row, readOnly: readOnly || undefined }
  })
}

function rowsDigest(home: Home) {
  // The legacy digest covers the declared row fields in their serialization order.
  return sha256(JSON.stringify(home.rows.map(({ id, responsibility, git, documents, relations, hints, readOnly }) =>
    ({ id, responsibility, git, documents, relations, hints, readOnly: readOnly || undefined }))))
}

function defaultMap(root: Directory) {
  try {
    lstatSync(join(root.path, 'REPOSITORIES.md'))
    return 'REPOSITORIES.md'
  } catch (cause) {
    if (!missing(cause)) throw mapError(cause)
    return 'README.md'
  }
}

function matchingRows(home: Home, current: ReturnType<typeof readMap>) {
  if (home.sourceDigest === current.sourceDigest) return home.rows
  if (!home.scenarioMapDigest || scenarioMapDigest(current.source) !== home.scenarioMapDigest) return
  const parsed = parseTable(current.source)
  if (parsed.warnings.some(w => !w.endsWith('的 Git 身份需要人工核对。')) ||
    parsed.rows.length !== home.rows.length || parsed.rows.some((r,i) => r.id !== home.rows[i].id)) return
  return rowsType.safeParse(home.rows.map((row,i) => ({ ...row, responsibility: parsed.rows[i].responsibility,
    documents: parsed.rows[i].documents }))).data
}

export function importHome(store: WorkbenchStore, input: unknown, productLayout = false) {
  const request = importInput.parse(input)
  const root = homeDirectory(request.root)
  const sourcePath = request.sourcePath ?? defaultMap(root)
  const { source, sourceDigest } = readMap(store, root, sourcePath)
  const existing = store.extensionRows('homeImport').find(home => home.root === root.path && home.sourcePath === sourcePath)
  if (existing?.removedAt && existing.sourceDigest === sourceDigest && !request.rows && !Object.keys(request.columnMapping ?? {}).length) {
    // Preserve manually reviewed rows when the same map is re-imported unchanged.
    const restored = homeType.parse(existing)
    delete restored.removedAt
    return store.saveExtension('homeImport', restored.id, { ...restored, importedAt: new Date().toISOString() })
  }
  const original = parseTable(source)
  const parsed = request.rows ? { rows: request.rows, warnings: [] }
    : request.columnMapping ? parseTable(source, request.columnMapping) : original
  const rows = checkRows(parsed.rows, original.rows)
  const id = existing ? identifier.parse(existing.id) : newId()
  const home = { id, ...(productLayout || existing?.scenarioMapDigest ? { scenarioMapDigest: scenarioMapDigest(source) } : {}), root: root.path, name: mapTitle(source), sourcePath, sourceDigest, rows,
    warnings: parsed.warnings, requiresReview: !!parsed.warnings.length, importedAt: new Date().toISOString() }
  if (existing && !existing.removedAt && existing.sourceDigest === sourceDigest && existing.requiresReview === home.requiresReview &&
      JSON.stringify(existing.warnings) === JSON.stringify(home.warnings) &&
      rowsDigest(homeType.parse(existing)) === rowsDigest(home)) return existing
  return store.saveExtension('homeImport', id, home)
}

async function verifyCheckout(row: HomeRow, directory: Directory, exactRoot = false, localProduct = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  async function git(...args: string[]) {
    try {
      const { stdout } = await runGit('git', ['-C', directory.path, ...args],
        { env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
          GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' }, timeout: 5000, maxBuffer: 16 * 1024 })
      return stdout.trim()
    } catch {
      throw issue('无法核对绑定目录的 Git 身份。', row.id, 409, 'CONFLICT')
    }
  }
  const expectedRemote = rowRemote(row)
  const subpath = rowSubpath(row) ?? (exactRoot ? '.' : undefined)
  const gitRoot = expectedRemote || subpath !== undefined
    ? absoluteDirectory(await git('rev-parse', '--show-toplevel')) : undefined
  if (expectedRemote && expectedRemote !== remoteKey(await git('remote', 'get-url', 'origin'))) {
    throw issue('绑定目录的 Git 远端与地图不一致。', row.id, 409, 'CONFLICT')
  }
  if (gitRoot && (!inside(gitRoot, directory.path) ||
      (subpath !== undefined && resolve(gitRoot, subpath) !== directory.path))) {
    throw issue('绑定目录与地图中的仓内子路径不一致。', row.id, 409, 'CONFLICT')
  }
  unchanged(directory)
  if ((!expectedRemote || localProduct) && exactRoot) {
    const identity = [directory.path, directory.dev.toString(), directory.ino.toString()]
    for (const flag of ['--absolute-git-dir', '--git-common-dir']) {
      const gitPath = resolve(directory.path, await git('rev-parse', flag))
      const info = checkoutDirectory(gitPath)
      const marker = lstatSync(join(info.path, 'HEAD'), { bigint: true })
      if (!marker.isFile() || info.path !== gitPath) throw issue('Git 检出指向异常。', row.id)
      identity.push(info.path, String(info.dev), String(info.ino), String(lstatSync(info.path, { bigint: true }).birthtimeNs))
    }
    await git('rev-parse', '--verify', 'HEAD^{commit}')
    if (!localProduct) identity.push(sha256(await git('remote', '-v')))
    unchanged(directory)
    return sha256(JSON.stringify(identity))
  }
}

function storedHomeMaps(store: WorkbenchStore) {
  return store.extensionRows('homeImport').map(record => homeType.parse(record))
}

export function recordedHomes(store: WorkbenchStore) {
  return storedHomeMaps(store).filter(home => !home.removedAt)
}

function removalRevision(home: Home, binding?: z.infer<typeof bindingRecord>) {
  return sha256(JSON.stringify([home, binding]))
}

// Only withdraw the registration. Existing channel pins and read-only checks still need
// the verified binding, even if the checkout or map is currently inaccessible.
export function removeHome(store: WorkbenchStore, input: unknown) {
  const { homeId, revision } = removeInput.parse(input)
  return store.mutateExtension(() => {
    const record = store.extensionById('homeImport', homeId)
    if (!record) throw issue('Home 导入记录不存在。', undefined, 404, 'NOT_FOUND')
    const home = homeType.parse(record)
    const result = { id: homeId, removed: true }
    if (home.removedAt) return { changed: false, result }
    const binding = bindingRecord.nullable().parse(store.extensionById('homeBinding', homeId))
    if (removalRevision(home, binding ?? undefined) !== revision) {
      throw issue('Home 登记或绑定已变化，请核对最新信息后再移除。', undefined, 409, 'CONCURRENT_CHANGE')
    }
    store.writeExtension('homeImport', homeId, { ...record, removedAt: new Date().toISOString() })
    return { changed: true, result }
  })
}

export function currentRecordedBindings(store: WorkbenchStore, home: Home) {
  const b = bindingRecord.nullable().parse(store.extensionById('homeBinding', home.id))
  return b && b.sourceDigest === home.sourceDigest && (b.rowsDigest ? b.rowsDigest === rowsDigest(home) : b.updatedAt >= home.importedAt)
    ? b.bindings : []
}
export function homeIdForProject(store: WorkbenchStore, projectId: string, root: string) {
  const homes = recordedHomes(store)
  const primary = homes.filter(home => home.root === root).map(home => home.id)
  const matches = primary.length ? primary : homes.filter(home => {
    const binding = bindingRecord.nullable().parse(store.extensionById('homeBinding', home.id))
    return binding?.bindings.some(entry => entry.projectId === projectId && entry.rootPath === root)
  }).map(home => home.id)
  return matches.length === 1 ? matches[0] : undefined
}

export async function listHomes(store: WorkbenchStore, homeId?: string, options?: { forExistingChannel: true }) {
  const homes = (homeId && options?.forExistingChannel ? storedHomeMaps(store) : recordedHomes(store))
    .filter(home => homeId === undefined || home.id === homeId)
  const bindings = new Map(store.extensionRows('homeBinding').map(record => {
    const binding = bindingRecord.parse(record)
    return [binding.homeId, binding]
  }))
  const projects = store.rows('projects')
  const result = []
  for (const home of homes) {
    let current: ReturnType<typeof readMap> | undefined
    let sourceError: { message: string, context?: Record<string, string> } | null = null
    try { current = readMap(store, checkoutDirectory(home.root), home.sourcePath) } catch (cause) {
      const error = cause instanceof WorkbenchError && cause.context?.reason === 'home_map_unreadable' ? cause : mapError(cause)
      sourceError = { message: error.message, context: error.context }
    }
    const binding = bindings.get(home.id)
    const currentRows = current && matchingRows(home, current)
    const stale = home.requiresReview || !currentRows || (binding !== undefined &&
      (binding.sourceDigest !== home.sourceDigest ||
        (binding.rowsDigest ? binding.rowsDigest !== rowsDigest(home) : binding.updatedAt < home.importedAt)))
    const projectIds = new Set(projects.filter(project => project.rootPath === home.root).map(project => String(project.id)))
    const entries = []
    for (const entry of binding?.bindings ?? []) {
      const row = home.rows.find(row => row.id === entry.entryId)
      let directory: Directory | undefined
      let identityMismatch = false
      try { directory = checkoutDirectory(entry.rootPath) } catch { /* Keep the saved binding visible. */ }
      if (directory && row && !stale) {
        try {
          const current = await verifyCheckout(row, directory, !!entry.localIdentity, !!home.scenarioMapDigest)
          if (entry.localIdentity && current !== entry.localIdentity) identityMismatch = true
        } catch { identityMismatch = true }
        if (!identityMismatch && entry.projectId &&
            projects.some(project => project.id === entry.projectId && project.rootPath === directory.path)) {
          projectIds.add(entry.projectId)
        }
      }
      entries.push({ ...entry, available: !!directory, identityMismatch })
    }
    result.push({ ...home, removalRevision: removalRevision(home, binding),
      rows: currentRows ?? home.rows, name: (current && mapTitle(current.source)) ?? home.name ?? null,
      projectIds: Array.from(projectIds).sort(), stale, bindings: entries, sourceError })
  }
  return { homes: result }
}

// Only repair untouched registrations created by the very same Home binding.
export function reconcileHomeProjectNames(store: WorkbenchStore) {
  if (!store.rows('projects').some(p => projectRoles.has(String(p.name)) && p.createdAt === p.updatedAt)) return
  store.mutateExtension(() => {
    const at = new Date().toISOString()
    let changed = false
    for (const record of store.extensionRows('homeBinding')) {
      const parsed = bindingRecord.safeParse(record)
      if (!parsed.success) continue
      for (const { projectId, rootPath, entryId } of parsed.data.bindings) {
        if (!projectId || !projectRoles.has(entryId) || !basename(rootPath).endsWith('-' + entryId)) continue
        const before = store.find('projects', projectId)
        if (!before || before.active !== true || (before.disposition ?? 'registered') !== 'registered' ||
            before.name !== entryId || before.rootPath !== rootPath ||
            before.createdAt !== parsed.data.updatedAt || before.updatedAt !== before.createdAt) continue
        const after = { ...before, id: projectId, name: basename(rootPath), updatedAt: at }
        store.saveProject(after)
        store.appendHistory({ id: newId(), projectId, specId: null, taskId: null, lifecycleStage: null,
          at, changes: historyField(before, after) })
        changed = true
      }
    }
    return { changed, result: {} }
  })
}

export async function bindHome(workbench: Workbench, input: unknown, forChannel = false) {
  const request = bindInput.parse(input)
  const store = workbench.store
  const record = store.extensionById('homeImport', request.homeId)
  if (!record) throw issue('Home 导入记录不存在。', undefined, 404, 'NOT_FOUND')
  const home = homeType.parse(record)
  if (home.removedAt) throw issue('此 Home 已移除，请重新导入地图后再绑定。', undefined, 409, 'CONCURRENT_CHANGE')
  const previous = store.extensionById('homeBinding', home.id)
  const root = homeDirectory(home.root)
  const verifyMap = () => {
    if (home.sourceDigest !== request.sourceDigest ||
        readMap(store, root, home.sourcePath).sourceDigest !== request.sourceDigest ||
        JSON.stringify(store.extensionById('homeImport', home.id)) !== JSON.stringify(record)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '仓库地图已变化。', 409, {
        reason: 'home_map_changed', hint: '重新读取地图并核对需要绑定的条目。',
      })
    }
  }
  verifyMap()
  if (home.requiresReview) throw issue('请先核对地图字段或确认人工整理的条目。')
  const ids = new Set<string>()
  const targets: { entryId: string, directory: Directory, localIdentity?: string }[] = []
  for (const { entryId, rootPath } of request.bindings) {
    const row = home.rows.find(row => row.id === entryId)
    if (!row || ids.has(entryId)) throw issue('地图条目不存在或重复绑定。', entryId)
    ids.add(entryId)
    let directory: Directory
    try { directory = checkoutDirectory(rootPath) } catch { throw issue('无法打开绑定目录。', entryId) }
    await verifyCheckout(row, directory)
    // Plain folders remain usable in the Home manager. Bot access additionally
    // requires a positively identified Git checkout at an explicitly bound path.
    const localIdentity = rowRemote(row) && !home.scenarioMapDigest ? undefined : await verifyCheckout(row, directory, true, !!home.scenarioMapDigest).catch(() => undefined)
    const prior = forChannel && previous ? bindingRecord.parse(previous).bindings.find(b => b.entryId === entryId) : undefined
    if (prior?.localIdentity && prior.localIdentity !== localIdentity)
      throw issue('本机 Git 身份已变化，请先在产品 Home 重新核对。', entryId)
    if (forChannel && (!rowRemote(row) || home.scenarioMapDigest) && !localIdentity) throw issue('无法核验本机 Git 身份。', entryId)
    targets.push({ entryId, directory, localIdentity })
  }
  verifyMap()
  if (JSON.stringify(store.extensionById('homeBinding', home.id)) !== JSON.stringify(previous)) {
    throw issue('Home 绑定在核对期间发生变化，请重新读取。', undefined, 409, 'CONCURRENT_CHANGE')
  }
  for (const { directory } of targets) unchanged(directory)
  // A channel confirms only the roots selected in the current request. Do not refresh pins, register
  // projects or restore stale permissions for other rows of the same map.
  const saved = forChannel && previous ? bindingRecord.parse(previous) : undefined
  if (saved && (saved.sourceDigest !== home.sourceDigest || saved.rowsDigest !== rowsDigest(home)))
    throw issue('已有绑定的地图版本已变化，请在产品 Home 重新核对。')
  if (saved) {
    const registered = workbench.catalog().projects
    const identical = targets.every(({ entryId, directory, localIdentity }) => {
      const binding = saved.bindings.find(b => b.entryId === entryId)
      return binding?.rootPath === directory.path && binding.localIdentity === localIdentity &&
        registered.some(p => p.id === binding.projectId && p.rootPath === directory.path &&
          p.active && (p.disposition ?? 'registered') === 'registered')
    })
    if (identical) return { ...home, bindings: saved.bindings, stale: false, boundAt: saved.updatedAt }
  }
  const others = saved?.bindings.filter(b => !ids.has(b.entryId)) ?? []
  const now = new Date().toISOString()
  const bound = bindingRecord.parse(store.saveExtension('homeBinding', home.id, () => ({
    homeId: home.id, sourceDigest: home.sourceDigest, rowsDigest: rowsDigest(home), updatedAt: now,
    bindings: [...others, ...targets.map(({ entryId, directory, localIdentity }) => ({
      ...(localIdentity ? { localIdentity } : {}),
      entryId, rootPath: directory.path,
      projectId: workbench.ensureProject(directory.path, registrationName(entryId, directory.path, home.name), now).project.id,
    }))],
  })))
  return { ...home, bindings: bound.bindings, stale: false, boundAt: now }
}

export function assertHomeWriteAllowed(store: WorkbenchStore, projectId: string, target: string) {
  for (const record of store.extensionRows('homeBinding')) {
    const binding = bindingRecord.parse(record)
    const entries = binding.bindings.filter(entry => entry.projectId === projectId || inside(entry.rootPath, target))
    if (!entries.length) continue
    const home = store.extensionById('homeImport', binding.homeId)
    if (home && homeType.parse(home).rows.some(row => row.readOnly && entries.some(entry => entry.entryId === row.id))) {
      throw issue('所选文件属于 Home 地图标记的只读参考工程。', undefined, 403, 'FORBIDDEN')
    }
  }
}


export interface BotHomeMember {
  key: string
  repositoryName?: string
  description: string
  readOnly: boolean
  choices: { root: string, projectId?: string, disposition: string, active: boolean, updatedAt?: string }[]
  fingerprint: string
  reason?: string
}

export interface BotHomeMap {
  productLayout?: boolean
  id: string
  name: string
  root: string
  sourcePath: string
  members: BotHomeMember[]
}

function memberFingerprint(row: HomeRow) {
  return sha256(JSON.stringify([row.id, rowRemote(row), rowSubpath(row), Boolean(row.readOnly)]))
}

function botMapRows(store: WorkbenchStore, root: Directory, sourcePath: string, home?: Home) {
  const { source, sourceDigest } = readMap(store, root, sourcePath)
  if (home?.scenarioMapDigest) {
    const rows = !home.requiresReview && matchingRows(home, { source, sourceDigest })
    if (!rows) throw issue('产品地图的成员、身份、权限或表格结构已变化，请重新核对。', undefined, 409, 'CONFLICT')
    return { name: mapTitle(source) ?? basename(root.path), rows, sourceDigest: home.sourceDigest }
  }
  const parsed = parseTable(source)
  const rows = parsed.warnings.length
    ? home?.sourceDigest === sourceDigest && !home.requiresReview ? home.rows : null
    : checkRows(parsed.rows, [...parsed.rows, ...(home?.rows ?? [])])
  if (!rows) throw issue('仓库地图需要核对字段。', undefined, 409, 'CONFLICT')
  return { name: mapTitle(source) ?? basename(root.path), rows, sourceDigest }
}

// A row without a known remote never participates in sibling/README discovery.
async function verifiedLocalBinding(store: WorkbenchStore, home: Home | undefined, sourceDigest: string, row: HomeRow) {
  if (!home || home.requiresReview || home.sourceDigest !== sourceDigest || (rowRemote(row) && !home.scenarioMapDigest)) return
  const saved = bindingRecord.safeParse(store.extensionById('homeBinding', home.id)).data
  if (!saved || saved.sourceDigest !== sourceDigest || saved.rowsDigest !== rowsDigest(home)) return
  const bound = saved.bindings.find(e => e.entryId === row.id)
  if (!bound?.localIdentity || !bound.projectId || internalCheckout(store.directory, bound.rootPath)) return
  const project = store.rows('projects').find(p => p.id === bound.projectId && p.rootPath === bound.rootPath)
  if (!project || (home.scenarioMapDigest && !project.active) || ['removed', 'archived'].includes(String(project.disposition))) return
  try {
    const dir = checkoutDirectory(bound.rootPath)
    if (dir.path !== bound.rootPath || await verifyCheckout(row, dir, true, !!home.scenarioMapDigest) !== bound.localIdentity) return
    return { path: dir.path, fingerprint: sha256(JSON.stringify([memberFingerprint(row),
      sourceDigest, saved.rowsDigest, bound.projectId, bound.localIdentity])) }
  } catch { return }
}

async function candidateCheckout(row: HomeRow, raw: string) {
  try {
    const dir = checkoutDirectory(raw)
    if (dir.path !== resolve(raw)) return null
    await verifyCheckout(row, dir, true)
    return dir.path
  } catch {
    return null
  }
}

function* relativeLinks(text: string) {
  for (const [, href] of text.matchAll(/\]\(([^\s()#?]+)(?:#[^)]*)?\)/g)) {
    let path: string
    try { path = decodeURIComponent(href) } catch { continue }
    if (path.startsWith('../') && !/[:\\\p{Cc}]/u.test(path)) yield path
  }
}

function linkedDirectories(text: string, root: string) {
  const paths = new Set<string>()
  for (const link of relativeLinks(text)) {
    const parts = link.split('/')
    while (parts[0] === '..') parts.shift()
    const first = parts[0]
    if (!first || first === '.' || parts.includes('..')) continue
    const base = resolve(root, link.split('/').slice(0, -parts.length).join('/'))
    const end = link.endsWith('/') ? parts.length - 1 : Math.max(1, parts.length - 1)
    for (let index = 1; index <= end; index += 1) {
      paths.add(resolve(base, ...parts.slice(0, index)))
      if (paths.size === 32) return [...paths]
    }
  }
  return [...paths]
}

function upstreamHomeRoots(root: string) {
  const roots = new Set<string>()
  for (const file of ['README.md', 'AGENTS.md']) {
    let source: string
    try {
      source = readLocal(projectFile(root, file), 512 * 1024).toString('utf8')
    } catch { continue }
    for (const path of relativeLinks(source)) {
      if (basename(path) !== 'REPOSITORIES.md' || path.endsWith('/')) continue
      roots.add(resolve(root, dirname(path)))
      if (roots.size === 32) return roots
    }
  }
  return roots
}

// Git also reports worktrees owned by other Workbench instances. Match the
// managed layout and its data directory, including projects below a Git root.
function internalCheckout(dataDir: string, path: string) {
  if (inside(dataDir, path)) return true
  if (!path.includes('worktrees')) return false
  for (let tree = path; tree !== dirname(tree); tree = dirname(tree)) {
    const parent = dirname(tree)
    if (!['delegation-worktrees', 'bot-delivery-worktrees'].includes(basename(parent)) ||
        !opaqueId.safeParse(basename(tree)).success) continue
    const owner = dirname(parent)
    try {
      if (['state.json', 'workbench.sqlite3'].some(file => lstatSync(join(owner, file), { throwIfNoEntry: false })?.isFile())) return true
    } catch { return true }
  }
  return false
}

async function gitWorktreePaths(path: string, row: HomeRow, exclude: string) {
  try {
    const { stdout } = await runGit('git', ['-C', path, 'worktree', 'list', '--porcelain', '-z'], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
        GIT_OPTIONAL_LOCKS: '0' },
      timeout: 4000, maxBuffer: 512 * 1024,
    })
    const subpath = rowSubpath(row) ?? '.'
    return stdout.split('\0').filter(line => line.startsWith('worktree '))
      .map(line => resolve(line.slice(9), subpath)).filter(root => !internalCheckout(exclude, root)).slice(0, 32)
  } catch {
    return []
  }
}

export async function discoverBotHomeMaps(store: WorkbenchStore, anchor: string, pinned?: string, priorAnchor?: string): Promise<BotHomeMap[]> {
  const root = checkoutDirectory(anchor).path
  const internal = absoluteDirectory(store.directory)
  if (internalCheckout(internal, root)) return []
  const imports = storedHomeMaps(store)
  const candidates = new Map<string, { root: string, sourcePath: string, home?: Home }>()
  const add = (rootPath: string, sourcePath = 'REPOSITORIES.md', home?: Home) => {
    if (internalCheckout(internal, rootPath)) return
    candidates.set(JSON.stringify([rootPath, sourcePath]), { root: rootPath, sourcePath, home })
  }
  const siblingRoots: string[] = []
  try {
    for (const entry of readdirSync(dirname(root), { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) siblingRoots.push(join(dirname(root), entry.name))
      if (siblingRoots.length >= 160) break
    }
  } catch { /* The explicit root and recorded bindings remain usable. */ }
  for (const path of new Set([root, ...upstreamHomeRoots(root), ...siblingRoots])) add(path)
  for (const home of imports) {
    // Do not rediscover a removed map through the automatic sibling scan.
    if (home.removedAt && !pinned) candidates.delete(JSON.stringify([home.root, home.sourcePath]))
    else add(home.root, home.sourcePath, home)
  }
  const projects = store.rows('projects')
  const maps: BotHomeMap[] = []

  for (const candidate of candidates.values()) {
    const id = sha256(JSON.stringify([candidate.root, candidate.sourcePath])).slice(0, 32)
    if (pinned && id !== pinned) continue
    let map: ReturnType<typeof botMapRows>
    let dir: Directory
    try {
      dir = checkoutDirectory(candidate.root)
      if (dir.path !== candidate.root) continue
      map = botMapRows(store, dir, candidate.sourcePath, candidate.home)
    } catch { continue }
    const local = new Map<string, {path: string, fingerprint: string}>()
    for (const row of map.rows) {
      const pin = await verifiedLocalBinding(store, candidate.home, map.sourceDigest, row)
      if (pin) local.set(row.id, pin)
    }
    const rootRows = map.rows.filter(row => local.has(row.id) || (!candidate.home?.scenarioMapDigest && rowRemote(row)))
    if (root !== dir.path && !Array.from(local.values()).some(item => item.path === root) &&
        !(await Promise.all(rootRows.filter(row => rowRemote(row)).map(row => candidateCheckout(row, root)))).some(Boolean)) continue
    const binding = candidate.home
      ? bindingRecord.safeParse(store.extensionById('homeBinding', candidate.home.id)).data
      : undefined
    const members = await Promise.all(rootRows.map(async row => {
      const pinned = local.get(row.id)
      if (pinned) {
        const project = projects.find(p => p.rootPath === pinned.path)!
        return { key: row.id, repositoryName: basename(pinned.path), description: row.responsibility,
          readOnly: row.readOnly === true, fingerprint: pinned.fingerprint,
          choices: [{ root: pinned.path, projectId: String(project.id), disposition: String(project.disposition ?? 'registered'),
            active: project.active === true, ...(typeof project.updatedAt === 'string' ? {updatedAt:project.updatedAt}:{}) }] }
      }
      const remote = rowRemote(row)!
      const checkoutName = basename(remote)
      const subpath = rowSubpath(row) ?? '.'
      const links = linkedDirectories(row.documents, dir.path)
      const inProject = projects.filter(p => {
        const path = String(p.rootPath)
        return basename(path) === checkoutName || path === dir.path || links.includes(path)
      }).map(p => String(p.rootPath))
      const stored = binding?.bindings.find(entry => entry.entryId === row.id)?.rootPath
      const likely = new Set([dir.path, root, ...(priorAnchor ? [priorAnchor] : []), ...links, ...inProject,
        resolve(dirname(dir.path), checkoutName, subpath)])
      const saved = stored && !internalCheckout(internal, stored) ? await candidateCheckout(row, stored) : null
      const verifiedRoots: string[] = []
      if (saved) {
        verifiedRoots.push(saved)
      } else {
        const paths = [...likely].filter(path => !internalCheckout(internal, path))
        const verified = await Promise.all(paths.map(path => candidateCheckout(row, path)))
        verifiedRoots.push(...new Set(verified.filter(path => path !== null)))
        const trees = await Promise.all(verifiedRoots.map(path => gitWorktreePaths(path, row, internal)))
        const extra = [...new Set(trees.flat())].filter(path => !verifiedRoots.includes(path))
        const checked = await Promise.all(extra.map(path => candidateCheckout(row, path)))
        verifiedRoots.push(...checked.filter(path => path !== null))
      }
      return {
        key: row.id,
        repositoryName: subpath === '.' ? checkoutName : checkoutName + '/' + subpath,
        description: row.responsibility,
        readOnly: row.readOnly === true,
        fingerprint: memberFingerprint(row),
        choices: verifiedRoots.map(path => {
          const project = projects.find(item => item.rootPath === path)
          return { root: path, ...(project ? { projectId: String(project.id) } : {}),
            disposition: String(project?.disposition ?? 'registered'), active: project?.active === true,
            ...(typeof project?.updatedAt === 'string' ? { updatedAt: project.updatedAt } : {}) }
        }),
        ...(!verifiedRoots.length ? { reason: '未找到身份匹配的本机检出。' } : {}),
      }
    }))
    if (!members.some(member => member.choices.some(choice => choice.root === dir.path))) continue
    maps.push({ id, ...(candidate.home?.scenarioMapDigest ? { productLayout: true } : {}), name: map.name, root: dir.path, sourcePath: candidate.sourcePath, members })
  }
  return maps
}

export async function verifyBotHomeMember(store: WorkbenchStore, map: BotHomeMap, member: BotHomeMember, root: string) {
  const existing = storedHomeMaps(store).find(home => home.root === map.root && home.sourcePath === map.sourcePath)
  const { rows, sourceDigest } = botMapRows(store, checkoutDirectory(map.root), map.sourcePath, existing)
  const row = rows.find(item => item.id === member.key)
  const local = row && (existing?.scenarioMapDigest || !rowRemote(row)) ? await verifiedLocalBinding(store, existing, sourceDigest, row) : undefined
  const internal = absoluteDirectory(store.directory)
  if (!row || internalCheckout(internal, root) || internalCheckout(internal, map.root) ||
      (rowRemote(row) && !existing?.scenarioMapDigest ? memberFingerprint(row) !== member.fingerprint || !await candidateCheckout(row, root)
        : !local || local.path !== root || local.fingerprint !== member.fingerprint)) {
    throw issue('Home 成员或检出身份已变化，请重新核对。', member.key, 409, 'CONCURRENT_CHANGE')
  }
}

// Only create a missing map. Existing tables are reused as-is, including
// additional rows, manual reviews and read-only flags.
export function channelMapPreview(store: WorkbenchStore, targets: ChannelHomeTarget[], name: string, resolveIds = false) {
  const rootPath = targets.find(t => t.role === 'spec')!.rootPath
  for (const t of targets) assertHomeWriteAllowed(store, '', t.rootPath)
  const existing = recordedHomes(store).filter(home => home.root === rootPath)
  if (existing.length > 1) throw issue('当前工程存在多个 Home，请先在产品 Home 中核对。')
  const saved = existing[0]
  const binding = saved ? store.extensionById('homeBinding', saved.id) : undefined
  const old = binding ? bindingRecord.parse(binding) : undefined
  if (saved && old && (old.sourceDigest !== saved.sourceDigest || old.rowsDigest !== rowsDigest(saved)))
    throw issue('已有绑定的地图版本已变化，请在产品 Home 重新核对。')
  let sourcePath = saved?.sourcePath ?? 'REPOSITORIES.md'
  // An existing binding is stronger than a role-based suggested identifier.
  // Resolve once in preview, never silently reinterpret a confirmed selection.
  if (resolveIds && old) {
    targets = targets.map(t => {
      const matching = old.bindings.filter(b => b.rootPath === t.rootPath)
      if (matching.length === 1 && t.entryId === t.role) return { ...t, entryId: matching[0]!.entryId }
      if (matching.length && !matching.some(b => b.entryId === t.entryId))
        throw issue('请使用已有检出对应的地图标识。', t.entryId)
      return t
    })
    if (new Set(targets.map(t => t.entryId)).size !== targets.length) throw issue('地图标识重复，请核对已有绑定。')
  }
  let source = renderChannelMap(targets, name, rootPath)
  let create = true
  if (lstatSync(rootPath, {throwIfNoEntry:false})) {
    const root = checkoutDirectory(rootPath)
    const path = saved?.sourcePath ?? defaultMap(root)
    if (saved || lstatSync(join(rootPath,path), {throwIfNoEntry:false})) {
      const current = readMap(store,root,path)
      if (saved && (saved.sourceDigest !== current.sourceDigest || saved.requiresReview))
        throw issue('已导入的地图已变化或待核对，请先在产品 Home 复核。')
      if (saved || path !== 'README.md' || parseTable(current.source).rows.length) {
        create = false
        sourcePath = path
        source = current.source
      }
    }
  }
  const parsed = parseTable(source)
  if (!saved && parsed.warnings.some(w => !w.endsWith('的 Git 身份需要人工核对。')))
    throw issue('地图存在歧义，请在产品 Home 中先核对条目。')
  const rows = checkRows(saved?.rows ?? parsed.rows, parsed.rows)
  for (const t of targets) {
    const row = rows.find(r => r.id === t.entryId)
    if (!row) throw issue('地图缺少「' + t.entryId + '」，请按现有标识设置。已有 ' + rows.map(r => r.id).join('、'))
    if ((rowSubpath(row) ?? '.') !== (t.subpath ?? '.')) throw issue('仓内子路径与地图不符，请先核对。',row.id)
    if (row.readOnly) throw issue('地图条目标为只读参考，不能作为实施工程。', row.id)
    if (old?.bindings.some(b => b.entryId === t.entryId && b.rootPath !== t.rootPath))
      throw issue('存在其他本机检出绑定，请在产品 Home 中先核对。', row.id)
  }
  const matched = old?.bindings.filter(b => targets.some(t => t.entryId === b.entryId && t.rootPath === b.rootPath))
  const bindingResult = saved && matched?.length === targets.length ? { id: saved.id, bindings: matched } : undefined
  return { sourcePath, source, create, rows, targets, bindingResult,
    contentDigest:sha256(JSON.stringify([sourcePath, source, rows])),
    digest: sha256(JSON.stringify([sourcePath, source, rows, old])) }
}

export async function adoptChannelMap(workbench: Workbench, targets: ChannelHomeTarget[], name: string, expected: string) {
  const root = targets.find(t => t.role === 'spec')!.rootPath
  const map = channelMapPreview(workbench.store, targets, name)
  if (map.digest !== expected) throw issue('仓库地图或本机绑定发生变化，请重新预览。', undefined, 409, 'CONCURRENT_CHANGE')
  if (map.create) writeFileSync(join(root, map.sourcePath), map.source, {flag:'wx', mode:0o644})
  const imported = importHome(workbench.store, { root, sourcePath: map.sourcePath, rows: map.rows }, !!targets[0].productLayout)
  const sourceDigest = sha256(map.source)
  if (imported.sourceDigest !== sourceDigest) throw issue('地图文件已改变，请重新预览。')
  return bindHome(workbench, {homeId: imported.id, sourceDigest,
    bindings: targets.map(({entryId,rootPath}) => ({entryId,rootPath}))}, true)
}
