import { join } from 'node:path'
import { z } from 'zod'
import { missing, readLocal } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import type { DeliveryWindow } from '../../delivery-autonomy/index.js'
import { digest, id, locator, parseAction, retiredTeamWorkflow, type Locator, type Role } from '../domain/team-protocol.js'
import { retireDeviceRecords } from './retire-device-records.js'
import { onlineBinaryDownload } from './team-artifact-transfer.js'
import { resolveGitRepoIdentity } from './team-progress-resolver.js'

const teamConfig = z.object({ url: z.string().url(), token: digest }).strict()
type Connection = { origin: string, token: string, identity: string }
type ProjectList = { accountId: string, delegatedBy?: string, items: { id: string, title: string, repositories: string[], permissions: Role[] }[] }
export type TeamTarget = {
  spec: { id: string, projectId: string, title: string, source: Locator['source'] }
  permissions: Role[]
  reader: SpecReader
}

function connection(directory: string): Connection | undefined {
  let raw: Buffer
  try { raw = readLocal(join(directory, 'team-client.json'), 16 * 1024, { privateFile: true }) }
  catch (error) { if (missing(error)) return; throw error }
  const input = teamConfig.parse(JSON.parse(raw.toString('utf8')))
  const url = new URL(input.url)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new WorkbenchError('INVALID_INPUT', '团队服务地址须为 HTTPS 源或本机回环 HTTP。')
  }
  return { origin: url.origin, token: input.token, identity: sha256(url.origin + '\n' + input.token) }
}

async function online<T>(client: Connection, path: string, body?: unknown, directory?: string): Promise<T> {
  // Derive a stable, project-specific binding without sending the local data directory or its identity.
  const device = /^\/projects\/([^/]+)\/board$/.exec(path)
  const headers: Record<string,string> = { Authorization: 'Bearer ' + client.token, 'Content-Type': 'application/json' }
  if (device && directory) headers['X-YSS-Board-Device'] = sha256(JSON.stringify([directory,client.identity,device[1]]))
  try {
    const response = await fetch(client.origin + '/v1/team' + path, {
      headers, method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(4000),
    })
    const value = await response.json()
    if (!response.ok) {
      if ([400, 401, 403, 404, 409, 410].includes(response.status)) {
        throw new WorkbenchError(value.error?.code ?? 'FORBIDDEN', value.error?.message ?? '团队服务拒绝请求。',
          response.status, value.error?.context)
      }
      throw new WorkbenchError('UNAVAILABLE', '团队来源暂时不可读。', 503)
    }
    if (response.headers.get('x-yss-team-reader') !== '1') {
      throw new WorkbenchError('UNAVAILABLE', '团队服务尚未升级，无法核实材料的读取权限。', 503)
    }
    return value as T
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('UNAVAILABLE', '无法连接团队服务，请核对网络或服务。', 503)
  }
}

export class TeamDevice {
  constructor(private readonly directory: string) {}

  retireLegacyFiles() {
    const client = connection(this.directory)
    if (client) retireDeviceRecords(this.directory, client.identity, () => this.check(client))
  }

  configured() { return !!connection(this.directory) }

  /** Opaque, local-only identity. Keep previous memory partitions intact. */
  memoryIdentity() {
    const client = connection(this.directory)
    return sha256(client ? join(this.directory, 'team-device', client.identity) : 'local')
  }

  private check(client: Connection) {
    if (connection(this.directory)?.identity !== client.identity) {
      throw new WorkbenchError('FORBIDDEN', '团队账号已切换，请重新读取。', 403)
    }
  }

  private client() {
    const client = connection(this.directory)
    if (!client) throw new WorkbenchError('NOT_READY', '此设备尚未配置团队服务。', 501)
    return client
  }

  // No existing permission permits retaining these records offline. Read every
  // projection directly, reject account switches and never consult the old cache.
  async projects() {
    const client = this.client()
    const value = await online<ProjectList>(client, '/projects')
    this.check(client)
    return { value, readAt: new Date().toISOString(), freshness: 'online' as const }
  }

