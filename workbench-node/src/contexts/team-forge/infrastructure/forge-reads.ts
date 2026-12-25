import { assignedIssue, personalReview } from './personal-tasks.js'
import { z } from 'zod'
import { connectForge, type Forge, ForgeReadError, forgeText as text, malformed, nextPage,
  problem, record, records, type Repository } from './forge.js'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'
import { issueSources, mergeRequestSources, type RepoSourcesSpecPort } from './repository-sources.js'
import type { WorkbenchStore } from '../../../store.js'

const positive = z.int().positive().max(2_147_483_647)
const mrPage = z.object({
  oldest: z.boolean().optional(), personal: z.boolean().optional(), repositoryId: digest, page: positive, order: z.enum(['created', 'updated']),
  status: z.enum(['open', 'merged', 'closed', 'all']).default('all'), number: positive.optional(),
}).strict()
const mrDetail = z.object({
  repositoryId: digest, number: positive, section: z.enum(['base', 'review', 'ci', 'history']).optional(),
}).strict()
const issuePage = z.object({
  oldest: z.boolean().optional(), personal: z.boolean().optional(), sourceId: digest, state: z.enum(['open', 'closed', 'all']),
  query: z.string().trim().max(256).refine(value => !/\p{Cc}/u.test(value)), page: positive,
}).strict()
const issueDetail = z.object({ sourceId: digest, number: positive }).strict()
const pageSize = 25

type ForgeContext = { viewer: number, repo: Repository, client: Forge, base: string, project: number }
type Data = Record<string, unknown>
type Signal = { status: string, message?: string, commit?: string | null, at?: string | null }
type IssueState = z.infer<typeof issuePage>['state']

function entry(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? record(value) : {}
}

const list = (value: unknown) => Array.isArray(value) ? value : []
function number(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw malformed()
  return value
}

function at(value: unknown) {
  const date = text(value)
  return date && /^\d{4}-\d\d-\d\dT/.test(date) && Number.isFinite(Date.parse(date)) ? date : null
}

const commit = (value: unknown) => typeof value === 'string' && /^[a-f\d]{40,64}$/i.test(value) ? value : null
const repositoryPath = (repo: Repository) => repo.platform === 'github'
  ? 'repos/' + repo.slug : 'projects/' + encodeURIComponent(repo.slug)

export async function verifyRepository(repo: Repository, client: Forge) {
  const metadata = record((await client.get(repositoryPath(repo))).data)
  const actual = text(repo.platform === 'github' ? metadata.full_name : metadata.path_with_namespace)
  if (!actual || repo.slug !== (repo.platform === 'github' ? actual.toLowerCase() : actual))
    throw problem('invalidSource', '平台返回的仓库与已登记来源不匹配。')
  return number(metadata.id)
}

function lostAccess(cause: ForgeReadError) {
  return ['authentication', 'permission', 'missingTool', 'invalidSource', 'identityChanged'].includes(cause.problem.code)
}

async function readRepository<T>(resolve: () => Promise<Repository | undefined>, signal: AbortSignal,
  read: (context: ForgeContext) => Promise<T>, issue: boolean) {
  const failSource = (error: ForgeReadError) => ({ issue: {
    ...error.problem, ...(issue ? { scope: 'source' as const } : {}),
  } })
  function readFailure(cause: unknown) {
    signal.throwIfAborted()
    if (cause instanceof ForgeReadError) return cause
    throw cause
  }
  try {
    const repo = await resolve()
    if (!repo) throw problem('invalidSource', '仓库来源已失效，请重新读取来源。')
    const client = await connectForge(repo, signal)
    const [{ id: viewer, identity }, project] = await Promise.all([client.viewer(), verifyRepository(repo, client)])
    const result = await read({ viewer, repo, client, base: repositoryPath(repo), project })
      .then(data => ({ data }), cause => ({ failure: readFailure(cause) }))
    if ('failure' in result && lostAccess(result.failure) && result.failure.problem.scope !== 'item')
      return failSource(result.failure)
    const [current, known, recent] = await Promise.all([client.identity(), verifyRepository(repo, client), resolve()])
    if (current !== identity || known !== project) throw problem('identityChanged', '平台登录或仓库身份已变化，请重新读取。')
    if (recent?.id !== repo.id) throw problem('invalidSource', '仓库来源已失效，请重新读取来源。')
    return 'failure' in result
      ? { issue: result.failure.problem, identity }
      : { ...result.data, identity }
  } catch (cause) { return failSource(readFailure(cause)) }
}

