import type { Request } from 'express'
import { WorkbenchError } from '../../protocol.js'
import type { BotsRoutesContext } from './context.js'

// Request hints may narrow access. A bound team project requires current server-side evidence.
export async function checkProjectAccess(
  ctx: Pick<BotsRoutesContext, 'teamBridge' | 'deliveryRepo' | 'health' | 'assertActive'>,
  request: Request, projectId: string, mode: 'read' | 'write' | 'report',
) {
  const denied = () => new WorkbenchError('FORBIDDEN', '当前身份、项目归属或权限无法核实。', 403)
  const allowed = request.get('x-yss-allowed-projects')
  const role = request.get('x-yss-project-role')
  if (allowed !== undefined && !allowed.split(',').map(id => id.trim()).includes(projectId)) throw denied()
  if (mode !== 'read' && (role === 'view' || request.get('x-yss-delegated-by')?.trim())) throw denied()
  const ids = ctx.deliveryRepo.teamIdsForProject(projectId)
  if (ids.length) {
    const team = ctx.teamBridge.team
    if (!team.configured()) throw denied()
    const access = await team.projects()
    if (access.freshness !== 'online' || (mode !== 'read' && access.value.delegatedBy)) throw denied()
    if (ids.join(',') !== ctx.deliveryRepo.teamIdsForProject(projectId).join(',')) throw denied()
    for (const id of ids) {
      const record = access.value.items.find(p => p.id === id)
      if (!record?.permissions.includes(mode === 'report' ? 'report' : 'view')) throw denied()
    }
  }
  ctx.assertActive()
  if (request.destroyed && !request.complete) throw denied()
  if (mode !== 'read' && ctx.health.snapshot().status === 'stalled')
    throw new WorkbenchError('SERVICE_STALLED', '工作台已停滞，请先核实运行状态。', 503)
}

// An owner flag also exists for CLI submissions. Only interactive local requests carry this capability.
export function interactiveWorkspaceAccess(
  ctx: Pick<BotsRoutesContext, 'teamBridge' | 'deliveryRepo' | 'health' | 'assertActive' | 'sessionView'>,
  request: Request,
) {
  const eligible = () => {
    const view = ctx.sessionView(request.get('authorization'))
    return (view?.kind === 'owner' || view?.kind === 'local') && !view.readOnly && !view.specId &&
      !view.jobId && !request.get('x-yss-delegated-by')?.trim()
  }
  if (!eligible()) return undefined
  return async (pid: string | undefined, mode: 'read' | 'write') => {
    if (!eligible() || (!pid && request.get('x-yss-allowed-projects') !== undefined) ||
        (mode === 'write' && request.get('x-yss-project-role') === 'view'))
      throw new WorkbenchError('FORBIDDEN', '无权使用该目录。', 403)
    if (pid) await checkProjectAccess(ctx, request, pid, mode)
    else ctx.assertActive()
  }
}

export function creationAccess(ctx: BotsRoutesContext, request: Request) {
  return async (id: string, mode: 'read' | 'write') => {
    if (mode === 'read') return checkProjectAccess(ctx, request, id, mode)
    const access = interactiveWorkspaceAccess(ctx, request)
    if (!access) throw new WorkbenchError('FORBIDDEN', '仅本机有写权限的用户可以初始化工程。', 403)
    await access(id, 'write')
  }
}
