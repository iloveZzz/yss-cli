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
