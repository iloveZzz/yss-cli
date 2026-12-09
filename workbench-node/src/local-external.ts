import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { connectForge, ForgeReadError, nextPage, origin, record, records, type Forge } from './contexts/team-forge/index.js'
import { verifyRepository } from './contexts/team-forge/index.js'
import { identifier, sha256, WorkbenchError } from './protocol.js'
import { mergeRequestSources, repoFrom } from './contexts/team-forge/index.js'
import { newId, type ModelRow } from './store.js'
import type { Workbench } from './contexts/spec-governance/index.js'

const target = z.object({
  provider: z.enum(['github', 'gitlab']), host: z.string().min(1).max(2048), project: z.string().min(1).max(512),
  kind: z.enum(['issue', 'pullRequest', 'pipeline']), number: z.int().positive(),
  projectId: identifier.nullish(), specId: identifier.nullish(),
}).strict()
const refreshRequest = z.object({ id: identifier, requestId: identifier }).strict()
const permitted = ['id', 'iid', 'number', 'title', 'name', 'state', 'status', 'conclusion', 'updated_at',
  'created_at', 'merged_at', 'ref', 'sha', 'head_branch', 'head_sha', 'merge_commit_sha', 'source_branch',
  'target_branch', 'web_url', 'merged'] as const
const invalidTarget = () => new WorkbenchError('INVALID_INPUT', '请输入平台实例、完整仓库路径和正整数编号。')
const identityChanged = () => new WorkbenchError('CONCURRENT_CHANGE', '平台账号或仓库身份已变化，请重新读取。', 409)
const summary = (item: ModelRow) => Object.fromEntries(permitted.flatMap(key =>
  ['string', 'boolean', 'number'].includes(typeof item[key]) ? [[key, item[key]]] : []))

function repository(value: z.infer<typeof target>) {
  const host = origin(value.host)
  const result = host ? repoFrom(value.provider, host, value.project) : undefined
  if (!result) throw invalidTarget()
  return result
}

