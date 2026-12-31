import { EvidenceReferences } from '../../../protocol/evidence-references.js'
import type { Request, Express } from 'express'
import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { matchesReaderText, type ClauseIssue, type SpecReader } from '../../../protocol/spec-reader.js'
import { deliveryFiles, getRoot, localReader, readDecisionSource } from '../../../contexts/spec-governance/index.js'
import type { SpecRoutesContext } from '../context.js'
import { checkProjectAccess } from '../project-access.js'

const search = z.object({
  dimension: z.enum(['fr', 'ac']).default('ac'), q: z.string().max(1024).default(''),
  projectIds: z.array(identifier).default([]), specIds: z.array(identifier).default([]),
  activity: z.enum(['active','inactive','all']).default('active'), includePureTeam: z.boolean().default(false),
  limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0),
})

const absent = () => new WorkbenchError('NOT_FOUND', '找不到可读的规格。', 404)
type ReadContext = Pick<SpecRoutesContext, 'workbench' | 'teamBridge' | 'deliveryRepo' | 'health' | 'assertActive' | 'sessionView'>

export async function readableProjects(ctx: ReadContext, req: Request) {
  const binding = ctx.teamBridge.team.memoryIdentity()
  const ids = new Set<string>()
  const onlySpec = ctx.sessionView(req.get('authorization'))?.specId
  const owner = onlySpec && ctx.workbench.store.find('specs', onlySpec)?.projectId
  for (const project of ctx.workbench.store.rows('projects')) {
    if (onlySpec && owner !== project.id) continue
    const id = String(project.id)
    try {
      await checkProjectAccess(ctx, req, id, 'read')
      ids.add(id)
    } catch { /* Omit existence, including from totals. */ }
  }
  ctx.assertActive()
  if (binding !== ctx.teamBridge.team.memoryIdentity()) throw absent()
  return ids
}

export async function requireSpec(ctx: ReadContext, req: Request, id: string) {
  const spec = ctx.workbench.store.find('specs', id)
  const session = ctx.sessionView(req.get('authorization'))
  if (!spec?.active || session?.specId && session.specId !== id) throw absent()
  const project = ctx.workbench.store.find('projects', String(spec.projectId))
  if (!project?.active) throw absent()
  try { await checkProjectAccess(ctx, req, String(spec.projectId), 'read') } catch { throw absent() }
  if (ctx.workbench.spec(id).projectId !== spec.projectId || !ctx.workbench.spec(id).active ||
      ctx.workbench.project(String(project.id)).rootPath !== project.rootPath) throw absent()
  return { spec, project }
}

function clauses(view: SpecReader) {
  const { specId, projectId, projectName, title, sourcePath, version, frs, acs, issues, notices } = view
  return { specId, projectId, projectName, title, sourcePath, version, frs, acs, issues, notices }
}

