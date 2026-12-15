import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import express, { type Request, type Response, type NextFunction } from 'express'
import { z } from 'zod'
import { dataDirectory, readLocal } from '../../../../kernel/app-paths.js'
import { errorBody, sameSecret, sha256, WorkbenchError } from '../../../../protocol.js'
import {
  configuration, conflict, digest, fingerprint, id, inaccessible, locator, managedArtifactKind, oldRoundSchema, parseAction, source, sourceKey,
  type Account, type Configuration, type Goal, type Grant, type Locator, type ManagedArtifactRef, type OldRound, type Role, type TeamAction,
} from '../../domain/team-protocol.js'
import { applyRound, confirmedOverlap, currentVersion, makeRound, openOverlap, roundView, type Round } from './round.js'
import { coverageGaps } from './adoption.js'
import { MAX_MANAGED_PATCH_BYTES, managedArtifactByteLimit, scanManagedContent } from '../../../../kernel/security/sanitize.js'

const FILE_FORMAT = 1
const parse = <T>(json: unknown): T => JSON.parse(String(json)) as T

type TeamSpec = Pick<Locator, 'projectId' | 'source' | 'sourceDigest'> & { id: string, title: string }
type Receipt = { operationId: string, actor: string, kind: TeamAction['kind'] | 'recordLegacy', specId?: string,
  roundId?: string, goalVersion?: string, revision?: number, recordId: string, acceptedAt: string, gaps?: string[] }

function teamTasks(round: ReturnType<typeof roundView>, roles: Role[], principal: string) {
  const tasks: {
    kind: 'decision' | 'adopt' | 'review' | 'blocked' | 'close', id: string, title: string, source?: string, item?: string,
  }[] = []
  const manage = roles.includes('manage')
  const report = roles.includes('report')
  const canReport = (step: { assignee?: string }) => report && (!step.assignee || step.assignee === principal)
  if (round.active) {
    for (const hold of round.holds) {
      if (hold.resolution) continue
      const kind = hold.declaration ? hold.goal ? 'adopt' : 'decision' : 'blocked'
      if (kind === 'decision' ? roles.includes('decide') : manage) {
        tasks.push({ kind, id: hold.id, title: hold.reason, source: hold.source, item: hold.items?.[0] })
      }
    }
    if (manage && round.progress.gaps.length) {
      tasks.push({ kind: 'blocked', id: round.goal.version, title: round.progress.gaps.join(' ') })
    }
    for (const step of round.progress.steps) if (step.state === 'blocked' && canReport(step)) {
      tasks.push({ kind: 'blocked', id: step.id, title: step.next ?? step.title + ' 仍有阻塞' })
    }
    if (manage && round.progress.canClose && !round.goal.value.autoClose) {
      tasks.push({ kind: 'close', id: round.id, title: '本轮已满足原约定，待负责人结案。' })
    }
  }
  for (const item of round.progress.items) {
    const step = round.progress.steps.find(row => row.id === item.step)
    if (item.state === 'review' && (round.active ? step && canReport(step) :
      manage && report && !item.manual && round.outcomes.at(-1)?.kind === 'closed' &&
        round.outcomes.at(-1)?.method === 'automatic')) {
      tasks.push({ kind: 'review', id: item.id, title: item.id + ' 的原证据待复核', item: item.id })
    } else if (round.active && step && canReport(step) &&
      (item.state === 'failed' || item.state === 'returned' && !item.returnedHasNewEvidence)) {
      tasks.push({ kind: 'blocked', id: item.id, title: item.id + ' 待修复复验', item: item.id })
    } else if (round.active && manage && item.state === 'proofPending') {
      tasks.push({ kind: 'blocked', id: item.id, title: item.id + ' 验收方式待核对', item: item.id })
    }
  }
  return tasks
}