function fields(link: ModelRow) {
  return target.parse(Object.fromEntries(Object.keys(target.shape).flatMap(key =>
    key in link ? [[key, link[key]]] : [])))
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

async function readExternal(value: z.infer<typeof target>, signal: AbortSignal) {
  const repo = repository(value)
  const forge = await connectForge(repo, signal)
  const [identity, project] = await Promise.all([forge.identity(), verifyRepository(repo, forge)])
  const github = repo.platform === 'github'
  const base = github ? 'repos/' + repo.slug : 'projects/' + encodeURIComponent(repo.slug)
  const paths = github ? { issue: 'issues', pullRequest: 'pulls', pipeline: 'actions/runs' }
    : { issue: 'issues', pullRequest: 'merge_requests', pipeline: 'pipelines' }
  const website = github ? { ...paths, pullRequest: 'pull' } : Object.fromEntries(
    Object.entries(paths).map(([kind, path]) => [kind, '-/' + path]))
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
  return data
}

export class LocalExternal {
  constructor(private readonly workbench: Workbench) {}

  list() {
    return this.workbench.store.extensionRows('externalLink')
  }

  async remotes(projectId: string, signal: AbortSignal) {
    this.workbench.project(projectId)
    const { projects, repositories } = await mergeRequestSources(this.workbench.store, signal)
    const project = projects.find(item => item.projectId === projectId)
    const candidates = (project?.candidates ?? []).flatMap(row => {
      const source = repositories.find(repo => repo.id === row.repositoryId)
      return source ? [{ id: source.id, remote: row.remote, provider: source.platform,
        host: source.origin, project: source.slug, preferred: row.default }] : []
    })
    return { candidates, issue: project?.issue ?? (candidates.length ? undefined : '没有可核对的研发仓库。') }
  }

  add(input: unknown) {
    const value = target.parse(input)
    const repo = repository(value)
    const { store } = this.workbench
    const selected = { ...value, host: repo.origin, project: repo.slug,
      projectId: value.projectId ?? null, specId: value.specId ?? null }
    if (value.projectId) this.workbench.project(value.projectId)
    let goalVersion: string | undefined
    if (value.specId) {
      const spec = this.workbench.spec(value.specId)
      const current = store.extensionById('currentLifecycleGoal', value.specId)
      const goals = store.extensionRows('lifecycleGoal').filter(row => (row.goal as ModelRow)?.specId === spec.id)
      const goal = current
        ? goals.find(row => row.goalVersion === current.goalVersion)
        : goals.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
      if (value.projectId && value.projectId !== spec.projectId) {
        const participants = (goal?.goal as ModelRow | undefined)?.participants
        if (!Array.isArray(participants) || !participants.some(row => row.projectId === value.projectId))
          throw invalidTarget()
      }
      if (value.kind !== 'issue' && typeof goal?.goalVersion === 'string' &&
          !store.extensionRows('lifecycleGoalCancellation', '$.specId', value.specId)
            .some(row => row.goalVersion === goal.goalVersion)) goalVersion = goal.goalVersion
    }
    const matching = this.list().find(row => row.provider === selected.provider && origin(String(row.host)) === selected.host &&
      (row.provider === 'github' ? String(row.project).toLowerCase() : row.project) === selected.project &&
      row.kind === selected.kind && row.number === selected.number &&
      (row.projectId ?? null) === selected.projectId && (row.specId ?? null) === selected.specId)
    if (matching) return matching
    const id = newId()
    return store.saveExtension('externalLink', id, { id, ...selected, goalVersion,
      status: 'unread', lastAttemptAt: null, lastSuccessAt: null, lastError: null, data: null })
  }

  async refresh(input: unknown, signal: AbortSignal) {
    const { id, requestId } = refreshRequest.parse(input)
    const { store } = this.workbench
    const fingerprint = sha256(JSON.stringify(['externalRefresh', id]))
    const prior = store.mutationReceipt(requestId)
    if (prior) {
      if (prior.requestDigest !== fingerprint) throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
      return prior.result
    }
    const link = store.extensionById('externalLink', id)
    if (!link) throw new WorkbenchError('NOT_FOUND', '研发关联不存在。', 404)
    if (Date.now() - Date.parse(String(link.lastAttemptAt)) < 5000)
      throw new WorkbenchError('LOCKED', '请间隔 5 秒后再次读取。', 409)
    const value = fields(link)
    const started = new Date().toISOString()
    let data: ModelRow | null = null
    let fault: { code: string, message: string } | null = null
    try {
      data = await readExternal(value, signal)
    } catch (cause) {
      signal.throwIfAborted()
      if (!(cause instanceof WorkbenchError) && !(cause instanceof ForgeReadError)) throw cause
      fault = cause instanceof ForgeReadError ? cause.problem : { code: cause.code, message: cause.message }
    }
    signal.throwIfAborted()
    return store.mutate(requestId, fingerprint, undefined, () => {
      const current = store.extensionById('externalLink', id)
      if (!current || !isDeepStrictEqual(current, link))
        throw new WorkbenchError('CONCURRENT_CHANGE', '研发关联在读取期间已变化，请重新读取。', 409)
      const finished = new Date().toISOString()
      const hideData = fault && ['authentication', 'permission', 'identityChanged', 'CONCURRENT_CHANGE',
        'invalidSource', 'missingTool'].includes(fault.code)
      const next = { ...link, lastAttemptAt: started, lastSuccessAt: data ? finished : hideData ? null : link.lastSuccessAt,
        lastError: fault?.message ?? null, data: hideData ? null : data ?? link.data,
        status: fault ? 'failed' : 'current' }
      const job = { id: newId(), kind: 'externalRefresh', title: '读取研发关联 #' + value.number,
        status: fault ? 'failed' : 'succeeded', requestId, roots: ['external/' + value.host + '/' + id],
        createdAt: started, updatedAt: finished, result: fault ? null : next, error: fault }
      store.writeExtension('externalLink', id, next)
      store.writeExtension('job', job.id, job)
      store.appendJobEvent(job.id, 'query', { id, provider: value.provider, host: value.host, project: value.project }, started)
      store.appendJobEvent(job.id, 'finished', { status: job.status, error: fault }, finished)
      return { changed: true, result: job }
    })
  }
}
