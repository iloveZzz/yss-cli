import type { Express, Request } from 'express'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import type { GuiRoutesContext } from '../context.js'

const presetIdSchema = z.enum(['standard', 'code-engineering', 'frontend-e2e', 'minimal'])

const managedPiInstallSchema = wireObject({
  version: z.string().max(64).nullish(),
  offlineTarballPath: z.string().max(2048).nullish(),
  registry: z.string().max(1024).nullish(),
  proxy: z.string().max(1024).nullish(),
  switchToManaged: z.boolean().optional(),
})

const sourceSchema = wireObject({
  preferredSource: z.enum(['external', 'managed']),
})

const networkSchema = wireObject({
  registry: z.string().max(1024).nullish(),
  proxy: z.string().max(1024).nullish(),
})

const wizardSchema = wireObject({
  installManagedPi: z.boolean().optional(),
  piVersion: z.string().max(64).nullish(),
  offlineTarballPath: z.string().max(2048).nullish(),
  presetId: presetIdSchema,
  extensions: z.array(z.string().min(1).max(256)).max(32).optional(),
  registry: z.string().max(1024).nullish(),
  proxy: z.string().max(1024).nullish(),
})

const presetInstallSchema = wireObject({
  presetId: presetIdSchema,
  extensions: z.array(z.string().min(1).max(256)).max(32).optional(),
  registry: z.string().max(1024).nullish(),
  proxy: z.string().max(1024).nullish(),
})

const extensionInstallSchema = wireObject({
  sourceType: z.enum(['curated', 'npm', 'git', 'local', 'offline_tgz']),
  source: z.string().min(1).max(2048),
  riskAcknowledged: z.boolean().optional(),
  confirmDisableBuiltinMcp: z.boolean().optional(),
  registry: z.string().max(1024).nullish(),
  proxy: z.string().max(1024).nullish(),
})

const extensionUninstallSchema = wireObject({
  id: z.string().min(1).max(512),
  restoreBuiltinMcp: z.boolean().optional(),
})

const extensionUpdateSchema = wireObject({
  id: z.string().max(512).nullish(),
})

const builtinToggleSchema = wireObject({
  id: z.string().min(1).max(128),
  enabled: z.boolean(),
})

const workbenchSkipSchema = wireObject({
  id: z.string().min(1).max(512),
  skipped: z.boolean(),
})

const webAccessConfigSchema = wireObject({
  provider: z.string().max(128).nullish(),
  searxngUrl: z.string().max(1024).nullish(),
  workflow: z.enum(['none', 'auto-summary', 'summary-review']).optional(),
  autoOpenBrowser: z.boolean().optional(),
  allowBrowserCookies: z.boolean().optional(),
  githubCloneEnabled: z.boolean().optional(),
  videoEnabled: z.boolean().optional(),
})

const previewTurnQuerySchema = wireObject({
  sandboxMode: z.enum(['off', 'required']).optional(),
  extensionPolicy: z.enum(['none', 'readonly_only', 'full']).optional(),
  extensionSkipReason: z.string().max(128).optional(),
  hasProjectCheckout: z.enum(['0', '1', 'true', 'false']).optional(),
})

function isDshReadOnly(ctx: GuiRoutesContext, request: Request): boolean {
  const view = ctx.sessionView(request.get('authorization'))
  return view?.kind === 'dsh' && view.readOnly
}