function mergeSummary(context: ForgeContext, data: Data) {
  const github = context.repo.platform === 'github'
  const id = number(github ? data.number : data.iid)
  const base = entry(entry(data.base).repo)
  if (github ? text(base.full_name)?.toLowerCase() !== context.repo.slug : data.target_project_id !== context.project)
    throw problem('invalidSource', 'PR/MR 的目标仓库身份无法核对。')
  const status = github
    ? (data.merged === true || at(data.merged_at) ? 'merged' : data.state === 'open' ? 'open' : data.state === 'closed' ? 'closed' : 'unknown')
    : (data.state === 'opened' || data.state === 'locked' ? 'open' : data.state === 'merged' ? 'merged'
      : data.state === 'closed' ? 'closed' : 'unknown')
  const draft = data.draft ?? (github ? undefined : data.work_in_progress)
  return {
    number: id, title: text(data.title), author: text(github ? entry(data.user).login : entry(data.author).username),
    createdAt: at(data.created_at), updatedAt: at(data.updated_at), status, draft: typeof draft === 'boolean' ? draft : null,
    url: context.repo.url + (github ? '/pull/' : '/-/merge_requests/') + id,
  }
}

const mergePath = (context: ForgeContext) =>
  context.base + (context.repo.platform === 'github' ? '/pulls' : '/merge_requests')

async function mergeItem(context: ForgeContext, id: number) {
  const data = record((await context.client.get(mergePath(context) + '/' + id)).data)
  const summary = mergeSummary(context, data)
  if (summary.number !== id) throw malformed()
  return { data, summary }
}

function pagination(headers: Headers, page: number) {
  try { return { nextPage: nextPage(headers, page) } } catch (cause) {
    if (!(cause instanceof ForgeReadError)) throw cause
    return { nextPage: null, continuationIssue: cause.problem }
  }
}

async function mergeList(context: ForgeContext, request: z.infer<typeof mrPage>) {
  const readAt = new Date().toISOString()
  if (request.number !== undefined) {
    try {
      return { items: [(await mergeItem(context, request.number)).summary], nextPage: null, readAt }
    } catch (cause) {
      if (!(cause instanceof ForgeReadError) || cause.status !== 404) throw cause
      await context.client.get(mergePath(context), { state: 'all', scope: 'all', per_page: 1 })
      return { items: [], nextPage: null, readAt }
    }
  }
  const github = context.repo.platform === 'github'
  const state = github
    ? (request.status === 'merged' ? 'closed' : request.status)
    : (request.status === 'open' ? 'opened' : request.status)
  const direction = request.oldest ? 'asc' : 'desc'
  const ordering: Record<string, string> = github ? { sort: request.order, direction }
    : { scope: 'all', order_by: request.order + '_at', sort: direction }
  const result = await context.client.get(mergePath(context), { ...ordering, state, page: request.page, per_page: pageSize })
  if (request.personal) {
    const items = []
    let incomplete = false
    const rows = records(result.data)
    // Limit concurrent CLI processes while preserving the platform's order.
    for (let start = 0; start < rows.length; start += 3) {
      const batch = await Promise.all(rows.slice(start, start + 3).map(async row => {
        const summary = mergeSummary(context, row)
        if (summary.status !== 'open' || row.state === 'locked') return
        const decision = await personalReview(context.client, github, context.base, summary.number, row, context.viewer)
        if (decision.uncertain) incomplete = true
        if (decision.reasons.length || decision.uncertain) return { ...summary, ...decision }
      }))
      for (const item of batch) if (item) items.push(item)
    }
    return { items, incomplete, frontier: at(rows.at(-1)?.updated_at), ...pagination(result.headers, request.page), readAt }
  }
  return { items: records(result.data).map(row => mergeSummary(context, row)),
    ...pagination(result.headers, request.page), readAt }
}

