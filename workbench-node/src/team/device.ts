import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { dataDirectory, missing, publishPrivateFile, readLocal } from '../paths.js'
import { sha256, WorkbenchError } from '../protocol.js'
import { conflict, fingerprint, id, locator, parseAction, type Locator, type ReportInput, type Role } from './protocol.js'

const teamConfig = z.object({ url: z.string().url(), token: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const limit = 16 * 1024 * 1024
type Connection = { origin: string, token: string, directory: string }
type Cache<T> = { value: T, readAt: string, sourceDigest?: string }
type ProjectList = { accountId: string, items: { id: string, title: string, repositories: string[], permissions: Role[] }[] }
type Target = { spec: { id: string, projectId: string }, permissions: Role[],
  round: { id: string, active: boolean, goal: { version: string, value: { candidate: string } },
    versions: { version: string, value: { candidate: string } }[] } | null }
type Pending = {
  specId: string, action: ReportInput, savedAt: string,
  state: 'saved' | 'unknown' | 'review' | 'accepted', message?: string, receipt?: unknown,
}

function read<T>(path: string): T | undefined {
  try {
    return JSON.parse(readLocal(path, limit, { privateFile: true }).toString('utf8')) as T
  } catch (error) {
    if (!missing(error)) throw error
  }
}
function write(path: string, value: unknown) {
  const json = JSON.stringify(value)
  if (Buffer.byteLength(json) > limit) throw new WorkbenchError('INVALID_INPUT', '团队设备记录超过可保存范围。')
  publishPrivateFile(path, json)
}

function connection(directory: string, create = true): Connection | undefined {
  const value = read<unknown>(join(directory, 'team-client.json'))
  if (value === undefined) return
  const input = teamConfig.parse(value)
  const url = new URL(input.url)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new WorkbenchError('INVALID_INPUT', '团队服务地址须为 HTTPS 源或本机回环 HTTP。')
  }
  const scope = join(directory, 'team-device', sha256(url.origin + '\n' + input.token))
  return { origin: url.origin, token: input.token, directory: create ? dataDirectory(scope, true) : scope }
}

function file(client: Connection, kind: string, key: unknown) {
  return join(client.directory, kind + '-' + fingerprint(key) + '.json')
}

async function online<T>(client: Connection, path: string, body?: unknown): Promise<T> {
  const headers = { Authorization: 'Bearer ' + client.token, 'Content-Type': 'application/json' }
  try {
    const response = await fetch(client.origin + '/v1/team' + path, {
      headers, method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(4000),
    })
    const value = await response.json()
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 409 || response.status === 400) {
        throw new WorkbenchError(value.error?.code ?? 'FORBIDDEN', value.error?.message ?? '团队服务拒绝请求。',
          response.status, value.error?.context)
      }
      throw new WorkbenchError('UNAVAILABLE', '团队服务当前无法受理请求。', 503)
    }
    return value as T
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('UNAVAILABLE', '无法连接团队服务，请核对网络或服务。', 503)
  }
}

const disconnected = (error: unknown) => error instanceof WorkbenchError && error.status === 503
export const encode = encodeURIComponent

export class TeamDevice {
  private readonly submitting = new Set<string>()

  constructor(private readonly directory: string) {}

  configured() { return !!connection(this.directory, false) }

  private check(client: Connection) {
    if (connection(this.directory, false)?.directory !== client.directory) {
      throw new WorkbenchError('FORBIDDEN', '团队账号已切换，请重新读取。', 403)
    }
  }

  private client() {
    const client = connection(this.directory)
    if (!client) throw new WorkbenchError('NOT_READY', '此设备尚未配置团队服务。', 501)
    return client
  }

  private async projectsFor(client: Connection): Promise<Cache<ProjectList> & { freshness: 'online' | 'cached' }> {
    const location = file(client, 'cache', '/projects')
    try {
      const value = await online<ProjectList>(client, '/projects')
      this.check(client)
      const result = { value, readAt: new Date().toISOString() }
      write(location, result)
      return { ...result, freshness: 'online' }
    } catch (error) {
      this.check(client)
      if (!disconnected(error)) {
        if (error instanceof WorkbenchError && error.status === 401) {
          rmSync(location, { force: true })
        }
        throw error
      }
      const cached = read<Cache<ProjectList>>(location)
      if (!cached) throw error
      return { ...cached, freshness: 'cached' }
    }
  }

  async projects() {
    return this.projectsFor(this.client())
  }