class TeamStore {
  constructor(private readonly db: DatabaseSync, private readonly config: Configuration) {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version !== 0 && version !== FILE_FORMAT) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '团队数据库版本无法识别。', 409)
    }
    this.transaction(() => {
      db.exec([
        'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY)',
        'CREATE TABLE IF NOT EXISTS grants (project TEXT NOT NULL REFERENCES projects, account TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project,account))',
        'CREATE TABLE IF NOT EXISTS specs (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project TEXT NOT NULL REFERENCES projects, payload TEXT NOT NULL)',
        'CREATE TABLE IF NOT EXISTS sources (project TEXT NOT NULL REFERENCES projects, source TEXT NOT NULL, author TEXT, reference TEXT, digest TEXT, spec TEXT NOT NULL REFERENCES specs(id), PRIMARY KEY(project,source))',
        'CREATE TABLE IF NOT EXISTS rounds (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, spec TEXT NOT NULL REFERENCES specs(id), active INTEGER NOT NULL CHECK(active IN (0,1)), payload TEXT NOT NULL)',
        'CREATE UNIQUE INDEX IF NOT EXISTS active_round ON rounds(spec) WHERE active=1',
        'CREATE INDEX IF NOT EXISTS spec_rounds ON rounds(spec,seq)',
        'CREATE TABLE IF NOT EXISTS legacy (project TEXT NOT NULL REFERENCES projects, source TEXT NOT NULL, identity TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project,source,identity))',
        'CREATE TABLE IF NOT EXISTS receipts (project TEXT NOT NULL REFERENCES projects, account TEXT NOT NULL, operation TEXT NOT NULL, hash TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project,account,operation))',
        'CREATE TABLE IF NOT EXISTS artifact_blobs (project TEXT NOT NULL REFERENCES projects, digest TEXT NOT NULL, kind TEXT NOT NULL, byte_length INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(project,digest))',
        'CREATE TABLE IF NOT EXISTS artifact_uploads (project TEXT NOT NULL REFERENCES projects, digest TEXT NOT NULL, uploader TEXT NOT NULL, operation TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(project,digest,uploader,operation), FOREIGN KEY(project,digest) REFERENCES artifact_blobs(project,digest))',
        'CREATE TABLE IF NOT EXISTS artifact_links (project TEXT NOT NULL REFERENCES projects, digest TEXT NOT NULL, report_id TEXT NOT NULL, round_id TEXT NOT NULL, spec_id TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY(project,digest,report_id), FOREIGN KEY(project,digest) REFERENCES artifact_blobs(project,digest))',
        'CREATE INDEX IF NOT EXISTS artifact_links_lookup ON artifact_links(project,digest)',
        'PRAGMA user_version=' + FILE_FORMAT,
      ].join(';\n'))
      for (const project of config.projects) {
        const added = this.db.prepare('INSERT OR IGNORE INTO projects VALUES (?)').run(project.id).changes
        if (added) for (const row of project.grants) this.setGrant(project.id, row)
      }
    })
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  authenticate(header: string | undefined) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '')?.[1]
    const hash = token && sha256(token)
    const account = hash && this.config.accounts.find(value => sameSecret(hash, value.tokenHash))
    if (!account) throw new WorkbenchError('FORBIDDEN', '团队账号凭证无效。', 401)
    return account
  }

  private grant(account: Account, project: string): Grant | undefined {
    if (!this.config.projects.some(row => row.id === project)) return
    const find = (id: string) => {
      const row = this.db.prepare('SELECT payload FROM grants WHERE project=? AND account=?').get(project, id)
      return row ? parse<Grant>(row.payload) : undefined
    }
    const own = find(account.id)
    if (!account.delegatedBy) return own
    const delegator = find(account.delegatedBy)
    if (!own || !delegator) return
    return { ...own, roles: own.roles.filter(role => ['view', 'report'].includes(role) && delegator.roles.includes(role)) }
  }

  private require(account: Account, project: string, role: Role = 'view') {
    const grant = this.grant(account, project)
    if (!grant?.roles.includes('view')) inaccessible()
    if (!grant.roles.includes(role)) throw new WorkbenchError('FORBIDDEN', '当前团队账号无权执行此操作。', 403)
    return grant
  }

  projects(account: Account) {
    return this.config.projects.flatMap(({ id, title, repositories }) => {
      const allow = this.grant(account, id)
      return allow?.roles.includes('view') ? [{ id, title, repositories, permissions: allow.roles, acceptance: allow.acceptance }] : []
    })
  }

  private readable(account: Account, project: string, origin?: string) {
    const entry = this.grant(account, origin ?? project)
    return !!entry?.roles.includes('view') && entry.roles.includes('origin')
  }

  private sourceAllowed(project: string, reference: Locator['source']) {
    if (!this.config.projects.find(row => row.id === project)?.repositories.includes(reference.repository)) {
      conflict('规格来源未纳入该团队项目，请核对工程及项目对应关系。')
    }
  }

  private adoptable(project: string, goal: Goal, specSource: Locator['source']) {
    if (specSource.kind === 'file' && goal.coverage?.kind === 'spec' && goal.coverage.source !== specSource.path) {
      conflict('验收清单与已登记的主规格路径不一致，请核对采用版本及来源。')
    }
    for (const step of goal.steps) {
      this.sourceAllowed(project, { kind: 'file', repository: step.repository, path: 'unused' })
      if (step.assignee) {
        const user = this.config.accounts.find(row => row.id === step.assignee && !row.delegatedBy)
        if (!user || !this.grant(user, project)?.roles.includes('report')) conflict('步骤负责人须拥有本项目上报授权。')
      }
    }
  }

  private byId(id: string) {
    const row = this.db.prepare('SELECT payload FROM specs WHERE id=?').get(id)
    return row && parse<TeamSpec>(row.payload)
  }

  private sourceRecord(request: Locator) {
    const row = this.db.prepare('SELECT spec, digest FROM sources WHERE project=? AND source=?')
      .get(request.projectId, sourceKey(request.source))
    const spec = row && this.byId(String(row.spec))
    return row && spec ? { spec, digest: row.digest as string | null } : undefined
  }

  private findRound(id: string) {
    const row = this.db.prepare('SELECT payload FROM rounds WHERE id=?').get(id)
    return row && parse<Round>(row.payload)
  }

  private latest(spec: string) {
    const row = this.db.prepare('SELECT payload FROM rounds WHERE spec=? ORDER BY active DESC, seq DESC LIMIT 1').get(spec)
    return row && parse<Round>(row.payload)
  }

  private allSpecs(project: string) {
    return this.db.prepare('SELECT payload FROM specs WHERE project=? ORDER BY seq DESC').all(project)
      .map(row => parse<TeamSpec>(row.payload))
  }

  private candidates(request: Locator) {
    return this.allSpecs(request.projectId).filter(spec => spec.source.repository === request.source.repository &&
      ((request.title && spec.title === request.title) ||
        (request.sourceDigest && spec.sourceDigest === request.sourceDigest) ||
        (request.specDigest && currentVersionDigest(this.latest(spec.id)) === request.specDigest)))
  }

  private safeLegacy(account: Account, project: string, old: OldRound) {
    const { url, originProjectId, ...value } = old
    return { ...value, ...(url && this.readable(account, project, originProjectId) ? { url } : {}),
      ...(url && !this.readable(account, project, originProjectId) ? { originalRestricted: true } : {}) }
  }

  private legacyRows(request: Pick<Locator, 'projectId' | 'source'>) {
    const spec = this.sourceRecord(request)?.spec
    const keys = spec
      ? this.db.prepare('SELECT source FROM sources WHERE spec=?').all(spec.id).map(row => String(row.source))
      : [sourceKey(request.source)]
    return keys.flatMap(key => this.db.prepare('SELECT payload FROM legacy WHERE project=? AND source=?')
      .all(request.projectId, key).map(row => parse<OldRound>(row.payload)))
  }

  locate(account: Account, raw: unknown) {
    const request = locator.parse(raw)
    const access = this.require(account, request.projectId)
    this.sourceAllowed(request.projectId, request.source)
    const mapped = this.sourceRecord(request)
    if (mapped && (!mapped.digest || mapped.digest === (request.sourceDigest ?? request.specDigest))) {
      return { state: 'found', ...this.detail(account, mapped.spec.id) }
    }
    const permissions = access.roles
    const candidates = mapped ? [mapped.spec] : this.candidates(request)
    if (candidates.length) return { state: 'ambiguous', permissions, candidates }
    return { state: 'unopened', permissions,
      legacy: this.legacyRows(request).map(row => this.safeLegacy(account, request.projectId, row)) }
  }

  detail(account: Account, specId: string, roundId?: string) {
    const spec = this.byId(specId)
    if (!spec) inaccessible()
    const access = this.require(account, spec.projectId)
    const round = roundId ? this.findRound(roundId) : this.latest(specId)
    if (roundId && round?.specId !== specId) inaccessible()
    const history = this.db.prepare('SELECT payload FROM rounds WHERE spec=? ORDER BY seq DESC').all(spec.id)
      .map(row => {
        const value = parse<Round>(row.payload)
        return { id: value.id, revision: value.revision, active: value.active, goal: currentVersion(value).version,
          outcome: value.outcomes.at(-1), openedAt: value.versions[0].at }
      })
    const aliases = this.db.prepare('SELECT source,author,reference,digest FROM sources WHERE spec=? AND author IS NOT NULL')
      .all(spec.id).map(row => ({ source: parse(row.source), author: row.author, reference: row.reference, digest: row.digest }))
    const detail = round ? roundView(round, origin => this.readable(account, spec.projectId, origin),
      item => access.roles.includes('accept') && (!access.acceptance || access.acceptance.includes(item))) : null
    return { spec, workbenchPath: '/#/specs/team/' + specId, permissions: access.roles, acceptanceScope: access.acceptance, history, aliases,
      legacy: this.legacyRows(spec).map(row => this.safeLegacy(account, spec.projectId, row)),
      round: detail && { ...detail, progress: { ...detail.progress,
        tasks: teamTasks(detail, access.roles, account.delegatedBy ?? account.id) } } }
  }

  list(account: Account, selected?: string, query?: string) {
    if (selected) this.require(account, selected)
    const keyword = query?.trim().toLocaleLowerCase()
    const items = this.projects(account).filter(row => !selected || selected === row.id).flatMap(project =>
      this.allSpecs(project.id).flatMap(spec => {
        const row = this.latest(spec.id)
        const round = row && roundView(row, origin => this.readable(account, project.id, origin),
          item => project.permissions.includes('accept') && (!project.acceptance || project.acceptance.includes(item)))
        const searchable = [spec.title, JSON.stringify(spec.source), round?.goal.value.scope ?? '',
          ...round?.goal.value.items.map(item => item.rule) ?? [],
          ...round?.reports.map(report => report.input.summary) ?? [],
          ...round?.decisions.map(decision => decision.input.reason) ?? []]
        if (keyword && !searchable.some(value => value.toLocaleLowerCase().includes(keyword))) return []
        return [{ ...spec, round: round ? {
          id: round.id, revision: round.revision, goalVersion: round.goal.version, status: round.progress.status,
          active: round.active, specDigest: round.goal.value.specDigest,
          closedAt: round.outcomes.findLast(outcome => outcome.kind === 'closed')?.at,
          tasks: teamTasks(round, project.permissions, account.delegatedBy ?? account.id),
          acceptance: round.progress.acceptance, stages: round.progress.stages, blockers: round.progress.blockers,
        } : null }]
      }))
    return { items, total: items.length }
  }

  receipt(account: Account, project: string, operation: string) {
    this.require(account, project)
    return this.used(account, project, operation)?.receipt ?? null
  }

  reportReceipt(account: Account, raw: unknown) {
    const action = parseAction(raw)
    if (action.kind !== 'report') throw new WorkbenchError('INVALID_INPUT', '请提供原始报告输入。')
    this.require(account, action.projectId)
    const prior = this.used(account, action.projectId, action.operationId)
    if (prior && prior.hash !== fingerprint(action)) conflict('同一操作标识已用于不同输入，请核对原回执。')
    return prior?.receipt ?? null
  }

  private used(account: Account, project: string, operation: string) {
    const row = this.db.prepare('SELECT hash,payload FROM receipts WHERE project=? AND account=? AND operation=?')
      .get(project, account.id, operation)
    return row && { hash: String(row.hash), receipt: parse<Receipt>(row.payload) }
  }

  private once(account: Account, project: string, operationId: string, input: unknown, work: () => Receipt) {
    const hash = fingerprint(input)
    const existing = this.used(account, project, operationId)
    if (existing) {
      if (existing.hash !== hash) conflict('同一操作标识已用于不同输入，请核对原回执。')
      return existing.receipt
    }
    const receipt = work()
    this.db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)')
      .run(project, account.id, operationId, hash, JSON.stringify(receipt))
    return receipt
  }

  private checkReference(account: Account, project: string, input: { originalUrl?: string, url?: string, originProjectId?: string }) {
    const link = input.originalUrl ?? input.url
    if ((link || input.originProjectId) && !this.readable(account, project, input.originProjectId)) {
      throw new WorkbenchError('FORBIDDEN', '当前账号无法引用该权限范围内的原件。', 403)
    }
    if (!link) return
    const url = new URL(link)
    const path = url.host === 'github.com' ? url.pathname.toLowerCase() : url.pathname
    const location = url.host + path
    const matching = this.config.projects.flatMap(row => row.repositories)
      .filter(repo => location === repo || location.startsWith(repo + '/'))
    const repository = matching.sort((a, b) => b.length - a.length)[0]
    const owner = this.config.projects.find(row => row.id === (input.originProjectId ?? project))
    if (repository && !owner?.repositories.includes(repository)) {
      throw new WorkbenchError('FORBIDDEN', '该原件属于其他已登记工程，请核对实际原件项目及授权。', 403)
    }
    if (url.protocol === 'http:' && (!repository || !owner?.httpOriginalOrigins.includes(url.origin))) {
      throw new WorkbenchError('FORBIDDEN', 'HTTP 原件须来自该项目明确允许的来源及已登记工程。', 403)
    }
  }

  private saveRound(round: Round, insert = false) {
    if (insert) {
      this.db.prepare('INSERT INTO rounds(id,spec,active,payload) VALUES (?,?,1,?)')
        .run(round.id, round.specId, JSON.stringify(round))
    } else {
      this.db.prepare('UPDATE rounds SET active=?, payload=? WHERE id=?')
        .run(round.active ? 1 : 0, JSON.stringify(round), round.id)
    }
  }

  private saveLegacy(project: string, identity: string, old: OldRound) {
    this.db.prepare('INSERT INTO legacy VALUES (?,?,?,?) ON CONFLICT(project,source,identity) DO UPDATE SET payload=excluded.payload')
      .run(project, identity, JSON.stringify([old.kind, old.id]), JSON.stringify(old))
  }

  recordLegacy(account: Account, raw: unknown) {
    const input = z.object({ projectId: id, operationId: id, source, legacy: oldRoundSchema }).strict().parse(raw)
    const { projectId, operationId, legacy, source: reference } = input
    return this.transaction(() => {
      this.require(account, projectId, 'manage')
      this.checkReference(account, projectId, legacy)
      this.sourceAllowed(projectId, reference)
      return this.once(account, projectId, operationId, input, () => {
        const at = new Date().toISOString()
        const recordId = randomUUID()
        const spec = this.sourceRecord({ projectId, source: reference })?.spec
        const round = spec && this.latest(spec.id)
        if (round?.active && confirmedOverlap(currentVersion(round).value, legacy)) {
          applyRound(round, {
            kind: 'legacy', projectId, operationId, roundId: round.id, goalVersion: currentVersion(round).version,
            revision: round.revision, legacy,
          }, { id: recordId, actor: account.id, at }, true, origin => this.readable(account, projectId, origin))
          this.saveRound(round)
        } else if (round?.active && round.conflicts.some(row => row.state === 'pending' &&
          row.observed.kind === legacy.kind && row.observed.id === legacy.id)) {
          conflict('已有归属暂停，请从该轮使用负责人处置入口。')
        }
        this.saveLegacy(projectId, sourceKey(reference), legacy)
        return { operationId, actor: account.id, kind: 'recordLegacy', recordId, acceptedAt: at,
          specId: spec?.id, roundId: round?.id, revision: round?.revision }
      })
    })
  }

  private setGrant(project: string, grant: Grant) {
    this.db.prepare('INSERT INTO grants VALUES (?,?,?) ON CONFLICT(project,account) DO UPDATE SET payload=excluded.payload')
      .run(project, grant.accountId, JSON.stringify(grant))
  }

  uploadArtifact(
    account: Account,
    projectId: string,
    meta: { kind: unknown, name: unknown, digest: unknown, operationId: unknown },
    body: Buffer,
  ) {
    const parsedKind = managedArtifactKind.parse(meta.kind)
    const parsedName = z.string().trim().min(1).max(256).parse(meta.name)
    const parsedDigest = digest.parse(meta.digest)
    const parsedOperation = id.parse(meta.operationId)
    if (!Buffer.isBuffer(body)) {
      throw new WorkbenchError('INVALID_INPUT', '请以二进制流上传受控原件正文。', 400)
    }
    const maxBytes = managedArtifactByteLimit(parsedKind)
    if (body.byteLength > maxBytes) {
      throw new WorkbenchError(
        'INVALID_INPUT',
        `受控原件「${parsedName}」体积 ${body.byteLength} 字节超过上限（${maxBytes} 字节），禁止截断上传。`,
        413,
      )
    }
    if (sha256(body) !== parsedDigest) {
      conflict('受控原件内容摘要与声明的 SHA-256 不一致。')
    }
    const scan = scanManagedContent(parsedName, body)
    if (!scan.clean) {
      throw new WorkbenchError(
        'INVALID_INPUT',
        `受控原件「${parsedName}」命中敏感凭据规则（${scan.findings.map(f => `${f.rule}@L${f.line}`).join(', ')}），已阻断上传。`,
        400,
        { findings: JSON.stringify(scan.findings) },
      )
    }
    return this.transaction(() => {
      this.require(account, projectId, 'report')
      if (account.delegatedBy) {
        throw new WorkbenchError('FORBIDDEN', '受托账号不承接原件权限，禁止上传受控原件。', 403)
      }
      const existing = this.db.prepare('SELECT kind, byte_length FROM artifact_blobs WHERE project=? AND digest=?')
        .get(projectId, parsedDigest) as { kind: string, byte_length: number } | undefined
      if (existing) {
        if (existing.kind !== parsedKind || Number(existing.byte_length) !== body.byteLength) {
          conflict('同摘要受控原件类型或长度与既有不可变原件不符。')
        }
      } else {
        this.db.prepare('INSERT INTO artifact_blobs(project,digest,kind,byte_length,body) VALUES (?,?,?,?,?)')
          .run(projectId, parsedDigest, parsedKind, body.byteLength, body)
      }
      this.db.prepare('INSERT OR IGNORE INTO artifact_uploads(project,digest,uploader,operation,name,created_at) VALUES (?,?,?,?,?,?)')
        .run(projectId, parsedDigest, account.id, parsedOperation, parsedName, new Date().toISOString())
      return { projectId, digest: parsedDigest, kind: parsedKind, name: parsedName, byteLength: body.byteLength }
    })
  }

  downloadArtifact(account: Account, projectId: string, artifactDigest: string) {
    const parsedDigest = digest.parse(artifactDigest)
    this.require(account, projectId, 'view')
    this.require(account, projectId, 'origin')
    const linked = this.db.prepare('SELECT 1 FROM artifact_links WHERE project=? AND digest=? LIMIT 1')
      .get(projectId, parsedDigest)
    if (!linked) inaccessible()
    const row = this.db.prepare('SELECT kind, byte_length, body FROM artifact_blobs WHERE project=? AND digest=?')
      .get(projectId, parsedDigest) as { kind: string, byte_length: number, body: Uint8Array } | undefined
    if (!row) inaccessible()
    const body = Buffer.from(row.body)
    if (sha256(body) !== parsedDigest) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '受控原件存储完整性核验失败。', 409)
    }
    return { digest: parsedDigest, kind: row.kind, byteLength: Number(row.byte_length), body }
  }

  private collectManagedRefs(action: Extract<TeamAction, { kind: 'report' }>): ManagedArtifactRef[] {
    if (!action.deliveryArtifact) return []
    return [
      ...(action.deliveryArtifact.patchArtifact ? [action.deliveryArtifact.patchArtifact] : []),
      ...action.deliveryArtifact.logArtifacts,
    ]
  }

  act(account: Account, raw: unknown) {
    const action = parseAction(raw)
    const role: Role = action.kind === 'report' || action.kind === 'bindWork' ? 'report'
      : action.kind === 'decision' ? 'accept' : action.kind === 'grant' ? 'admin'
      : action.kind === 'declareChange' ? 'decide' : action.kind === 'resolveHold' ? 'view' : 'manage'
    return this.transaction(() => {
      const access = this.require(account, action.projectId, role)
      if (action.kind === 'reverify') this.require(account, action.projectId, 'report')
      if (action.kind === 'decision' && access.acceptance && !access.acceptance.includes(action.item)) {
        throw new WorkbenchError('FORBIDDEN', '当前账号无权决定该验收项。', 403)
      }
      return this.once(account, action.projectId, action.operationId, action, () => this.apply(account, action))
    })
  }

  private apply(account: Account, action: TeamAction): Receipt {
    const { operationId, projectId, kind } = action
    const entry = { id: randomUUID(), actor: account.id, at: new Date().toISOString(), delegatedBy: account.delegatedBy }
    const receipt = { operationId, kind, actor: account.id, recordId: entry.id, acceptedAt: entry.at }
    if (kind === 'grant') {
      if (!this.config.accounts.some(row => row.id === action.grant.accountId)) conflict('团队账号不可识别。')
      if (action.grant.accountId === account.id && !action.grant.roles.includes('admin')) {
        const anotherAdmin = this.config.accounts.some(row =>
          row.id !== account.id && this.grant(row, projectId)?.roles.includes('admin'))
        if (!anotherAdmin) conflict('请先授权另一位项目管理员。')
      }
      this.setGrant(projectId, action.grant)
      return receipt
    }
    if (kind === 'open') {
      const request = { projectId, source: action.source, title: action.title, specDigest: action.goal.specDigest, sourceDigest: action.sourceDigest }
      this.sourceAllowed(projectId, action.source)
      this.adoptable(projectId, action.goal, action.source)
      const mapped = this.sourceRecord(request)
      if (mapped?.digest && mapped.digest !== (action.sourceDigest ?? action.goal.specDigest)) conflict('曾用路径的材料身份待核对，请按主来源进入。')
      let spec = mapped?.spec
      if (!spec) {
        if (!action.distinctSource && this.candidates(request).length) conflict('存在待核对的同名或同版本来源。请确认沿用已有 Spec 或明确独立来源。')
        spec = { id: randomUUID(), projectId, title: action.title, source: action.source, sourceDigest: action.sourceDigest }
        this.db.prepare('INSERT INTO specs(id,project,payload) VALUES (?,?,?)').run(spec.id, projectId, JSON.stringify(spec))
        this.db.prepare('INSERT INTO sources(project,source,spec,author,reference) VALUES (?,?,?,?,?)')
          .run(projectId, sourceKey(spec.source), spec.id, action.distinctSource ? account.id : null, action.distinctSource ?? null)
      }
      const existing = this.latest(spec.id)
      if (existing?.active) conflict('已有在办团队轮，请进入同一轮接手。', { specId: spec.id, roundId: existing.id })
      for (const old of action.legacy) this.checkReference(account, projectId, old)
      const conflicts = [...this.legacyRows(request), ...action.legacy].filter(old => openOverlap(action.goal, old))
      if (conflicts.length) {
        const exact = conflicts.every(row => row.state === 'active' && row.coverage === 'all')
        conflict(exact ? '已核对的旧轮覆盖拟开范围，请从原入口续办。' : '旧轮覆盖范围待核对，已保留开轮输入。',
          { legacy: JSON.stringify(conflicts.map(row => this.safeLegacy(account, projectId, row))) })
      }
      const round = makeRound(spec.id, projectId, entry, action.goal)
      this.saveRound(round, true)
      const gaps = coverageGaps(currentVersion(round))
      return { ...receipt, specId: spec.id, roundId: round.id, goalVersion: entry.id, revision: round.revision,
        ...(gaps.length ? { gaps } : {}) }
    }

    const round = this.findRound(action.roundId)
    if (!round || round.projectId !== projectId) inaccessible()
    const latest = this.latest(round.specId)?.id === round.id
    if (kind === 'alias') {
      this.sourceAllowed(projectId, action.source)
      const spec = this.byId(round.specId)!
      const matched = spec.sourceDigest && action.sourceDigest
        ? spec.sourceDigest === action.sourceDigest
        : currentVersion(round).value.specDigest === action.specDigest
      if (!latest || round.revision !== action.revision || currentVersion(round).version !== action.goalVersion ||
        !matched || spec.source.repository !== action.source.repository || spec.source.kind !== action.source.kind) {
        conflict('来源材料或团队版本已改变，请复核改名。')
      }
      if (this.sourceRecord({ projectId, source: action.source })) conflict('该来源已经登记，请先核对原记录。')
      this.db.prepare('UPDATE sources SET author=?, reference=?, digest=? WHERE project=? AND source=?')
        .run(account.id, action.reference, action.sourceDigest ?? action.specDigest, projectId, sourceKey(spec.source))
      this.db.prepare('INSERT INTO sources(project,source,spec,author,reference) VALUES (?,?,?,?,?)')
        .run(projectId, sourceKey(action.source), round.specId, account.id, action.reference)
      this.db.prepare('UPDATE specs SET payload=? WHERE id=?')
        .run(JSON.stringify({ ...spec, source: action.source, sourceDigest: action.sourceDigest ?? spec.sourceDigest }), spec.id)
      round.revision++
    } else {
      if ((kind === 'goal' || kind === 'declareChange') && action.goal) {
        this.adoptable(projectId, action.goal, this.byId(round.specId)!.source)
      }
      if (kind === 'resolveHold') {
        const hold = round.holds?.find(row => row.id === action.holdId)
        this.require(account, projectId, hold?.declaration ? 'decide' : 'manage')
      }
      if ((kind === 'report' || kind === 'reverify') && action.basis) {
        for (const item of [action.basis, ...action.basis.inputs]) {
          this.sourceAllowed(projectId, { kind: 'file', repository: item.repository, path: 'unused' })
        }
      }
      if (kind === 'reverify') this.checkReference(account, projectId, action.evidence)
      if (kind === 'legacy' || kind === 'resolveLegacy') this.checkReference(account, projectId, action.legacy)
      if (kind === 'report') {
        for (const row of action.evidence) this.checkReference(account, projectId, row)
        if (action.endpoint) this.checkReference(account, projectId, action.endpoint)
        if (action.deliveryArtifact) {
          for (const link of action.deliveryArtifact.externalLinks) this.checkReference(account, projectId, link)
        }
        const refs = this.collectManagedRefs(action)
        if (refs.length > 0 && account.delegatedBy) {
          throw new WorkbenchError('FORBIDDEN', '受托账号不承接原件权限，禁止引用受控原件。', 403)
        }
        for (const ref of refs) {
          const blob = this.db.prepare('SELECT kind, byte_length FROM artifact_blobs WHERE project=? AND digest=?')
            .get(projectId, ref.digest) as { kind: string, byte_length: number } | undefined
          if (!blob || blob.kind !== ref.kind || Number(blob.byte_length) !== ref.byteLength) {
            conflict('报告引用的受控原件尚未上传至当前项目或元数据不匹配。')
          }
          const alreadyLinked = this.db.prepare('SELECT 1 FROM artifact_links WHERE project=? AND digest=? LIMIT 1')
            .get(projectId, ref.digest)
          const ownUpload = this.db.prepare('SELECT 1 FROM artifact_uploads WHERE project=? AND digest=? AND uploader=? AND operation=? LIMIT 1')
            .get(projectId, ref.digest, account.id, action.operationId)
          if (!alreadyLinked && !ownUpload) {
            conflict('报告引用了未关联且非本操作上传的受控原件。')
          }
        }
        if (action.handoffOrigin) {
          if (action.handoffOrigin.roundId === round.id) {
            const sourceReport = round.reports.find(r => r.id === action.handoffOrigin?.reportId)
            const sourceInvalidated = round.invalidations.some(i =>
              i.reportId === action.handoffOrigin?.reportId && i.item === undefined)
            if (!sourceReport || sourceInvalidated) {
              conflict('跨成员接力引用的原报告不存在或已被作废。')
            }
          }
        }
      }
      applyRound(round, action, entry, latest, origin => this.readable(account, projectId, origin))
      if (kind === 'report') {
        for (const ref of this.collectManagedRefs(action)) {
          this.db.prepare('INSERT OR IGNORE INTO artifact_links(project,digest,report_id,round_id,spec_id,linked_at) VALUES (?,?,?,?,?,?)')
            .run(projectId, ref.digest, entry.id, round.id, round.specId, entry.at)
        }
      }
      if (kind === 'legacy' || kind === 'resolveLegacy') {
        const spec = this.byId(round.specId)!
        const primary = this.db.prepare('SELECT source FROM sources WHERE spec=?').all(spec.id)
        for (const row of primary) this.saveLegacy(projectId, String(row.source), action.legacy)
      }
    }
    this.saveRound(round)
    const gaps = new Set([
      ...(round.active && ['goal', 'report'].includes(kind) ? coverageGaps(currentVersion(round)) : []),
      ...(kind === 'report' ? round.reports.at(-1)?.gaps ?? [] : []),
    ])
    return { ...receipt, specId: round.specId, roundId: round.id, revision: round.revision, goalVersion: currentVersion(round).version,
      ...(gaps.size ? { gaps: [...gaps] } : {}) }
  }
}