function issueSummary(context: ForgeContext, data: Data) {
  const github = context.repo.platform === 'github'
  const id = number(github ? data.number : data.iid)
  const href = context.repo.url + (github ? '/issues/' : '/-/issues/') + id
  if (github) {
    if (data.pull_request) return
    if (text(data.html_url)?.toLowerCase() !== href.toLowerCase()) throw problem('invalidSource', 'Issue 的仓库身份无法核对。')
  } else {
    if (data.issue_type && data.issue_type !== 'issue') return
    if (data.project_id !== context.project) throw problem('invalidSource', 'Issue 的仓库身份无法核对。')
  }
  const status = data.state === 'closed' ? 'closed' : data.state === (github ? 'open' : 'opened') ? 'open' : undefined
  if (!status) throw malformed()
  const labels = list(data.labels).flatMap(label => text(github ? entry(label).name : label) ?? [])
  return { number: id, title: text(data.title), status, labels, updatedAt: at(data.updated_at), url: href }
}

const issuePath = (context: ForgeContext) => context.base + '/issues'
const issueFilters = (context: ForgeContext, state: IssueState): Record<string, string> => context.repo.platform === 'github'
  ? { state, sort: 'updated', direction: 'desc' }
  : { state: state === 'open' ? 'opened' : state, scope: 'all', order_by: 'updated_at', sort: 'desc', issue_type: 'issue' }

async function lookupIssue(context: ForgeContext, requested: number) {
  const { data } = await context.client.get(issuePath(context) + '/' + requested).catch(async (cause: unknown) => {
    if (!(cause instanceof ForgeReadError) || cause.status !== 404) throw cause
    await context.client.get(issuePath(context), { ...issueFilters(context, 'all'), per_page: 1 })
    return { data: null }
  })
  if (data === null) return
  const item = record(data)
  const summary = issueSummary(context, item)
  if (summary && summary.number !== requested) throw malformed()
  if (summary) return { ...summary, body: text(context.repo.platform === 'github' ? item.body : item.description) }
}

