import { z } from 'zod'
import { documentTitle, metadataBlock } from '../domain/spec-governance-helpers.js'
import { getRoot, specMetadata } from '../infrastructure/workbench.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { readPrototype, prototypeDigest } from './prototype-files.js'
import { identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { menuBarOverviewResponse } from '../../../protocol/menu-bar.js'
import { wireObject } from '../../../protocol/wire.js'
import { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { ModelRow } from '../../../store.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import type { Workbench } from '../infrastructure/workbench.js'

export { menuBarOverviewResponse }
export interface TeamProgressResolver {
  refresh(fresh?: boolean, signal?: AbortSignal, roots?: readonly string[]): Promise<boolean | void>
  canSync?(teamIds: readonly string[]): boolean
}

// Only reading filters survive a saved view or an old client.
const filter = z.object({
  entity: z.literal('spec'), q: z.string().max(1024).default(''),
  projectIds: z.array(identifier).default([]), specIds: z.array(identifier).default([]),
  activity: z.enum(['active', 'inactive', 'all']).default('active'), sourceProblemsOnly: z.boolean().default(false),
  sort: z.enum(['updatedDesc', 'titleAsc']).catch('updatedDesc'),
})
const pageRequest = wireObject({
  query: filter, compact: z.literal(true).optional(), offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(200).default(100), expectedProjectionVersion: z.string().optional(),
  expectedQueryVersion: z.string().optional(),
})
type ObservationScope = {
  projectId: string
  specId?: string
  ledgerCache: Map<string, RepoLedgerSnapshot>
}

// Confirmation deliberately omits references and incomplete drafts. Their changes
// still matter to a reader. Only compute these extra digests on a sync pass.
function supplementalDigest(root: string, target: string, prototype: boolean, cache: Map<string, string>) {
  const key = JSON.stringify([root, target, prototype])
  const existing = cache.get(key)
  if (existing) return existing
  try {
    const digest = prototype
      ? prototypeDigest([...readPrototype(root, target).files].map(([path, bytes]) => ({ path, sha256: sha256(bytes) })))
      : sha256(readLocal(projectFile(root, target), 16 * 1024 * 1024))
    cache.set(key, digest)
    return digest
  } catch { return 'unreadable' }
}

function specRows(workbench: Workbench, scope?: ObservationScope) {
  const catalog = workbench.catalog()
  const projects = new Map(catalog.projects.map(project => [project.id, project]))
  const files = new Map<string, string>()
  return catalog.specs.flatMap(spec => {
    const project = projects.get(spec.projectId)
    const specId = String(spec.id)
    if (!project || (scope && (project.id !== scope.projectId || !spec.active ||
      (scope.specId && specId !== scope.specId)))) return []
    let source: ReturnType<Workbench['source']> | undefined
    let materialWarning: string | undefined
    const hashes: string[] = []
    try { source = workbench.source(specId) } catch { /* Do not consult prior versions as a substitute. */ }
    if (scope && source) {
      try {
        const root = getRoot(project)
        for (const entry of specMetadata(source.text)?.resources ?? []) {
          if (entry.targetType === 'local') hashes.push(supplementalDigest(root, entry.target, entry.kind === 'prototype', files))
        }
        const { ledger, renameChain } = workbench.specLedgerContext(spec, root, [], scope.ledgerCache)
        for (const row of [...ledger.confirmations, ...ledger.decisions, ...(ledger.scopes ?? [])]) {
          if (renameChain.paths.has(row.specPath)) hashes.push(sha256(JSON.stringify(row)))
        }
      } catch { materialWarning = '部分引用或元数据暂不可读' }
    }
    const title = source && documentTitle(source.text) || String(spec.title)
    const item = {
      entity: 'spec' as const, id: specId, specId, title, specTitle: title,
      projectId: String(project.id), projectName: String(project.name),
      sourceTitle: source && documentTitle(source.text), sourceModifiedAt: source?.modifiedAt,
      sourcePath: String(spec.sourcePath), active: !!(project.active && spec.active),
      updatedAt: source?.modifiedAt || String(spec.updatedAt), hasSourceProblem: !source,
      sourceProblem: source ? undefined : { message: '主规格原文暂不可读。', code: 'UNREADABLE' },
      registrationToken: project.active && !source ? sha256(JSON.stringify([spec, project.rootPath])) : undefined,
    }
    return [{ item, contentVersion: source?.digest ?? '', materialWarning, stateVersion: sha256(JSON.stringify(hashes)) }]
  })
}

function linkedReviews(externalRepo: SpecGovernanceRepository) {
  const github = new Set<string>()
  const gitlab = new Set<string>()
  for (const link of externalRepo.listExternalLinks()) {
    if (link.specId || link.kind !== 'pullRequest' || typeof link.host !== 'string' || typeof link.project !== 'string' ||
        typeof link.number !== 'number' || !Number.isSafeInteger(link.number) || link.number < 1) continue
    try {
      const url = new URL(link.host.includes('://') ? link.host : 'https://' + link.host)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
          url.search || url.hash || url.pathname !== '/') continue
      if (link.provider === 'github') github.add(JSON.stringify([url.origin, link.project.toLowerCase(), link.number]))
      if (link.provider === 'gitlab') gitlab.add(JSON.stringify([url.origin, link.project, link.number]))
    } catch { /* Keep counts for the other saved links. */ }
  }
  return { github: github.size, gitlab: gitlab.size }
}

export class SpecReadModel {
  private cached?: {
    revision: number
    readAt: string
    expiresAt: number
    version: string
    rows: ReturnType<typeof specRows>
  }
  private readonly externalRepo: SpecGovernanceRepository
  private teamResolver?: TeamProgressResolver

  constructor(private readonly workbench: Workbench, teamResolver?: TeamProgressResolver) {
    this.externalRepo = new SpecGovernanceRepository(workbench.store, workbench)
    this.teamResolver = teamResolver
  }

  setTeamResolver(resolver: TeamProgressResolver) {
    this.teamResolver = resolver
    this.cached = undefined
  }

  private pendingTeam?: Promise<void>

  canSync(teamIds: readonly string[]) {
    return !teamIds.length || this.teamResolver?.canSync?.(teamIds) === true
  }

  async syncTeam(fresh = false, signal?: AbortSignal, roots?: readonly string[]) {
    const resolver = this.teamResolver
    if (!resolver) return
    // Followers share an observation, never the first HTTP caller's cancellation signal.
    while (this.pendingTeam) {
      const completed = await this.pendingTeam.then(() => true, () => false)
      signal?.throwIfAborted()
      if (completed && !fresh) return
    }
    const request = resolver.refresh(fresh, signal, roots).then(changed => {
      if (fresh || changed) this.cached = undefined
    })
    this.pendingTeam = request
    try { await request } finally {
      if (this.pendingTeam === request) this.pendingTeam = undefined
    }
  }

  observe(scope: ObservationScope) {
    return specRows(this.workbench, scope)
  }

  invalidate() { this.cached = undefined }

  private read(fresh = false) {
    const revision = this.workbench.store.revision()
    if (fresh || !this.cached || this.cached.revision !== revision || performance.now() >= this.cached.expiresAt) {
      const rows = specRows(this.workbench)
      const version = sha256(JSON.stringify(rows.map(row => [row.contentVersion, row.item])))
      this.cached = {
        revision,
        readAt: new Date().toISOString(),
        expiresAt: performance.now() + 2500,
        version,
        rows,
      }
    }
    return this.cached
  }

  refresh() { return this.read(true) }

  overview(projectId: string | undefined, fresh: boolean, allowed?: Set<string>, onlySpec?: string) {
    const { rows, version, readAt, revision } = this.read(fresh)
    const active = rows.map(row => row.item).filter(item => item.active && (!onlySpec || item.id === onlySpec) && (!allowed || allowed.has(item.projectId)) &&
      (!projectId || item.projectId === projectId)).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))
    const projectCount = this.workbench.store.rows('projects').filter(p => p.active && (!projectId || p.id === projectId) &&
      (!allowed || allowed.has(String(p.id)))).length
    return { revision, changeSequence: revision, readAt, readBasis: 'recorded', projectionVersion: version,
      verification: 'current', projectCount, activeSpecCount: active.length, recent: active.slice(0, 8) }
  }

  menuBar(_fresh: boolean) {
    const projects = this.workbench.store.rows('projects')
    const active = projects.filter(project => project.active).length
    return { projects: { total: projects.length, active, inactive: projects.length - active },
      mergeRequests: linkedReviews(this.externalRepo) }
  }

  workItems(input: unknown, allowed?: Set<string>, onlySpec?: string) {
    const { query, expectedProjectionVersion, expectedQueryVersion, offset, limit } = pageRequest.parse(input)
    const { rows, version, readAt, revision } = this.read()
    const queryVersion = sha256(JSON.stringify(query))
    if ((expectedProjectionVersion && expectedProjectionVersion !== version) ||
        (expectedQueryVersion && expectedQueryVersion !== queryVersion)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '本机记录已变化，请重新读取。', 409)
    }
    const scope = rows.filter(({ item }) => (!onlySpec || item.id === onlySpec) && (!allowed || allowed.has(item.projectId)) &&
      (!query.projectIds.length || query.projectIds.includes(item.projectId)) &&
      (!query.specIds.length || query.specIds.includes(item.id)))
    const keyword = query.q.trim().toLowerCase()
    const matches = scope.filter(({ item }) => {
      if (query.activity !== 'all' && item.active !== (query.activity === 'active')) return false
      if (query.sourceProblemsOnly && !item.hasSourceProblem) return false
      if (!keyword || [item.title, item.sourcePath, item.projectName].some(v => v.toLowerCase().includes(keyword))) return true
      try { return this.workbench.source(item.id).text.replace(metadataBlock, '').toLowerCase().includes(keyword) }
      catch { return false }
    })
    matches.sort(({ item: a }, { item: b }) =>
      (query.sort === 'titleAsc' ? a.title.localeCompare(b.title) : b.updatedAt.localeCompare(a.updatedAt)) ||
      a.id.localeCompare(b.id))
    return {
      revision, readAt, changeSequence: revision, verification: 'current', readBasis: 'recorded',
      projectionVersion: version, queryVersion, total: matches.length,
      items: matches.slice(offset, offset + limit).map(({ item }) => item),
      coverage: { total: scope.length, inactive: scope.filter(({ item }) => !item.active).length },
    }
  }
}