  private async view<T>(path: string, body?: unknown, projectId?: string) {
    const client = this.client()
    const access = await this.projectsFor(client)
    const permissions = access.value.items.map(row => [row.id, [...row.permissions].sort()])
    const cacheBody = path === '/locate' ? [projectId, (body as Locator).source] : body ?? null
    const location = file(client, 'cache', [path, cacheBody, permissions])
    const allowed = (project: string) => access.value.items.some(item => item.id === project)
    if (projectId && !allowed(projectId)) throw new WorkbenchError('NOT_FOUND', '当前账号无法查看此团队项目。', 404)
    try {
      if (access.freshness === 'cached') throw new WorkbenchError('UNAVAILABLE', '团队共享端尚未刷新。', 503)
      const value = await online<T>(client, path, body)
      this.check(client)
      const sourceDigest = path === '/locate' ? (body as Locator).sourceDigest ?? (body as Locator).specDigest : undefined
      const result = { value, readAt: new Date().toISOString(), sourceDigest }
      write(location, result)
      return { ...result, freshness: 'online' as const, accountId: access.value.accountId }
    } catch (error) {
      this.check(client)
      if (!disconnected(error)) {
        rmSync(location, { force: true })
        throw error
      }
      const result = read<Cache<T>>(location)
      if (!result) throw error
      const scoped = result.value as { spec?: { projectId: string, source: Locator['source'] }, items?: { projectId: string }[] }
      if (path === '/locate' && scoped.spec && fingerprint(scoped.spec.source) !== fingerprint((body as Locator).source) &&
        result.sourceDigest !== ((body as Locator).sourceDigest ?? (body as Locator).specDigest)) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '曾用路径的本机材料已变化，重连后请核对来源。', 409)
      }
      if (scoped.spec && !allowed(scoped.spec.projectId)) throw new WorkbenchError('NOT_FOUND', '当前账号无法查看此团队项目。', 404)
      if (Array.isArray(scoped.items)) {
        const items = scoped.items.filter(item => allowed(item.projectId))
        return { ...result, value: { ...result.value, items, total: items.length },
          freshness: 'cached' as const, accountId: access.value.accountId }
      }
      return { ...result, freshness: 'cached' as const, accountId: access.value.accountId }
    }
  }

  list(query: string, project?: string) {
    const params = new URLSearchParams({ q: query })
    if (project) params.set('project', project)
    return this.view('/specs?' + params, undefined, project)
  }

  locate(input: Locator) { return this.view('/locate', locator.parse(input), input.projectId) }

  detail(specId: string, roundId?: string) {
    return this.view<Target>('/specs/' + encode(specId) + (roundId ? '?round=' + encode(roundId) : ''))
  }

  async action(raw: unknown) {
    const client = this.client()
    const action = parseAction(raw)
    if (action.kind === 'report') throw new WorkbenchError('INVALID_INPUT', '请使用可核对回执的团队报告入口。')
    const receipt = await online(client, '/actions', action)
    this.check(client)
    return receipt
  }

  async legacy(raw: unknown) {
    const client = this.client()
    const receipt = await online(client, '/legacy', raw)
    this.check(client)
    return receipt
  }

  async receipt(projectId: string, operationId: string) {
    const client = this.client()
    const result = await online(client, '/projects/' + encode(projectId) + '/receipts/' + encode(operationId))
    this.check(client)
    return result
  }

  async pending(specId: string, projectId: string) {
    const client = this.client()
    const access = await this.projectsFor(client)
    if (!access.value.items.some(item => item.id === projectId)) {
      throw new WorkbenchError('NOT_FOUND', '当前账号无法查看此团队项目的待提交报告。', 404)
    }
    this.check(client)
    return (read<Pending[]>(file(client, 'pending', [projectId, specId])) ?? []).map(row => ({
      ...row, canSubmit: access.freshness === 'online' && access.value.items.some(item =>
        item.id === projectId && item.permissions.includes('report')),
    }))
  }

  private change(client: Connection, project: string, spec: string, operation: string, replacement: Pending) {
    const path = file(client, 'pending', [project, spec])
    const prior = read<Pending[]>(path) ?? []
    const current = prior.find(row => row.action.operationId === operation)
    write(path, current ? prior.map(row => row === current ? replacement : row) : [...prior, replacement])
  }

  async saveReport(specId: string, raw: unknown) {
    const client = this.client()
    const action = parseAction(raw)
    if (action.kind !== 'report') throw new WorkbenchError('INVALID_INPUT', '离线只能保存团队报告。')
    const old = (await this.pending(specId, action.projectId)).find(row => row.action.operationId === action.operationId)
    this.check(client)
    if (old) {
      if (fingerprint(old.action) !== fingerprint(action)) conflict('该报告编号已有不同内容，请使用新操作编号。')
      return old
    }
    let exact = await this.detail(specId, action.roundId).catch(error => {
      if (!disconnected(error)) throw error
    })
    if (exact?.freshness !== 'online') {
      const latest = await this.detail(specId).catch(error => {
        if (!disconnected(error)) throw error
      })
      if (latest?.value.round?.id === action.roundId && (!exact || latest.readAt >= exact.readAt)) exact = latest
    }
    if (!exact) throw new WorkbenchError('UNAVAILABLE', '此设备尚无可核对的原轮读取记录。', 503)
    const { value } = exact
    this.check(client)
    const savedVersion = value.round?.active ? value.round.goal
      : value.round?.versions.find(row => row.version === action.goalVersion)

    if (value.spec.projectId !== action.projectId || value.round?.id !== action.roundId ||
      savedVersion?.version !== action.goalVersion || savedVersion.value.candidate !== action.candidate ||
      !value.permissions.includes('report')) conflict('报告未对应可读的原轮次、版本或上报权限。')
    const draft: Pending = { specId, action, state: 'saved', savedAt: new Date().toISOString() }
    // A parallel request may have saved this operation while the target was being read.
    const concurrent = read<Pending[]>(file(client, 'pending', [action.projectId, specId]))
      ?.find(row => row.action.operationId === action.operationId)
    if (concurrent) {
      if (fingerprint(concurrent.action) !== fingerprint(action)) conflict('该报告编号已有不同内容。')
      return concurrent
    }
    this.change(client, action.projectId, specId, action.operationId, draft)
    return draft
  }

  async submit(specId: string, projectId: string, operationId: string) {
    const client = this.client()
    const key = fingerprint([client.directory, projectId, specId, operationId])
    if (this.submitting.has(key)) conflict('正在核对同一次报告，请稍候刷新。')
    this.submitting.add(key)
    try {
      return await this.submitPending(client, specId, projectId, operationId)
    } finally {
      this.submitting.delete(key)
    }
  }

  private async submitPending(client: Connection, specId: string, projectId: string, operationId: string) {
    const row = (await this.pending(specId, projectId)).find(row => row.action.operationId === operationId)
    this.check(client)
    if (!row) throw new WorkbenchError('NOT_FOUND', '找不到此账号的待提交报告。', 404)
    const save = (patch: Partial<Pending>) => {
      this.check(client)
      const result = { ...row, ...patch }
      this.change(client, projectId, specId, operationId, result)
      return result
    }
    let sent = false
    try {
      const receipt = await online(client, '/report-receipt', row.action)
      if (receipt) return save({ state: 'accepted', receipt, message: undefined })
      const detail = await this.detail(specId, row.action.roundId)
      if (detail.freshness !== 'online') throw new WorkbenchError('UNAVAILABLE', '重连后需先读回本轮。', 503)
      if (!detail.value.permissions.includes('report') ||
        !detail.value.round ||
        (detail.value.round.active && detail.value.round.goal.version !== row.action.goalVersion) ||
        (!detail.value.round.active && !row.action.bindingId && !row.action.historicalObservation)) {
        return save({ state: 'review', message: '原轮次、目标版本或当前上报权限已变化，报告待核对。' })
      }
      save({ state: 'unknown', message: '已准备发送，待核对原回执。' })
      sent = true
      const accepted = await online(client, '/actions', row.action)
      return save({ state: 'accepted', receipt: accepted, message: undefined })
    } catch (error) {
      if (error instanceof WorkbenchError && [401, 404].includes(error.status)) throw error
      if (disconnected(error)) return save({
        state: sent || row.state === 'unknown' ? 'unknown' : row.state,
        message: sent || row.state === 'unknown' ? '报告结果待核对。重连后先读取原回执。' : '报告仍在本机，重连后可核对并提交。',
      })
      if (error instanceof WorkbenchError) return save({ state: 'review', message: error.message })
      throw error
    }
  }
}

export const pendingQuery = z.object({ project: id, spec: id }).strict()
export const submitQuery = pendingQuery.extend({ operation: id }).strict()
export const saveReportQuery = z.object({ spec: id, action: z.unknown() }).strict()

