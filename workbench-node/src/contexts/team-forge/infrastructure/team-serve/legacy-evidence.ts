import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { ReaderClause, SpecEvidence } from '../../../../protocol/spec-reader.js'
import {
  digest, endpointEvidence, evidenceBasis, fingerprint, id, itemEvidence, oldRoundSchema, progressMarker,
  type Account, type Configuration, type Grant,
} from '../../domain/team-protocol.js'
import { previousJobAccess, type JobAccess } from './job-access.js'
import type { Entry, Round } from './round-model.js'

type SourceFact = {
  fact: SpecEvidence & {
    // Original signer statements only, scoped to the exact frozen artifact.
    signed?: { outcome: 'accept' | 'return', subject: string, deliveries: string[] }
  }
  reference: string
  originalUrl?: string
  originProjectId?: string
  managedArtifacts?: string[]
}
type TeamMaterial = {
  specId: string
  projectId: string
  acceptance?: { version?: string, acs: ReaderClause[] }
  facts: SourceFact[]
  artifacts: string[]
}
type Audience = { readers: string[], originals: string[], workers: string[] }

const ownerKey = (a: Account) => fingerprint([a.id, a.delegatedBy ?? null])
const nonempty = z.string().trim().min(1)
const entrySchema = z.object({ id, actor: id, at: nonempty, delegatedBy: id.optional() })
const receiptSchema = z.object({
  operationId: id, actor: id, kind: z.enum(['open', 'alias', 'goal', 'hold', 'declareChange', 'resolveHold',
    'bindWork', 'report', 'decision', 'legacy', 'recordLegacy', 'resolveLegacy', 'cancel', 'close', 'restore', 'invalidate', 'reverify']),
  recordId: id, acceptedAt: nonempty, specId: id.optional(), roundId: id.optional(),
  goalVersion: id.optional(), revision: z.number().optional(), gaps: z.array(z.string()).optional(),
}).strict()

function assertValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('团队原始材料不完整或读取范围不一致。')
}

function clause(item: Round['versions'][number]['value']['items'][number]): ReaderClause {
  return { id: id.parse(item.id), title: nonempty.parse(item.rule), summary: item.rule,
    ...(item.frRefs && { frRefs: z.array(id).parse(item.frRefs) }) }
}

/** Deliberately do not retain report summary, progress, step, task or outcome.
 * A report is not a test unless it contains an actual observation. */
