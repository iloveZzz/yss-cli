import { opendir } from 'node:fs/promises'
import { posix } from 'node:path'
import { z } from 'zod'
import { missing } from '../../../kernel/app-paths.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { checkWikiPath, openWikiFiles, wikiPathKey } from './wiki-files.js'
import { specMetadata, type Workbench } from '../infrastructure/workbench.js'

type ProjectFiles = Awaited<ReturnType<typeof openWikiFiles>>
const conventionalDirectories = ['docs/spec', 'docs/specs', 'specs', '.work']
const excluded = new Set([
  '.git', '.yss', '.agents', '.workbuddy', '.template-spec', '.template-source', 'node_modules', 'target', 'dist', 'build',
])
const discoverRequest = z.object({ projectId: identifier, directory: z.string().max(4096).nullish() }).strict()
const decoder = new TextDecoder('utf-8', { fatal: true })
const maxFile = 2 * 1024 * 1024
const maxEntries = 10_000
const maxDepth = 16

function sourceDirectories(files: ProjectFiles) {
  return conventionalDirectories.filter(directory => {
    try { return files.locate(directory).info.isDirectory() } catch { return false }
  })
}

export async function readProjectSummary(workbench: Workbench, id: string, signal: AbortSignal) {
  const record = workbench.project(id)
  const revision = workbench.store.revision()
  let directories: string[] = []
  let message: string | null = null
  try {
    const files = await openWikiFiles(String(record.rootPath), workbench.store.directory, signal)
    directories = sourceDirectories(files)
    files.assertRoot()
  } catch (cause) {
    signal.throwIfAborted()
    message = cause instanceof WorkbenchError ? cause.message : '原工程目录不可读，请重新核对。'
  }
  return {
    revision, readAt: new Date().toISOString(),
    project: { record, sourceDirectories: message ? [] : directories, available: message === null, message },
  }
}

function isMainSpec(files: ProjectFiles, source: string, text: string): boolean {
  if (specMetadata(text)) return true
  const name = posix.basename(source)
  const lower = name.toLowerCase()
  const legacy = lower === 'interaction.md'
  const suffix = ['-interaction.md', '-design.md'].find(value => lower.endsWith(value) && lower !== value)
  const siblingName = legacy ? 'spec.md' : suffix && `${name.slice(0, -suffix.length)}-spec.md`
  if (!siblingName) return true
  const sibling = posix.join(posix.dirname(source), siblingName)
  let mainText: string
  try { mainText = decoder.decode(files.read(sibling, maxFile).bytes) } catch (cause) {
    if (missing(cause)) return true
    throw cause
  }
  const main = specMetadata(mainText)
  if (!main) return !legacy
  return !main.resources?.some(resource => resource.targetType === 'local' &&
    wikiPathKey(resource.target) === wikiPathKey(source) &&
    (legacy || (suffix === '-interaction.md' ? resource.kind === 'interaction'
      : resource.kind === 'supplement' || resource.kind === 'other')))
}

