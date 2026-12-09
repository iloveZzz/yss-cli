import { opendir } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import MarkdownIt from 'markdown-it'
import { z } from 'zod'
import { homeIdForProject, listHomes, recordedHomes, rowRemote } from '../infrastructure/home-maps.js'
import { missing } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { checkWikiPath, deniedWikiPath, openWikiFiles, wikiPathKey } from './wiki-files.js'
import type { Workbench } from '../infrastructure/workbench.js'

const sourceLimit = 2 * 1024 * 1024
const catalogLimit = 16 * 1024 * 1024
const entryLimit = 8192
const homePrefix = '@home:'
const parser = new MarkdownIt()
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const repoKey = z.string().max(128).default('')
const shortPath = z.string().max(4096)
const address = z.object({ repo: repoKey, path: shortPath.min(1) }).strict()
const selection = z.object({ repo: repoKey, directory: shortPath.optional() }).strict()
const destination = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), address, fragment: shortPath.default('') }).strict(),
  z.object({ kind: z.literal('link'), from: address, href: shortPath.min(1) }).strict(),
])
export const wikiReaderLayout = z.object({
  directory: z.int().min(180).max(420),
  references: z.int().min(216).max(460),
}).strict()

type Address = z.infer<typeof address>
type Scope = { kind: 'home' | 'project', id: string }
type Repository = { root: string, title: string }
type WikiFiles = Awaited<ReturnType<typeof openWikiFiles>>
type Home = Awaited<ReturnType<typeof listHomes>>['homes'][number]
type Link = {
  label: string, href: string, chapter: number | null, target: Address | null,
  navigation?: true, bindingNeeded?: true,
}
type Page = { address: Address, title: string, text: string, links: Link[] }
const markdownFile = (path: string) => extname(path).toLowerCase() === '.md'

function bindingError(repo: string, home?: Home, path?: string, review = false) {
  return new WorkbenchError('NOT_READY', review ? '目标工程的绑定需要重新核对。' : '目标工程尚未绑定到此产品 Home。', 409, {
    reason: review ? 'bindingReview' : 'bindingRequired', destinationRepo: repo,
    ...(path ? { destinationPath: path } : {}), ...(home ? { homeId: home.id } : {}),
  })
}

function readError(cause: unknown, title: string, path: string) {
  if (cause instanceof WorkbenchError && (cause.status === 409 || cause.status === 413)) return cause
  const absent = missing(cause)
  return new WorkbenchError(absent ? 'NOT_FOUND' : 'UNSAFE_PATH', absent ? '找不到目标文件。' : '当前无法访问该材料。',
    absent ? 404 : 403, { reason: absent ? 'missingFile' : 'unreadable', destinationRepo: title, destinationPath: path })
}

function resolveLink(from: Address, href: string, siblingRepo: (name: string, path: string) => string) {
  checkWikiPath(from.path)
  const hash = href.indexOf('#')
  let path: string, fragment: string
  try {
    path = decodeURIComponent(hash < 0 ? href : href.slice(0, hash))
    fragment = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1))
  } catch {
    throw deniedWikiPath('链接的路径或章节编码无效。')
  }
  if (!path) return { address: from, fragment }
  if (path.startsWith('/') || /[\\:?]/u.test(path)) throw deniedWikiPath()
  const parts = from.path.split('/').slice(0, -1)
  let sibling = false
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') {
      parts.push(part)
    } else {
      if (sibling && parts.length <= 1) throw deniedWikiPath('链接超出产品 Home 的工程范围。')
      if (parts.pop() === undefined) sibling = true
    }
  }
  const alias = sibling ? parts.shift() : undefined
  const target = checkWikiPath(parts.join('/'))
  return { address: { repo: alias ? siblingRepo(alias, target) : from.repo, path: target }, fragment }
}

