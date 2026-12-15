import { sha256 } from '../../../protocol.js'
import type { ProjectedProgressSummary, TeamProgressResolution, TeamProgressResolver } from '../../spec-governance/index.js'
import { command } from '../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../infrastructure/repository-sources.js'

export interface TeamProgressSourcePort {
  configured(): boolean
  memoryIdentity?(): string
  projects(): Promise<{ freshness?: string, value: { delegatedBy?: string, items: Array<{ id?: string, repositories: string[], permissions?: string[] }> } }>
  list(query: string): Promise<unknown>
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
    items: [...itemsByRepoPath.entries()].sort((a, b) => a[0].localeCompare(b[0])),
  }))

  return {
    async refresh(fresh = false, signal?: AbortSignal) {
      const binding = team.memoryIdentity?.()
      const configured = team.configured()
      if (binding !== identity || !configured) {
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
      for (const root of projects.listActiveProjectRoots()) {
        if (!fresh && repoIdentityCache.has(root)) continue
        repoIdentityCache.set(root, await resolveGitRepoIdentity(root, activeSignal))
      }
      try {
        const projectList = await team.projects()
        const nextKnown = new Set<string>()
        for (const item of projectList.value.items) {
          for (const repo of item.repositories) nextKnown.add(repo)
        }
        if (binding !== team.memoryIdentity?.()) return true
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
        const result = await team.list('') as {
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
        const next = new Map<string, ProjectedProgressSummary>()
        for (const item of result.value.items ?? []) {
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
    canDecide(projectRoot: string) {
      if (!team.configured()) return true
      const repo = repoIdentityCache.get(projectRoot)?.repo
      return identity === team.memoryIdentity?.() &&
        (repo ? decisionRepos.has(repo) : repoIdentityCache.has(projectRoot))
    },
    resolve(projectRoot: string, sourcePath: string): TeamProgressResolution {
      if (!team.configured()) return { kind: 'none' }
      if (identity !== team.memoryIdentity?.()) return { kind: 'unavailable', reason: '账号已切换，请刷新。', unconfirmedMembership: true }
      const info = repoIdentityCache.get(projectRoot)
      if (!info) return { kind: 'none' }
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
