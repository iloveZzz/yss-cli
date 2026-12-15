import type { Express, Request } from 'express'
import { z } from 'zod'
import { getRoot } from '../../../contexts/spec-governance/index.js'
import { parseAction, resolveGitRepoIdentity } from '../../../contexts/team-forge/index.js'
import { checkProjectAccess } from '../project-access.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { SpecRoutesContext } from '../context.js'

export function registerDiscussionRoutes(app: Express, ctx: SpecRoutesContext) {
  const team = ctx.teamBridge.team
  function verifyDeclaration(value: unknown, specId?: string) {
    if (value == null) return
    const receipt = z.object({ kind: z.literal('declareChange'), specId: z.string().min(1) }).safeParse(value)
    if (!receipt.success || receipt.data.specId !== specId)
      throw new WorkbenchError('CONFLICT', '该团队回执不属于当前规格的变更声明。', 409)
  }
  async function access(request: Request, ids: string[], signal: AbortSignal, mode: 'read' | 'write' | 'adopt' = 'read') {
    if (request.get('x-yss-delegated-by')?.trim()) throw new WorkbenchError('FORBIDDEN', '委托身份不可访问个人草稿。', 403)
    const session = ctx.sessionView(request.get('authorization'))
    if (!session || session.readOnly || (session.kind !== 'owner' && session.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '个人草稿仅在本机工作台中提供。', 403)
    const binding = team.memoryIdentity()
    const projects = team.configured() ? await team.projects() : null
    if (projects && (projects.freshness !== 'online' || projects.value.delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '无法在线核对本人权限，已隐藏个人草稿。', 403)
    const permitted = (permissions: string[]) =>
      permissions.includes('view') && (mode !== 'adopt' || permissions.includes('decide'))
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
        const matches =
          projects?.value.items.filter((p) =>
            bound.length ? bound.includes(p.id) : !!local && p.repositories.includes(local.repo),
          ) ?? []
        const personal = !bound.length && !local
        roots.set(
          root,
          !projects ||
            personal ||
            (matches.length > 0 &&
              matches.every((p) => permitted(p.permissions)) &&
              bound.every((id) => matches.some((p) => p.id === id))),
        )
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
  app.get(
    '/api/spec-discussions',
    ctx.localRead(async (req, signal) => {
      const ids = z
        .array(identifier)
        .max(200)
        .parse(String(req.query.ids ?? '').split(','))
      const allowed = await access(req, ids, signal)
      return { ids: [...allowed].filter(([id, key]) => ctx.specGovernance.discussion(id, key).text).map(([id]) => id) }
    }),
  )
  const changes = '/api/specs/:id/changes'
  for (const url of [changes, changes + '/:operationId'])
    app.get(
      url,
      ctx.localRead(async (req, signal) => {
        const id = identifier.parse(req.params.id)
        const key = (await access(req, [id], signal, 'adopt')).get(id)
        if (!key || ctx.sessionView(req.get('authorization'))?.readOnly)
          throw new WorkbenchError('FORBIDDEN', '未取得本机变更办理权限。', 403)
        if (req.query.team === '1') {
          const op = identifier.parse(req.params.operationId)
          await ctx.specReads.syncTeam(true, signal)
          const progress = ctx.specReads.specRow(id)?.progress
          if (!progress?.teamProjectId || progress.teamFreshness !== 'online')
            throw new WorkbenchError('UNAVAILABLE', '团队项目无法在线核实。', 503)
          if ((await access(req, [id], signal, 'adopt')).get(id) !== key)
            throw new WorkbenchError('FORBIDDEN', '账号已变化。', 403)
          const receipt = await team.receipt(progress.teamProjectId, op)
          verifyDeclaration(receipt, progress.teamSpecId)
          return { operationId: op, team: receipt ? 'received' : 'unconfirmed', receipt }
        }
        return ctx.specGovernance.changeStatus(id, key, identifier.optional().parse(req.params.operationId))
      }),
    )
  for (const preview of [true, false])
    app.post(
      changes + (preview ? '/preview' : ''),
      ctx.localRead(async (req, signal) => {
        const id = identifier.parse(req.params.id)
        const spec = ctx.workbench.spec(id)
        const root = getRoot(ctx.workbench.project(String(spec.projectId)))
        const declaration = req.body?.kind === 'declareChange' ? parseAction(req.body) : null
        const claim = preview || declaration ? null : await ctx.queue.acquireImmediateWrite(root, '办理规格调整')
        try {
          const key = (await access(req, [id], signal, 'adopt')).get(id)
          if (!key || ctx.sessionView(req.get('authorization'))?.readOnly)
            throw new WorkbenchError('FORBIDDEN', '未取得规格采用权限。', 403)
          const current = ctx.workbench.spec(id)
          if (current.projectId !== spec.projectId || root !== getRoot(ctx.workbench.project(String(current.projectId))))
            throw new WorkbenchError('CONCURRENT_CHANGE', '工程归属变化，请重新核对。', 409)
          // Only a separately and explicitly addressed declaration leaves this device.
          // Never forward the local change request, patches, personal drafts or material paths.
          if (declaration?.kind === 'declareChange') {
            await ctx.specReads.syncTeam(true, signal)
            const current = ctx.specReads.specRow(id)?.progress
            if (
              !current?.teamProjectId ||
              current.teamFreshness !== 'online' ||
              current.teamProjectId !== declaration.projectId ||
              (await access(req, [id], signal, 'adopt')).get(id) !== key
            )
              throw new WorkbenchError('FORBIDDEN', '无法在线核实本轮或业务决定权限。', 403)
            const { operationId, projectId } = declaration
            const prior = await team.receipt(projectId, operationId)
            verifyDeclaration(prior, current.teamSpecId)
            if (!prior && current.roundId === declaration.roundId && ['done', 'canceled'].includes(current.status))
              throw new WorkbenchError('CONCURRENT_CHANGE', '原轮已先结束，未纳入本次变化。请保留原业务决定，交由下一轮办理。', 409)
            if (
              !prior &&
              (current.roundId !== declaration.roundId ||
                current.goalVersion !== declaration.goalVersion ||
                current.teamRevision !== declaration.revision)
            )
              throw new WorkbenchError('CONCURRENT_CHANGE', '轮次已变化，请保留决定，按最新范围重新定位。', 409)
            if (preview) return { operationId, team: prior ? 'received' : 'preview', declaration }
            if ((await access(req, [id], signal, 'adopt')).get(id) !== key)
              throw new WorkbenchError('FORBIDDEN', '账号已切换。', 403)
            // The team compares the original hash on replay. A different body cannot reuse a receipt.
            const receipt = await team.action(declaration)
            void ctx.specReads
              .syncTeam(true)
              .then(() => ctx.refreshProjection())
              .catch(() => undefined)
            return { operationId, team: 'received', receipt }
          }
          const receipt = await ctx.specGovernance.specChange(id, key, req.body, preview, async () => {
            if (
              (await access(req, [id], signal, 'adopt')).get(id) !== key ||
              root !== getRoot(ctx.workbench.project(String(ctx.workbench.spec(id).projectId)))
            )
              throw new WorkbenchError('FORBIDDEN', '身份、权限或工程已变化，已保留原办理结果。', 403)
            signal.throwIfAborted()
          })
          if (!preview) ctx.refreshProjection()
          return receipt
        } finally {
          claim?.release()
        }
      }),
    )
  const path = '/api/specs/:id/discussion'
  app.get(
    path,
    ctx.localRead(async (req, signal) => {
      const id = identifier.parse(req.params.id)
      const key = (await access(req, [id], signal)).get(id)
      if (!key) throw new WorkbenchError('FORBIDDEN', '当前身份无权读取个人草稿。', 403)
      return ctx.specGovernance.discussion(id, key)
    }),
  )
  app.post(
    path + '/adoption',
    ctx.localRead(async (req, signal) => {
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
      } finally {
        claim?.release()
      }
    }),
  )
  app.put(path, async (req, res, next) => {
    try {
      const id = identifier.parse(req.params.id)
      const key = (await access(req, [id], new AbortController().signal, 'write')).get(id)
      if (!key) throw new WorkbenchError('FORBIDDEN', '当前身份无权修改个人草稿。', 403)
      res.json(ctx.specGovernance.discussion(id, key, req.body ?? null))
    } catch (error) {
      next(error)
    }
  })
  return async (request: Request, id: string, signal: AbortSignal) => {
    if (!team.configured()) return
    if (!(await access(request, [id], signal, 'adopt')).has(id))
      throw new WorkbenchError('FORBIDDEN', '当前团队账号没有该项目的业务决定权。轮次管理与验收签收分别授权。', 403)
  }
}
