import { lstatSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { z } from 'zod'
import { command, configuredTokenOrigin, gitlabInstance, origin, type Platform, publicOrigin, type Repository, setting, toolPath } from './forge.js'
import type { SpecGovernanceRepository } from '../../spec-governance/index.js'
import { readLocal } from '../../../kernel/app-paths.js'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { absoluteDirectory, getRoot, projectFile } from '../../../kernel/app-paths.js'

const yaml = createRequire(import.meta.url)('js-yaml') as {
  load: (input: string, options: { schema: unknown }) => unknown
  JSON_SCHEMA: unknown
}
const trackerPath = '.template-spec/agents/issue-tracker.md'
const invalidTracker = 'Issue 跟踪配置无效，请核对平台、实例和完整仓库路径。'
const invalidWorktree = '无法核对已登记 Git 工作树，请检查工程目录和 Git 配置。'
const unknownOrigin = '无法识别远端的 GitHub 或 GitLab 实例，请核对本机平台连接。'
const preferenceKind = 'mergeRequestSources'
const preferenceId = 'selection'

const selection = z.object({ projectId: identifier, repositoryId: digest }).strict()
const preferences = z.object({ generation: z.int().nonnegative(), selected: z.array(selection) }).strict()
const saveInput = z.object({ revision: z.int().nonnegative(), selected: z.array(selection).max(2000) }).strict()

type Selection = z.infer<typeof selection>
type Preferences = z.infer<typeof preferences>
type Location = { host: string, port: string, web?: string, slug: string }
type Remote = { name: string, locations: (Location | undefined)[] }
type Project = { id: string, name: string, root: ModelRow }
type LocalSource = {
  project: Project
  tracker?: Repository
  trackerIssue?: string
  gitIssue?: string
  remotes: Remote[]
  homes: { locations: Location[], current: boolean }[]
}
type Candidate = { repositoryId: string, remote: string, basis: 'home' | 'origin' | 'manual', default: boolean, selected: boolean }
type CandidateProject = { projectId: string, name: string, issue?: string, candidates: Candidate[] }
export type IssueSource = Repository & { projectId: string, projectName: string, basis: 'tracker' | 'remote' }

const key = ({ projectId, repositoryId }: Selection) => projectId + '\n' + repositoryId
const sorted = <T>(rows: T[], identity: (row: T) => string) =>
  rows.sort((a, b) => identity(a) < identity(b) ? -1 : identity(a) === identity(b) ? 0 : 1)

function validSlug(raw: string) {
  const parts = raw.split('/')
  return raw.length <= 512 && parts.length >= 2 &&
    parts.every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')
}

function location(raw: string): Location | undefined {
  if (raw.length > 2048 || /[\s\p{Cc}%\\?#]/u.test(raw)) return
  const scp = /^git@([^/:]+):(.+)$/.exec(raw)
  const address = scp ? 'ssh://git@' + scp[1] + '/' + scp[2] : raw
  const match = /^(https?|ssh):\/\/[^/]+\/(.+)$/.exec(address)
  if (!match) return
  const slug = match[2].replace(/\/+$/, '').replace(/\.git$/, '')
  if (!validSlug(slug)) return
  try {
    const url = new URL(address)
    if (url.pathname !== '/' + match[2] || !url.hostname || url.password ||
        (url.username && (url.protocol !== 'ssh:' || url.username !== 'git'))) return
    return { host: url.hostname, port: url.port, slug, web: url.protocol === 'ssh:' ? undefined : url.origin }
  } catch { return }
}

export function teamRepositoryIdentity(raw: string): string | undefined {
  const value = location(raw)
  if (!value) return
  const port = value.port && value.web ? ':' + value.port : ''
  const slug = value.host === 'github.com' ? value.slug.toLowerCase() : value.slug
  return value.host + port + '/' + slug
}

export function repoFrom(platform: Platform, source: string, rawSlug: string): Repository | undefined {
  if (!validSlug(rawSlug) || (platform === 'github' && rawSlug.split('/').length !== 2)) return
  if ((source === publicOrigin.github && platform !== 'github') ||
      (source === publicOrigin.gitlab && platform !== 'gitlab')) return
  const slug = platform === 'github' ? rawSlug.toLowerCase() : rawSlug
  const url = source + '/' + slug
  return { id: sha256(platform + '\n' + url), platform, origin: source, slug, url }
}

function trackerFields(source: string) {
  const platformKeys = ['platform', 'provider', '平台']
  const hostKeys = ['host', '实例']
  const repoKeys = ['repository', 'project', 'projectpath', 'projectid', '项目', '项目路径']
  const knownKeys = new Set([...platformKeys, ...hostKeys, ...repoKeys, 'url', 'root'])
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/)
  const fields = new Map<string, unknown>()
  const add = (raw: string, value: unknown) => {
    const name = raw.trim().replace(/^\x60|\x60$/g, '').toLowerCase()
    if (fields.has(name) && fields.get(name) !== value) throw new Error(invalidTracker)
    fields.set(name, value)
  }
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1)
    if (end < 0 || end > 4096) throw new Error(invalidTracker)
    const data = yaml.load(lines.slice(1, end).join('\n'), { schema: yaml.JSON_SCHEMA })
    const root = z.record(z.string(), z.unknown()).parse(data)
    const nested = Object.keys(root).filter(name => name.toLowerCase() === 'tracker')
    if (nested.length > 1) throw new Error(invalidTracker)
    const values = nested.length ? z.record(z.string(), z.unknown()).parse(root[nested[0]]) : root
    for (const [name, value] of Object.entries(values)) {
      if (nested.length || knownKeys.has(name.toLowerCase())) add(name, value)
    }
  } else {
    let fence = ''
    for (const line of lines) {
      const text = line.trim()
      const marker = /^(?:\x60\x60\x60|~~~)/.exec(text)?.[0]
      if (marker) {
        if (!fence || fence === marker) fence = fence ? '' : marker
        continue
      }
      if (fence) continue
      const match = /^(?:- )?([^:：]+)[:：]\s*(.*)$/.exec(text)
      if (!match) continue
      const name = match[1].trim().replace(/^\x60|\x60$/g, '').toLowerCase()
      if (name === 'tracker') throw new Error(invalidTracker)
      if (knownKeys.has(name)) add(name, match[2].trim().replace(/^[\x60"']|[\x60"']$/g, ''))
    }
  }
  function value(names: string[]) {
    const values = new Set(names.filter(name => fields.has(name)).map(name => {
      const entry = fields.get(name)
      if (entry !== null && typeof entry !== 'string') throw new Error(invalidTracker)
      return (entry ?? '').trim()
    }))
    if (values.size > 1) throw new Error(invalidTracker)
    return [...values][0]
  }
  return { fields, platform: value(platformKeys)?.toLowerCase(), host: value(hostKeys), project: value(repoKeys),
    url: value(['url']), repository: value(['repository']) }
}

function readTracker(root: string) {
  if (!lstatSync(join(root, trackerPath), { throwIfNoEntry: false })) return
  const source = new TextDecoder('utf-8', { fatal: true }).decode(readLocal(projectFile(root, trackerPath), 2 * 1024 * 1024))
  const { fields, platform, host, project, url, repository } = trackerFields(source)
  if (!fields.size) return
  if (platform === 'local-markdown')
    throw new Error('该工程使用 Local Markdown 工单，工作台 Issues 支持 GitHub 和 GitLab。')
  if (platform !== 'github' && platform !== 'gitlab') throw new Error(invalidTracker)
  if (platform === 'github' && repository === '' && [...fields.keys()].every(name => ['platform', 'repository', 'root'].includes(name)))
    return
  const explicit = host === undefined ? undefined : origin(host)
  const asLocation = url === undefined ? undefined : location(url)
  const urlOrigin = url === undefined ? undefined : asLocation ? asLocation.web : origin(url)
  if ((host !== undefined && !explicit) || (url !== undefined && !urlOrigin) ||
      (explicit && urlOrigin && explicit !== urlOrigin)) throw new Error(invalidTracker)
  const sourceOrigin = explicit ?? urlOrigin ?? (platform === 'github' ? publicOrigin.github : undefined)
  const slug = project ?? asLocation?.slug
  const normalize = (value: string) => platform === 'github' ? value.toLowerCase() : value
  if (!sourceOrigin || !slug || (asLocation && normalize(slug) !== normalize(asLocation.slug)))
    throw new Error(invalidTracker)
  const repo = repoFrom(platform, sourceOrigin, slug)
  if (!repo) throw new Error(invalidTracker)
  return repo
}

async function readRemotes(root: string, allowSubdirectory: boolean, signal: AbortSignal): Promise<Remote[]> {
  const git = toolPath('git')
  if (!git) throw new Error(invalidWorktree)
  const initial = lstatSync(root, { bigint: true })
  const execute = (args: string[]) => command(git, ['-C', root, ...args], signal)
  const top = await execute(['rev-parse', '--show-toplevel'])
  if (top.code || (!allowSubdirectory && absoluteDirectory(top.stdout.trim()) !== root)) throw new Error(invalidWorktree)
  const config = await execute(['config', '--includes', '--null', '--get-regexp', '^remote\\..*\\.(url|fetch)$'])
  if (config.code === 1 && !config.stdout) return []
  if (config.code) throw new Error(invalidWorktree)
  const names = new Map<string, number>()
  for (const entry of config.stdout.split('\0').filter(Boolean)) {
    const match = /^remote\.([^\s\p{Cc}]{1,256})\.(url|fetch)\n([^\r\n]*)$/u.exec(entry)
    if (!match) throw new Error(invalidWorktree)
    names.set(match[1], (names.get(match[1]) ?? 0) + Number(match[2] === 'url'))
  }
  const result: Remote[] = []
  for (const [name, count] of names) {
    const urls = count ? await execute(['remote', 'get-url', '--all', '--', name]) : undefined
    const values = urls?.code === 0 ? urls.stdout.trimEnd().split(/\r?\n/) : []
    result.push({ name, locations: values.length === count && count ? values.map(location) : [undefined] })
  }
  const after = lstatSync(root, { bigint: true })
  if (initial.ino !== after.ino || initial.dev !== after.dev || absoluteDirectory(root) !== root) throw new Error(invalidWorktree)
  return result
}

class Instances {
  private readonly web = new Map<string, Map<string, Platform | null>>()
  private readonly ssh = new Map<string, Map<string, Set<string>>>()

  add(address: string, platform: Platform) {
    if ((address === publicOrigin.github && platform !== 'github') ||
        (address === publicOrigin.gitlab && platform !== 'gitlab')) return
    const host = new URL(address).hostname
    const values = this.web.get(host) ?? new Map<string, Platform | null>()
    values.set(address, values.has(address) && values.get(address) !== platform ? null : platform)
    this.web.set(host, values)
  }

  alias(host: string, web: string) {
    const ssh = location('ssh://git@' + host + '/group/project') ?? location(host + '/group/project')
    if (!ssh) return
    const ports = this.ssh.get(ssh.host) ?? new Map<string, Set<string>>()
    const entries = ports.get(ssh.port || '22') ?? new Set<string>()
    entries.add(web)
    ports.set(ssh.port || '22', entries)
    this.ssh.set(ssh.host, ports)
  }

  repository(value: Location | undefined) {
    if (!value) return
    let source = value.web
    if (!source) {
      const aliases = this.ssh.get(value.host)?.get(value.port || '22')
      if (aliases?.size === 1) source = [...aliases][0]
      else if (aliases?.size || (value.port && value.port !== '22')) return
      if (!source) {
        const known = this.web.get(value.host)
        if (known?.size === 1) source = [...known.keys()][0]
      }
    }
    const platform = source && this.web.get(new URL(source).hostname)?.get(source)
    return platform && source ? repoFrom(platform, source, value.slug) : undefined
  }

  async addCliHosts(locations: Location[], signal: AbortSignal) {
    const hosts = new Set(locations.filter(value => !this.repository(value)).map(value => value.host))
    if (hosts.size) {
      for (const [host, instances] of this.web) {
        if (host !== 'gitlab.com' && [...instances.values()].includes('gitlab')) hosts.add(host)
      }
    }
    for (const host of hosts) {
      const [github, gitlab] = await Promise.all([
        setting('github', host, 'user', signal), setting('gitlab', host, 'user', signal),
      ])
      const githubOrigin = github && origin(host)
      if (githubOrigin) this.add(githubOrigin, 'github')
      if (gitlab) {
        const [instance, ssh] = await Promise.all([
          gitlabInstance(host, signal), setting('gitlab', host, 'ssh_host', signal),
        ])
        if (instance) {
          this.add(instance.web, 'gitlab')
          if (ssh) this.alias(ssh, instance.web)
        }
      }
    }
  }
}

type Homes = Awaited<ReturnType<SpecGovernanceRepository['listHomes']>>['homes']
export type RepoSourcesSpecPort = Pick<SpecGovernanceRepository, 'listOwnedRecords' | 'listHomes'>
function homeSources(homes: Homes, project: Project, root: string) {
  return homes.flatMap(home => home.bindings.flatMap(binding => {
    if (binding.projectId && binding.projectId !== project.id) return []
    try { if (absoluteDirectory(binding.rootPath) !== root) return [] } catch {
      if (binding.rootPath !== root) return []
    }
    const git = home.rows.find(row => row.id === binding.entryId)?.git ?? ''
    return [{ current: !home.stale && binding.available && !binding.identityMismatch,
      locations: git.split(/[\s\x60<>()；，;,]+/u).flatMap(address => location(address) ?? []) }]
  }))
}

async function localSources(
  store: WorkbenchStore,
  signal: AbortSignal,
  issuesOnly: boolean,
  specGovernance?: RepoSourcesSpecPort,
) {
  const projects = store.rows('projects').filter(project => project.active === true).map(root => ({
    id: identifier.parse(root.id), name: z.string().parse(root.name), root,
  }))
  const homes = specGovernance && specGovernance.listOwnedRecords('homeBinding').length
    ? (await specGovernance.listHomes()).homes
    : []
  const locals: LocalSource[] = []
  const instances = new Instances()
  const external = z.object({ provider: z.enum(['github', 'gitlab']), host: z.string() })
  for (const platform of ['github', 'gitlab'] as const) {
    instances.add(publicOrigin[platform], platform)
    const configured = configuredTokenOrigin(platform)
    if (configured) instances.add(configured, platform)
  }
  for (const row of specGovernance?.listOwnedRecords('externalLink') ?? []) {
    if (row.specId) continue
    const link = external.safeParse(row)
    if (!link.success) continue
    const address = origin(link.data.host)
    if (address) instances.add(address, link.data.provider)
  }
  for (const project of projects) {
    signal.throwIfAborted()
    const data: LocalSource = { project, remotes: [], homes: [] }
    locals.push(data)
    try {
      const root = getRoot(project.root)
      data.homes = homeSources(homes, project, root)
      try { data.tracker = readTracker(root) } catch (cause) {
        data.trackerIssue = cause instanceof Error && [invalidTracker,
          '该工程使用 Local Markdown 工单，工作台 Issues 支持 GitHub 和 GitLab。'].includes(cause.message)
          ? cause.message : '无法读取 Issue 跟踪配置，请核对工程目录和文件。'
      }
      if (data.tracker) instances.add(data.tracker.origin, data.tracker.platform)
      if (!issuesOnly || (!data.tracker && !data.trackerIssue))
        data.remotes = await readRemotes(root, data.homes.some(home => home.current), signal)
    } catch {
      signal.throwIfAborted()
      data.gitIssue = invalidWorktree
    }
  }
  await instances.addCliHosts(locals.flatMap(data =>
    [...data.remotes.flatMap(remote => remote.locations), ...data.homes.flatMap(home => home.locations)]
      .filter((value): value is Location => !!value)), signal)
  signal.throwIfAborted()
  return { locals, instances }
}

export async function issueSources(store: WorkbenchStore, signal: AbortSignal, specGovernance?: RepoSourcesSpecPort) {
  const { locals, instances } = await localSources(store, signal, true, specGovernance)
  const sources: IssueSource[] = []
  const warnings = []
  for (const data of locals) {
    const { id: projectId, name: projectName } = data.project
    let repo = data.tracker
    const basis = repo ? 'tracker' : 'remote'
    let message = data.trackerIssue ?? data.gitIssue
    if (!repo && !message) {
      const matched = new Map<string, Repository>()
      for (const value of data.remotes.flatMap(remote => remote.locations)) {
        const resolved = instances.repository(value)
        if (resolved) matched.set(resolved.id, resolved)
        else message = unknownOrigin
      }
      if (matched.size > 1) message = 'Git 远端指向多个仓库，请配置该工程的 Issue 跟踪仓库。'
      if (!message && matched.size === 1) repo = [...matched.values()][0]
    }
    if (repo) sources.push({ ...repo, id: sha256('workbench-issue\n' + repo.id + '\n' + projectId),
      basis, projectId, projectName })
    else warnings.push({ projectId, projectName, message: message ?? '没有可核对的 GitHub 或 GitLab 仓库。' })
  }
  return { sources, warnings }
}

function describe(data: LocalSource, instances: Instances, repos: Map<string, Repository>): CandidateProject {
  const { id: projectId, name } = data.project
  const candidates = new Map<string, Candidate>()
  const origins = new Set<string>()
  let unresolvedOrigin = false
  for (const remote of data.remotes) for (const value of remote.locations) {
    const fromOrigin = remote.name === 'origin'
    const repo = instances.repository(value)
    if (!repo) {
      if (fromOrigin) unresolvedOrigin = true
      continue
    }
    if (fromOrigin) origins.add(repo.id)
    repos.set(repo.id, repo)
    if (fromOrigin || !candidates.has(repo.id)) candidates.set(repo.id, {
      repositoryId: repo.id, remote: remote.name, basis: fromOrigin ? 'origin' : 'manual', selected: false, default: false,
    })
  }
  const primary = origins.size === 1 ? [...origins][0] : undefined
  const homeLocations = data.homes.flatMap(home => home.locations)
  const homeIds = homeLocations.flatMap(value => instances.repository(value)?.id ?? [])
  const primaryRepo = primary ? repos.get(primary) : undefined
  const unresolvedConflict = primaryRepo && homeLocations.some(value => {
    if (instances.repository(value)) return false
    const slug = primaryRepo.platform === 'github' ? value.slug.toLowerCase() : value.slug
    return value.host !== new URL(primaryRepo.origin).hostname ||
      (value.web ? value.web !== primaryRepo.origin : !!value.port && value.port !== '22') ||
      slug !== primaryRepo.slug
  })
  const homeConflict = unresolvedConflict || new Set(homeIds).size > 1 || (!!primary && homeIds.some(id => id !== primary))
  let issue = data.gitIssue
  if (!issue && unresolvedOrigin) issue = unknownOrigin
  if (!issue && (origins.size > 1 || homeConflict)) issue = '登记的仓库身份存在冲突，请核对并选择来源。'
  if (!issue && primary) {
    const candidate = candidates.get(primary)!
    candidate.default = true
    if (data.homes.some(home => home.current && home.locations.some(value => instances.repository(value)?.id === primary)))
      candidate.basis = 'home'
    else if (data.homes.length) issue = '产品 Home 绑定需要核对，当前按 origin 读取。'
  }
  if (!issue && !primary) issue = candidates.size ? '请在仓库来源中选择可读取的仓库。' : '没有可核对的 GitHub 或 GitLab 远端。'
  return { projectId, name, issue, candidates: sorted([...candidates.values()], value => value.repositoryId) }
}

function applyPreferences(projects: CandidateProject[], repositories: Repository[], saved: Preferences) {
  const selected = new Set(saved.selected.map(key))
  const included = new Set<string>()
  for (const project of projects) for (const candidate of project.candidates) {
    candidate.selected = selected.has(key({ projectId: project.projectId, repositoryId: candidate.repositoryId }))
    if (candidate.selected || candidate.default) included.add(candidate.repositoryId)
  }
  const rows = sorted(repositories, repo => repo.id).map(repo => ({ ...repo, included: included.has(repo.id) }))
  const revision = parseInt(sha256(JSON.stringify([saved.generation, projects, rows])).slice(0, 13), 16)
  return { repositories: rows, projects, revision }
}

function savedPreferences(store: WorkbenchStore) {
  const data = store.extensionById(preferenceKind, preferenceId)
  return data ? preferences.parse(data) : { generation: 0, selected: [] }
}

export async function mergeRequestSources(store: WorkbenchStore, signal: AbortSignal, specGovernance?: RepoSourcesSpecPort) {
  const { locals, instances } = await localSources(store, signal, false, specGovernance)
  const repositories = new Map<string, Repository>()
  const projects = locals.map(data => describe(data, instances, repositories))
  return applyPreferences(projects, [...repositories.values()], savedPreferences(store))
}

export async function saveMergeRequestSources(store: WorkbenchStore, input: unknown, signal: AbortSignal, specGovernance?: RepoSourcesSpecPort) {
  const request = saveInput.parse(input)
  const initial = store.revision()
  const current = await mergeRequestSources(store, signal, specGovernance)
  if (request.revision !== current.revision || initial !== store.revision())
    throw new WorkbenchError('CONCURRENT_CHANGE', '仓库来源已变化，请重新读取后保存。', 409)
  const previous = savedPreferences(store)
  const editable = new Set(current.projects.flatMap(project => project.candidates
    .filter(candidate => !candidate.default || candidate.selected)
    .map(candidate => key({ projectId: project.projectId, repositoryId: candidate.repositoryId }))))
  const selections = new Map(previous.selected.filter(row => !editable.has(key(row))).map(row => [key(row), row]))
  for (const row of request.selected) {
    const id = key(row)
    if (!editable.has(id) || selections.has(id)) throw new WorkbenchError('INVALID_INPUT', '只能保存当前已核对的仓库来源。')
    selections.set(id, row)
  }
  const next = sorted([...selections.values()], key)
  if (next.length === previous.selected.length && previous.selected.every(row => selections.has(key(row)))) return current
  const saved = { generation: previous.generation + 1, selected: next }
  signal.throwIfAborted()
  store.saveExtension(preferenceKind, preferenceId, saved)
  return applyPreferences(current.projects, current.repositories, saved)
}