export async function discoverProjectSpecs(workbench: Workbench, input: unknown, signal: AbortSignal) {
  const { projectId, directory } = discoverRequest.parse(input)
  const project = workbench.project(projectId)
  const root = String(project.rootPath)
  if (directory && directory !== '.' && checkWikiPath(directory).split('/').some(part => excluded.has(part.toLowerCase()))) {
    throw new WorkbenchError('UNSAFE_PATH', '请选择工程中的规格目录。', 403)
  }
  const files = await openWikiFiles(root, workbench.store.directory, signal)
  const configured = directory == null ? sourceDirectories(files) : [directory === '.' ? '' : directory]
  const pending = (configured.length ? configured : ['']).map(path => ({ path, depth: 0 }))
  const candidates: { sourcePath: string, title: string, modifiedAt: string | null, alreadyRegistered: boolean }[] = []
  const warnings: string[] = []
  let complete = true
  let left = maxEntries

  function skipped(path: string, message: string) {
    if (warnings.length < 30) warnings.push(`${path || '.'} · ${message}`)
    complete = false
  }

  while (pending.length && left > 0) {
    const { path, depth } = pending.pop()!
    files.assertRoot()
    try {
      const entries = await opendir(files.locate(path).path)
      for await (const entry of entries) {
        signal.throwIfAborted()
        if (left-- <= 0) break
        if (excluded.has(entry.name.toLowerCase())) continue
        const sourcePath = path ? `${path}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (depth === maxDepth) skipped(sourcePath, '超过扫描深度上限。')
          else pending.push({ path: sourcePath, depth: depth + 1 })
          continue
        }
        if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
        try {
          const { bytes, modifiedAt } = files.read(sourcePath, maxFile)
          const text = decoder.decode(bytes)
          if (!isMainSpec(files, sourcePath, text)) continue
          const title = text.match(/^# ([^\r\n]+)/m)?.[1].trim() || posix.basename(sourcePath, posix.extname(sourcePath))
          candidates.push({ sourcePath, title: title.slice(0, 200), modifiedAt, alreadyRegistered: false })
        } catch (cause) {
          signal.throwIfAborted()
          skipped(sourcePath, cause instanceof WorkbenchError ? cause.message : 'Markdown 文件无法读取。')
        }
      }
    } catch (cause) {
      signal.throwIfAborted()
      skipped(path, cause instanceof WorkbenchError ? cause.message : '目录无法读取。')
    }
  }
  if (left < 0 || (left === 0 && pending.length)) skipped(directory ?? '', '已达到 10,000 个目录项上限，请缩小范围。')
  files.assertRoot()
  if (workbench.project(projectId).rootPath !== project.rootPath) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '工程目录在扫描期间发生变化，请重试。', 409)
  }
  const registered = new Set(workbench.store.rows('specs').filter(record => record.projectId === projectId)
    .map(record => wikiPathKey(String(record.sourcePath))))
  for (const candidate of candidates) candidate.alreadyRegistered = registered.has(wikiPathKey(candidate.sourcePath))
  candidates.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
  return { candidates, warnings, complete }
}

const AUTO_SYNC_TTL_MS = 5_000
const autoSyncTimestamps = new Map<string, number>()

function isAutoRegistrableSpecPath(sourcePath: string, text: string): boolean {
  if (specMetadata(text)) return true
  // A withdrawal notice can retain the original filename for existing links.
  if (/^#[ \t]+已移出[：:]/.test(text.trimStart())) return false
  const base = posix.basename(sourcePath).toLowerCase()
  return base === 'spec.md' || (base.endsWith('-spec.md') && base !== '-spec.md')
}

/**
 * Automatically discover and register conventional Specs (`docs/spec`, `docs/specs`, `specs`, `.work`)
 * for an active registered project so users and Bots do not need manual spec association.
 * Idempotent: skips any already-registered or previously archived/deactivated spec paths.
 */
export async function syncConventionalProjectSpecs(
  workbench: Workbench,
  projectId: string,
  signal: AbortSignal,
  options?: { readonly force?: boolean },
): Promise<{ readonly registeredCount: number, readonly specIds: string[] }> {
  const project = workbench.store.find('projects', projectId)
  if (!project || project.active !== true || (project.disposition ?? 'registered') !== 'registered') {
    return { registeredCount: 0, specIds: [] }
  }
  const cacheKey = `${workbench.store.databaseId}:${projectId}`
  const now = performance.now()
  if (!options?.force) {
    const prev = autoSyncTimestamps.get(cacheKey)
    if (prev !== undefined && now - prev < AUTO_SYNC_TTL_MS) {
      return { registeredCount: 0, specIds: [] }
    }
  }
  autoSyncTimestamps.set(cacheKey, now)

  const root = String(project.rootPath)
  let files: ProjectFiles
  try {
    files = await openWikiFiles(root, workbench.store.directory, signal)
  } catch (cause) {
    signal.throwIfAborted()
    return { registeredCount: 0, specIds: [] }
  }

  const dirs = sourceDirectories(files)
  if (!dirs.length) return { registeredCount: 0, specIds: [] }

  const registered = new Set(
    workbench.store.rows('specs')
      .filter(record => record.projectId === projectId)
      .map(record => wikiPathKey(String(record.sourcePath))),
  )
  const pending = dirs.map(path => ({ path, depth: 0 }))
  const toRegister: Array<{ sourcePath: string, text: string }> = []
  let left = maxEntries

  while (pending.length && left > 0) {
    const { path, depth } = pending.pop()!
    try {
      files.assertRoot()
      const entries = await opendir(files.locate(path).path)
      for await (const entry of entries) {
        signal.throwIfAborted()
        if (left-- <= 0) break
        if (excluded.has(entry.name.toLowerCase())) continue
        const sourcePath = path ? `${path}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (depth < maxDepth) pending.push({ path: sourcePath, depth: depth + 1 })
          continue
        }
        if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
        if (registered.has(wikiPathKey(sourcePath))) continue
        try {
          const { bytes } = files.read(sourcePath, maxFile)
          const text = decoder.decode(bytes)
          if (!isMainSpec(files, sourcePath, text)) continue
          if (!isAutoRegistrableSpecPath(sourcePath, text)) continue
          toRegister.push({ sourcePath, text })
        } catch (cause) {
          signal.throwIfAborted()
        }
      }
    } catch (cause) {
      signal.throwIfAborted()
    }
  }

  if (!toRegister.length) return { registeredCount: 0, specIds: [] }
  toRegister.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
  try {
    files.assertRoot()
    if (workbench.project(projectId).rootPath !== root) return { registeredCount: 0, specIds: [] }
    return workbench.autoRegisterSpecs(projectId, toRegister)
  } catch (cause) {
    signal.throwIfAborted()
    return { registeredCount: 0, specIds: [] }
  }
}

export async function syncAllActiveProjectSpecs(
  workbench: Workbench,
  signal: AbortSignal,
  options?: { readonly force?: boolean },
): Promise<number> {
  const activeProjects = workbench.store.rows('projects').filter(
    row => row.active === true && (row.disposition ?? 'registered') === 'registered',
  )
  let total = 0
  for (const project of activeProjects) {
    signal.throwIfAborted()
    const res = await syncConventionalProjectSpecs(workbench, String(project.id), signal, options)
    total += res.registeredCount
  }
  return total
}
