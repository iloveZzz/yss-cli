import type { Express, Request } from 'express'
import type { ServerContext } from '../context.js'

export function registerBotAndDeliveryRoutes(app: Express, ctx: ServerContext): void {
  const entry = (request: Request) =>
    ctx.sessionView(request.get('authorization'))?.kind === 'dsh' ? 'dsh' as const : 'workbench' as const
  app.get('/api/agent/runtime', ctx.localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const providerRaw = request.query.selectedProvider ?? request.query.provider
    const modelRaw = request.query.selectedModel ?? request.query.model
    const provider = typeof providerRaw === 'string' && providerRaw.trim() ? providerRaw.trim() : null
    const id = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null
    const selectedModel = provider && id ? { provider, id } : null
    const force = request.query.refresh === '1'
    const probed = await ctx.agentRuntimes.probe(rawHost, {
      dataDir: ctx.store.directory,
      force,
      selectedModel,
      signal,
    })
    return probed.status
  }))

  app.get('/api/agent/models', ctx.localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const force = request.query.refresh === '1'
    return ctx.agentRuntimes.listModels(rawHost, {
      dataDir: ctx.store.directory,
      force,
      signal,
    })
  }))

  app.get('/api/bots', (_request, response) => response.json(ctx.bots.catalog()))
  app.get('/api/bots/overview', ctx.localRead(async (request) => {
    const teamContext = await ctx.teamBridge.overviewContext()
    return ctx.overview.snapshot(entry(request), teamContext)
  }))
  app.get('/api/bots/attention', (_request, response) => response.json(ctx.bots.attention()))
  app.post('/api/bots/attention/:id', (request, response) => {
    const revision = ctx.store.revision()
    const result = ctx.bots.review(request.params.id)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(result)
  })

  app.post('/api/bots/creations/:id', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.botsAdmin.create(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    return result
  }))
  app.post('/api/bots/creations/:id/receipt', (request, response) => {
    response.json(ctx.botsAdmin.creationReceipt(request.params.id))
  })
  app.get('/api/bots/objects/:id/archive', (request, response) => {
    response.json(ctx.botsAdmin.archiveImpact(request.params.id))
  })
  app.get('/api/bots/assistants/:id/configuration', (request, response) => {
    response.json(ctx.botsAdmin.configuration(request.params.id, request.query))
  })
  app.post('/api/bots/assistants/:id/configuration', (request, response) => {
    const revision = ctx.store.revision()
    const result = ctx.botsAdmin.changeConfiguration(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(result)
  })
  app.get('/api/bots/checkout', ctx.localRead((request) =>
    ctx.botsAdmin.checkout(typeof request.query.projectId === 'string' ? request.query.projectId : '')))

  // Deliveries & MR Triage (specific routes must precede `/api/bots/deliveries/:id`)
  app.get('/api/bots/deliveries', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    response.json(ctx.delivery.list(specId))
  })
  app.get('/api/bots/deliveries/source/:specId', ctx.localRead((request) =>
    ctx.delivery.source(request.params.specId)))
  app.post('/api/bots/deliveries/create/:id', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.delivery.create(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('delivery')
    return result
  }))
  app.get('/api/bots/deliveries/:id/frozen/:version/patch', (request, response) => {
    const requirePassed = request.query.requirePassed === '1'
    const payload = ctx.delivery.frozenPatch(request.params.id, request.params.version, { requirePassed })
    if (request.query.raw === '1') {
      response.type('text/plain; charset=utf-8').send(payload.patch)
      return
    }
    response.json(payload)
  })
  app.get('/api/bots/deliveries/:id/frozen/:version', (request, response) => {
    const requirePassed = request.query.requirePassed === '1'
    response.json(ctx.delivery.frozen(request.params.id, request.params.version, { requirePassed }))
  })
  app.post('/api/bots/deliveries/:id/acceptance-requests', (request, response) => {
    response.json(ctx.delivery.prepareAcceptance(request.params.id, request.body, entry(request)))
  })
  app.get('/api/bots/deliveries/:id/evidence/:evidenceId', (request, response) => {
    response.json(ctx.delivery.evidence(request.params.id, request.params.evidenceId))
  })
  app.get('/api/bots/deliveries/:id/rounds/:round', (request, response) => {
    response.json(ctx.delivery.round(request.params.id, request.params.round))
  })
  app.get('/api/bots/deliveries/:id/requests/:requestId', (request, response) => {
    response.json(ctx.delivery.preview(request.params.id, request.params.requestId))
  })
  app.post('/api/bots/deliveries/:id/requests/:requestId/send', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.delivery.send(request.params.id, request.params.requestId, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('delivery', { deliveryId: request.params.id })
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/reconcile', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.delivery.reconcile(request.params.id, request.params.requestId, false)
    if (revision !== ctx.store.revision()) ctx.bus.emit('delivery', { deliveryId: request.params.id })
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/stop', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.delivery.reconcile(request.params.id, request.params.requestId, true)
    if (revision !== ctx.store.revision()) ctx.bus.emit('delivery', { deliveryId: request.params.id })
    return result
  }))
  app.get('/api/bots/deliveries/:id/mandates', (request, response) => {
    response.json({ items: ctx.mandates.listForDelivery(request.params.id) })
  })
  app.post('/api/bots/deliveries/:id/mandates', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.mandates.issue(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('mandate', { deliveryId: request.params.id })
    return result
  }))

  // MR Triage routes (preserved from working tree)
  app.get('/api/bots/deliveries/:id/triage', (request, response) => {
    response.json(ctx.triage.getForDelivery(request.params.id))
  })
  app.post('/api/bots/deliveries/:id/triage/bind', ctx.localRead(async (request, signal) => {
    return await ctx.triage.bind(request.params.id, request.body, signal)
  }))
  app.post('/api/bots/deliveries/:id/triage/unbind', (request, response) => {
    response.json(ctx.triage.unbind(request.params.id, request.body))
  })
  app.post('/api/bots/deliveries/:id/triage/refresh', ctx.localRead(async (request, signal) => {
    const useLlm = Boolean(
      request.body && typeof request.body === 'object' && (request.body as Record<string, unknown>).useLlm === true,
    )
    return await ctx.triage.refresh(request.params.id, signal, { useLlm })
  }))
  app.post('/api/triage/items/:id/draft', (request, response) => {
    response.json(ctx.triage.createDraftFromItem(request.params.id, request.body))
  })
  app.post('/api/triage/items/:id/ignore', (request, response) => {
    response.json(ctx.triage.ignoreItem(request.params.id, request.body))
  })

  app.get('/api/bots/deliveries/:id', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    response.json(ctx.delivery.get(request.params.id, specId, entry(request)))
  })
  app.post('/api/bots/deliveries/:id', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.delivery.command(request.params.id, request.body, entry(request))
    if (revision !== ctx.store.revision()) ctx.bus.emit('delivery', { deliveryId: request.params.id })
    return result
  }))

  app.get('/api/bots/:id([0-9a-f]{32})', (request, response) => response.json(ctx.bots.conversation(request.params.id)))
  app.post('/api/bots', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const isDraft = Boolean(request.body && typeof request.body === 'object' && (request.body as Record<string, unknown>).action === 'saveDraft')
    const result = isDraft ? ctx.bots.save(request.body) : await ctx.botsAdmin.command(request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    return result
  }))
  app.post('/api/bots/:id/receipt/:requestId', (request, response) => {
    response.json(ctx.bots.receipt(request.params.id, request.params.requestId))
  })
  app.post('/api/bots/:id/rounds', ctx.localRead(async (request) => {
    const job = await ctx.botRounds.start(request.params.id, request.body)
    ctx.bus.emit('job', typeof (job as { id?: unknown })?.id === 'string' ? { jobId: (job as { id: string }).id } : undefined)
    return job
  }))
  app.get('/api/bots/:id/rounds/:job/trace', (request, response) => {
    response.json(ctx.botRounds.trace(request.params.id, request.params.job))
  })
  app.get('/api/bots/:id/rounds/:job/evidence', (request, response) => {
    response.json(ctx.botRounds.evidence(request.params.id, request.params.job))
  })
  app.get('/api/bots/:id/rounds/:job/messages', ctx.localRead((request, signal) =>
    ctx.bots.messages(request.params.id, request.params.job, request.query, signal)))
}
