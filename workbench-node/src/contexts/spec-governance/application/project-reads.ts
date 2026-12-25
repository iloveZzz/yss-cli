import { opendir } from 'node:fs/promises'
import { posix } from 'node:path'
import { z } from 'zod'
import { missing } from '../../../kernel/app-paths.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { checkWikiPath, committedRemovals, openWikiFiles, wikiPathKey } from './wiki-files.js'
import type { ModelRow } from '../../../store.js'
import { readRepoLedger, type RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { assertRegistrationSettled, reconcileRegistrations, registrationKey, type RegistrationUpdate } from '../infrastructure/spec-registrations.js'
import { registrationTitle, withdrawnSpec, specMetadata, type Workbench } from '../infrastructure/workbench.js'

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
  const result = await scanDirectory(files, configured.length ? configured : [''], signal)
  if (workbench.project(projectId).rootPath !== project.rootPath)
    throw new WorkbenchError('CONCURRENT_CHANGE', '工程目录在扫描期间发生变化，请重试。', 409)
  const registered = new Set(workbench.store.rows('specs').filter(record => record.projectId === projectId)
    .map(record => wikiPathKey(String(record.sourcePath))))
  for (const candidate of result.candidates) candidate.alreadyRegistered = registered.has(wikiPathKey(candidate.sourcePath))
  return result
}

async function scanDirectory(files: ProjectFiles, directories: string[], signal: AbortSignal, skipKnown?: (path: string) => boolean,
  directoriesSeen?: Set<string>) {
  const pending = directories.map(path => ({ path, depth: 0 }))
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
      directoriesSeen?.add(path)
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
        if (skipKnown?.(sourcePath)) continue
        try {
          const { bytes, modifiedAt } = files.read(sourcePath, maxFile)
          const text = decoder.decode(bytes)
          if (!isMainSpec(files, sourcePath, text) || (skipKnown && !isAutoRegistrableSpecPath(sourcePath, text))) continue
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
  if (left < 0 || (left === 0 && pending.length)) skipped(directories.join('、'), '已达到 10,000 个目录项上限，请缩小范围。')
  files.assertRoot()
  candidates.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))
  return { candidates, warnings, complete }
}

function isAutoRegistrableSpecPath(sourcePath: string, text: string): boolean {
  if (specMetadata(text)) return true
  if (withdrawnSpec(text)) return false
  const base = posix.basename(sourcePath).toLowerCase()
  return base === 'spec.md' || (base.endsWith('-spec.md') && base !== '-spec.md')
}

type Candidate = { sourcePath: string, text: string }