function describe(address: Address, text: string, resolve: (from: Address, href: string) => { address: Address }) {
  let chapter: number | null = null
  let chapterCount = 0
  let heading = false
  let title = ''
  let tableCell = false
  const itemStarts: boolean[] = []
  const links: Link[] = []
  for (const token of parser.parse(text, {})) {
    switch (token.type) {
      case 'heading_open': heading = true; chapter = chapterCount++; break
      case 'heading_close': heading = false; break
      case 'td_open': case 'th_open': tableCell = true; break
      case 'td_close': case 'th_close': tableCell = false; break
      case 'list_item_open': itemStarts.push(true); break
      case 'list_item_close': itemStarts.pop(); break
      case 'inline': {
        let pending: Link | undefined
        const children = token.children ?? []
        if (!title && heading) {
          const visible = children.filter(part => part.type === 'text' || part.type === 'code_inline')
          if (visible.length && !title) title = visible.map(part => part.content).join('').trim()
        }
        for (const part of children) {
          if (part.type === 'link_open') {
            const href = part.attrGet('href')
            if (typeof href !== 'string' || !href) continue
            pending = { label: '', href, chapter, target: null }
            if (tableCell || itemStarts.at(-1)) pending.navigation = true
            try { pending.target = resolve(address, href).address } catch (cause) {
              if (cause instanceof WorkbenchError && cause.code === 'NOT_READY') pending.bindingNeeded = true
            }
          } else if (part.type === 'link_close' && pending) {
            pending.label = pending.label.trim() || pending.href
            links.push(pending)
            pending = undefined
          } else if (part.type === 'text' || part.type === 'code_inline') {
            if (pending) pending.label += part.content
            if (part.content.trim() && itemStarts.length) itemStarts[itemStarts.length - 1] = false
          }
        }
        break
      }
    }
  }
  return { title: title || basename(address.path, extname(address.path)), links }
}

type Scan = { left: number, complete: boolean }
async function* markdownPaths(files: WikiFiles, directory: string, scan: Scan): AsyncGenerator<string> {
  const pending = [directory]
  while (pending.length) {
    const folder = pending.pop()!
    files.assertRoot()
    try {
      const dir = await opendir(files.locate(folder).path)
      for await (const entry of dir) {
        if (scan.left-- <= 0) {
          scan.complete = false
          return
        }
        if (entry.name.startsWith('.')) continue
        const path = folder ? folder + '/' + entry.name : entry.name
        if (entry.isDirectory()) pending.push(path)
        else if (entry.isFile() && markdownFile(path)) yield path
      }
    } catch {
      scan.complete = false
    }
  }
}

export class WorkbenchWiki {
  constructor(private readonly workbench: Workbench) {}

