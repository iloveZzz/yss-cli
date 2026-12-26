import type { Express } from 'express'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { component, invalid, version } from '../../../runtime/desktop-extensions/packages.js'
import type { DesktopExtensions } from '../../../runtime/desktop-extensions/manager.js'
import type { ServerContext } from '../context.js'

export function registerDesktopExtensions(app: Express, ctx: ServerContext, manager?: DesktopExtensions) {
  const path = '/api/desktop/extensions'
  app.use(path, (request, _response, next) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind !== 'owner' || view.readOnly)
      return next(new WorkbenchError('FORBIDDEN', '仅允许在本机桌面管理扩展。', 403))
    next()
  })
  app.get(path, ctx.localRead(async req => manager
    ? manager.overview(req.query.refresh === '1')
    : { supported: false, trusted: false, online: false, items: [] }))
  app.post(path, ctx.localRead(async req => {
    if (!manager) throw invalid('当前入口不支持桌面扩展。')
    const body = parseSecurityConstraintObject({
      id: component, action: z.enum(['install', 'update', 'rollback', 'uninstall', 'cancel']),
      jobId: opaqueId.optional(), expectedVersion: version.optional(),
    }, req.body, '扩展操作')
    return manager.change(body.id, body.action, body.jobId, undefined, body.expectedVersion)
  }))
  app.post(path + '/import', ctx.localRead(async req => {
    if (!manager) throw invalid('当前入口不支持桌面扩展。')
    if (!req.is('application/octet-stream')) throw invalid('请选择本地扩展包。')
    return manager.change(component.parse(req.query.id), 'install', undefined, req)
  }))
}