async function issueList(context: ForgeContext, request: z.infer<typeof issuePage>) {
  const { page, query, state } = request
  const exact = /^#(\d+)$/.exec(query)
  if (exact) {
    if (page !== 1 || !positive.safeParse(Number(exact[1])).success)
      throw new WorkbenchError('INVALID_INPUT', '按编号查询请使用有效的 Issue 编号并从第一页读取。')
    const detail = await lookupIssue(context, Number(exact[1]))
    const items = detail && (state === 'all' || detail.status === state)
      ? [{ number: detail.number, title: detail.title, status: detail.status, labels: detail.labels,
        updatedAt: detail.updatedAt, url: detail.url }] : []
    return { items, nextPage: null, incomplete: false }
  }
  const githubSearch = context.repo.platform === 'github' && !!query
  const filters = issueFilters(context, state)
  if (request.oldest) filters[context.repo.platform === 'github' ? 'direction' : 'sort'] = 'asc'
  const phrase = query.replace(/["\\:]/g, ' ').trim()
  const pageLimit = 1000 / pageSize
  if (githubSearch && (!phrase || page > pageLimit)) return { items: [], nextPage: null, incomplete: true }
  const size = { page, per_page: pageSize }
  const result = githubSearch
    ? await context.client.get('search/issues', { ...size, sort: 'updated', order: request.oldest ? 'asc' : 'desc',
      q: '"' + phrase + '" repo:' + context.repo.slug + ' is:issue in:title,body' + (state === 'all' ? '' : ' is:' + state) })
    : await context.client.get(issuePath(context), { ...size, ...filters, ...(query && { search: query, in: 'title,description' }) })
  const search = githubSearch ? record(result.data) : undefined
  if (githubSearch) await context.client.get(issuePath(context), { ...filters, per_page: 1 })
  const values = records(search ? search.items : result.data)
  const items = values.flatMap(row => {
    if (search && phrase !== query && ![row.title, row.body].some(value => text(value)?.toLowerCase().includes(query.toLowerCase())))
      return []
    const summary = issueSummary(context, row)
    if (request.personal && summary?.status === 'open') {
      const decision = assignedIssue(row, context.viewer)
      return decision.reasons.length || decision.uncertain ? [{ ...summary, ...decision }] : []
    }
    return summary && (state === 'all' || summary.status === state) ? [summary] : []
  })
  const continuation = pagination(result.headers, page)
  return { items, frontier: at(values.at(-1)?.updated_at), nextPage: githubSearch && page >= pageLimit ? null : continuation.nextPage,
    incomplete: !!continuation.continuationIssue || !!search &&
      (search.incomplete_results === true || Number(search.total_count) > 1000 || phrase !== query) }
}

function mergeFields(context: ForgeContext, { data, summary }: Awaited<ReturnType<typeof mergeItem>>) {
  const github = context.repo.platform === 'github'
  const head = entry(data.head)
  const base = entry(data.base)
  const description = data[github ? 'body' : 'description']
  const sha = commit(github ? head.sha : data.sha)
  const fields = { ...summary, description: text(description), descriptionAvailable: description === null || typeof description === 'string',
    sourceBranch: text(github ? head.ref : data.source_branch), targetBranch: text(github ? base.ref : data.target_branch),
    sourceRepository: github ? text(entry(head.repo).full_name) : data.source_project_id === context.project ? context.repo.slug : null,
    targetRepository: context.repo.slug, mergedAt: at(data.merged_at), closedAt: at(data.closed_at) }
  return { fields, sha, version: sha256(JSON.stringify([fields, sha])) }
}

async function review(context: ForgeContext, path: string, data: Data): Promise<Signal> {
  if (context.repo.platform === 'gitlab') {
    const approval = record((await context.client.get(path + '/approvals')).data)
    if (approval.approved === true) return { status: 'approved', message: 'GitLab 已记录审批通过。' }
    if (typeof approval.approvals_left === 'number' && approval.approvals_left > 0) return { status: 'reviewRequired' }
    if (list(approval.approved_by).length) return { status: 'neutral', message: 'GitLab 已记录评审活动。' }
    return { status: 'noRecords' }
  }
  const decisions = new Map<number, Signal>()
  let observed = false
  for (let page = 1; page <= 5; page++) {
    const result = await context.client.get(path + '/reviews', { page, per_page: 50 })
    for (const row of records(result.data)) {
      if (row.state === 'PENDING') continue
      observed = true
      if (row.state === 'COMMENTED') continue
      const id = number(entry(row.user).id)
      if (row.state === 'DISMISSED') decisions.delete(id)
      else if (row.state === 'APPROVED' || row.state === 'CHANGES_REQUESTED')
        decisions.set(id, { status: row.state === 'APPROVED' ? 'approved' : 'changesRequested',
          commit: commit(row.commit_id), at: at(row.submitted_at) })
      else throw malformed()
    }
    if (nextPage(result.headers, page) === null) {
      const decision = [...decisions.values()].find(value => value.status === 'changesRequested') ?? [...decisions.values()].at(-1)
      return decision ?? { status: list(data.requested_reviewers).length || list(data.requested_teams).length ? 'reviewRequired'
        : observed ? 'neutral' : 'noRecords' }
    }
  }
  throw problem('limit', '评审记录超过可读取范围，请在原站核对。')
}

function codeSignal(raw: unknown): string | undefined {
  if (['failed', 'failure', 'timed_out', 'action_required', 'error', 'startup_failure'].includes(String(raw))) return 'failing'
  if (['pending', 'queued', 'in_progress', 'running', 'created', 'waiting_for_resource', 'preparing',
    'scheduled', 'waiting', 'requested', 'manual', 'blocked'].includes(String(raw))) return 'pending'
  if (raw === 'success') return 'passing'
  if (['cancelled', 'canceled', 'neutral', 'skipped', 'stale'].includes(String(raw))) return 'neutral'
}

async function githubCi(context: ForgeContext, sha: string): Promise<Signal> {
  const path = context.base + '/commits/' + sha
  const responses = await Promise.allSettled([
    context.client.get(path + '/check-runs', { per_page: 100 }),
    context.client.get(path + '/status', { per_page: 100 }),
  ])
  const failed = responses.find(response => response.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
  const [checks, combined] = responses.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  const checkData = record(checks.data)
  const statusData = record(combined.data)
  const statuses = records(checkData.check_runs).map(run => codeSignal(run.conclusion || run.status))
  if (Number(statusData.total_count) > 0) statuses.push(codeSignal(statusData.state))
  if (statuses.includes('failing')) return { status: 'failing', commit: sha }
  if (nextPage(checks.headers, 1) || nextPage(combined.headers, 1) || statuses.some(status => !status))
    return { status: 'unavailable', commit: sha, message: '部分检查结果需要在原站核对。' }
  return { status: statuses.includes('pending') ? 'pending' : statuses.includes('passing') ? 'passing'
    : statuses.length ? 'neutral' : 'noRecords', commit: sha }
}

function gitlabPipeline(value: Data): Signal {
  return { status: codeSignal(value.status) ?? 'unavailable', commit: commit(value.sha), at: at(value.updated_at) }
}

async function ciSection(context: ForgeContext, data: Data, path: string, sha: string | null,
  history: boolean): Promise<{ signal: Signal, historicalCi?: Signal[] }> {
  if (!sha) return { signal: { status: 'unavailable', message: '无法核对当前提交。' } }
  if (context.repo.platform === 'github') {
    if (!history) return { signal: await githubCi(context, sha) }
    const recent = records((await context.client.get(path + '/commits', { per_page: 6 })).data)
    const prior = recent.flatMap(row => commit(row.sha) && row.sha !== sha ? [String(row.sha)] : []).slice(0, 5)
    const historicalCi = await Promise.all(prior.map(id => githubCi(context, id)))
    return { signal: { status: historicalCi.length ? 'neutral' : 'noRecords' }, historicalCi }
  }
  const head = entry(data.head_pipeline)
  if (!history && commit(head.sha) === sha) return { signal: gitlabPipeline(head) }
  const pipelines = records((await context.client.get(path + '/pipelines', { per_page: 25 })).data)
  if (!history) {
    const current = pipelines.find(row => commit(row.sha) === sha)
    return { signal: current ? gitlabPipeline(current) : { status: pipelines.length ? 'unavailable' : 'noRecords', commit: sha } }
  }
  const historicalCi = pipelines.filter(row => commit(row.sha) && row.sha !== sha).slice(0, 5).map(gitlabPipeline)
  return { signal: { status: historicalCi.length ? 'neutral' : 'noRecords' }, historicalCi }
}

async function mergeDetails(context: ForgeContext, request: z.infer<typeof mrDetail>) {
  const item = await mergeItem(context, request.number)
  const { fields, sha, version } = mergeFields(context, item)
  const path = mergePath(context) + '/' + request.number
  if (request.section === 'base') return { ...fields, version, historyAvailable: !!sha }
  const readReview = () => review(context, path, item.data)
  const readCi = (history = false) => ciSection(context, item.data, path, sha, history)
  if (!request.section) {
    const [reviewValue, ci, history] = await Promise.all([
      readReview().catch(optionalSignal), readCi().catch(cause => ({ signal: optionalSignal(cause) })),
      readCi(true).catch(optionalHistory),
    ])
    if (version !== mergeFields(context, await mergeItem(context, request.number)).version)
      throw problem('changed', 'PR/MR 已在读取期间更新，请刷新详情。')
    return { ...fields, review: reviewValue, ci: ci.signal, historicalCi: history.historicalCi ?? [] }
  }
  const data = request.section === 'review'
    ? { signal: await readReview().catch(optionalSignal) }
    : await readCi(request.section === 'history').catch(optionalHistory)
  if (version !== mergeFields(context, await mergeItem(context, request.number)).version)
    throw problem('changed', 'PR/MR 已在读取期间更新，请刷新详情。')
  return { number: request.number, version, ...data }
}

function optionalSignal(cause: unknown): Signal {
  if (!(cause instanceof ForgeReadError) ||
      ['authentication', 'identityChanged', 'invalidSource', 'missingTool'].includes(cause.problem.code)) throw cause
  return { status: 'readFailed', message: cause.problem.message }
}

function optionalHistory(cause: unknown) { return { signal: optionalSignal(cause), historicalCi: [] } }

export class ForgeReads {
  constructor(private readonly store: WorkbenchStore, private readonly specGovernance?: RepoSourcesSpecPort) {}

  private async mergeSource(id: string, signal: AbortSignal) {
    return (await mergeRequestSources(this.store, signal, this.specGovernance)).repositories.find(repo => repo.id === id && repo.included)
  }

  private async issueSource(id: string, signal: AbortSignal) {
    return (await issueSources(this.store, signal, this.specGovernance)).sources.find(repo => repo.id === id)
  }

  mergePage(input: unknown, signal: AbortSignal) {
    const request = mrPage.parse(input)
    if (request.personal && (request.status !== 'open' || request.number !== undefined))
      throw new WorkbenchError('INVALID_INPUT', '个人待办只读取开放中的合并请求。')
    return readRepository(() => this.mergeSource(request.repositoryId, signal), signal, ctx => mergeList(ctx, request), false)
  }

  mergeDetail(input: unknown, signal: AbortSignal) {
    const request = mrDetail.parse(input)
    return readRepository(() => this.mergeSource(request.repositoryId, signal), signal, ctx => mergeDetails(ctx, request), false)
  }

  issuesPage(input: unknown, signal: AbortSignal) {
    const request = issuePage.parse(input)
    if (request.personal && (request.state !== 'open' || request.query))
      throw new WorkbenchError('INVALID_INPUT', '个人待办只读取开放中的议题。')
    return readRepository(() => this.issueSource(request.sourceId, signal), signal,
      context => issueList(context, request), true)
  }

  issueDetail(input: unknown, signal: AbortSignal) {
    const request = issueDetail.parse(input)
    return readRepository(() => this.issueSource(request.sourceId, signal), signal, async context => {
      const item = await lookupIssue(context, request.number)
      if (item) return item
      throw new ForgeReadError({ code: 'unavailable', message: '未找到该 Issue，或它当前不可读。', scope: 'item' }, 404)
    }, true)
  }

  issueKey(input: unknown, signal: AbortSignal) {
    const request = issueDetail.parse(input)
    return readRepository(() => this.issueSource(request.sourceId, signal), signal, async context => {
      const row = record((await context.client.get(issuePath(context) + '/' + request.number)).data)
      const item = issueSummary(context, row)
      if (!item || item.number !== request.number)
        throw problem('invalidSource', '该记录不属于当前 Issue 来源。')
      return { key: { platform: context.repo.platform, origin: context.repo.origin,
        repositoryId: context.project, issueId: number(row.id), number: item.number } }
    }, true)
  }
}