function extract(round: Round, material: TeamMaterial) {
  const last = round.versions.at(-1)
  assertValid(last && new Set(round.versions.map(v => v.version)).size === round.versions.length)
  for (const version of round.versions) {
    id.parse(version.version)
    digest.optional().parse(version.value.specDigest)
  }
  material.acceptance = { version: last.value.specDigest, acs: last.value.items.map(clause) }
  const versionOf = (key?: string) => key ? round.versions.find(row => row.version === key)?.value : undefined
  function append(row: Entry, version: string | undefined, fact: Omit<SourceFact['fact'], 'id' | 'actor' | 'at' | 'version' | 'source'>,
    reference: string, ref?: Pick<SourceFact, 'originalUrl' | 'originProjectId' | 'managedArtifacts'>) {
    entrySchema.parse(row)
    nonempty.parse(reference)
    nonempty.parse(fact.observation)
    const limits = [fact.limits, !version && '原记录未提供可核实的规格版本。'].filter(Boolean).join(' ')
    material.facts.push({
      fact: { ...fact, id: fingerprint([material.specId, row.id, fact.kind, fact.clauses]), source: '团队回执 ' + row.id,
        version, actor: row.actor, at: row.at, limits: limits || undefined },
      reference, originalUrl: ref?.originalUrl, originProjectId: ref?.originProjectId,
      managedArtifacts: ref?.managedArtifacts,
    })
  }
  for (const report of round.reports) {
    const { input } = report
    assertValid(input.projectId === material.projectId && input.roundId === round.id && input.kind === 'report')
    const version = versionOf(input.goalVersion)
    const basis = evidenceBasis.optional().parse(input.basis)
    const combination = basis && [basis, ...basis.inputs].map(row => row.repository + '@' + row.version).join('、')
    const details = (item?: string) => {
      const invalid = round.invalidations.filter(row => row.reportId === report.id && (!row.item || row.item === item))
      const rule = version?.items.find(row => row.id === item)
      return [
        rule && '原条件『' + rule.rule + '』。',
        combination && '受测组合 ' + combination + '。',
        basis?.component && '组件 ' + basis.component + '。',
        !basis && input.candidate && '原基线 ' + input.candidate + '，未核实实际受测组合。',
        ...invalid.map(row => '原凭据已失效。' + row.reason + '（' + row.actor + '，' + row.at + '，' + row.source + '）'),
      ].filter(Boolean).join(' ')
    }
    for (const raw of input.evidence) {
      const row = itemEvidence.parse(raw)
      const kind = { simulation: '模拟', ci: 'CI', environment: '环境实测', actual: '实测', integration: '联调' }[row.kind]
      const replay = row.resolves.length ? '原记录注明复验 ' + row.resolves.join('、') + '。' : ''
      append(report, version?.specDigest, {
        stages: ['verification'], clauses: [row.item], kind, observation: row.observation,
        action: row.check, environment: row.environment ?? basis?.environment,
        limits: [details(row.item), '原报告结论为 ' + row.result + '。', replay].filter(Boolean).join(' '),
      }, row.reference, row)
    }
    if (input.endpoint) {
      const row = endpointEvidence.parse(input.endpoint)
      append(report, version?.specDigest, {
        stages: [row.kind === 'specHandoff' ? 'handoff' : 'delivery'], clauses: input.items ?? [],
        kind: '交付凭据', observation: row.observation, action: row.source, limits: details(),
      }, row.reference, row)
    }
  }
  for (const decision of round.decisions) {
    const { input } = decision
    assertValid(input.kind === 'decision' && input.projectId === material.projectId && input.roundId === round.id &&
      ['accept', 'return'].includes(input.decision) && !decision.delegatedBy)
    const version = versionOf(input.goalVersion)
    const item = version?.items.find(row => row.id === input.item)
    const deliveries: string[] = []
    for (const reportId of decision.evidence ?? []) {
      const report = round.reports.find(row => row.id === reportId)
      const artifact = report?.input.deliveryArtifact
      if (!report?.input.bindingId || !artifact || report.input.goalVersion !== input.goalVersion ||
          !report.input.evidence.some(row => row.item === input.item) ||
          round.invalidations.some(row => row.reportId === reportId && (!row.item || row.item === input.item))) continue
      deliveries.push(fingerprint([report.input.bindingId, artifact.frozenDigest]))
    }
    append(decision, version?.specDigest, {
      stages: ['verification'], clauses: [id.parse(input.item)], kind: '验收人意见',
      signed: { outcome: input.decision, deliveries, subject: fingerprint([round.id, input.goalVersion, input.item]) },
      observation: (input.decision === 'return' ? '退回。' : '签收。') + nonempty.parse(input.reason),
      action: decision.check, limits: [item && '原条件『' + item.rule + '』。',
        decision.evidence?.length && '对应回执 ' + decision.evidence.join('、') + '。'].filter(Boolean).join(' '),
    }, input.source)
  }
  for (const declaration of round.holds ?? []) {
    if (!declaration.declaration) continue
    const original = versionOf(declaration.goalVersion)
    const adopted = declaration.goal
    const resolution = declaration.resolution
    // A request for a decision without the decision itself is not a source.
    if (!adopted && !resolution) continue
    const subject = adopted ?? original
    const record = adopted ? declaration : resolution!
    const items = new Set(declaration.items ?? [])
    for (const item of subject?.items ?? []) if (declaration.steps.includes(item.step)) items.add(item.id)
    const conditions = subject?.items.filter(row => items.has(row.id)).map(row => row.id + ' ' + row.rule)
    append(record, subject?.specDigest, {
      stages: ['spec'], clauses: [...items], kind: '业务决定', observation: record.reason,
      limits: [subject?.scope, ...conditions ?? [],
        adopted && resolution && '后续决定『' + resolution.reason + '』（' + resolution.actor + '，' + resolution.at + '，' + resolution.source + '）',
      ].filter(Boolean).join(' · '),
    }, record.source)
  }
}

