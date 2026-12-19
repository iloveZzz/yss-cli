import type { TeamProgressResolver } from '../../spec-governance/index.js'
import { command } from '../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../infrastructure/repository-sources.js'

export interface TeamProgressSourcePort {
  configured(): boolean
  memoryIdentity?(): string
  projects(): Promise<{ freshness?: string, value: { delegatedBy?: string, items: Array<{ id?: string, repositories: string[], permissions?: string[] }> } }>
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
      ? [...new Set(remoteOut.stdout.trim().split('\n').map(teamRepositoryIdentity))]
      : []
    if (repositories.length === 1 && repositories[0] && prefixOut.code === 0) {
      // Git resolves aliases such as /var → /private/var before computing the repository path.
      const prefix = prefixOut.stdout.replace(/\r?\n$/, '').replace(/\/$/, '')
      return { repo: repositories[0]!, prefix }
    }
    return null
  } catch {
    return null
  }
}

// Source sync only needs live project access. No progress or task is read,
// cached or derived from the team's documents or evidence.
export function createTeamProgressResolver(team: TeamProgressSourcePort, _projects: ActiveProjectRootPort): TeamProgressResolver {
  let binding: string | undefined
  let allowed = new Set<string>()
  return {
    async refresh(_fresh, signal) {
      binding = team.memoryIdentity?.()
      allowed.clear()
      if (!team.configured()) return
      const access = await team.projects()
      signal?.throwIfAborted()
      if (binding === team.memoryIdentity?.() && access.freshness === 'online' && !access.value.delegatedBy) {
        allowed = new Set(access.value.items.flatMap(row => row.id && row.permissions?.includes('view') ? [row.id] : []))
      }
    },
    canSync: ids => binding === team.memoryIdentity?.() && team.configured() && ids.every(id => allowed.has(id)),
  }
}
