import { EvidenceReferences, recordFields, versionRecord } from '../../../../protocol/evidence-references.js'
import { z } from 'zod'
import { getRoot, projectFile, readLocal } from '../../../../kernel/app-paths.js'
import { sha256 } from '../../../../protocol.js'
import { evidenceStages, unobserved, excludedClauses, type SpecEvidence, type SpecReader } from '../../../../protocol/spec-reader.js'
import { documentTitle, readClauses, readPrimaryEvidence, readerMetadata } from '../../../spec-governance/index.js'
import { fingerprint, id, type Account, type Configuration, type Grant, type Locator } from '../../domain/team-protocol.js'
import type { LegacyEvidence } from './legacy-evidence.js'

export type TeamSpec = Pick<Locator, 'projectId' | 'source'> & { id: string, title: string }
type Project = Configuration['projects'][number]
type Material = NonNullable<ReturnType<LegacyEvidence['read']>>
type Access = {
  account: Account
  catalog: boolean
  grant: (account: Account, project: string) => Grant | undefined
  config: Configuration
  legacy: LegacyEvidence
  artifact: (digest: string) => string | undefined
}

const text = z.string().trim().min(1).max(16384)
const statement = z.object({
  ...recordFields,
  specId: id, sourcePath: text.optional(), version: text, clauses: z.array(id).max(500).default([]),
  stages: z.array(z.enum(evidenceStages)).min(1).max(8), observation: text,
  scenario: text.optional(), environment: text.optional(), action: text.optional(),
  actor: id.optional(), at: text.optional(), limits: text.optional(), original: text.optional(),
  kind: text.optional(), source: text.optional(),
})

function file(root: string, path: string) {
  const body = readLocal(projectFile(getRoot({ rootPath: root }), path), 2 * 1024 * 1024)
  return new TextDecoder('utf-8', { fatal: true }).decode(body)
}

export function archivedReader(project:Project, spec:string, version:string) {
  const source=project.specSources.find(s=>s.id===spec)
  const ref=source?.versions.find(r=>r.version===version || r.sha256===version)
  if (!source?.root || source.source.kind!=='file' || !ref) return
  const text=file(source.root,ref.path)
  if (sha256(text)!==(ref.sha256 ?? ref.version)) return
  return { specId:spec,projectId:project.id,sourcePath:source.source.path,title:source.title,
    version,text,...readClauses(text),evidence:[],notices:[] }
}

function permitted(access: Access, project: string, origin = false) {
  const grant = access.grant(access.account, project)
  return grant?.roles.includes('view') && (!origin || grant.roles.includes('origin'))
}

function oldOrigin(access: Access, project: string) {
  return permitted(access, project, true) && access.legacy.permits(access.account, project, 'originals')
}

function restricted(fact: SpecEvidence, message: string): SpecEvidence {
  return { ...fact, limits: [fact.limits, message].filter(Boolean).join(' ') }
}

function oldFact(row: Material['facts'][number], projectId: string, access: Access): SpecEvidence {
  const owner = row.originProjectId ?? projectId
  let fact = row.fact
  const original: string[] = []
  if (oldOrigin(access, owner)) {
    original.push(row.reference)
    if (row.originalUrl) {
      const url = new URL(row.originalUrl)
      const project = access.config.projects.find(value => value.id === owner)
      if (url.protocol === 'https:' || url.protocol === 'http:' && project?.httpOriginalOrigins.includes(url.origin)) {
        original.push(row.originalUrl)
      }
      fact = restricted(fact, '外部链接有效性未核实，仅引用原回执记载。')
    }
  } else fact = restricted(fact, '原件限获授权成员查阅。')
  if (row.managedArtifacts?.length) {
    if (oldOrigin(access, projectId)) {
      for (const digest of row.managedArtifacts) {
        const body = access.artifact(digest)
        if (body !== undefined) original.push(body)
        else fact = restricted(fact, '受控原件不可读，仅引用原回执记载。')
      }
    } else fact = restricted(fact, '受控原件限获授权成员查阅。')
  }
  return original.length ? { ...fact, original: original.join('\n\n') } : fact
}

