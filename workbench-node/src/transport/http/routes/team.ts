import type { Express } from 'express'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import {
  digest as digestSchema,
  id,
  localIdentity,
  locator,
  parseAction,
  pendingQuery,
  saveReportQuery,
  submitQuery,
  type OldRound,
} from '../../../contexts/team-forge/index.js'
import type { TeamRoutesContext } from '../context.js'

const localQuery = wireObject({ project: id.optional() })
const listQuery = wireObject({ q: z.string().max(300).default(''), project: id.optional() })
const detailQuery = wireObject({ round: id.optional() })
const artifactQuery = wireObject({ format: z.enum(['raw', 'text', 'json']).optional() })
const draftPreviewBody = wireObject({
  includePatch: z.boolean().optional(),
  excludedLogIds: z.array(z.string().min(1).max(128)).max(64).optional(),
})
export function registerTeamRoutes(app: Express, ctx: TeamRoutesContext) {
  const team = ctx.teamBridge.team
  const read: TeamRoutesContext['localRead'] = handler => ctx.localRead(async (request, signal) => {
    try {
      return await handler(request, signal)
    } catch (cause) {
      // Team account authentication is independent of the browser's loopback session.
      if (cause instanceof WorkbenchError && cause.status === 401) {
        throw new WorkbenchError('TEAM_AUTH_REQUIRED', cause.message, 403)
      }
      throw cause
    }
  })
  const dsh = (auth: string | undefined) => ctx.sessionView(auth)?.kind === 'dsh'
  const workbenchOnly = (auth: string | undefined) => {
    if (dsh(auth)) throw new WorkbenchError('FORBIDDEN', '请从规格详情的工作台入口办理此操作。', 403)
  }
  const notifyTeamChange = async <T>(operation: Promise<T>) => {
    const result = await operation
    // A projection outage must not turn an accepted action into a failed submission.
    void ctx.specReads.syncTeam(true).then(()=>ctx.refreshProjection()).catch(()=>undefined)
    return result
  }
  app.get('/api/team/config', (_req, res) => res.json({ configured: team.configured() }))
  app.get('/api/team/projects', read(() => team.projects()))
  app.get('/api/team/specs', read(req => {
    const { q, project } = listQuery.parse(req.query)
    return team.list(q, project)
  }))
  app.get('/api/team/specs/:id', read(req =>
    team.detail(id.parse(req.params.id), detailQuery.parse(req.query).round)))
  app.get('/api/team/local/:id', read(async (req, signal) => {
    if (!team.configured()) return { configured: false }
    const { project } = localQuery.parse(req.query)
    const local = await localIdentity(ctx.workbench, id.parse(req.params.id), signal, {
      specGovernance: ctx.specGovernance,
      listActiveDeliveries: sid => ctx.teamBridge.listActiveDeliveryCandidatesForSpec(sid),
    })
    const access = await team.projects()
    const projects = access.value.items.filter(item => item.repositories.includes(local.source.repository))
    const selected = projects.find(item => item.id === project) ?? (!project && projects.length === 1 ? projects[0] : undefined)
    if (project && !selected) throw new WorkbenchError('NOT_FOUND', '团队项目与当前账号或规格来源不匹配。', 404)
    if (!selected) return { configured: true, accountId: access.value.accountId, projects, local }
    const { source, title, specDigest, sourceDigest } = local
    const result = await team.locate({ projectId: selected.id, source, title, specDigest, sourceDigest })
    return { configured: true, projects, projectId: selected.id, local, ...result }
  }))
  app.post('/api/team/local/:id/open', read(async (req, signal) => {
    workbenchOnly(req.get('authorization'))
    const local = await localIdentity(ctx.workbench, id.parse(req.params.id), signal, {
      specGovernance: ctx.specGovernance,
      listActiveDeliveries: sid => ctx.teamBridge.listActiveDeliveryCandidatesForSpec(sid),
    })
    const input = parseAction(req.body)
    if (input.kind !== 'open' || !local.active || !local.specDigest || local.specDigest !== input.goal.specDigest ||
      JSON.stringify(input.source) !== JSON.stringify(local.source)) {
      throw new WorkbenchError('CONFLICT', '本机材料或来源已改变，请重新核对开轮输入。', 409)
    }
    // Coverage comes from the server's current read of the adopted source, not from the form.
    const missing = local.clauses.filter(clause => !input.goal.items.some(row =>
      row.id === clause.id && row.rule.trim() === clause.rule.trim() && row.required))
    if (missing.length) throw new WorkbenchError('CONFLICT',
      '开轮输入缺少已采用的完整验收条件，请重新核对：' + missing.map(row=>row.id).join('、'), 409)
    for(const item of input.goal.items) {
      const source=local.clauses.find(c=>c.id===item.id)
      if(source) Object.assign(item,{conditionDigest:source.conditionDigest,frRefs:source.frRefs})
    }
    input.goal.coverage = local.coverage
    if (local.oldCandidates.length) {
      // Recheck that each local candidate has an explicit, shared disposition. Old data remains owned by its entry point.
      const result = await team.locate({ projectId: input.projectId, source: local.source, title: local.title, specDigest: local.specDigest })
      if (result.freshness !== 'online') throw new WorkbenchError('UNAVAILABLE', '团队共享服务尚未刷新。', 503)
      const record = result.value as { legacy?: OldRound[] }
      for (const old of local.oldCandidates) {
        if (!record.legacy?.some(row => row.kind === old.kind && row.id === old.id &&
          (row.state === 'ended' || row.state === 'active' && row.coverage !== 'unknown'))) {
          throw new WorkbenchError('CONFLICT', '请在原入口核对本机发现的旧轮，并保存可共享的处置依据。', 409)
        }
      }
    }
    return notifyTeamChange(team.action({ ...input, sourceDigest: local.sourceDigest }))
  }))
  app.post('/api/team/locate', read(req => team.locate(locator.parse(req.body))))
  app.get('/api/team/pending', read(req => {
    const { spec, project } = pendingQuery.parse(req.query)
    return team.pending(spec, project)
  }))
  app.get('/api/team/receipts/:project/:operation', read(req =>
    team.receipt(id.parse(req.params.project), id.parse(req.params.operation))))
  app.post('/api/team/report/save', read(req => {
    const { spec, action } = saveReportQuery.parse(req.body)
    return team.saveReport(spec, action)
  }))
  app.post('/api/team/report/submit', read(async req => {
    const { spec, project, operation } = submitQuery.parse(req.body)
    return notifyTeamChange(team.submit(spec, project, operation))
  }))
  app.post('/api/team/report/abandon', read(req => {
    const { spec, project, operation } = submitQuery.parse(req.body)
    return team.abandonPending(spec, project, operation)
  }))
  app.post('/api/team/report/historical', read(req => {
    const { spec, project, operation } = submitQuery.parse(req.body)
    return team.convertPendingToHistoricalObservation(spec, project, operation)
  }))
  app.get('/api/team/projects/:project/artifacts/:digest', read(async req => {
    const project = id.parse(req.params.project)
    const artifactDigest = digestSchema.parse(req.params.digest)
    const { format } = artifactQuery.parse(req.query)
    const result = await team.downloadArtifact(project, artifactDigest)
    if (format === 'text' || format === 'json') {
      return {
        digest: result.digest,
        kind: result.kind,
        byteLength: result.byteLength,
        text: result.body.toString('utf8'),
      }
    }
    return result.body
  }))
  app.post('/api/team/deliveries/:id/rebind', read(req =>
    ctx.teamBridge.rebindTeamGoal(opaqueId.parse(req.params.id))))
  app.post('/api/team/deliveries/:id/exit-readonly', read(async req =>
    ctx.teamBridge.exitTeamToReadOnly(opaqueId.parse(req.params.id))))
  app.post('/api/team/deliveries/:id/frozen/:version/draft', read(async req => {
    const body = draftPreviewBody.parse(req.body ?? {})
    const { preview } = await ctx.teamBridge.previewTeamReportDraft(
      opaqueId.parse(req.params.id),
      opaqueId.parse(req.params.version),
      body,
    )
    return preview
  }))
  app.post('/api/team/deliveries/:id/frozen/:version/submit', read(req =>
    notifyTeamChange(ctx.teamBridge.submitTeamReportDraft(
      opaqueId.parse(req.params.id),
      opaqueId.parse(req.params.version),
      req.body ?? {},
    ))))
  app.post('/api/team/local/:id/return-draft', read(req =>
    ctx.teamBridge.draftFromTeamReturn(opaqueId.parse(req.params.id), req.body)))
  app.post('/api/team/handoff', read(req =>
    ctx.teamBridge.initCrossMemberHandoff(req.body)))
  app.post('/api/team/actions', read(req => {
    const action = parseAction(req.body)
    if (action.kind !== 'bindWork') workbenchOnly(req.get('authorization'))
    return notifyTeamChange(team.action(action))
  }))
  app.post('/api/team/legacy', read(req => {
    workbenchOnly(req.get('authorization'))
    return notifyTeamChange(team.legacy(req.body))
  }))
}

