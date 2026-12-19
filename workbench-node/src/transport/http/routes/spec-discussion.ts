import type { Express, Request } from 'express'
import { getRoot } from '../../../contexts/spec-governance/index.js'
import { resolveGitRepoIdentity } from '../../../contexts/team-forge/index.js'
import { checkProjectAccess } from '../project-access.js'
import { WorkbenchError } from '../../../protocol.js'
import type { SpecRoutesContext } from '../context.js'

export function registerDiscussionRoutes(app: Express, ctx: SpecRoutesContext) {
  const team = ctx.teamBridge.team
  async function access(request: Request, ids: string[], signal: AbortSignal) {
    if (request.get('x-yss-delegated-by')?.trim()) throw new WorkbenchError('FORBIDDEN', '委托身份不可访问个人草稿。', 403)
    const session = ctx.sessionView(request.get('authorization'))
    if (!session || session.specId || session.jobId || session.readOnly || (session.kind !== 'owner' && session.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '个人草稿仅在本机工作台中提供。', 403)
    const binding = team.memoryIdentity()
    const projects = team.configured() ? await team.projects() : null
    if (projects && (projects.freshness !== 'online' || projects.value.delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '无法在线核对本人权限，已隐藏个人草稿。', 403)
    const permitted = (permissions: string[]) =>
      permissions.includes('view')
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
        try { await checkProjectAccess(ctx, request, pid, 'read') } catch { continue }
        checked.add(pid)
      }
      // An unplugged or moved repository cannot establish ownership. Skip only
      // that source and leave all notes intact for a later retry.
      let root: string
      try { root = getRoot(project) } catch { continue }
      if (!roots.has(root)) {
        const local = projects ? await resolveGitRepoIdentity(root, signal).catch(() => undefined) : null
        if (local === undefined) continue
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
      try {
        if (!spec.active || !project.active || String(spec.projectId) !== pid || getRoot(project) !== root) allowed.delete(id)
      } catch { allowed.delete(id) }
    }
    return allowed
  }
  app.get('/api/private/spec-notes', ctx.localRead(async (request, signal) => {
    const ids = ctx.workbench.store.rows('specs').filter(s => s.active).map(s => String(s.id))
    const allowed = await access(request, ids, signal)
    const items = [...allowed].flatMap(([specId, key]) => {
      const { text, base, revision } = ctx.specGovernance.discussion(specId, key)
      const { title, sourcePath } = ctx.workbench.spec(specId)
      return text ? [{ specId, title, sourcePath, text, base, revision }] : []
    })
    return { items }
  }))
}