export function registerPiRuntimeRoutes(app: Express, ctx: GuiRoutesContext): void {
  app.get('/api/runtime/pi', ctx.localRead(async (request) => {
    const redactPaths = isDshReadOnly(ctx, request)
    const allowRefresh = !redactPaths && ctx.health.snapshot().status !== 'stalled'
    const force = allowRefresh && request.query.refresh === '1'
    return await ctx.piManager.getOverview({ force, redactPaths })
  }))

  app.get('/api/runtime/pi/extensions/catalog', ctx.localRead(async (request) => {
    return await ctx.piManager.getCatalog({ redactPaths: isDshReadOnly(ctx, request) })
  }))

  app.get('/api/runtime/pi/extensions/preview-turn', ctx.localRead(async (request) => {
    const parsed = previewTurnQuerySchema.parse(request.query)
    const plan = await ctx.piManager.previewTurnExtensions({
      sandboxMode: parsed.sandboxMode ?? 'off',
      extensionPolicy: parsed.extensionPolicy ?? 'readonly_only',
      extensionSkipReason: parsed.extensionSkipReason ?? null,
      hasProjectCheckout: parsed.hasProjectCheckout === undefined
        ? true
        : parsed.hasProjectCheckout === '1' || parsed.hasProjectCheckout === 'true',
      redactPaths: isDshReadOnly(ctx, request),
    })
    return {
      sandboxMode: plan.sandboxMode,
      extensionPolicy: plan.extensionPolicy,
      loaded: plan.loaded,
      skipped: plan.skipped,
      enableBuiltinMcp: plan.enableBuiltinMcp,
      hasWriteCapableLoaded: plan.hasWriteCapableLoaded,
      webAccessPopupSuppressed: plan.webAccessPopupSuppressed,
    }
  }))

  app.get('/api/runtime/pi/jobs', (request, response) => {
    response.json({ items: ctx.piManager.listJobs({ redactPaths: isDshReadOnly(ctx, request) }) })
  })

  app.get('/api/runtime/pi/jobs/:id', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    const job = ctx.piManager.getJob(id, { redactPaths: isDshReadOnly(ctx, request) })
    if (!job) throw new WorkbenchError('NOT_FOUND', '未找到对应的 Pi 运维作业。', 404)
    response.json(job)
  })

  app.post('/api/runtime/pi/jobs/:id/cancel', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    response.json(ctx.piManager.cancelJob(id))
  })

  app.post('/api/runtime/pi/check-updates', ctx.localRead(async (_request, signal) => {
    return await ctx.piManager.checkUpdates(signal)
  }))

  app.post('/api/runtime/pi/install', (request, response) => {
    const body = managedPiInstallSchema.parse(request.body ?? {})
    response.json(ctx.piManager.startManagedPiInstallOrUpdate({
      kind: 'pi_install',
      ...body,
    }))
  })

  app.post('/api/runtime/pi/update', (request, response) => {
    const body = managedPiInstallSchema.parse(request.body ?? {})
    response.json(ctx.piManager.startManagedPiInstallOrUpdate({
      kind: 'pi_update',
      ...body,
    }))
  })

  app.post('/api/runtime/pi/rollback', (_request, response) => {
    response.json(ctx.piManager.startManagedPiRollback())
  })

  app.patch('/api/runtime/pi/source', (request, response) => {
    const body = sourceSchema.parse(request.body)
    response.json(ctx.piManager.setPreferredSource(body.preferredSource))
  })

  app.patch('/api/runtime/pi/network', (request, response) => {
    const body = networkSchema.parse(request.body)
    response.json(ctx.piManager.setNetworkConfig(body))
  })

  app.post('/api/runtime/pi/wizard', ctx.localRead(async (request) => {
    const body = wizardSchema.parse(request.body)
    return await ctx.piManager.startPresetOrWizardInstall({
      mode: 'wizard',
      ...body,
    })
  }))

  app.post('/api/runtime/pi/extensions/preset', ctx.localRead(async (request) => {
    const body = presetInstallSchema.parse(request.body)
    return await ctx.piManager.startPresetOrWizardInstall({
      mode: 'preset',
      ...body,
    })
  }))

  app.post('/api/runtime/pi/extensions/install', ctx.localRead(async (request) => {
    const body = extensionInstallSchema.parse(request.body)
    return await ctx.piManager.startSingleOrCustomExtensionInstall(body)
  }))

  app.post('/api/runtime/pi/extensions/uninstall', ctx.localRead(async (request) => {
    const body = extensionUninstallSchema.parse(request.body)
    return await ctx.piManager.startExtensionUninstall(body)
  }))

  app.post('/api/runtime/pi/extensions/update', ctx.localRead(async (request) => {
    const body = extensionUpdateSchema.parse(request.body ?? {})
    return await ctx.piManager.startExtensionUpdate(body)
  }))

  app.patch('/api/runtime/pi/extensions/builtin', ctx.localRead(async (request) => {
    const body = builtinToggleSchema.parse(request.body)
    return await ctx.piManager.setBuiltinEnabled(body.id, body.enabled)
  }))

  app.post('/api/runtime/pi/extensions/resolve-mcp-conflict', ctx.localRead(async () => {
    return await ctx.piManager.resolveMcpConflict()
  }))

  app.patch('/api/runtime/pi/extensions/workbench-skip', (request, response) => {
    const body = workbenchSkipSchema.parse(request.body)
    response.json(ctx.piManager.setWorkbenchSkip(body.id, body.skipped))
  })

  app.patch('/api/runtime/pi/extensions/web-access', ctx.localRead(async (request) => {
    // Reject sensitive credential keys BEFORE wireObject strips unknown fields (FR-04.4).
    if (request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const keys = Object.keys(request.body as Record<string, unknown>)
      if (keys.some(k => /key|token|secret|password/i.test(k))) {
        throw new WorkbenchError('INVALID_INPUT', '禁止通过工作台配置提交 API Key 或密钥，请通过本机环境变量配置。')
      }
    }
    const body = webAccessConfigSchema.parse(request.body)
    return await ctx.piManager.updateWebAccessConfig(body)
  }))

  app.post('/api/runtime/pi/extensions/web-access/safe-defaults', ctx.localRead(async () => {
    return await ctx.piManager.applyWebAccessSafeDefaults()
  }))
}
