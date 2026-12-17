import { sha256 } from '../../../protocol.js'
import type { ProjectedProgressSummary, TeamProgressResolution, TeamProgressResolver } from '../../spec-governance/index.js'
import { command } from '../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../infrastructure/repository-sources.js'

export interface TeamProgressSourcePort {
  configured(): boolean
  memoryIdentity?(): string
  projects(): Promise<{ freshness?: string, value: { delegatedBy?: string, items: Array<{ id?: string, repositories: string[], permissions?: string[] }> } }>
  list(query: string, project?: string): Promise<unknown>
}

export interface ActiveProjectRootPort {
  listActiveProjectRoots(): string[]
}

export async function resolveGitRepoIdentity(
  root: string,
  signal?: AbortSignal,
): Promise<{ repo: string, prefix: string } | null> {
  const activeSignal = signal ?? new AbortController().signal
  try {
    const [prefixOut, remoteOut] = await Promise.all([
      command('git', ['-C', root, 'rev-parse', '--show-prefix'], activeSignal),
      command('git', ['-C', root, 'remote', 'get-url', '--all', 'origin'], activeSignal),
    ])
    const repositories = remoteOut.code === 0
      ? [...new Set(remoteOut.stdout.trim().split('\n').map(teamRepositoryIdentity).filter((v): v is string => !!v))]
      : []
    if (repositories.length === 1 && prefixOut.code === 0) {
      // Git resolves aliases such as /var → /private/var before computing the repository path.
      const prefix = prefixOut.stdout.replace(/\r?\n$/, '').replace(/\/$/, '')
      return { repo: repositories[0]!, prefix }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Team progress projection resolver (migrated out of entrypoints/composition.ts, FR-04.1).
 */
export function createTeamProgressResolver(
  team: TeamProgressSourcePort,
  projects: ActiveProjectRootPort,
): TeamProgressResolver {
  let identity = team.memoryIdentity?.()
  let lastLoadedAt = 0
  const failedRepos = new Set<string>()
  let lastDigest = ''
  let failedReason: string | null = null
  let projectsAvailable = false
  let decisionRepos = new Set<string>()
  let projectPermissions = new Map<string, Set<string>>()
  let knownTeamRepos = new Set<string>()
  let itemsByRepoPath = new Map<string, ProjectedProgressSummary>()
  const repoIdentityCache = new Map<string, { repo: string, prefix: string } | null>()

  const mapStatus = (raw: unknown, active?: boolean): ProjectedProgressSummary['status'] => {
    if (raw === 'done' || raw === 'closed') return 'done'
    if (raw === 'canceled' || raw === 'cancelled') return 'canceled'
    if (raw === 'blocked') return 'blocked'
    // A round is already under way before its first step report arrives.
    if (active === true || raw === 'doing' || raw === 'inProgress' || raw === 'active' || raw === 'todo') return 'doing'
    return 'unmarked'
  }

  const computeDigest = () => sha256(JSON.stringify({
    failedReason,
    projectsAvailable,
    knownTeamRepos: [...knownTeamRepos].sort(),
    decisionRepos: [...decisionRepos].sort(),
    failedRepos: [...failedRepos].sort(),
    items: [...itemsByRepoPath.entries()].map(([key, value]) => [key, value.evidenceDigest]).sort((a, b) => a[0].localeCompare(b[0])),
  }))

  return {
    async refresh(fresh = false, signal?: AbortSignal, roots?: readonly string[]) {
      const binding = team.memoryIdentity?.()
      const configured = team.configured()
      if (binding !== identity || !configured) {
        failedRepos.clear()
        lastLoadedAt = 0
        identity = binding
        repoIdentityCache.clear()
        itemsByRepoPath.clear()
        knownTeamRepos.clear()
        decisionRepos.clear()
        projectPermissions.clear()
        projectsAvailable = false
        failedReason = null
      }
      if (!configured) {
        const nextDigest = computeDigest()
        const changed = nextDigest !== lastDigest
        lastDigest = nextDigest
        return changed
      }
      if (!fresh && lastLoadedAt && performance.now() - lastLoadedAt < 2500) return false
      const activeSignal = signal ?? new AbortController().signal
      const relevant = new Set<string>()
      for (const root of roots ?? projects.listActiveProjectRoots()) {
        if (!fresh && repoIdentityCache.has(root)) continue
        const info = await resolveGitRepoIdentity(root, activeSignal)
        activeSignal.throwIfAborted()
        if (binding !== team.memoryIdentity?.()) return true
        repoIdentityCache.set(root, info)
        if (info) relevant.add(info.repo)
      }
      const previousPermissions = projectPermissions
      let selected: Array<{ id: string, repositories: string[] }> | undefined
      let authorized: Set<string> | undefined
      try {
        const projectList = await team.projects()
        const nextKnown = new Set<string>()
        for (const item of projectList.value.items) {
          for (const repo of item.repositories) nextKnown.add(repo)
        }
        if (binding !== team.memoryIdentity?.()) return true
        const visible = projectList.value.items.filter(p => p.id && p.permissions?.includes('view'))
        authorized = new Set(visible.map(p => p.id!))
        if (roots) selected = visible.filter(p => p.repositories.some(r => relevant.has(r)))
          .map(p => ({ id: p.id!, repositories: p.repositories }))
        const current = projectList.freshness === 'online' && !projectList.value.delegatedBy ? projectList.value.items : []
        projectPermissions = new Map(current.flatMap(project => project.id ? [[project.id, new Set(project.permissions)]] : []))
        decisionRepos = new Set([...nextKnown].filter(repo => current.length &&
          current.filter(project => project.repositories.includes(repo)).every(project => project.permissions?.includes('decide'))))
        knownTeamRepos = nextKnown
        projectsAvailable = true
      } catch {
        if (binding !== team.memoryIdentity?.()) return true
        decisionRepos.clear()
        projectPermissions.clear()
        if (knownTeamRepos.size === 0) projectsAvailable = false
      }
      try {
        if (!authorized) throw new Error('团队权限待核对。')
        type List = {
          delegatedBy?: string | null
          freshness: 'online' | 'cached'
          readAt: string
          value: {
            items?: Array<{
              id?: string
              projectId?: string
              source?: { kind?: string, repository?: string, path?: string }
              round?: {
                id: string
                revision: number
                goalVersion: string
                status: string
                active?: boolean
                closedAt?: string
                specDigest?: string
                tasks?: ProjectedProgressSummary['tasks']
                acceptance?: { passed: number, total: number, toSign?: string[], pending?: number }
                stages?: Array<{ stage: string, completed: number, total: number }>
                blockers?: string[]
              } | null
            }>
          }
        }
        const results: List[] = []
        const failures = new Set<string>()
        if (selected) {
          for (const project of selected) {
            activeSignal.throwIfAborted()
            try { results.push(await team.list('', project.id) as List) }
            catch { for (const repo of project.repositories) failures.add(repo) }
          }
        } else results.push(await team.list('') as List)
        activeSignal.throwIfAborted()
        if (binding !== team.memoryIdentity?.()) return true
        const next = new Map<string, ProjectedProgressSummary>()
        const retainedPermissions = (id: string) => {
          const before = previousPermissions.get(id)
          const current = projectPermissions.get(id)
          return before && current && before.size === current.size && [...before].every(role => current.has(role))
        }
        if (selected) {
          for (const [key, item] of itemsByRepoPath) {
            const repo = key.split('::')[0]
            if (!relevant.has(repo) && item.teamProjectId && authorized.has(item.teamProjectId) && retainedPermissions(item.teamProjectId) &&
                (!item.canDecide || decisionRepos.has(repo))) next.set(key, item)
          }
          for (const repo of relevant) failedRepos.delete(repo)
        } else failedRepos.clear()
        for (const repo of failures) failedRepos.add(repo)
        for (const result of results) for (const item of result.value.items ?? []) {
          if (!item.projectId || !authorized.has(item.projectId) ||
              (selected && !relevant.has(item.source?.repository ?? ''))) continue
          if (item.source?.repository) knownTeamRepos.add(item.source.repository)
          if (!item.round || item.source?.kind !== 'file' || !item.source.repository || !item.source.path) continue
          const status = mapStatus(item.round.status, item.round.active)
          const roles = item.projectId ? projectPermissions.get(item.projectId) : undefined
          const online = !result.delegatedBy && result.freshness === 'online'
          const toSign = online && roles?.has('accept') && (status === 'doing' || status === 'blocked')
            ? [...new Set(item.round.acceptance?.toSign)] : []
          const tasks = online && roles ? item.round.tasks?.filter(task => {
            if (task.kind === 'decision') return roles.has('decide')
            if (task.kind === 'adopt' || task.kind === 'close') return roles.has('manage')
            return roles.has('manage') || roles.has('report') || roles.has('decide')
          }) ?? [] : []
          const canDecide = online && !!roles?.has('decide')
          const stages = (item.round.stages ?? [])
            .filter((s): s is { stage: ProjectedProgressSummary['stages'][number]['stage'], completed: number, total: number } =>
              ['research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery'].includes(s.stage))
            .map(s => ({
              stage: s.stage,
              progress: (s.total === 0 ? 'skipped' : s.completed >= s.total ? 'done' : s.completed > 0 ? 'doing' : 'todo') as ProjectedProgressSummary['stages'][number]['progress'],
            }))
          const primaryStage = status === 'done' || status === 'canceled'
            ? 'delivery'
            : (stages.find(s => s.progress !== 'done' && s.progress !== 'skipped')?.stage ?? 'implementation')
          const blocker = item.round.blockers?.[0] ?? ''
          const unverified = result.freshness !== 'online' || status === 'unmarked'
          const review = tasks.some(task => task.kind === 'review')
          const summaryCore = {
            sourceKind: 'team' as const,
            teamProjectId: item.projectId, teamSpecId:item.id, teamRevision: item.round.revision,
            goalVersion: item.round.goalVersion,
            roundId: item.round.id,
            specDigest: item.round.specDigest,
            canDecide, tasks, toSign, pending: toSign.length,
            ...(item.round.closedAt ? { lastDelivery: { recordedAt: item.round.closedAt } } : {}),
            primaryStage,
            status,
            validity: (unverified ? 'unverified' : review ? 'needsReview' : 'current') as ProjectedProgressSummary['validity'],
            attention: unverified ? ['unverified'] : review ? ['needsReview'] : [],
            summary: result.freshness === 'online' ? '团队轮次' : '团队轮次（离线缓存）',
            blocker,
            nextAction: unverified ? '核对最近团队结果' : tasks[0]?.title ||
              (toSign.length ? toSign.length + ' 项待你签收' : blocker || (status === 'done' ? '查看本轮结案依据' : '')),
            lastVerifiedAt: result.readAt,
            hasOverride: false,
            materialReview: false,
            activeStages: stages.filter(row => row.progress === 'doing' || row.stage === primaryStage).map(row => row.stage),
            stages,
            acceptance: item.round.acceptance
              ? { passed: item.round.acceptance.passed, total: item.round.acceptance.total, items: [] }
              : undefined,
            teamFreshness: result.freshness,
            teamReadAt: result.readAt,
          }
          next.set(`${item.source.repository}::${item.source.path}`, {
            ...summaryCore,
            evidenceDigest: sha256(JSON.stringify({ ...summaryCore, lastVerifiedAt: undefined, teamReadAt: undefined })),
          })
        }
        if (binding !== team.memoryIdentity?.()) return true
        itemsByRepoPath = next
        failedReason = null
        lastLoadedAt = performance.now()
      } catch (cause) {
        if (binding !== team.memoryIdentity?.()) return true
        failedReason = cause instanceof Error ? cause.message : '团队服务查询失败且无有效缓存。'
        itemsByRepoPath = new Map()
        lastLoadedAt = performance.now()
      }
      const nextDigest = computeDigest()
      const changed = nextDigest !== lastDigest
      lastDigest = nextDigest
      return changed
    },
    canSync(teamIds) {
      return team.configured() && identity === team.memoryIdentity?.() &&
        teamIds.every(id => projectPermissions.get(id)?.has('view'))
    },
    canDecide(projectRoot: string) {
      if (!team.configured()) return true
      const repo = repoIdentityCache.get(projectRoot)?.repo
      return identity === team.memoryIdentity?.() &&
        (repo ? decisionRepos.has(repo) || (projectsAvailable && !knownTeamRepos.has(repo)) : repoIdentityCache.has(projectRoot))
    },
    resolve(projectRoot: string, sourcePath: string): TeamProgressResolution {
      if (!team.configured()) return { kind: 'none' }
      if (identity !== team.memoryIdentity?.()) return { kind: 'unavailable', reason: '账号已切换，请刷新。', unconfirmedMembership: true }
      const info = repoIdentityCache.get(projectRoot)
      if (!info) return { kind: 'none' }
      if (failedRepos.has(info.repo)) return { kind: 'unavailable', reason: '团队工程读取失败，进度待核实。' }
      if (failedReason) {
        if (projectsAvailable) {
          return knownTeamRepos.has(info.repo)
            ? { kind: 'unavailable', reason: failedReason }
            : { kind: 'none' }
        }
        return { kind: 'unavailable', reason: failedReason, unconfirmedMembership: true }
      }
      const fullPath = info.prefix ? `${info.prefix}/${sourcePath}` : sourcePath
      const match = itemsByRepoPath.get(`${info.repo}::${fullPath}`)
      return match ? { kind: 'projected', progress: match } : { kind: 'none' }
    },
  }
}