  private async view<T>(path: string, body?: unknown) {
    const client = this.client()
    const access = await this.projects()
    this.check(client)
    const value = await online<T>(client, path, body, this.directory)
    this.check(client)
    return { value, readAt: new Date().toISOString(), freshness: 'online' as const,
      accountId: access.value.accountId, delegatedBy: access.value.delegatedBy ?? null }
  }

  list(query = '', project?: string) {
    const params = new URLSearchParams({ q: query })
    if (project) params.set('project', id.parse(project))
    return this.view<{ items: TeamTarget['spec'][], total: number }>('/specs?' + params)
  }

  async clauses(query = '', project?: string) {
    const params = new URLSearchParams({ q: query })
    if (project) params.set('project', id.parse(project))
    return (await this.view<SpecReader[]>('/clauses?' + params)).value
  }

  locate(input: Locator) {
    return this.view<TeamTarget & { state: 'found' }>('/locate', locator.parse(input))
  }

  detail(specId: string, _retiredRound?: string) {
    return this.view<TeamTarget>('/specs/' + encodeURIComponent(id.parse(specId)))
  }

  async forLocalSpec(root: string, sourcePath: string, signal?: AbortSignal): Promise<Pick<SpecReader, 'evidence' | 'notices'>> {
    const empty = { evidence: [], notices: [] }
    const client = connection(this.directory)
    if (!client) return empty
    const identity = await resolveGitRepoIdentity(root, signal)
    signal?.throwIfAborted()
    if (!identity) return empty
    const path = identity.prefix ? identity.prefix + '/' + sourcePath : sourcePath
    try {
      this.check(client)
      const projects = await this.projects()
      this.check(client)
      const matched = projects.value.items.filter(row => row.repositories.includes(identity.repo))
      if (matched.length !== 1) return empty
      const key = { projectId: matched[0].id, source: { kind: 'file' as const, repository: identity.repo, path } }
      const { reader, spec } = await online<TeamTarget>(client, '/locate', locator.parse(key))
      this.check(client)
      signal?.throwIfAborted()
      if (spec.projectId !== key.projectId || spec.source.kind !== 'file' || spec.source.path !== path ||
        spec.source.repository !== identity.repo || reader.specId !== spec.id || reader.projectId !== spec.projectId) return empty
      return { evidence: reader.evidence.filter(fact => fact.kind !== '规格正文'),
        notices: reader.notices.filter(note => !note.startsWith('仅有团队共享的验收内容')) }
    } catch (cause) {
      if (cause instanceof WorkbenchError && [403, 404].includes(cause.status)) return empty
      throw cause
    }
  }

  jobAccess(projectId: string, specId: string, proof: string) {
    return this.view<{ window: DeliveryWindow, origin: boolean }>('/job-access', { projectId, specId, proof })
  }

  async boardArchive(project:string,spec:string,version:string) {
    return (await this.view<SpecReader>('/projects/'+encodeURIComponent(id.parse(project))+'/board/'+
      encodeURIComponent(id.parse(spec))+'/'+encodeURIComponent(id.parse(version)))).value
  }

  async board(project:string, body?:unknown) {
    return (await this.view<import('../../../protocol/acceptance-board.js').BoardSnapshot & { task?:string }>(
      '/projects/'+encodeURIComponent(id.parse(project))+'/board',body)).value
  }

  async grantAccess(raw: unknown) {
    if ((raw as { kind?: unknown } | null)?.kind !== 'grant') retiredTeamWorkflow()
    const action = parseAction(raw)
    if (action.kind !== 'grant') retiredTeamWorkflow()
    return (await this.view('/actions', action)).value
  }

  async downloadArtifact(project: string, artifact: string) {
    const client = this.client()
    const result = await onlineBinaryDownload(client, id.parse(project), digest.parse(artifact))
    this.check(client)
    return result
  }
}
