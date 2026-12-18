import { onlineBinaryDownload, onlineBinaryUpload } from './team-artifact-transfer.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { dataDirectory, inside, missing, publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import {
  conflict, digest as digestSchema, fingerprint, id, locator, parseAction,
  type Locator, type ManagedArtifactKind, type ReportInput, type Role,
} from '../domain/team-protocol.js'
import { managedArtifactByteLimit, scanManagedContent } from '../../../kernel/security/sanitize.js'
import { bindingBlocker, checkReportTarget } from './bridge/team-step-continuity.js'
import type { roundView } from '../infrastructure/team-serve/round.js'

const teamConfig = z.object({ url: z.string().url(), token: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const limit = 16 * 1024 * 1024
type Connection = { origin: string, token: string, directory: string }
type Cache<T> = { value: T, readAt: string, sourceDigest?: string }
type ProjectList = { accountId: string, delegatedBy?: string, items: { id: string, title: string, repositories: string[], permissions: Role[] }[] }
export type TeamTarget = { spec: { id: string, projectId: string, title: string, source: Locator['source'], sourceDigest?: string }, permissions: Role[],
  round: ReturnType<typeof roundView> | null,
  history: { id: string, active: boolean, revision: number, goal: string, openedAt: string }[] }
type Target = TeamTarget
export type StagedArtifactInput = {
  digest: string
  kind: ManagedArtifactKind
  name: string
  byteLength: number
  bytes: Uint8Array
}

export type StagedArtifactRecord = {
  digest: string
  kind: ManagedArtifactKind
  name: string
  byteLength: number
  localPath: string
  scanFingerprint: string
}

export type Pending = {
  specId: string, action: ReportInput, savedAt: string,
  state: 'saved' | 'unknown' | 'review' | 'accepted', message?: string, receipt?: unknown,
  stagedArtifacts?: StagedArtifactRecord[], deliveryId?: string, frozenId?: string,
  reviewGeneration?: string, receiptPending?: boolean,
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

  constructor(
    private readonly directory: string,
    private readonly verifyDelivery?: (row: Pending, accountId: string) => void,
    private readonly pendingReview?: (deliveryId: string) => { generation: string, reason: string } | undefined,
  ) {}

  private applyPendingReview(row: Pending): Pending {
    if (!row.deliveryId || row.state === 'accepted') return row
    const barrier = this.pendingReview?.(row.deliveryId)
    if (!barrier || row.reviewGeneration === barrier.generation) return row
    return { ...row, state: 'review', message: barrier.reason, receiptPending: row.receiptPending || row.state === 'unknown' }
  }

  /** Called after the SQLite transaction. Private queue files remain account-scoped. */
  refreshPendingReviews() {
    this.localPendingCache = undefined
    const client = connection(this.directory, false)
    if (!client) return
    for (const name of readdirSync(client.directory)) {
      if (!/^pending-[a-f0-9]{64}\.json$/.test(name)) continue
      const path = join(client.directory, name)
      const rows = read<Pending[]>(path) ?? []
      const projected = rows.map(row => this.applyPendingReview(row))
      if (rows.some((row, i) => row.state !== projected[i].state || row.message !== projected[i].message)) {
        this.check(client)
        write(path, projected)
      }
    }
  }

  configured() { return !!connection(this.directory, false) }

  /** Local, opaque binding. Never forward the underlying team credentials to a search process. */
  memoryIdentity() { return sha256(connection(this.directory, false)?.directory ?? 'local') }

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
      return { ...result, freshness: 'online' as const, accountId: access.value.accountId, delegatedBy: access.value.delegatedBy ?? null }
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
          freshness: 'cached' as const, accountId: access.value.accountId, delegatedBy: access.value.delegatedBy ?? null }
      }
      return { ...result, freshness: 'cached' as const, accountId: access.value.accountId, delegatedBy: access.value.delegatedBy ?? null }
    }
  }

  list(query: string, project?: string) {
    const params = new URLSearchParams({ q: query })
    if (project) params.set('project', project)
    return this.view('/specs?' + params, undefined, project)
  }

  locate(input: Locator) {
    return this.view<{ state: 'found' | 'unopened' | 'ambiguous', spec?: TeamTarget['spec'] }>(
      '/locate', locator.parse(input), input.projectId)
  }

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

  async downloadArtifact(projectId: string, artifactDigest: string) {
    const parsedProject = id.parse(projectId)
    const parsedDigest = digestSchema.parse(artifactDigest)
    const client = this.client()
    const access = await this.projectsFor(client)
    this.check(client)
    const project = access.value.items.find(item => item.id === parsedProject)
    if (!project) throw new WorkbenchError('NOT_FOUND', '当前账号无法查看该团队项目。', 404)
    if (!project.permissions.includes('origin')) {
      throw new WorkbenchError('FORBIDDEN', '原件受限（需要项目原件查阅权限）。', 403)
    }
    const result = await onlineBinaryDownload(client, parsedProject, parsedDigest)
    this.check(client)
    return result
  }

  async uploadArtifact(
    projectId: string,
    operationId: string,
    meta: { digest: string, kind: ManagedArtifactKind, name: string },
    bytes: Uint8Array,
  ) {
    const client = this.client()
    const maxBytes = managedArtifactByteLimit(meta.kind)
    if (bytes.byteLength > maxBytes) {
      throw new WorkbenchError('INVALID_INPUT', `受控原件「${meta.name}」体积超过上限（${maxBytes} 字节）。`, 413)
    }
    if (sha256(bytes) !== meta.digest) conflict('受控原件摘要不匹配。')
    const scan = scanManagedContent(meta.name, bytes)
    if (!scan.clean) {
      throw new WorkbenchError('INVALID_INPUT', `受控原件「${meta.name}」命中敏感凭据规则，已阻断上传。`, 400, {
        findings: JSON.stringify(scan.findings),
      })
    }
    const res = await onlineBinaryUpload(client, id.parse(projectId), id.parse(operationId), meta, bytes)
    this.check(client)
    return res
  }

  async listAllPendingForCurrentAccount(): Promise<{
    accountId: string
    delegatedBy?: string
    freshness: 'online' | 'cached'
    readAt: string
    projects: ProjectList['items']
    items: Array<Pending & { canSubmit: boolean }>
  } | null> {
    const client = connection(this.directory, false)
    if (!client) return null
    let access: Cache<ProjectList> & { freshness: 'online' | 'cached' }
    try {
      access = await this.projectsFor(client)
    } catch {
      return null
    }
    this.check(client)
    const allowedMap = new Map(access.value.items.map(item => [item.id, item]))
    let files: string[] = []
    try {
      files = readdirSync(client.directory).filter(name => name.startsWith('pending-') && name.endsWith('.json'))
    } catch {
      files = []
    }
    const items: Array<Pending & { canSubmit: boolean }> = []
    for (const name of files) {
      const rows = read<Pending[]>(join(client.directory, name)) ?? []
      for (const raw of rows) {
        const row = this.applyPendingReview(raw)
        const project = allowedMap.get(row.action.projectId)
        if (!project) continue
        items.push({
          ...row,
          canSubmit: row.state !== 'review' && access.freshness === 'online' && project.permissions.includes('report'),
        })
      }
    }
    return {
      accountId: access.value.accountId,
      delegatedBy: access.value.delegatedBy,
      freshness: access.freshness,
      readAt: access.readAt,
      projects: access.value.items,
      items,
    }
  }

  readCachedDetail(specId: string, projectId: string, permissions: Role[], roundId?: string): Cache<Target> | null {
    const client = connection(this.directory, false)
    if (!client) return null
    const access = read<Cache<ProjectList>>(file(client, 'cache', '/projects'))
    if (!access) return null
    const permsKey = access.value.items.map(row => [row.id, [...row.permissions].sort()])
    const path = '/specs/' + encode(specId) + (roundId ? '?round=' + encode(roundId) : '')
    const cached = read<Cache<Target>>(file(client, 'cache', [path, null, permsKey]))
    if (!cached || cached.value.spec.projectId !== projectId) return null
    if (!permissions.includes('view')) return null
    return cached
  }

  private localPendingCache?: {
    directory: string
    dirMtimeMs: number
    projectsMtimeMs: number
    cachedAtMs: number
    accountId: string | null
    delegatedBy?: string
    readAt: string | null
    projects: ProjectList['items']
    pendingFull: Array<Pending & { canSubmit: boolean }>
    items: Array<{
      specId: string
      projectId: string
      operationId: string
      state: Pending['state']
      savedAt: string
      message?: string
    }>
  }

  private readLocalCachedBundle() {
    const client = connection(this.directory, false)
    if (!client) return null
    let dirMtimeMs = 0
    try {
      dirMtimeMs = statSync(client.directory).mtimeMs
    } catch {
      return null
    }
    const projectsCachePath = file(client, 'cache', '/projects')
    let projectsMtimeMs = -1
    try {
      projectsMtimeMs = statSync(projectsCachePath).mtimeMs
    } catch {
      projectsMtimeMs = -1
    }
    const now = performance.now()
    if (
      this.localPendingCache
      && this.localPendingCache.directory === client.directory
      && this.localPendingCache.dirMtimeMs === dirMtimeMs
      && this.localPendingCache.projectsMtimeMs === projectsMtimeMs
      && now - this.localPendingCache.cachedAtMs < 1500
    ) {
      return this.localPendingCache
    }
    let names: string[]
    try {
      names = readdirSync(client.directory)
    } catch {
      return null
    }
    const cachedProjects = read<Cache<ProjectList>>(projectsCachePath)
    const allowedMap = cachedProjects
      ? new Map(cachedProjects.value.items.map(item => [item.id, item]))
      : null
    const pendingFull: Array<Pending & { canSubmit: boolean }> = []
    const items: Array<{
      specId: string
      projectId: string
      operationId: string
      state: Pending['state']
      savedAt: string
      message?: string
    }> = []
    for (const name of names) {
      if (!name.startsWith('pending-') || !name.endsWith('.json')) continue
      try {
        const rows = read<Pending[]>(join(client.directory, name))
        if (!Array.isArray(rows)) continue
        for (const raw of rows) {
          if (!raw) continue
          const row = this.applyPendingReview(raw)
          const projectId = String(row.action?.projectId ?? '')
          if (allowedMap && projectId && !allowedMap.has(projectId)) continue
          if (allowedMap) {
            pendingFull.push({ ...row, canSubmit: false })
          }
          if (row.state === 'accepted') continue
          items.push({
            specId: String(row.specId),
            projectId,
            operationId: String(row.action?.operationId ?? ''),
            state: row.state,
            savedAt: String(row.savedAt ?? ''),
            ...(row.message ? { message: row.message } : {}),
          })
        }
      } catch {
        // Ignore unreadable pending entry so home summary never fails closed.
      }
    }
    this.localPendingCache = {
      directory: client.directory,
      dirMtimeMs,
      projectsMtimeMs,
      cachedAtMs: now,
      accountId: cachedProjects?.value.accountId ?? null,
      delegatedBy: cachedProjects?.value.delegatedBy,
      readAt: cachedProjects?.readAt ?? null,
      projects: cachedProjects?.value.items ?? [],
      pendingFull,
      items,
    }
    return this.localPendingCache
  }

  /** Pure-local cached snapshot for zero-network TeamOverviewContext projection. */
  listCachedOverviewSnapshot(): {
    accountId: string
    delegatedBy?: string
    readAt: string
    projects: ProjectList['items']
    items: Array<Pending & { canSubmit: boolean }>
  } | null {
    const bundle = this.readLocalCachedBundle()
    if (!bundle || !bundle.accountId || !bundle.readAt) return null
    return {
      accountId: bundle.accountId,
      delegatedBy: bundle.delegatedBy,
      readAt: bundle.readAt,
      projects: bundle.projects,
      items: bundle.pendingFull,
    }
  }

  deliveryQueueBlocker(deliveryId: string, projectId: string, specId: string, accountId?: string) {
    const client = connection(this.directory, false)
    const projects = client && read<Cache<ProjectList>>(file(client, 'cache', '/projects'))
    if (!client || !projects?.value.items.some(p => p.id === projectId) || (accountId && projects.value.accountId !== accountId)) return '请先连接原团队账号核对待上送记录。'
    const rows = read<Pending[]>(file(client, 'pending', [projectId, specId])) ?? []
    if (rows.some(row => row.deliveryId === deliveryId && row.state !== 'accepted')) return '请先核对团队待上送的报告。'
    return null
  }

  listLocalPending(): Array<{
    specId: string
    projectId: string
    operationId: string
    state: Pending['state']
    savedAt: string
    message?: string
  }> {
    return this.readLocalCachedBundle()?.items ?? []
  }

  async pending(specId: string, projectId: string) {
    const client = this.client()
    const access = await this.projectsFor(client)
    if (!access.value.items.some(item => item.id === projectId)) {
      throw new WorkbenchError('NOT_FOUND', '当前账号无法查看此团队项目的待提交报告。', 404)
    }
    this.check(client)
    return (read<Pending[]>(file(client, 'pending', [projectId, specId])) ?? []).map(raw => this.applyPendingReview(raw)).map(row => ({
      ...row, canSubmit: row.state !== 'review' && access.freshness === 'online' && access.value.items.some(item =>
        item.id === projectId && item.permissions.includes('report')),
    }))
  }

  private change(client: Connection, project: string, spec: string, operation: string, replacement: Pending) {
    this.localPendingCache = undefined
    const path = file(client, 'pending', [project, spec])
    const prior = read<Pending[]>(path) ?? []
    const current = prior.find(row => row.action.operationId === operation)
    write(path, current ? prior.map(row => row === current ? replacement : row) : [...prior, replacement])
  }

  private stagedDir(client: Connection): string {
    const dir = join(client.directory, 'staged-artifacts')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  private stageBlobs(client: Connection, operationId: string, staged: readonly StagedArtifactInput[]): StagedArtifactRecord[] {
    if (staged.length === 0) return []
    const dir = this.stagedDir(client)
    const records: StagedArtifactRecord[] = []
    for (const item of staged) {
      const maxBytes = managedArtifactByteLimit(item.kind)
      if (item.bytes.byteLength !== item.byteLength || item.bytes.byteLength > maxBytes) {
        throw new WorkbenchError('INVALID_INPUT', `受控原件「${item.name}」体积超限（上限 ${maxBytes} 字节），禁止截断。`, 413)
      }
      if (sha256(item.bytes) !== item.digest) {
        conflict(`受控原件「${item.name}」摘要校验失败。`)
      }
      const scan = scanManagedContent(item.name, item.bytes)
      if (!scan.clean) {
        throw new WorkbenchError(
          'INVALID_INPUT',
          `受控原件「${item.name}」命中敏感凭据规则，已阻断入队与上传。`,
          400,
          { findings: JSON.stringify(scan.findings) },
        )
      }
      const localPath = join(dir, `${operationId}-${item.digest}.bin`)
      publishPrivateFile(localPath, Buffer.from(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength))
      records.push({
        digest: item.digest,
        kind: item.kind,
        name: item.name,
        byteLength: item.byteLength,
        localPath,
        scanFingerprint: scan.fingerprint,
      })
    }
    return records
  }

  private verifyStagedSnapshots(client: Connection, records: readonly StagedArtifactRecord[]): Array<{
    record: StagedArtifactRecord
    bytes: Buffer
  }> {
    const baseDir = join(client.directory, 'staged-artifacts')
    const verified: Array<{ record: StagedArtifactRecord, bytes: Buffer }> = []
    for (const record of records) {
      if (!inside(baseDir, record.localPath)) {
        throw new WorkbenchError('CONFLICT', '本地暂存原件路径不安全，已阻断发送。', 409)
      }
      let bytes: Buffer
      try {
        bytes = readLocal(record.localPath, managedArtifactByteLimit(record.kind), { privateFile: true })
      } catch {
        throw new WorkbenchError('CONFLICT', `本地暂存原件「${record.name}」缺失或不可读，已阻断发送。`, 409)
      }
      if (bytes.byteLength !== record.byteLength || sha256(bytes) !== record.digest) {
        throw new WorkbenchError('CONFLICT', `本地暂存原件「${record.name}」已被外部篡改（SHA-256 校验不通过），已阻断发送。`, 409)
      }
      const scan = scanManagedContent(record.name, bytes)
      if (!scan.clean) {
        throw new WorkbenchError('CONFLICT', `本地暂存原件「${record.name}」提交前脱敏复检未通过，已阻断发送。`, 409)
      }
      verified.push({ record, bytes })
    }
    return verified
  }

  async saveReport(
    specId: string,
    raw: unknown,
    staged: readonly StagedArtifactInput[] = [],
    meta: { deliveryId?: string, frozenId?: string } = {},
  ) {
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
    const savedVersion = value.round?.active && !action.bindingId ? value.round.goal
      : value.round?.versions.find(row => row.version === action.goalVersion)

    if (value.spec.id !== specId || value.spec.projectId !== action.projectId || value.round?.id !== action.roundId ||
      savedVersion?.version !== action.goalVersion || savedVersion.value.candidate !== action.candidate ||
      !value.permissions.includes('report')) conflict('报告未对应可读的原轮次、版本或上报权限。')
    if (meta.deliveryId && (!action.bindingId || !value.round.active)) {
      conflict('未绑定作业或已结束的团队轮次不能接收新的 Bot 报告。')
    }
    if (action.bindingId && value.round.active) {
      const reason = bindingBlocker(value.round, { ...action, bindingId: action.bindingId }, exact.accountId, exact.delegatedBy)
      if (reason) conflict(reason)
    }
    const generation = meta.deliveryId ? this.pendingReview?.(meta.deliveryId)?.generation : undefined
    const pending: Pending = { specId, action, state: 'saved', savedAt: new Date().toISOString(), ...meta,
      ...(generation && { reviewGeneration: generation }) }
    if (meta.deliveryId) {
      if (!this.verifyDelivery) conflict('无法核对已绑定的原交付任务。')
      this.verifyDelivery(pending, exact.accountId)
    }
    const stagedArtifacts = this.stageBlobs(client, action.operationId, staged)
    const draft: Pending = {
      ...pending,
      ...(stagedArtifacts.length ? { stagedArtifacts } : {}),
    }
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

  async abandonPending(specId: string, projectId: string, operationId: string) {
    const client = this.client()
    await this.pending(specId, projectId)
    this.check(client)
    const path = file(client, 'pending', [projectId, specId])
    const prior = read<Pending[]>(path) ?? []
    const target = prior.find(row => row.action.operationId === operationId)
    if (!target) throw new WorkbenchError('NOT_FOUND', '找不到此账号的待提交报告。', 404)
    if (target.state === 'accepted') conflict('已受理的团队报告不可放弃。')
    if (this.submitting.has(fingerprint([client.directory, projectId, specId, operationId]))) {
      conflict('原报告尚在提交，须先核对回执。')
    }
    for (const staged of target.stagedArtifacts ?? []) {
      rmSync(staged.localPath, { force: true })
    }
    write(path, prior.filter(row => row.action.operationId !== operationId))
    return { abandoned: true, operationId }
  }

  async convertPendingToHistoricalObservation(specId: string, projectId: string, operationId: string) {
    const client = this.client()
    const row = (await this.pending(specId, projectId)).find(item => item.action.operationId === operationId)
    this.check(client)
    if (!row) throw new WorkbenchError('NOT_FOUND', '找不到此账号的待提交报告。', 404)
    if (row.state === 'accepted') conflict('该报告已被团队受理，无需转为历史观察。')
    const verifiedBlobs = row.stagedArtifacts?.length ? this.verifyStagedSnapshots(client, row.stagedArtifacts) : []
    const newOperationId = randomUUID()
    const { bindingId: _dropBinding, ...restAction } = row.action
    const nextAction: ReportInput = parseAction({
      ...restAction,
      operationId: newOperationId,
      historicalObservation: true,
    }) as ReportInput
    const stagedInputs: StagedArtifactInput[] = verifiedBlobs.map(({ record, bytes }) => ({
      digest: record.digest,
      kind: record.kind,
      name: record.name,
      byteLength: record.byteLength,
      bytes,
    }))
    const stagedArtifacts = this.stageBlobs(client, newOperationId, stagedInputs)
    const created: Pending = {
      specId,
      action: nextAction,
      state: 'saved',
      savedAt: new Date().toISOString(),
      ...(stagedArtifacts.length ? { stagedArtifacts } : {}),
      ...(row.deliveryId ? { deliveryId: row.deliveryId } : {}),
      ...(row.frozenId ? { frozenId: row.frozenId } : {}),
      ...(row.deliveryId && { reviewGeneration: this.pendingReview?.(row.deliveryId)?.generation }),
    }
    // Preserve original operationId row untouched (immutable audit trail per FR-05.3 / AC-13).
    this.change(client, projectId, specId, newOperationId, created)
    const submitted = await this.submit(specId, projectId, newOperationId)
    return { originalOperationId: operationId, historicalOperationId: newOperationId, pending: submitted }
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
    if (row.state === 'accepted') return row
    const stale = () => row.deliveryId && this.pendingReview?.(row.deliveryId)?.generation !== row.reviewGeneration
    if (stale() && !row.receiptPending && row.state !== 'unknown') return this.applyPendingReview(row)
    const save = (patch: Partial<Pending>) => {
      this.check(client)
      const prior = read<Pending[]>(file(client, 'pending', [projectId, specId]))
        ?.find(entry => entry.action.operationId === operationId)
      if (!prior || fingerprint(prior.action) !== fingerprint(row.action)) conflict('原报告已移除或变化，请核对原回执。')
      const result = this.applyPendingReview({ ...row, ...patch })
      this.change(client, projectId, specId, operationId, result)
      return result
    }
    let sent = false
    try {
      // Reconcile an uncertain response before examining stale artifacts; no new action
      // may be sent under the old dependency generation, even after a process restart.
      const receipt = await online(client, '/report-receipt', row.action)
      if (receipt) return save({ state: 'accepted', receipt, message: undefined, receiptPending: false })
      if (stale()) return save({ state: 'review', receiptPending: false })
      const verifiedBlobs = this.verifyStagedSnapshots(client, row.stagedArtifacts ?? [])
      const detail = await this.detail(specId, row.action.roundId)
      const { action } = row
      const initial = checkReportTarget(detail, action, specId, verifiedBlobs.length > 0)
      const checkLive = () => {
        this.check(client)
        if (stale()) conflict('原上游输入已变化，停止上送。')
        const persisted = read<Pending[]>(file(client, 'pending', [projectId, specId]))
          ?.find(entry => entry.action.operationId === operationId)
        if (!persisted || fingerprint(persisted.action) !== fingerprint(action)) conflict('原报告已移除或变化，停止上送。')
        if (!row.deliveryId || action.historicalObservation) return
        if (!initial.active || !action.bindingId || !this.verifyDelivery) {
          conflict('原轮已结束或无法核对原 Bot 作业。已保留本机报告。')
        }
        this.verifyDelivery(row, detail.accountId)
      }
      for (const { record, bytes } of verifiedBlobs) {
        checkLive()
        await onlineBinaryUpload(client, projectId, operationId, {
          digest: record.digest,
          kind: record.kind,
          name: record.name,
        }, bytes)
        // A grant, assignee or accepted scope may change during an upload.
        const fresh = await this.detail(specId, action.roundId)
        checkReportTarget(fresh, action, specId, true, initial)
      }
      checkLive()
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

