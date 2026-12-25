import type { Request } from 'express'
import type { BotsRoutesContext } from '../context.js'
import { checkProjectAccess } from '../project-access.js'
import { extractActor } from './bot-handoff.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'

function authorize(request: Request, manage: boolean, edit = false) {
  const actor = extractActor(request)
  if (!manage || actor.delegatedBy || actor.allowedProjectIds || (edit && !actor.hasProjectReportPermission))
    throw new WorkbenchError('FORBIDDEN', '请在本机工作台管理记忆与上下文。', 403)
}

export async function authorizeMemoryEdit(ctx: BotsRoutesContext, request: Request, body: Record<string, unknown>, manage: boolean) {
  authorize(request, manage, true)
  if (typeof body.projectId === 'string') await checkProjectAccess(ctx, request, body.projectId, 'write')
}

export async function memoryCommand(ctx: BotsRoutesContext, request: Request, body: Record<string, unknown>, manage: boolean) {
  authorize(request, manage)
  const change = body.action === 'changeContext'
  const conv = change ? ctx.bots.conversation(opaqueId.parse(body.id)).conversation : null
  const project = change ? (conv?.checkout as Record<string,unknown> | null)?.projectId : body.projectId
  if (project) await checkProjectAccess(ctx, request, identifier.parse(project), 'read')
  if (change && ctx.botRounds.isConversationBusy(String(body.id)))
    throw new WorkbenchError('CONFLICT', '请先处理当前任务和待答事项。', 409)
  return ctx.botsAdmin.command(body)
}