function readExports(reader: SpecReader, project: Project, access: Access) {
  const links = new EvidenceReferences()
  for (const source of project.evidenceSources) {
    if (source.specId !== reader.specId || !permitted(access, source.originProjectId) ||
        source.readers && (!source.readers.includes(access.account.id) ||
          access.account.delegatedBy && !source.readers.includes(access.account.delegatedBy))) continue
    const original = !access.catalog && permitted(access, source.originProjectId, true)
    try {
      const content: unknown = JSON.parse(file(source.root, source.path))
      for (const raw of Array.isArray(content) ? content : [content]) {
        const parsed = statement.safeParse(raw)
        if (!parsed.success) continue
        const { specId, sourcePath, scenario, actor, kind, recordId, references, ...row } = parsed.data
        if (specId !== reader.specId || sourcePath && sourcePath !== reader.sourcePath ||
          !row.clauses.length && !scenario && !versionRecord(row.stages, kind) || source.actor && actor && actor !== source.actor) continue
        // Only an operator-designated human source can attest to a business
        // decision or a sign-off. The file cannot appoint its own signer.
        const signer = access.config.accounts.find(a => a.id === source.actor && !a.delegatedBy)
        const grant = signer && access.grant(signer, project.id)
        const opinion = kind === 'acceptance' || kind === '验收人意见'
        const decision = kind === 'decision' || kind === '业务决定'
        const authorized = opinion ? grant?.roles.includes('accept') && !!row.clauses.length &&
          (!grant.acceptance || row.clauses.every(c => grant.acceptance!.includes(c))) :
          decision && grant?.roles.includes('decide')
        const label = authorized ? (opinion ? '验收人意见' : '业务决定') :
          opinion || decision ? '普通意见' : kind && ['实测', '复验', '联调', '模拟', 'CI', '原型', '静态参考图', '交互演示', '报告', '建议', '反馈', '提交', '改动', '发送凭据', '接收回执', '发布记录', '部署', '交付回执'].includes(kind) ? kind : '原工程记录'
        const { stages: _stages, clauses: _clauses, ...identity } = parsed.data
        const omitted = excludedClauses([scenario, row.observation, row.limits].join(' '))
        const stages = row.stages.filter(s => s !== 'verification' || !unobserved(row.observation))
        const fact: SpecEvidence = {
          id: fingerprint([reader.specId, source.originProjectId, source.repository, source.path, identity]),
          stages: stages.length ? [...new Set(stages)] : ['spec'], observation: row.observation,
          clauses: [...new Set(row.clauses)].filter(id => !omitted.has(id)),
          source: original ? source.repository + ' · ' + source.path : '获准共享的工程记录',
          jobId: original ? /^Bot 作业 ([a-zA-Z0-9_.:-]+)$/.exec(row.source??'')?.[1] : undefined,
          title: original ? row.title : undefined, target: original ? row.target : undefined, version: row.version, actor: source.actor ?? actor, at: row.at, kind: label,
          limits: row.limits, environment: row.environment, action: original ? row.action : undefined, scenario: original ? scenario : undefined,
          original: original ? row.original ?? JSON.stringify({ ...parsed.data, references: undefined }, null, 2) : undefined,
        }
        const visible = original ? fact : restricted(fact, '仅获准查看摘录。')
        links.add(visible, source.originProjectId, recordId, references)
        reader.evidence.push(visible)
      }
    } catch {
      reader.notices.push(original ? '交付来源暂不可读 · ' + source.path : '获准共享的交付来源暂不可读。')
    }
  }
  links.resolve()
}

export function teamReader(spec: TeamSpec, project: Project, access: Access): SpecReader {
  const primary = project.specSources.find(item => item.id === spec.id)
  const reader: SpecReader = {
    specId: spec.id, title: spec.title, projectId: project.id, projectName: project.title,
    sourcePath: spec.source.kind === 'file' ? spec.source.path : undefined,
    frs: [], acs: [], evidence: [], notices: [],
  }
  if (primary?.root && reader.sourcePath) {
    try {
      const body = file(primary.root, reader.sourcePath)
      reader.text = body
      reader.version = sha256(body)
      reader.title = documentTitle(body) || spec.title
      Object.assign(reader, readClauses(body))
      reader.evidence.push({ id: 'text:' + reader.version, stages: ['spec'], clauses: [], source: reader.sourcePath,
        observation: reader.title, kind: '规格正文', version: reader.version })
      if (!access.catalog) {
        if (permitted(access, project.id, true)) {
          reader.mentions = []
          reader.mentionCoverage = 'complete'
        }
        readPrimaryEvidence(reader)
      }
      try {
        if (/<!--\s*yss-spec/.test(body) && !readerMetadata(body)) throw new Error()
      } catch { reader.notices.push('规格元数据无法完整读取，正文仍可阅读。') }
    } catch { reader.notices.push('主规格原文暂不可读。') }
  }
  const legacyIds = new Set<string>()
  try {
    if (access.legacy.permits(access.account, project.id, 'readers')) {
      const material = access.legacy.read(project.id, spec.id)
      if (material) {
        if (reader.text === undefined && material.acceptance) {
          reader.acs = material.acceptance.acs
          reader.version = material.acceptance.version
          reader.notices.push('仅有团队共享的验收内容，未取得主文件。')
        }
        for (const row of material.facts) {
          reader.evidence.push(access.catalog ? row.fact : oldFact(row, project.id, access))
          legacyIds.add(row.fact.id)
        }
      }
    }
  } catch { reader.notices.push('部分获准的原始依据暂时无法核实。') }
  if (reader.text === undefined && !reader.notices.length) reader.notices.push('主规格原文暂不可读。')
  readExports(reader, project, access)
  if (access.catalog) return reader
  const unique = new Map<string, SpecEvidence>()
  for (const fact of reader.evidence) {
    const prior = unique.get(fact.id)
    if (prior) {
      prior.clauses = [...new Set([...prior.clauses, ...fact.clauses])]
      prior.stages = [...new Set([...prior.stages, ...fact.stages])]
      continue
    }
    unique.set(fact.id, fact)
    // Resolve a past document solely through the trusted configuration and
    // verify the bytes. Do not substitute the latest document if it changed.
    if (!fact.version || fact.version === reader.version || !primary?.root ||
        !permitted(access, project.id, true) || legacyIds.has(fact.id) && !oldOrigin(access, project.id)) continue
    const historical = primary.versions.find(item => item.version === fact.version)
    if (!historical) continue
    try {
      const body = file(primary.root, historical.path)
      if (sha256(body) !== (historical.sha256 ?? historical.version)) throw new Error()
      unique.set(fact.id, { ...fact, original: [fact.original, '原版规格 ' + historical.version, body].filter(Boolean).join('\n\n') })
    } catch { unique.set(fact.id, restricted(fact, '原版规格不可读或摘要不符。')) }
  }
  reader.evidence = [...unique.values()]
  return reader
}