  private assertRevision(revision: number) {
    if (revision !== this.workbench.store.revision()) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '工程登记或本机记录在读取期间变化，请重试。', 409)
    }
  }

  private async library(scope: Scope) {
    const { store } = this.workbench
    const revision = store.revision()
    const projects = store.rows('projects')
    const inactive = new Set(projects.filter(project => !project.active).map(project => wikiPathKey(String(project.rootPath))))
    const project = scope.kind === 'project' ? this.workbench.project(scope.id) : undefined
    if (project && !project.active) throw new WorkbenchError('NOT_FOUND', '当前工程已停用。', 404)
    const homeId = project ? homeIdForProject(store, scope.id, String(project.rootPath)) : scope.id
    const home = homeId ? (await listHomes(store, homeId)).homes[0] : undefined
    this.assertRevision(revision)
    if (!project && !home) throw new WorkbenchError('NOT_FOUND', '产品 Home 不存在。', 404)
    const root = project ? String(project.rootPath) : home!.root
    const title = project ? String(project.name) : basename(root)
    if (inactive.has(wikiPathKey(root))) throw bindingError(title, home, undefined, true)
    const repos = new Map<string, Repository>([['', { root, title }]])
    const separateHome = home && wikiPathKey(home.root) !== wikiPathKey(root) ? home : undefined
    const separateKey = separateHome && homePrefix + separateHome.id
    const homeVerified = home && !home.stale && (!separateHome || home.projectIds.includes(scope.id))
    if (separateHome && separateKey && homeVerified && !inactive.has(wikiPathKey(separateHome.root)) &&
        !separateHome.rows.some(row => row.id === separateKey)) {
      repos.set(separateKey, { root: separateHome.root, title: basename(separateHome.root) })
    }
    if (home && homeVerified) {
      for (const entry of home.bindings) {
        const bound = projects.find(record => record.active && record.id === entry.projectId && record.rootPath === entry.rootPath)
        if (bound && entry.available && !entry.identityMismatch && home.rows.some(row => row.id === entry.entryId) &&
            !(project && entry.entryId.startsWith(homePrefix))) {
          repos.set(entry.entryId, { root: entry.rootPath, title: entry.entryId })
        }
      }
    }
    const repository = (key: string, path?: string) => {
      const repo = repos.get(key)
      if (repo) return repo
      throw bindingError(key, home, path,
        key === separateKey || !!home?.bindings.some(entry => entry.entryId === key))
    }
    const sibling = (alias: string, path: string) => {
      if (alias === basename(root)) return ''
      let key = alias
      if (separateHome && separateKey && alias === basename(separateHome.root)) {
        key = separateKey
      } else if (!home?.rows.some(row => row.id === alias)) {
        const names = home?.rows.filter(row =>
          rowRemote(row)?.split('/').at(-1) === alias.toLowerCase() ||
          home.bindings.some(entry => entry.entryId === row.id && basename(entry.rootPath) === alias)) ?? []
        if (names.length > 1) throw bindingError(alias, home, path, true)
        key = names[0]?.id ?? alias
      }
      const repo = repository(key, path)
      return wikiPathKey(repo.root) === wikiPathKey(root) ? '' : key
    }
    const repositories: { id: string, title: string }[] = []
    const seen = new Set<string>()
    for (const [id, repo] of repos) {
      const key = wikiPathKey(repo.root)
      if (seen.has(key)) continue
      repositories.push({ id, title: repo.title })
      seen.add(key)
    }
    return { title, homeId: home?.id, repository, repositories, resolve: (from: Address, href: string) => resolveLink(from, href, sibling),
      assertCurrent: () => this.assertRevision(revision) }
  }

  async libraries(signal: AbortSignal) {
    const { store } = this.workbench
    const revision = store.revision()
    const projects = store.rows('projects')
    const seen = new Set(projects.filter(row => !row.active).map(row => wikiPathKey(String(row.rootPath))))
    const candidates = [
      ...projects.filter(project => project.active).map(project => ({
        kind: 'project', id: String(project.id), root: String(project.rootPath), title: String(project.name),
      })),
      ...recordedHomes(store).map(home => ({ kind: 'home', id: home.id, root: home.root, title: basename(home.root) })),
    ]
    const results: typeof candidates = []
    for (const candidate of candidates) {
      signal.throwIfAborted()
      const key = wikiPathKey(candidate.root)
      if (seen.has(key)) continue
      seen.add(key)
      try {
        const files = await openWikiFiles(candidate.root, store.directory, signal)
        let found = false
        try {
          utf8.decode(files.read('wiki/index.md', sourceLimit).bytes)
          found = true
        } catch {
          for await (const path of markdownPaths(files, 'wiki', { left: entryLimit, complete: true })) {
            try {
              utf8.decode(files.read(path, sourceLimit).bytes)
              found = true
              break
            } catch { /* Keep looking for a readable page. */ }
          }
        }
        files.assertRoot()
        if (found) results.push(candidate)
      } catch { /* The directory displays readable libraries. */ }
    }
    signal.throwIfAborted()
    this.assertRevision(revision)
    return results.sort((a, b) => a.title.localeCompare(b.title) || a.root.localeCompare(b.root))
  }

  async catalog(scope: Scope, input: unknown, signal: AbortSignal) {
    const { repo, directory: requestedDirectory } = selection.parse(input)
    const directory = requestedDirectory?.trim() || 'wiki'
    const library = await this.library(scope)
    const repository = library.repository(repo)
    const result = { homeTitle: library.title, homeId: library.homeId, repositories: library.repositories, repo, directory }
    const empty = (status: string) => ({ ...result, status, complete: false, index: null, pages: [] })
    const folder = directory === '.' ? '' : directory
    let files: WikiFiles
    try {
      files = await openWikiFiles(repository.root, this.workbench.store.directory, signal)
    } catch (cause) {
      signal.throwIfAborted()
      if (cause instanceof WorkbenchError && cause.status === 409) throw cause
      return empty('unreadable')
    }
    try {
      if (!files.locate(folder).info.isDirectory()) return empty('unreadable')
    } catch (cause) {
      signal.throwIfAborted()
      return empty(!requestedDirectory?.trim() && missing(cause) ? 'unconfigured' : 'unreadable')
    }
    const indexPath = folder ? folder + '/index.md' : 'index.md'
    const pages: Page[] = []
    const scan = { left: entryLimit, complete: true }
    let bytesLeft = catalogLimit
    const add = (path: string) => {
      const data = files.read(path, Math.min(bytesLeft, sourceLimit)).bytes
      bytesLeft -= data.length
      const text = utf8.decode(data)
      const address = { repo, path }
      pages.push({ address, text, ...describe(address, text, library.resolve) })
    }
    let index: Address | null = null
    try {
      add(indexPath)
      index = { repo, path: indexPath }
    } catch (cause) {
      if (!missing(cause)) scan.complete = false
    }
    for await (const path of markdownPaths(files, folder, scan)) {
      if (path === indexPath) continue
      if (!bytesLeft) {
        scan.complete = false
        break
      }
      try { add(path) } catch { scan.complete = false }
    }
    files.assertRoot()
    library.assertCurrent()
    pages.sort((a, b) => a.address.path.localeCompare(b.address.path))
    return { ...result, status: pages.length ? 'ready' : scan.complete ? 'empty' : 'unreadable', complete: scan.complete, index, pages }
  }

  async open(scope: Scope, input: unknown, signal: AbortSignal) {
    const request = destination.parse(input)
    const library = await this.library(scope)
    if (request.kind === 'link') library.repository(request.from.repo, request.from.path)
    const { address, fragment } = request.kind === 'page' ? request : library.resolve(request.from, request.href)
    checkWikiPath(address.path)
    const repository = library.repository(address.repo, address.path)
    try {
      const { store } = this.workbench
      const files = await openWikiFiles(repository.root, store.directory, signal)
      const { info } = files.locate(address.path)
      if (!info.isFile() || info.nlink !== 1n) throw deniedWikiPath('目标不是可打开的普通文件。')
      const markdown = markdownFile(address.path)
      if (markdown && info.size > BigInt(sourceLimit)) throw new WorkbenchError('INVALID_INPUT', 'Markdown 超过 2 MiB 读取上限。', 413)
      const source = markdown ? files.read(address.path, sourceLimit) : undefined
      const text = source ? utf8.decode(source.bytes) : null
      const page = text === null ? { title: basename(address.path), links: [] } : describe(address, text, library.resolve)
      const project = markdown ? store.rows('projects').find(project => project.active && project.rootPath === repository.root) : undefined
      const spec = project && store.rows('specs').find(spec => spec.active && spec.projectId === project.id &&
        wikiPathKey(String(spec.sourcePath)) === wikiPathKey(address.path))
      files.assertRoot()
      library.assertCurrent()
      return { address, fragment, repoTitle: repository.title, ...page, kind: markdown ? 'markdown' : 'attachment',
        fileType: extname(address.path).slice(1).toUpperCase() || '文件', text, digest: source ? sha256(source.bytes) : null,
        modifiedAt: source?.modifiedAt ?? (info.mtimeMs >= 0n ? info.mtime.toISOString() : null), readAt: new Date().toISOString(),
        specId: spec?.id ?? null, previewPath: null }
    } catch (cause) {
      signal.throwIfAborted()
      throw readError(cause, repository.title, address.path)
    }
  }

  async original(scope: Scope, input: unknown, signal: AbortSignal) {
    const { repo, path } = address.parse(input)
    checkWikiPath(path)
    const library = await this.library(scope)
    const repository = library.repository(repo, path)
    try {
      const files = await openWikiFiles(repository.root, this.workbench.store.directory, signal)
      if (files.locate(path).info.size > BigInt(catalogLimit)) {
        throw new WorkbenchError('INVALID_INPUT', '原件超过 16 MiB 下载上限，请使用显示的工程路径打开。', 413)
      }
      const { bytes } = files.read(path, catalogLimit)
      library.assertCurrent()
      return bytes
    } catch (cause) {
      signal.throwIfAborted()
      throw readError(cause, repository.title, path)
    }
  }
}
