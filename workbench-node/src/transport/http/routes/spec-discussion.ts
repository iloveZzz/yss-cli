import type { Express, Request } from 'express'
import { z } from 'zod'
import { getRoot } from '../../../contexts/spec-governance/index.js'
import { resolveGitRepoIdentity } from '../../../contexts/team-forge/index.js'
import { checkProjectAccess } from '../project-access.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { SpecRoutesContext } from '../context.js'

export function registerDiscussionRoutes(app: Express, ctx: SpecRoutesContext) {
  const team = ctx.teamBridge.team
  async function access(request: Request, ids: string[], signal: AbortSignal, mode: 'read' | 'write' | 'adopt' = 'read') {
    if (request.get('x-yss-delegated-by')?.trim()) throw new WorkbenchError('FORBIDDEN', '委托身份不可访问个人草稿。', 403)
    const session = ctx.sessionView(request.get('authorization'))
    if (!session || (session.kind !== 'owner' && session.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '个人草稿仅在本机工作台中提供。', 403)
    const binding = team.memoryIdentity()
    const projects = team.configured() ? await team.projects() : null
    if (projects && (projects.freshness !== 'online' || projects.value.delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '无法在线核对本人权限，已隐藏个人草稿。', 403)
    const permitted = (permissions: string[]) => permissions.includes('view') && (mode !== 'adopt' || permissions.includes('decide'))
    const allowed = new Map<string, string>()
    const verified = new Map<string, [string, string]>()
    const roots = new Map<string, boolean>()
    const checked = new Set<string>()
    for (const id of ids) {
      const spec = ctx.workbench.spec(id)
      const project = ctx.workbench.project(String(spec.projectId))
      if (!spec.active || !project.active) continue
      const pid = String(spec.projectId)
      if (!checked.has(pid)) {
        await checkProjectAccess(ctx, request, pid, mode === 'read' ? 'read' : 'write')
        checked.add(pid)
      }
      const root = getRoot(project)
      if (!roots.has(root)) {
        const local = projects ? await resolveGitRepoIdentity(root, signal) : null
        const bound = ctx.deliveryRepo.teamIdsForProject(pid)
        const matches = projects?.value.items.filter(p => bound.length ? bound.includes(p.id) : !!local && p.repositories.includes(local.repo)) ?? []
        const personal = !bound.length && !local
        roots.set(root, !projects || personal || (matches.length > 0 && matches.every(p => permitted(p.permissions)) &&
          bound.every(id => matches.some(p => p.id === id))))
      }
      verified.set(id, [pid, root])
      if (roots.get(root)) allowed.set(id, JSON.stringify([binding, projects?.value.accountId ?? null]))
    }
    signal.throwIfAborted()
    if (binding !== team.memoryIdentity()) throw new WorkbenchError('FORBIDDEN', '账号已切换，请刷新。', 403)
    for (const [id, [pid, root]] of verified) {
      const spec = ctx.workbench.spec(id)
      const project = ctx.workbench.project(pid)
      if (!spec.active || !project.active || String(spec.projectId) !== pid || getRoot(project) !== root)
        throw new WorkbenchError('CONCURRENT_CHANGE', '规格或工程归属变化，请重新读取。', 409)
    }
    return allowed
  }
  app.get('/api/spec-discussions', ctx.localRead(async (req, signal) => {
    const ids = z.array(identifier).max(200).parse(String(req.query.ids ?? '').split(','))
    const allowed = await access(req, ids, signal)
    return { ids: [...allowed].filter(([id,key]) => ctx.specGovernance.discussion(id, key).text).map(([id]) => id) }
  }))
  const path = '/api/specs/:id/discussion'
  app.get(path, ctx.localRead(async (req, signal) => {
    const id = identifier.parse(req.params.id)
    const key = (await access(req, [id], signal)).get(id)
    if (!key) throw new WorkbenchError('FORBIDDEN', '当前身份无权读取个人草稿。', 403)
    return ctx.specGovernance.discussion(id, key)
  }))
  app.post(path + '/adoption', ctx.localRead(async (req, signal) => {
    const id = identifier.parse(req.params.id)
    const spec = ctx.workbench.spec(id)
    const root = getRoot(ctx.workbench.project(String(spec.projectId)))
    const claim = req.body?.authorization ? await ctx.queue.acquireImmediateWrite(root, '采用规格补充') : null
    try {
      const key = (await access(req, [id], signal, 'adopt')).get(id)
      if (!key) throw new WorkbenchError('FORBIDDEN', '当前身份无权采用这项补充。', 403)
      const active = ctx.workbench.spec(id)
      if (active.projectId !== spec.projectId || root !== getRoot(ctx.workbench.project(String(active.projectId))))
        throw new WorkbenchError('CONCURRENT_CHANGE', '工程已切换，请重新读取。', 409)
      return ctx.specGovernance.specIncrement(id, key, req.body)
    } finally { claim?.release() }
  }))
  app.put(path, async (req, res, next) => {
    try {
      const id = identifier.parse(req.params.id)
      const key = (await access(req, [id], new AbortController().signal, 'write')).get(id)
      if (!key) throw new WorkbenchError('FORBIDDEN', '当前身份无权修改个人草稿。', 403)
      res.json(ctx.specGovernance.discussion(id, key, req.body ?? null))
    } catch (error) { next(error) }
  })
  return async (request: Request, id: string, signal: AbortSignal) => {
    if (!team.configured()) return
    if (!(await access(request, [id], signal, 'adopt')).has(id))
      throw new WorkbenchError('FORBIDDEN', '当前团队账号没有该项目的业务决定权。轮次管理与验收签收分别授权。', 403)
  }
}