async function reader(ctx: SpecRoutesContext, req: Request, signal: AbortSignal) {
  const id = identifier.parse(req.params.id)
  const { project, spec } = await requireSpec(ctx, req, id)
  const team = ctx.teamBridge.team
  const binding = team.memoryIdentity()
  const projects = await readableProjects(ctx, req)
  if (!projects.has(String(spec.projectId))) throw absent()
  const session = ctx.sessionView(req.get('authorization'))
  const local = !session?.specId && !session?.jobId && !req.get('x-yss-delegated-by')
  const active = new Set([...projects].filter(pid => ctx.workbench.store.find('projects', pid)?.active && (local || pid === spec.projectId)))
  const links = new EvidenceReferences()
  const interactionOnly = session?.readOnly ?? true
  const view = localReader(ctx.workbench, id, active, true, links, interactionOnly)
  for (const p of ctx.workbench.store.rows('projects')) {
    if (p.active && projects.has(String(p.id)) && (p.id === spec.projectId || local)) deliveryFiles(view, p, links)
  }
  if (local) {
    if (session && !session.readOnly && !req.get('x-yss-allowed-projects') && (session.kind === 'owner' || session.kind === 'local')) {
      try {
        for (const observation of ctx.botRounds.observations(view,active)) {
          delete observation.original
          view.evidence.push(observation)
        }
      }
      catch { view.notices.push('本机 Bot 原始记录暂时无法核实。') }
    }
    const outcomes = { passed: '通过', failed: '失败', notRun: '未运行', unverified: '未核实' }
    for (const task of ctx.deliveryRepo.listLocalDeliveriesForSpec(id, active)) {
      for (const proof of task.evidences) {
        view.evidence.push({
          id: (proof.hasBasis ? 'test:' : 'observation:') + proof.id, kind: '本机观察', stages: [proof.outcome === 'notRun' || proof.outcome === 'unverified' ? 'spec' : 'verification'],
          version: task.sourceVersion, clauses: [proof.itemId], source: '本机记录 ' + proof.id + ' · ' + task.ref.id,
          observation: [outcomes[proof.outcome], proof.observation].filter(Boolean).join(' · '),
          action: proof.method, actor: proof.actor, at: proof.at,
          environment: [proof.environment, task.ref.digest].filter(Boolean).join(' · '),
          limits: !proof.hasBasis || !proof.kind ? '只列出原记录的结论，受测条件或原件无法完整核实。' : undefined,
        })
      }
      for (const receipt of task.receipts) {
        view.evidence.push({
          id: 'receipt:' + receipt.id, stages: ['verification'], kind: '本机验收回执',
          clauses: receipt.items, version: receipt.version, actor: receipt.operator, at: receipt.at,
          source: '原回执 ' + receipt.id + ' · ' + task.ref.id, environment: task.ref.digest,
          observation: [receipt.passed ? '原回执通过' : '原回执退回', receipt.reason].filter(Boolean).join(' · '),
          limits: task.verified ? undefined : '原受测组合暂时无法核实。',
        })
      }
    }
  }
  if (team.configured() && local && !req.get('x-yss-allowed-projects')) {
    try {
      const remote = await team.forLocalSpec(getRoot(project), String(spec.sourcePath), signal)
      view.evidence.push(...remote.evidence)
      view.notices.push(...remote.notices)
    } catch { view.notices.push('团队来源暂时不可读，仅列出当前可查的材料。') }
  }
  links.resolve()
  signal.throwIfAborted()
  if (binding !== team.memoryIdentity()) throw absent()
  // Rebuild from local sources if access narrowed while awaiting another project.
  // Do not return old counts, historical excerpts or links from a revoked origin.
  const fresh = team.configured() ? await readableProjects(ctx, req) : projects
  const current = await requireSpec(ctx, req, id)
  signal.throwIfAborted()
  if (!fresh.has(String(spec.projectId)) || binding !== team.memoryIdentity() || current.spec.projectId !== spec.projectId ||
      current.spec.sourcePath !== spec.sourcePath || current.project.rootPath !== project.rootPath) throw absent()
  if ([...active].some(pid => !fresh.has(pid) || !ctx.workbench.store.find('projects', pid)?.active)) {
    const localOnly = localReader(ctx.workbench, id, new Set([String(spec.projectId)]), true, new EvidenceReferences(), interactionOnly)
    localOnly.notices.push('来源权限发生变化，已重新读取本工程原文。')
    return localOnly
  }
  const unique = new Map<string, (typeof view.evidence)[number]>()
  // A summary may withhold the very fields that distinguish two originals.
  // Keep the source-issued identity across personal and team projections.
  for (const item of view.evidence) {
    const prior = unique.get(item.id)
    if (!prior) {
      unique.set(item.id, item)
      continue
    }
    prior.stages = [...new Set([...prior.stages, ...item.stages])]
    prior.clauses = [...new Set([...prior.clauses, ...item.clauses])]
    if (item.related) prior.related = [...new Set([...(prior.related ?? []), ...item.related])]
  }
  view.evidence = [...unique.values()]
  return view
}