// Resolve entire connected components before inserting any new path. Only the sole
// registered ancestor of a simple, unambiguous chain can own its missing path.
function resolveMoves(
  files: ProjectFiles, ledger: RepoLedgerSnapshot, records: ModelRow[], warnings: string[],
  excludedPath: (path: string) => boolean, specId?: string,
) {
  const incoming = new Map<string, Set<string>>()
  const outgoing = new Map<string, Set<string>>()
  const names = new Map<string, Set<string>>()
  function link(map: Map<string, Set<string>>, from: string, to: string) {
    if (!map.has(from)) map.set(from, new Set())
    map.get(from)!.add(to)
  }
  for (const { fromPath, toPath } of ledger.renames) {
    const from = wikiPathKey(fromPath), to = wikiPathKey(toPath)
    link(names, from, fromPath)
    link(names, to, toPath)
    link(outgoing, from, to)
    link(incoming, to, from)
  }
  const conflicts = [...ledger.conflictingRenamePaths ?? []]
  const hold = new Set(conflicts.map(wikiPathKey))
  if (hold.size && (!specId || records.some(row => row.id === specId && hold.has(wikiPathKey(String(row.sourcePath)))))) {
    warnings.push('更名事件标识重复且内容不同，待核对 · ' + conflicts.slice(0, 6).join('、'))
  }
  const moves = new Map<string, string>()
  const seen = new Set<string>()
  for (const start of names.keys()) {
    if (seen.has(start)) continue
    const component = new Set([start])
    for (const key of component) {
      seen.add(key)
      for (const edges of [incoming, outgoing]) for (const next of edges.get(key) ?? []) component.add(next)
    }
    const paths = [...component]
    const owners = records.filter(row => component.has(wikiPathKey(String(row.sourcePath))))
    if (specId && !owners.some(row => row.id === specId)) continue
    const targets = paths.filter(key => !outgoing.has(key))
    const destination = targets[0]
    const owner = owners[0]
    if (owners.length === 1 && owner.active !== true && owner.sourceRemoved !== true) {
      for (const key of paths) hold.add(key)
      continue
    }
    const conflict = owners.length > 1 ? '多个路径已有登记'
      : !targets.length ? '更名链成环'
      : paths.some(key => (outgoing.get(key)?.size ?? 0) > 1) ? '同一来源有多个去向'
      : paths.some(key => (incoming.get(key)?.size ?? 0) > 1) ? '多个来源指向同一目标'
      : paths.some(key => names.get(key)!.size !== 1 || excludedPath(key)) ? '路径冲突或已排除'
      : undefined
    const unique = !conflict && targets.length === 1
    const pathOf = (key: string) => [...names.get(key)!][0]
    const missingOldPaths = unique && paths.every(key => {
      if (key === destination) return true
      try { files.locate(pathOf(key)); return false } catch (cause) { return missing(cause) }
    })
    const old = owner && String(owner.sourcePath)
    const target = unique ? pathOf(destination) : undefined
    if (missingOldPaths && target && !ledger.anomalies.length && !ledger.tamperedIds.size &&
        (!owner || names.get(wikiPathKey(old))?.has(old))) {
      if (!owner || old === target) continue
      try {
        const text = decoder.decode(files.read(target, maxFile).bytes)
        if (/\.md(?:arkdown)?$/i.test(target) && !withdrawnSpec(text) && isMainSpec(files, target, text)) {
          moves.set(String(owner.id), target)
          hold.add(destination)
          continue
        }
      } catch { /* An unverified target must not become a duplicate registration. */ }
    }
    for (const key of paths) hold.add(key)
    const reason = conflict ?? (!missingOldPaths ? '旧路径仍被占用或不可核实'
      : ledger.anomalies.length ? '账本异常' : '目标主规格不可核实')
    if (warnings.length < 30) warnings.push('更名归属待核对（' + reason + '）· ' + paths.slice(0, 6).map(pathOf).join('、'))
  }
  return { moves, hold }
}

export type ScanOptions = {
  discoveryOnly?: boolean
  specId?: string
  check?: () => void
  ledgers?: Map<string, RepoLedgerSnapshot>
  directories?: Set<string>
}

