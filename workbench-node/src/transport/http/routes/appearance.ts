import type { Express, RequestHandler } from 'express'
import { WorkbenchError } from '../../../protocol.js'
import { appearanceChange, entrySchema, zoomChange } from '../../../protocol/appearance.js'
import type { SystemRoutesContext } from '../context.js'

export function registerAppearanceRoutes(app: Express, ctx: SystemRoutesContext) {
  const handle =
    (action: 'read' | 'shared' | 'zoom'): RequestHandler =>
    (req, res) => {
      ctx.assertActive()
      const session = ctx.sessionView(req.get('authorization'))
      const entry = entrySchema.parse(req.query.entry)
      if (
        !session ||
        session.kind === 'mobile' ||
        (session.kind === 'dsh') !== (entry === 'dsh') ||
        (session.readOnly && action === 'shared')
      ) {
        throw new WorkbenchError('FORBIDDEN', '当前会话不能操作此入口的外观。', 403)
      }
      const state =
        action === 'read'
          ? ctx.specGovernance.getAppearance()
          : ctx.specGovernance.saveAppearance(
              entry,
              (action === 'zoom' ? zoomChange : appearanceChange).parse(req.body),
            )
      res.set('Cache-Control', 'no-store').json({
        entry,
        readOnly: session.readOnly,
        revision: state.revision,
        shared: state.shared,
        zoom: state[entry],
      })
    }
  app.get('/api/settings/appearance', handle('read'))
  app.post('/api/settings/appearance', handle('shared'))
  app.post('/api/settings/appearance/zoom', handle('zoom'))
}