export function registerReader(app: Express, ctx: SpecRoutesContext) {
  app.get('/api/specs/:id/reader', ctx.localRead((request, signal) => reader(ctx, request, signal)))
  app.get('/api/specs/:id/reader/original/:fact', ctx.localRead(async req => {
    const id = identifier.parse(req.params.id)
    await requireSpec(ctx, req, id)
    const fact = String(req.params.fact)
    if (fact.startsWith('bot:')) {
      const session = ctx.sessionView(req.get('authorization'))
      if (!session || session.readOnly || session.specId || session.jobId ||
          !['owner','local'].includes(session.kind) || req.get('x-yss-delegated-by') || req.get('x-yss-allowed-projects')) throw absent()
      const projects = await readableProjects(ctx, req)
      await requireSpec(ctx,req,id)
      const active = new Set([...projects].filter(pid => ctx.workbench.store.find('projects',pid)?.active))
      const view = localReader(ctx.workbench,id,active,false)
      const row = ctx.botRounds.observations(view,active).find(r => r.id === fact)
      if (!row?.original) throw absent()
      return {text:row.original,version:row.version}
    }
    if (fact.startsWith('test:')) {
      const session = ctx.sessionView(req.get('authorization'))
      if (session?.specId || session?.jobId || req.get('x-yss-delegated-by')) throw absent()
      const projects = await readableProjects(ctx, req)
      await requireSpec(ctx, req, id)
      const active = new Set([...projects].filter(pid => ctx.workbench.store.find('projects', pid)?.active))
      for (const task of ctx.deliveryRepo.listLocalDeliveriesForSpec(id, active)) {
        const item = task.evidences.find(e => e.hasBasis && 'test:' + e.id === fact)
        if (!item) continue
        const basis = ctx.deliveryRepo.readEvidenceBasisText(item.id, task.ref)
        if (basis) return { text: basis.text, version: task.sourceVersion }
        throw new WorkbenchError('NOT_FOUND', '原记录仍在，原件已不可核实。', 404)
      }
      throw absent()
    }
    const result = readDecisionSource(ctx.workbench, id, fact)
    if (!result) throw new WorkbenchError('NOT_FOUND', '此版本原件不可读，未替换为当前正文。', 404)
    return result
  }))
  app.get('/api/specs/:id/clauses', ctx.localRead(async req => {
    const id = identifier.parse(req.params.id)
    await requireSpec(ctx, req, id)
    return clauses(localReader(ctx.workbench, id, new Set(), false))
  }))
  app.get('/api/team/specs/:id/clauses', ctx.localRead(async req => {
    const session = ctx.sessionView(req.get('authorization'))
    if (session?.specId || session?.jobId || req.get('x-yss-allowed-projects') || req.get('x-yss-delegated-by')) throw absent()
    const record = await ctx.teamBridge.team.detail(String(req.params.id))
    if (record.freshness !== 'online' || !record.value.reader) throw absent()
    return clauses(record.value.reader)
  }))
  async function query(req: Request, signal: AbortSignal) {
    const raw = req.method === 'GET' ? {
      ...req.query,
      limit: req.query.limit === undefined ? undefined : Number(req.query.limit),
      offset: Number(req.query.offset ?? 0),
      projectIds: String(req.query.projectIds ?? '').split(',').filter(Boolean),
      specIds: String(req.query.specIds ?? '').split(',').filter(Boolean),
      includePureTeam: ['true', '1'].includes(String(req.query.includePureTeam)),
    } : req.body
    const { dimension, q, specIds, projectIds, activity, offset, limit, includePureTeam } = search.parse(raw)
    const identity = ctx.teamBridge.team.memoryIdentity()
    const allowed = await readableProjects(ctx, req)
    const needle = q.trim().toLowerCase()
    const rows: Array<{ id: string; key: string; kind: string; specId: string | null; teamSpecId: string | null
      projectName: string; projectId?: string; specTitle: string; specVersion?: string; title: string; summary: string }> = []
    const session = ctx.sessionView(req.get('authorization'))
    const notices: string[] = []
    let omitted = 0
    const add = (v: SpecReader, team: boolean) => {
      if ((projectIds.length && !projectIds.includes(v.projectId ?? '')) || (specIds.length && !specIds.includes(v.specId))) return
      const extra = new Map<string, ClauseIssue[]>()
      for (const issue of v.issues ?? []) {
        if (issue.dimension !== dimension) continue
        if (!issue.clauseId && (issue.kind === 'malformedAc' || issue.kind === 'malformedFr')) {
          if (needle && !matchesReaderText([issue.message, issue.excerpt, v.title].join(' '), needle)) continue
          if (++omitted <= 3) notices.push('《' + v.title.slice(0, 80) + '》第 ' + issue.line + ' 行，' + issue.message)
          continue
        }
        if (!needle || !issue.clauseId) continue
        const lines = extra.get(issue.clauseId) ?? []
        if (matchesReaderText([issue.message, issue.excerpt].join(' '), needle)) lines.push(issue)
        extra.set(issue.clauseId, lines)
      }
      for (const part of dimension === 'fr' ? v.frs : v.acs) {
        const matches = extra.get(part.id)
        if (needle && !matches?.length && !matchesReaderText([part.id, part.title, part.summary, v.title].join(' '), needle)) continue
        rows.push({ ...part, ...(matches?.length ? { issues: matches } : {}), kind: dimension, key: [team ? 'team' : 'local', v.specId, part.id].join(':'),
          specId: team ? null : v.specId, teamSpecId: team ? v.specId : null,
          projectName: v.projectName || '', projectId: v.projectId, specTitle: v.title, specVersion: v.version })
      }
    }
    for (const spec of ctx.workbench.store.rows('specs')) {
      if (!allowed.has(String(spec.projectId)) || !ctx.workbench.project(String(spec.projectId)).active ||
          (session?.specId && session.specId !== spec.id) || (activity !== 'all' && !!spec.active !== (activity === 'active'))) continue
      signal.throwIfAborted()
      add(localReader(ctx.workbench, String(spec.id), allowed, false), false)
    }
    if (includePureTeam && !session?.specId && !session?.jobId && !req.get('x-yss-delegated-by') && ctx.teamBridge.team.configured() && !req.get('x-yss-allowed-projects')) {
      try { for (const item of await ctx.teamBridge.team.clauses(q)) add(item, true) }
      catch { notices.push('团队来源暂时无法读取。') }
    }
    signal.throwIfAborted()
    if (includePureTeam) {
      const fresh = await readableProjects(ctx, req)
      if (identity !== ctx.teamBridge.team.memoryIdentity() || [...allowed].some(pid => !fresh.has(pid))) throw absent()
    }
    if (omitted > 3) notices.push('另有 ' + (omitted - 3) + ' 行疑似编号未计入，请到对应规格核对。')
    rows.sort((a,b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || a.key.localeCompare(b.key))
    return { dimension, items: rows.slice(offset, offset + limit), offset, limit,
      total: rows.length, hasMore: offset + limit < rows.length, readAt: new Date().toISOString(), notices }
  }
  app.get('/api/clauses', ctx.localRead(query))
  app.post('/api/clauses/query', ctx.localRead(query))
}
