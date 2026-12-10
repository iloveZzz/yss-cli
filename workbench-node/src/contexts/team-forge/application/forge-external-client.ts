import { WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { connectForge, ForgeReadError, nextPage, origin, record, records, type Forge } from '../infrastructure/forge.js'
import { verifyRepository } from '../infrastructure/forge-reads.js'
import { mergeRequestSources, repoFrom } from '../infrastructure/repository-sources.js'

export interface ExternalLinkTargetInput {
  readonly provider: 'github' | 'gitlab'
  readonly host: string
  readonly project: string
  readonly kind: 'issue' | 'pullRequest' | 'pipeline'
  readonly number: number
}

const permitted = [
  'id', 'iid', 'number', 'title', 'name', 'state', 'status', 'conclusion', 'updated_at',
  'created_at', 'merged_at', 'ref', 'sha', 'head_branch', 'head_sha', 'merge_commit_sha',
  'source_branch', 'target_branch', 'web_url', 'merged',
] as const

const invalidTarget = () => new WorkbenchError('INVALID_INPUT', '请输入平台实例、完整仓库路径和正整数编号。')
const identityChanged = () => new WorkbenchError('CONCURRENT_CHANGE', '平台账号或仓库身份已变化，请重新读取。', 409)
const summary = (item: ModelRow) => Object.fromEntries(permitted.flatMap(key =>
  ['string', 'boolean', 'number'].includes(typeof item[key]) ? [[key, item[key]]] : []))

export function normalizeExternalTargetRepo(value: Pick<ExternalLinkTargetInput, 'provider' | 'host' | 'project'>) {
  const host = origin(value.host)
  const result = host ? repoFrom(value.provider, host, value.project) : undefined
  if (!result) throw invalidTarget()
  return result
}

export function normalizeForgeOrigin(rawHost: string): string | undefined {
  return origin(rawHost)
}

export async function listForgeRemotesForProject(
  store: WorkbenchStore,
  projectId: string,
  signal: AbortSignal,
  specGovernance?: Parameters<typeof mergeRequestSources>[2],
) {
  const { projects, repositories } = await mergeRequestSources(store, signal, specGovernance)
  const project = projects.find(item => item.projectId === projectId)
  const candidates = (project?.candidates ?? []).flatMap(row => {
    const source = repositories.find(repo => repo.id === row.repositoryId)
    return source
      ? [{ id: source.id, remote: row.remote, provider: source.platform, host: source.origin, project: source.slug, preferred: row.default }]
      : []
  })
  return { candidates, issue: project?.issue ?? (candidates.length ? undefined : '没有可核对的研发仓库。') }
}

async function nested(client: Forge, path: string, field?: string) {
  const items = []
  let page: number | null = 1
  while (page && page <= 3) {
    const result = await client.get(path, { page, per_page: 50 })
    for (const item of records(field ? record(result.data)[field] : result.data)) items.push(summary(item))
    page = nextPage(result.headers, page)
  }
  return { items, truncated: page !== null, pageLimit: 3 }
}

export async function readExternalForgeItem(
  value: ExternalLinkTargetInput,
  signal: AbortSignal,
): Promise<{ data: ModelRow | null, fault: { code: string, message: string } | null }> {
  try {
    const repo = normalizeExternalTargetRepo(value)
    const forge = await connectForge(repo, signal)
    const [identity, project] = await Promise.all([forge.identity(), verifyRepository(repo, forge)])
    const github = repo.platform === 'github'
    const base = github ? 'repos/' + repo.slug : 'projects/' + encodeURIComponent(repo.slug)
    const paths = github
      ? { issue: 'issues', pullRequest: 'pulls', pipeline: 'actions/runs' }
      : { issue: 'issues', pullRequest: 'merge_requests', pipeline: 'pipelines' }
    const website = github
      ? { ...paths, pullRequest: 'pull' }
      : Object.fromEntries(Object.entries(paths).map(([kind, path]) => [kind, '-/' + path]))
    const path = base + '/' + paths[value.kind] + '/' + value.number
    const url = repo.url + '/' + website[value.kind] + '/' + value.number
    const body = record((await forge.get(path)).data)
    const actualNumber = value.kind === 'pipeline' ? body.id : github ? body.number : body.iid
    if (actualNumber !== value.number || (value.kind === 'issue' && body.pull_request)) throw identityChanged()
    const data: ModelRow = { ...summary(body), url }
    if (github && value.kind === 'pullRequest') {
      const head = record(body.head)
      const targetBranch = record(body.base)
      if (record(targetBranch.repo).id !== project) throw identityChanged()
      if (typeof head.sha === 'string' && /^[a-f\d]{40,64}$/i.test(head.sha)) {
        data.head_sha = head.sha
        data.source_branch = head.ref
        data.target_branch = targetBranch.ref
        data.checks = await nested(forge, base + '/commits/' + head.sha + '/check-runs', 'check_runs')
      }
    } else if (!github && value.kind === 'pullRequest') {
      if (body.target_project_id !== project) throw identityChanged()
      data.pipelines = await nested(forge, path + '/pipelines')
    } else if (value.kind === 'pipeline') {
      const belongsTo = github ? record(body.repository).id : body.project_id
      if (belongsTo !== project) throw identityChanged()
      data.jobs = await nested(forge, path + '/jobs', github ? 'jobs' : undefined)
    } else if (github ? body.html_url?.toString().toLowerCase() !== url.toLowerCase() : body.project_id !== project) {
      throw identityChanged()
    }
    const [currentIdentity, currentProject] = await Promise.all([forge.identity(), verifyRepository(repo, forge)])
    if (identity !== currentIdentity || project !== currentProject) throw identityChanged()
    return { data, fault: null }
  } catch (cause) {
    signal.throwIfAborted()
    if (!(cause instanceof WorkbenchError) && !(cause instanceof ForgeReadError)) throw cause
    const fault = cause instanceof ForgeReadError ? cause.problem : { code: cause.code, message: cause.message }
    return { data: null, fault }
  }
}
