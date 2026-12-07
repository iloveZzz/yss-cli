import type { Express } from 'express'
import { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import { localIdentity } from '../../../team/local-source.js'
import { TeamDevice, pendingQuery, saveReportQuery, submitQuery } from '../../../team/device.js'
import { id, locator, parseAction, type OldRound } from '../../../team/protocol.js'
import type { ServerContext } from '../context.js'

const localQuery = wireObject({ project: id.optional() })
const listQuery = wireObject({ q: z.string().max(300).default(''), project: id.optional() })
const detailQuery = wireObject({ round: id.optional() })
export function registerTeamRoutes(app: Express, ctx: ServerContext) {
  const team = new TeamDevice(ctx.store.directory)
  const read: ServerContext['localRead'] = handler => ctx.localRead(async (request, signal) => {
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
    const local = await localIdentity(ctx.workbench, id.parse(req.params.id), signal)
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
    const local = await localIdentity(ctx.workbench, id.parse(req.params.id), signal)
    const input = parseAction(req.body)
    if (input.kind !== 'open' || !local.active || !local.specDigest || local.specDigest !== input.goal.specDigest ||
      JSON.stringify(input.source) !== JSON.stringify(local.source)) {
      throw new WorkbenchError('CONFLICT', '本机材料或来源已改变，请重新核对开轮输入。', 409)
    }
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
    return team.action({ ...input, sourceDigest: local.sourceDigest })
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
  app.post('/api/team/report/submit', read(req => {
    const { spec, project, operation } = submitQuery.parse(req.body)
    return team.submit(spec, project, operation)
  }))
  app.post('/api/team/actions', read(req => {
    const action = parseAction(req.body)
    if (action.kind !== 'bindWork') workbenchOnly(req.get('authorization'))
    return team.action(action)
  }))
  app.post('/api/team/legacy', read(req => {
    workbenchOnly(req.get('authorization'))
    return team.legacy(req.body)
  }))
}

