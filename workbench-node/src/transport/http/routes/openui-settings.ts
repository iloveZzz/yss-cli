import type { Express } from 'express'
import { updateOpenUiModelSettingsRequestSchema } from '../../../protocol/contracts/openui-analysis.js'
import type { GuiRoutesContext } from '../context.js'

/**
 * Global OpenUI orchestration model configuration endpoints (FR-03 / OQ-OPENUI-07 / OQ-OPENUI-09).
 * Read allowed for DSH readOnly; writes blocked in DSH readOnly (403) and stalled (503) via `auth-gate.ts`.
 */
export function registerOpenUiSettingsRoutes(app: Express, ctx: GuiRoutesContext) {
  app.get('/api/settings/openui-model', ctx.localRead(async (request, signal) => {
    const force = request.query.refresh === '1'
    return ctx.openUiModelPort.listConfigurableModels({ signal, force })
  }))

  app.put('/api/settings/openui-model', ctx.localRead(async (request, signal) => {
    const parsed = updateOpenUiModelSettingsRequestSchema.parse(request.body ?? {})
    const saved = ctx.openUiSettingsRepo.save(parsed.model ?? null)
    ctx.openUiModelPort.clearCache()
    const snapshot = await ctx.openUiModelPort.listConfigurableModels({ signal })
    return {
      saved,
      ...snapshot,
    }
  }))
}