export async function syncConventionalProjectSpecs(
  workbench: Workbench, projectId: string, signal: AbortSignal, options: ScanOptions = {},
) {
  const project = workbench.store.find('projects', projectId)
  const warnings: string[] = []
  const empty = { registeredCount: 0, specIds: [] as string[], activityChanges: 0, warnings }
  if (!project || project.active !== true || (project.disposition ?? 'registered') !== 'registered') return empty
  const root = String(project.rootPath)
  const files = await openWikiFiles(root, workbench.store.directory, signal)
  const dirs = options.specId ? [] : conventionalDirectories.filter(path => {
    options.directories?.add(path)
    try { return files.locate(path).info.isDirectory() } catch (cause) {
      if (!missing(cause)) warnings.push(path + ' · 目录不可读')
      return false
    }
  })
  // Already registered paths are checked separately, including non-conventional paths.
  const excludedPath = (path: string) => workbench.store.hasExtension('specAutoExclusion', registrationKey(projectId, path))
  const initial = workbench.store.rows('specs').filter(row => row.projectId === projectId)
  const known = new Set(initial.map(row => wikiPathKey(String(row.sourcePath))))
  const result = await scanDirectory(files, dirs, signal, path => known.has(wikiPathKey(path)) || excludedPath(path), options.directories)
  warnings.push(...result.warnings)
  const missingPaths: string[] = []
  if (!options.discoveryOnly && !warnings.length) {
    options.check?.()
    for (const row of initial) {
      if (!row.active || (options.specId && row.id !== options.specId)) continue
      const path = String(row.sourcePath)
      try { files.locate(path) } catch (cause) { if (missing(cause)) missingPaths.push(path) }
    }
  }
  const removed = await committedRemovals(root, missingPaths, signal)
  signal.throwIfAborted()
  files.assertRoot()
  options.check?.()
  const current = workbench.project(projectId)
  if (current.rootPath !== root || !current.active || (current.disposition ?? 'registered') !== 'registered')
    throw new WorkbenchError('CONCURRENT_CHANGE', '扫描期间工程已变化。', 409)

  // No await between re-reading the current registrations, checking files and committing.
  const records = workbench.store.rows('specs').filter(row => row.projectId === projectId)
  const ledger = readRepoLedger(root)
  options.ledgers?.set(root, ledger)
  const { moves, hold } = resolveMoves(files, ledger, records, warnings, excludedPath, options.specId)
  const occupied = new Set(records.map(row => wikiPathKey(String(row.sourcePath))))
  const updates: RegistrationUpdate[] = []
  const entries: Candidate[] = []
  function changeActivity(before: ModelRow, sourcePath: string, title: string, sourceRemoved: boolean) {
    try {
      workbench.assertProjectIdle(root)
      assertRegistrationSettled(workbench.store, String(before.id))
      updates.push({ before, sourcePath, title, sourceRemoved })
    } catch (cause) {
      if (!(cause instanceof WorkbenchError && cause.code === 'LOCKED')) throw cause
      if (warnings.length < 30) warnings.push(sourcePath + ' · ' + cause.message)
    }
  }
  for (const before of options.discoveryOnly ? [] : records) {
    const restoring = before.active === false && before.sourceRemoved === true
    if ((!before.active && !restoring) || (options.specId && before.id !== options.specId)) continue
    const sourcePath = moves.get(String(before.id)) ?? String(before.sourcePath)
    if (hold.has(wikiPathKey(sourcePath)) && !moves.has(String(before.id))) continue
    try {
      const text = decoder.decode(files.read(sourcePath, maxFile).bytes)
      specMetadata(text)
      const title = registrationTitle(before, text)
      if (restoring) {
        if (!withdrawnSpec(text) && text.trim() && isMainSpec(files, sourcePath, text) && !excludedPath(sourcePath))
          changeActivity(before, sourcePath, title, false)
      } else if (title !== before.title || sourcePath !== before.sourcePath) updates.push({ before, sourcePath, title })
    } catch (cause) {
      if (missing(cause) && sourcePath === before.sourcePath) {
        if (restoring) continue
        if (removed.has(sourcePath) && !ledger.anomalies.length && !ledger.tamperedIds.size) {
          changeActivity(before, sourcePath, String(before.title), true)
          continue
        }
      }
      if (warnings.length < 30) warnings.push(sourcePath + ' · 主文件或元数据无法核对')
    }
  }
  for (const { sourcePath } of result.candidates) {
    const key = wikiPathKey(sourcePath)
    if (occupied.has(key) || hold.has(key) || excludedPath(key)) continue
    try {
      const text = decoder.decode(files.read(sourcePath, maxFile).bytes)
      if (isMainSpec(files, sourcePath, text) && isAutoRegistrableSpecPath(sourcePath, text)) entries.push({ sourcePath, text })
    } catch {
      if (warnings.length < 30) warnings.push(sourcePath + ' · 文件已变化，请重新核对')
    }
  }
  files.assertRoot()
  options.check?.()
  const activityChanges = updates.filter(row => row.sourceRemoved !== undefined).length
  return { ...reconcileRegistrations(workbench.store, projectId, root, updates, entries), activityChanges, warnings }
}
