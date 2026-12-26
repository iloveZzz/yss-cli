import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import express, { type Request, type Response, type NextFunction } from 'express'
import { z } from 'zod'
import { dataDirectory, readLocal } from '../../../../kernel/app-paths.js'
import { matchesReaderText, type SpecReader } from '../../../../protocol/spec-reader.js'
import { errorBody, sameSecret, sha256, WorkbenchError } from '../../../../protocol.js'
import {
  configuration, conflict, digest, fingerprint, id, inaccessible, jobCheck, locator,
  parseAction, retiredTeamWorkflow, sourceKey, type Account, type Configuration, type Grant, type Role,
} from '../../domain/team-protocol.js'
import { LegacyEvidence } from './legacy-evidence.js'
import { observationResult, type BoardState, type Access, type BoardSnapshot } from '../../../../protocol/acceptance-board.js'
import { applyBoard, reconcileRequests, visible, command, type BoardContext } from '../../domain/acceptance-board.js'
import { archivedReader, teamReader, type TeamSpec } from './team-reader.js'

const FILE_FORMAT = 2
const parse = <T>(json: unknown): T => JSON.parse(String(json)) as T

class TeamStore {
  private readonly legacy: LegacyEvidence

  constructor(private readonly db: DatabaseSync, private readonly config: Configuration) {
    this.legacy = new LegacyEvidence(db)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (![0, 1, FILE_FORMAT].includes(version)) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '团队数据库版本无法识别。', 409)
    }
    this.transaction(() => {
      db.exec([
        'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY)',
        'CREATE TABLE IF NOT EXISTS acceptance_boards (project TEXT PRIMARY KEY REFERENCES projects, payload TEXT NOT NULL)',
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
      // Stop writes from an already-running v1 process too. Changing the file
      // version prevents older servers from reopening the upgraded database.
      for (const table of ['rounds', 'legacy', 'sources', 'specs', 'artifact_links', 'artifact_blobs', 'artifact_uploads']) {
        for (const op of ['INSERT', 'UPDATE']) {
          db.exec(`CREATE TRIGGER IF NOT EXISTS retired_${table}_${op} BEFORE ${op} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Spec workflow retired'); END`)
        }
      }
      this.checkSources()
      this.legacy.initialize(config, (account, project) => this.grant(account, project))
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

  private allSpecs(projectId: string, account?: Account) {
    const project = this.config.projects.find(p => p.id === projectId)!
    const visible = new Map<string, TeamSpec>()
    const prior = !account || this.legacy.permits(account, projectId, 'readers')
      ? this.db.prepare('SELECT id,payload FROM specs WHERE project=? ORDER BY seq DESC').all(projectId) : []
    for (const row of prior) {
      const old = parse<TeamSpec>(row.payload)
      if (old.id !== row.id || old.projectId !== projectId || !project.repositories.includes(old.source.repository)) continue
      visible.set(old.id, { id: old.id, title: old.title, projectId, source: old.source })
    }
    for (const current of project.specSources) {
      const old = visible.get(current.id)
      if (old && sourceKey(old.source) !== sourceKey(current.source)) conflict('团队规格标识对应的来源发生变化。')
      visible.set(current.id, { projectId, id: current.id, title: current.title, source: current.source })
    }
    return [...visible.values()]
  }

  private checkSources() {
    const ids = new Set<string>()
    for (const project of this.config.projects) {
      const specs = this.allSpecs(project.id)
      if (new Set(project.specSources.map(row => row.id)).size !== project.specSources.length ||
          new Set(specs.map(row => sourceKey(row.source))).size !== specs.length) conflict('团队规格来源或标识重复。')
      for (const spec of specs) {
        if (ids.has(spec.id) || !project.repositories.includes(spec.source.repository)) conflict('团队规格来源不唯一或仓库未授权。')
        ids.add(spec.id)
      }
      for (const source of project.evidenceSources) {
        const owner = this.config.projects.find(p => p.id === source.originProjectId)
        if (!owner?.repositories.includes(source.repository) || !specs.some(s => s.id === source.specId)) {
          conflict('交付记录必须明确对应授权的来源仓库与团队规格。')
        }
      }
    }
  }

  private select(account: Account, specId: string) {
    for (const project of this.projects(account)) {
      const spec = this.allSpecs(project.id, account).find(row => row.id === specId)
      if (spec) return spec
    }
    inaccessible()
  }

  locate(account: Account, raw: unknown) {
    const request = locator.parse(raw)
    this.require(account, request.projectId)
    const spec = this.allSpecs(request.projectId, account).find(row => sourceKey(row.source) === sourceKey(request.source))
    if (!spec) inaccessible()
    return { state: 'found', ...this.present(account, spec) }
  }

  detail(account: Account, specId: string) {
    return this.present(account, this.select(account, specId))
  }

  private present(account: Account, spec: TeamSpec, catalog = false) {
    const project = this.config.projects.find(row => row.id === spec.projectId)!
    const access = this.require(account, project.id)
    const reader = teamReader(spec, project, {
      account, catalog, config: this.config, legacy: this.legacy,
      grant: (subject, pid) => this.grant(subject, pid),
      artifact: key => {
        try { return this.downloadArtifact(account, project.id, key).body.toString('utf8') }
        catch { return undefined }
      },
    })
    return { spec: { ...spec, title: reader.title }, permissions: access.roles, reader }
  }

  list(account: Account, selected?: string, query?: string, clauses = false) {
    if (selected) this.require(account, selected)
    const keyword = query?.trim().toLocaleLowerCase()
    const items: TeamSpec[] = []
    const matches: SpecReader[] = []
    for (const project of this.projects(account)) {
      if (selected && project.id !== selected) continue
      for (const entry of this.allSpecs(project.id, account)) {
        // Keep only search results. A catalogue must not retain a full copy
        // of every document, historical version and managed artifact.
        const { spec, reader } = this.present(account, entry, true)
        if (keyword && ![
          reader.title, ...(clauses ? [] : [reader.text, JSON.stringify(spec.source)]),
          ...reader.acs.flatMap(row => [row.id, row.title, row.summary]),
          ...reader.frs.flatMap(row => [row.id, row.title, row.summary]),
          ...(clauses ? [] : reader.evidence.map(row => row.observation)),
        ].some(value => value && (clauses ? matchesReaderText(value, keyword) : value.toLocaleLowerCase().includes(keyword)))) continue
        if (clauses) {
          const { specId, title, projectId, projectName, version, frs, acs } = reader
          const fields = ({id, title, summary, frRefs}: SpecReader['acs'][number]) => ({id, title, summary, frRefs})
          matches.push({ specId, title, projectId, projectName, version, frs: frs.map(fields), acs: acs.map(fields), evidence: [], notices: [] })
        }
        else items.push(spec)
      }
    }
    return clauses ? matches : { items, total: items.length }
  }

  jobAccess(account: Account, raw: unknown) {
    const { projectId, specId, proof } = jobCheck.parse(raw)
    const access = this.require(account, projectId, 'report')
    if (this.select(account, specId).projectId !== projectId || !this.legacy.permits(account, projectId, 'workers')) inaccessible()
    const existing = this.legacy.job(projectId, specId, proof)
    if (!existing || existing.accountId !== account.id || existing.delegatedBy !== account.delegatedBy) inaccessible()
    return { window: existing.window, origin: access.roles.includes('origin') && this.legacy.permits(account, projectId, 'originals') }
  }

  private setGrant(project: string, grant: Grant) {
    this.db.prepare('INSERT INTO grants VALUES (?,?,?) ON CONFLICT(project,account) DO UPDATE SET payload=excluded.payload')
      .run(project, grant.accountId, JSON.stringify(grant))
  }

  downloadArtifact(account: Account, projectId: string, artifactDigest: string) {
    const parsedDigest = digest.parse(artifactDigest)
    this.require(account, projectId, 'origin')
    if (!this.legacy.permits(account, projectId, 'originals') || !this.allSpecs(projectId).some(spec =>
      this.legacy.read(projectId, spec.id)?.artifacts.includes(parsedDigest))) inaccessible()
    const row = this.db.prepare('SELECT kind, byte_length, body FROM artifact_blobs WHERE project=? AND digest=?')
      .get(projectId, parsedDigest) as { kind: string, byte_length: number, body: Uint8Array } | undefined
    if (!row) inaccessible()
    const body = Buffer.from(row.body)
    if (body.byteLength !== Number(row.byte_length) || sha256(body) !== parsedDigest) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '受控原件存储完整性核验失败。', 409)
    }
    return { digest: parsedDigest, kind: row.kind, byteLength: Number(row.byte_length), body }
  }

  boardArchive(account:Account,projectId:string,spec:string,version:string) {
    if(account.delegatedBy) inaccessible()
    this.require(account,projectId,'origin')
    const project=this.config.projects.find(p=>p.id===projectId)!
    const view=archivedReader(project,spec,version)
    if(!view) inaccessible()
    return {...view,notices:['已核实历史版本']}
  }

  board(account:Account, projectId:string, raw?:unknown, device?:string):BoardSnapshot & {task?:string} {
    if (account.delegatedBy) inaccessible()
    const grant=this.require(account,projectId)
    const project=this.config.projects.find(p=>p.id===projectId)!
    const action=raw===undefined?undefined:command.parse(raw)
    const accounts=this.config.accounts.filter(a=>!a.delegatedBy)
    const views=new Map<string,SpecReader>()
    const ctx:BoardContext={
      actor:account.id,shared:true,now:new Date().toISOString(),
      can:(actor,repo,role,clauses)=>{
        if (!project.repositories.includes(repo)) return false
        const subject=accounts.find(a=>a.id===actor)
        const g=subject && this.grant(subject,projectId)
        return !!g?.roles.includes(role) && (role!=='accept' || !g.acceptance || !!clauses?.every(c=>g.acceptance!.includes(c)))
      },
      reader:(spec,version)=>{
        if (!views.has(spec)) {
          const view=this.detail(account,spec)
          if (view.spec.projectId!==projectId) inaccessible()
          views.set(spec,view.reader)
        }
        const view=views.get(spec)!
        if (!version || version===view.version) return view
        if (grant.roles.includes('origin')) return archivedReader(project,spec,version)
        return undefined
      },
      verify:(proof,t,viewer)=>{
        if (!t.scope || proof.version!==t.scope.version || !proof.clauses.length ||
          !proof.clauses.every(c=>t.scope!.clauses.includes(c))) return false
        let record
        try {
          const recipient=viewer && viewer!==account.id ? accounts.find(a=>a.id===viewer) : undefined
          const reader=recipient ? this.detail(recipient,t.scope.spec).reader : ctx.reader(t.scope.spec)
          record=reader?.evidence.find(row=>row.id===proof.id)
        }
        catch {return false}
        return !!record && record.version===proof.version && record.actor===proof.actor && record.kind===proof.kind &&
          record.observation===proof.observation && record.at===proof.at && record.environment===proof.environment &&
          record.action===proof.action && record.scenario===proof.scenario && record.environment===proof.combination &&
          (record.limits??'')===proof.limits && proof.clauses.every(c=>record.clauses.includes(c)) &&
          record.jobId===proof.job &&
          proof.result===observationResult(record)
      },
    }
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT payload FROM acceptance_boards WHERE project=?').get(projectId)
      const state:BoardState=row?parse(row.payload):{tasks:[],receipts:[]}
      // New workbench tasks bind their execution and receipts to the creating device.
      // Legacy records have no binding. Never claim one on replay.
      const binding=device && digest.safeParse(device).success ? sha256(device) : undefined
      const origins=new Map(state.receipts.filter(r=>r.device).map(r=>[r.task,r.device]))
      if (action && ['attempt','receive','verifyExit','ask'].includes(action.action.kind) &&
          origins.has(action.task) && origins.get(action.task)!==binding) inaccessible()
      const updated=reconcileRequests(ctx,state)
      const count=state.receipts.length
      const task=action && applyBoard(ctx,state,action)
      if (task && binding && action?.action.kind==='create' && state.receipts.length>count) {
        state.receipts[count].device=binding
        origins.set(task,binding)
      }
      if (updated || action) this.db.prepare('INSERT OR REPLACE INTO acceptance_boards VALUES (?,?)').run(projectId,JSON.stringify(state))
      const members=accounts.flatMap(a=>{
        if (!grant.roles.includes('manage') && a.id!==account.id) return []
        const g=this.grant(a,projectId)
        return g?.roles.includes('view')?[{id:a.id,roles:g.roles.filter((r):r is Access=>r!=='origin'&&r!=='admin')}]:[]
      })
      const tasks=visible(ctx,state)
      // Excerpts have already passed the source's reader ACL. Never use them
      // as full proofs, or reveal steps, correction history or source paths.
      if (!grant.roles.includes('origin')) {
        const ids=new Set<string>()
        const stored=new Map(state.tasks.map(t=>[t.id,t]))
        for (const t of tasks) {
          if (!t.scope) continue
          const scope=t.scope
          const evidence=ctx.reader(scope.spec)?.evidence ?? []
          t.excerpts=stored.get(t.id)!.proofs.flatMap(p=>{
            const row=evidence.find(r=>r.id===p.id && r.version===scope.version)
            if (!row || p.version!==scope.version || !p.clauses.length ||
                !p.clauses.every(c=>scope.clauses.includes(c) && row.clauses.includes(c)) ||
                row.observation!==p.observation || row.environment!==p.combination || row.kind!==p.kind) return []
            ids.add(p.id)
            return [{id:p.id,kind:p.kind,combination:p.combination,observation:p.observation}]
          })
        }
        for (const t of tasks) t.links=stored.get(t.id)!.links
          .filter(l=>ids.has(l.finding) && t.excerpts?.some(p=>p.id===l.product))
          .map(l=>({...l,changes:[]}))
      }
      for (const t of tasks) {
        if (origins.has(t.id) && origins.get(t.id)!==binding) {
          t.remoteOrigin=true
          delete t.dispatchTarget
          delete t.dispatchRequest
          t.attempts=t.attempts.map(a=>({...a,conversation:'',skills:[],delegation:undefined}))
        }
      }
      return {actor:account.id,identity:projectId,task,tasks,members,channels:[],teams:[],
        projects:project.repositories.map(id=>({id,name:id})),
        specs:this.allSpecs(projectId,account).map(s=>({id:s.id,title:s.title,project:projectId,
          versions:grant.roles.includes('origin')?project.specSources.find(v=>v.id===s.id)?.versions.map(r=>r.version):undefined}))}
    })
  }

  grantAccess(account: Account, raw: unknown) {
    if ((raw as { kind?: unknown } | null)?.kind !== 'grant') retiredTeamWorkflow()
    const action = parseAction(raw)
    if (action.kind !== 'grant') retiredTeamWorkflow()
    const { projectId, operationId, grant } = action
    return this.transaction(() => {
      this.require(account, projectId, 'admin')
      const hash = fingerprint(action)
      const prior = this.db.prepare('SELECT hash,payload FROM receipts WHERE project=? AND account=? AND operation=?')
        .get(projectId, account.id, operationId)
      if (prior) {
        if (prior.hash !== hash) conflict('该操作标识已用于不同内容。')
        return parse(prior.payload)
      }
      if (!this.config.accounts.some(row => row.id === grant.accountId)) conflict('团队账号不可识别。')
      if (grant.accountId === account.id && !grant.roles.includes('admin') &&
        !this.config.accounts.some(row => row.id !== account.id && this.grant(row, projectId)?.roles.includes('admin'))) {
        conflict('请先授权另一位项目管理员。')
      }
      const saved=this.db.prepare('SELECT payload FROM acceptance_boards WHERE project=?').get(projectId)
      if (saved) {
        const state=parse<BoardState>(saved.payload)
        for (const task of state.tasks) {
          for (const d of task.decisions) {
            if ((d.invalid && !d.reuseAfterExit) || d.receivedAt) continue
            const responder=d.to===grant.accountId && (!grant.roles.includes(d.review?'accept':'decide') ||
              d.review && grant.acceptance && !d.review.clauses.every(c=>grant.acceptance!.includes(c)))
            if (!responder && !(task.creator===grant.accountId && !grant.roles.includes('manage'))) continue
            delete d.reuseAfterExit
            d.invalid='授权已变化'
            task.revision++
            task.stage='待确认'
            task.next='重新核实业务请求'
          }
        }
        this.db.prepare('UPDATE acceptance_boards SET payload=? WHERE project=?').run(JSON.stringify(state),projectId)
      }
      this.setGrant(projectId, grant)
      const receipt = { operationId, kind: action.kind, actor: account.id, recordId: randomUUID(), acceptedAt: new Date().toISOString() }
      this.db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?)').run(projectId, account.id, operationId, hash, JSON.stringify(receipt))
      return receipt
    })
  }
}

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
      res.set({ 'X-YSS-Team-Reader': '1', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.locals.account = store.authenticate(req.get('authorization'))
      next()
    }, express.json({ limit: '256kb' }))
    const route = (handler: (account: Account, request: Request) => unknown) =>
      (request: Request, response: Response) => response.json(handler(response.locals.account as Account, request))
    app.get('/v1/team/projects/:project/board/:spec/:version',route((a,r)=>store.boardArchive(a,id.parse(r.params.project),id.parse(r.params.spec),id.parse(r.params.version))))
    app.get('/v1/team/projects/:project/board',route((a,r)=>store.board(a,id.parse(r.params.project),undefined,r.get('x-yss-board-device'))))
    app.post('/v1/team/projects/:project/board',route((a,r)=>store.board(a,id.parse(r.params.project),r.body ?? null,r.get('x-yss-board-device'))))
    app.get('/v1/team/projects', route(account => ({
      accountId: account.id,
      ...(account.delegatedBy ? { delegatedBy: account.delegatedBy } : {}),
      items: store.projects(account),
    })))
    const catalog = (clauses: boolean) => route((account, req) =>
      store.list(account, id.optional().parse(req.query.project), z.string().max(300).optional().parse(req.query.q), clauses))
    app.get('/v1/team/specs', catalog(false))
    app.get('/v1/team/clauses', catalog(true))
    app.post('/v1/team/locate', route((account, req) => store.locate(account, req.body)))
    app.get('/v1/team/specs/:id', route((account, req) => store.detail(account, id.parse(req.params.id))))
    app.get('/v1/team/specs/:id/reader', route((account, req) => store.detail(account, id.parse(req.params.id)).reader))
    app.post('/v1/team/job-access', route((account, req) => store.jobAccess(account, req.body)))
    app.post('/v1/team/actions', route((account, req) => store.grantAccess(account, req.body)))
    app.post(['/v1/team/report-receipt', '/v1/team/legacy', '/v1/team/projects/:id/artifacts'], retiredTeamWorkflow)
    app.get('/v1/team/projects/:id/receipts/:operation', retiredTeamWorkflow)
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