const currentVersionDigest = (round: Round | undefined) => round && currentVersion(round).value.specDigest

export async function startTeamServer(directory: string, configFile: string, port: number) {
  if (!isAbsolute(configFile)) throw new WorkbenchError('INVALID_INPUT', '团队配置须使用绝对路径。')
  const config = configuration.parse(JSON.parse(readLocal(configFile, 1024 * 1024, { privateFile: true }).toString('utf8')))
  if (new Set(config.projects.map(row => row.id)).size !== config.projects.length ||
    new Set(config.accounts.map(row => row.id)).size !== config.accounts.length ||
    new Set(config.accounts.map(row => row.tokenHash)).size !== config.accounts.length ||
    config.accounts.some(row => row.delegatedBy && !config.accounts.some(user => user.id === row.delegatedBy && !user.delegatedBy))) {
    throw new WorkbenchError('INVALID_INPUT', '团队配置含重复账号、项目、凭证或无效委托。')
  }
  for (const project of config.projects) {
    if (new Set(project.grants.map(row => row.accountId)).size !== project.grants.length ||
      project.grants.some(grant => !config.accounts.some(account => account.id === grant.accountId)) ||
      !project.grants.some(grant => grant.roles.includes('admin') &&
        config.accounts.some(account => account.id === grant.accountId && !account.delegatedBy))) {
      throw new WorkbenchError('INVALID_INPUT', '每个新项目需有实际管理员及有效账号授权。')
    }
  }

  const teamDir = dataDirectory(directory, true)
  const dbFile = join(teamDir, 'team.sqlite3')
  const fd = openSync(dbFile, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600)
  let db: DatabaseSync | undefined
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || file.nlink !== 1 || (process.getuid && (file.uid !== process.getuid() || (file.mode & 0o077) !== 0))) {
      throw new WorkbenchError('UNSAFE_PATH', '团队数据库须为当前账号私有文件。', 409)
    }
    db = new DatabaseSync(dbFile)
    const store = new TeamStore(db, config)
    const app = express()
    app.disable('x-powered-by')
    app.enable('strict routing')
    app.use('/v1/team', (req, res, next) => {
      res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.locals.account = store.authenticate(req.get('authorization'))
      next()
    }, express.json({ limit: '256kb' }))
    const route = (handler: (account: Account, request: Request) => unknown) =>
      (request: Request, response: Response) => response.json(handler(response.locals.account as Account, request))
    app.get('/v1/team/projects', route(account => ({
      accountId: account.id,
      ...(account.delegatedBy ? { delegatedBy: account.delegatedBy } : {}),
      items: store.projects(account),
    })))
    app.get('/v1/team/specs', route((account, req) =>
      store.list(account, id.optional().parse(req.query.project), z.string().max(300).optional().parse(req.query.q))))
    app.post('/v1/team/locate', route((account, req) => store.locate(account, req.body)))
    app.get('/v1/team/specs/:id', route((account, req) =>
      store.detail(account, id.parse(req.params.id), id.optional().parse(req.query.round))))
    app.post('/v1/team/report-receipt', route((account, req) => store.reportReceipt(account, req.body)))
    app.post('/v1/team/actions', route((account, req) => store.act(account, req.body)))
    app.post('/v1/team/legacy', route((account, req) => store.recordLegacy(account, req.body)))
    app.get('/v1/team/projects/:id/receipts/:operation', route((account, req) =>
      store.receipt(account, id.parse(req.params.id), id.parse(req.params.operation))))
    app.post(
      '/v1/team/projects/:id/artifacts',
      express.raw({ type: 'application/octet-stream', limit: MAX_MANAGED_PATCH_BYTES + 1024 }),
      route((account, req) => {
        const rawName = req.get('x-team-artifact-name') ?? ''
        let decodedName = rawName
        try { decodedName = decodeURIComponent(rawName) } catch { decodedName = rawName }
        return store.uploadArtifact(
          account,
          id.parse(req.params.id),
          {
            kind: req.get('x-team-artifact-kind'),
            name: decodedName,
            digest: req.get('x-team-artifact-digest'),
            operationId: req.get('x-team-operation-id'),
          },
          req.body as Buffer,
        )
      }),
    )
    app.get('/v1/team/projects/:id/artifacts/:digest', (req, res) => {
      const account = res.locals.account as Account
      const artifact = store.downloadArtifact(account, id.parse(req.params.id), digest.parse(req.params.digest))
      res.set({
        'Content-Type': 'application/octet-stream',
        'X-Team-Artifact-Digest': artifact.digest,
        'X-Team-Artifact-Kind': artifact.kind,
        'X-Team-Artifact-Byte-Length': String(artifact.byteLength),
      }).send(artifact.body)
    })
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const isTooLarge = error && typeof error === 'object' && 'type' in error && (error as { type?: unknown }).type === 'entity.too.large'
      const failure = errorBody(
        isTooLarge
          ? new WorkbenchError('INVALID_INPUT', '请求或受控原件体积超过服务端上限。', 413)
          : error instanceof SyntaxError
            ? new WorkbenchError('INVALID_INPUT', '请求正文无法解析。', 400)
            : error,
      )
      res.status(failure.status).json(failure.value)
    })
    const server = createServer(app)
    server.requestTimeout = 20_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve() })
    })
    return {
      origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
      close: () => server.close(() => db?.close()),
    }
  } catch (error) {
    db?.close()
    throw error
  } finally {
    closeSync(fd)
  }
}