export class LegacyEvidence {
  constructor(private readonly db: DatabaseSync) {}

  initialize(config: Configuration, grant: (account: Account, project: string) => Grant | undefined) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS original_audience(project TEXT PRIMARY KEY REFERENCES projects, payload TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS spec_evidence(spec TEXT PRIMARY KEY REFERENCES specs(id), project TEXT NOT NULL REFERENCES projects, payload TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS job_access(proof TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects, payload TEXT NOT NULL, digest TEXT NOT NULL);
    `)
    // Capture the upper bound even if disposition is deferred. Adding a project
    // member in the future must not extend the audience of old receipts.
    for (const project of config.projects) {
      const audience: Audience = { readers: [], originals: [], workers: [] }
      for (const account of config.accounts) {
        const access = grant(account, project.id)
        if (access?.roles.includes('view')) audience.readers.push(ownerKey(account))
        if (access?.roles.includes('origin')) audience.originals.push(ownerKey(account))
        if (access?.roles.includes('report')) audience.workers.push(ownerKey(account))
      }
      this.db.prepare('INSERT OR IGNORE INTO original_audience VALUES (?,?,?)')
        .run(project.id, JSON.stringify(audience), fingerprint([project.id, audience]))
    }
    for (const project of config.projects) {
      if (!project.retireSpecRecords) continue
      for (const row of this.db.prepare('SELECT id FROM specs WHERE project=?').all(project.id)) {
        this.retire(project.id, String(row.id))
      }
      this.retireMetadata(project.id)
    }
  }

  permits(account: Account, project: string, mode: keyof Audience) {
    const row = this.db.prepare('SELECT payload,digest FROM original_audience WHERE project=?').get(project)
    if (!row) return false
    const scope = JSON.parse(String(row.payload)) as Audience
    assertValid(fingerprint([project, scope]) === row.digest)
    return scope[mode]?.includes(ownerKey(account)) ?? false
  }

  private original(projectId: string, specId: string) {
    const rows = this.db.prepare('SELECT id,active,payload FROM rounds WHERE spec=? ORDER BY seq').all(specId)
    if (!rows.length) return
    const material: TeamMaterial = { projectId, specId, facts: [], artifacts: [] }
    const jobs: JobAccess[] = []
    let safeToRetire = true
    for (const row of rows) {
      const round = JSON.parse(String(row.payload)) as Round
      assertValid(round.projectId === projectId && round.specId === specId && round.id === row.id &&
        Number(round.active) === row.active && Array.isArray(round.reports) && Array.isArray(round.decisions))
      // Free-form reports can be the only remaining description of an
      // observation. Never erase one whose content cannot be classified.
      if (round.reports.some(({ input }) => !input.endpoint && !input.evidence.length &&
          (input.deliveryArtifact || input.handoffOrigin || !progressMarker.test(input.summary.trim())))) safeToRetire = false
      extract(round, material)
      jobs.push(...previousJobAccess(round))
    }
    const links = this.db.prepare('SELECT DISTINCT digest FROM artifact_links WHERE project=? AND spec_id=? ORDER BY digest')
      .all(projectId, specId)
    material.artifacts = links.map(row => digest.parse(row.digest))
    return { material, jobs, safeToRetire }
  }

  private preserved(project: string, spec: string) {
    const row = this.db.prepare('SELECT payload,digest FROM spec_evidence WHERE project=? AND spec=?').get(project, spec)
    if (!row) return
    const material = JSON.parse(String(row.payload)) as TeamMaterial
    assertValid(material.projectId === project && material.specId === spec && fingerprint(material) === row.digest)
    return material
  }

  read(project: string, spec: string) {
    // A still-present original always takes precedence over a partial copy.
    return this.original(project, spec)?.material ?? this.preserved(project, spec)
  }

  job(project: string, spec: string, proof: string) {
    const original = this.original(project, spec)
    if (original) return original.jobs.find(row => row.proof === proof)
    const row = this.db.prepare('SELECT payload,digest FROM job_access WHERE project=? AND proof=?').get(project, proof)
    if (!row) return
    const value = JSON.parse(String(row.payload)) as JobAccess
    assertValid(value.proof === proof && fingerprint([project, spec, value]) === row.digest)
    return value
  }

  private retire(project: string, spec: string) {
    this.db.exec('SAVEPOINT migrate_spec')
    try {
      const prior = this.original(project, spec)
      if (prior) {
        assertValid(prior.safeToRetire)
        const { material, jobs } = prior
        const audience = this.db.prepare('SELECT payload,digest FROM original_audience WHERE project=?').get(project)
        assertValid(audience && fingerprint([project, JSON.parse(String(audience.payload))]) === audience.digest)
        this.db.prepare('INSERT OR IGNORE INTO spec_evidence VALUES (?,?,?,?)')
          .run(spec, project, JSON.stringify(material), fingerprint(material))
        for (const job of jobs) {
          this.db.prepare('INSERT OR IGNORE INTO job_access VALUES (?,?,?,?)')
            .run(job.proof, project, JSON.stringify(job), fingerprint([project, spec, job]))
        }
        const copy = this.preserved(project, spec)
        assertValid(copy && fingerprint(copy) === fingerprint(material))
        // Read through the persisted path only after removing the old rows.
        // Any mismatch rolls the entire per-spec savepoint back, including deletion.
        this.db.prepare('DELETE FROM artifact_links WHERE project=? AND spec_id=?').run(project, spec)
        this.db.prepare('DELETE FROM rounds WHERE spec=?').run(spec)
        assertValid(fingerprint(this.read(project, spec)) === fingerprint(material))
        for (const job of jobs) assertValid(fingerprint(this.job(project, spec, job.proof)) === fingerprint(job))
        const final = this.db.prepare('SELECT payload,digest FROM original_audience WHERE project=?').get(project)
        assertValid(final?.payload === audience.payload && final.digest === audience.digest)
        this.db.prepare('DELETE FROM sources WHERE project=? AND spec=?').run(project, spec)
      }
      this.db.exec('RELEASE migrate_spec')
    } catch {
      this.db.exec('ROLLBACK TO migrate_spec; RELEASE migrate_spec')
      console.warn('团队规格材料未能完整核对，已保护对应原始记录。')
    }
  }

  private retireMetadata(project: string) {
    for (const row of this.db.prepare('SELECT account,operation,payload FROM receipts WHERE project=?').all(project)) {
      try {
        const receipt = receiptSchema.parse(JSON.parse(String(row.payload)))
        if (receipt.actor !== row.account || receipt.operationId !== row.operation) continue
        if (receipt.specId && this.db.prepare('SELECT 1 FROM rounds WHERE spec=?').get(receipt.specId)) continue
        this.db.prepare('DELETE FROM receipts WHERE project=? AND account=? AND operation=?').run(project, row.account, row.operation)
      } catch { /* Preserve grant audit records and unknown receipts with additional content. */ }
    }
    for (const row of this.db.prepare('SELECT source,identity,payload FROM legacy WHERE project=?').all(project)) {
      try {
        oldRoundSchema.parse(JSON.parse(String(row.payload)))
        this.db.prepare('DELETE FROM legacy WHERE project=? AND source=? AND identity=?').run(project, row.source, row.identity)
      } catch { /* Unknown records cannot be safely disposed of. */ }
    }
  }
}
