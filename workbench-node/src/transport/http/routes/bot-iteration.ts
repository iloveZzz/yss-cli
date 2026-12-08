import type { Express, Request } from 'express'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import type { ServerContext } from '../context.js'

function extractActor(request: Request) {
  const delegatedBy = typeof request.get('x-yss-delegated-by') === 'string' && request.get('x-yss-delegated-by')!.trim()
    ? request.get('x-yss-delegated-by')!.trim()
    : null
  const viewOnlyHeader = request.get('x-yss-project-role') === 'view'
  const allowedHeader = request.get('x-yss-allowed-projects')
  const allowedProjectIds = typeof allowedHeader === 'string' && allowedHeader.trim()
    ? new Set(allowedHeader.split(',').map(s => s.trim()).filter(Boolean))
    : null
  return {
    delegatedBy,
    hasProjectReportPermission: viewOnlyHeader ? false : true,
    allowedProjectIds,
  }
}

export function registerBotIterationRoutes(app: Express, ctx: ServerContext): void {
  // === FR-01.5: Local Baseline Metrics (Zero Telemetry) ===
  app.get('/api/bots/baseline-metrics', (request, response) => {
    const actor = extractActor(request)
    const rawWindow = request.query.windowDays
    const windowDays = rawWindow === 'all'
      ? null
      : (typeof rawWindow === 'string' && rawWindow ? Number(rawWindow) : 30)
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId)
      : undefined
    response.json(ctx.baselineMetrics.snapshot({
      windowDays,
      projectId,
      allowedProjectIds: actor.allowedProjectIds,
    }))
  })

  // === FR-02: Bounded Read-Only Watchers & Conversation Heartbeats ===
  app.get('/api/bots/watchers', (request, response) => {
    const actor = extractActor(request)
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const conversationId = typeof request.query.conversationId === 'string' && request.query.conversationId
      ? opaqueId.parse(request.query.conversationId) : undefined
    const includeTerminal = request.query.includeTerminal === '1'
    response.json({
      items: ctx.watchers.list({
        projectId,
        conversationId,
        includeTerminal,
        allowedProjectIds: actor.allowedProjectIds,
        delegatedBy: actor.delegatedBy,
      }),
    })
  })

  app.post('/api/bots/watchers', (request, response) => {
    const actor = extractActor(request)
    const out = ctx.watchers.create(request.body, { delegatedBy: actor.delegatedBy })
    ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/bots/watchers/:id/check', ctx.localRead(async (request) => {
    const out = await ctx.watchers.runCheckOnce(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    return out
  }))

  app.post('/api/bots/watchers/:id/read', (request, response) => {
    const updated = ctx.watchers.markRead(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/pause', (request, response) => {
    const updated = ctx.watchers.pause(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/resume', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.watchers.resume(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/stop', (request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const reason = typeof (request.body as Record<string, unknown> | undefined)?.reason === 'string'
      ? String((request.body as Record<string, unknown>).reason)
      : 'manual_stopped'
    const out = ctx.watchers.stopOrClose(opaqueId.parse(request.params.id), reason, stalled)
    ctx.bus.emit('directory')
    response.json(out)
  })

  // === FR-04: Persistent Next-Turn Queue (`queue`) — NO volatile steer ===
  app.get('/api/bots/queued-notes', (request, response) => {
    const targetKind = request.query.targetKind === 'mandate' || request.query.targetKind === 'conversation'
      ? request.query.targetKind : undefined
    const targetId = typeof request.query.targetId === 'string' && request.query.targetId
      ? opaqueId.parse(request.query.targetId) : undefined
    const includeTerminal = request.query.includeTerminal === '1'
    response.json({
      items: ctx.queuedNotes.list({ targetKind, targetId, includeTerminal }),
    })
  })

  app.post('/api/bots/queued-notes', (request, response) => {
    const actor = extractActor(request)
    const note = ctx.queuedNotes.enqueue(request.body, { delegatedBy: actor.delegatedBy })
    ctx.bus.emit('directory')
    response.json(note)
  })

  app.patch('/api/bots/queued-notes/:id', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.queuedNotes.edit(opaqueId.parse(request.params.id), request.body, { delegatedBy: actor.delegatedBy })
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/withdraw', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.queuedNotes.withdraw(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/requeue', (request, response) => {
    const updated = ctx.queuedNotes.requeueRetained(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/bots/conversations/:id/queued-notes/send', ctx.localRead(async (request) => {
    const convId = opaqueId.parse(request.params.id)
    const actor = extractActor(request)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止发送个人单聊队列条目。', 403)
    }
    const { notes, combinedPrompt } = ctx.queuedNotes.consumeReadyToSend(convId)
    const view = ctx.bots.conversation(convId)
    const conv = view.conversation as Record<string, unknown>
    const draft = (conv.draft && typeof conv.draft === 'object' ? conv.draft : {}) as Record<string, unknown>
    const assistantId = typeof conv.ownerId === 'string' ? conv.ownerId : ''
    const job = await ctx.botRounds.start(convId, {
      requestId: `qsend_${notes[0]!.id.slice(0, 18)}`,
      prompt: combinedPrompt,
      assistantId,
      version: Number(conv.version ?? 0),
      draftVersion: Number(draft.version ?? 0),
      grantId: null, // Strictly read-only
    })
    ctx.bus.emit('job')
    return { notes, job }
  }))

  // === FR-05: Zero-Write Heterogeneous Read-Only Cognitive Review (Advisor / Committee) ===
  app.get('/api/bots/cognitive-reviews', (request, response) => {
    const actor = extractActor(request)
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const targetKind = request.query.targetKind === 'spec' || request.query.targetKind === 'l1_draft' || request.query.targetKind === 'frozen_candidate'
      ? request.query.targetKind : undefined
    const targetId = typeof request.query.targetId === 'string' && request.query.targetId
      ? request.query.targetId : undefined
    response.json({
      items: ctx.cognitiveReviews.list({
        projectId,
        targetKind,
        targetId,
        allowedProjectIds: actor.allowedProjectIds,
      }),
    })
  })

  app.get('/api/bots/cognitive-reviews/:id', (request, response) => {
    response.json(ctx.cognitiveReviews.get(opaqueId.parse(request.params.id)))
  })

  app.post('/api/bots/cognitive-reviews', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const awaitCompletion = body.awaitCompletion === true
    const review = await ctx.cognitiveReviews.start(body, {
      actor: { delegatedBy: actor.delegatedBy },
      awaitCompletion,
    })
    ctx.bus.emit('directory')
    return review
  }))

  app.post('/api/bots/cognitive-reviews/:id/stop', (request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.cognitiveReviews.stop(opaqueId.parse(request.params.id), stalled)
    ctx.bus.emit('directory')
    response.json(out)
  })

  // === FR-06.1 & FR-06.2: Personal Memory Journal & Project Shared Facts ===
  app.get('/api/bots/assistants/:id/memory-journal', (request, response) => {
    const assistantId = identifier.parse(request.params.id)
    response.json({ items: ctx.memoryFacts.listJournal('personal', assistantId) })
  })

  app.get('/api/projects/:projectId/facts', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    if (actor.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) {
      throw new WorkbenchError('FORBIDDEN', '当前账号无权查阅该项目共享事实。', 403)
    }
    response.json(ctx.memoryFacts.getProjectFacts(projectId))
  })

  app.post('/api/projects/:projectId/facts', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    const out = ctx.memoryFacts.upsertFact(projectId, request.body, {
      delegatedBy: actor.delegatedBy,
      hasProjectReportPermission: actor.hasProjectReportPermission,
    })
    ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/projects/:projectId/facts/:factId/archive', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'archive', expectedRevision, actor)
    ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/projects/:projectId/facts/:factId/reject', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'reject', expectedRevision, actor)
    ctx.bus.emit('directory')
    response.json(out)
  })

  app.delete('/api/projects/:projectId/facts/:factId', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    const rawRev = request.query.expectedRevision
    const expectedRevision = typeof rawRev === 'string' && rawRev ? Number(rawRev) : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'delete', expectedRevision, actor)
    ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/projects/:projectId/facts/undo', (request, response) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.undoProjectFact(projectId, expectedRevision, actor)
    ctx.bus.emit('directory')
    response.json(out)
  })

  // === FR-06.3: Local Cross-Session Full-Text Search ===
  app.get('/api/bots/search', (request, response) => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    const q = typeof request.query.q === 'string' ? request.query.q : ''
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const assistantId = typeof request.query.assistantId === 'string' && request.query.assistantId
      ? identifier.parse(request.query.assistantId) : undefined
    const rawType = typeof request.query.type === 'string' ? request.query.type : undefined
    const type = rawType === 'conversation_round' || rawType === 'delivery_summary' || rawType === 'personal_memory' || rawType === 'project_fact'
      ? rawType : undefined
    const since = typeof request.query.since === 'string' && request.query.since ? request.query.since : undefined
    const until = typeof request.query.until === 'string' && request.query.until ? request.query.until : undefined
    const limit = typeof request.query.limit === 'string' && request.query.limit ? Number(request.query.limit) : undefined

    response.json(ctx.botSearch.search({
      q,
      projectId,
      assistantId,
      type,
      since,
      until,
      limit,
      allowedProjectIds: actor.allowedProjectIds,
      dshReadOnly: Boolean(view?.kind === 'dsh' && view.readOnly),
      delegatedBy: actor.delegatedBy,
    }))
  })

  // === FR-03: Overview Inline Editable Proposal Cards (Strictly 3 Low-Risk Categories) ===
  app.post('/api/bots/overview/proposals/answer-question', (request, response) => {
    const actor = extractActor(request)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止在总览原地答复个人单聊问题。', 403)
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const jobId = opaqueId.parse(body.jobId)
    const requestId = typeof body.requestId === 'string' && body.requestId.trim() ? body.requestId.trim() : ''
    if (!requestId) throw new WorkbenchError('INVALID_INPUT', '缺少原问题 requestId。', 400)

    // FR-03.1 guard: ONLY solo read-only Bot rounds may be answered inline!
    // Edit-granted rounds, channels, and Mandate suspensions MUST return to origin view.
    const snap = ctx.overview.snapshot('workbench')
    const matched = snap.items.find(
      item => item.target.kind === 'conversation' && item.target.jobId === jobId,
    )
    if (!matched || matched.inlineProposal?.kind !== 'solo_readonly_question') {
      throw new WorkbenchError(
        'CONFLICT',
        '该待答属于已授权编辑轮、频道或 Mandate 挂起等高风险事项，禁止在总览原地提交，请跳转原页办理。',
        409,
      )
    }
    const out = ctx.botRounds.answerInput(jobId, { requestId, value: body.value })
    ctx.bus.emit('job')
    response.json(out)
  })

  app.post('/api/bots/overview/proposals/sign-l1-draft', ctx.localRead(async (request) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const draftId = opaqueId.parse(body.draftId)
    const updated = await ctx.l1Drafts.convert(draftId, body, {
      disallowInlineLocalOnlySwitch: true,
      requireRealMandate: body.requireRealMandate !== false,
    })
    ctx.bus.emit('directory')
    ctx.bus.emit('mandate')
    return updated
  }))

  app.post('/api/bots/overview/proposals/review-memory', (request, response) => {
    const actor = extractActor(request)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）严禁在总览审核或修改个人记忆。', 403)
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    if (body.targetLayer === 'project_fact' || body.targetProjectId) {
      throw new WorkbenchError('FORBIDDEN', '个人单聊候选记忆锁定原助手单聊归属，严禁跨层改绑为项目共享事实（FR-03.1 / OPT-Q7）。', 403)
    }
    const assistantId = identifier.parse(body.assistantId)
    const decision = body.decision === 'reject' ? 'reject' : 'confirm'
    const memoryId = typeof body.memoryId === 'string' && body.memoryId.trim() ? body.memoryId.trim() : ''
    const revision = Number(body.revision)
    if (!memoryId || !Number.isInteger(revision) || revision < 0) {
      throw new WorkbenchError('INVALID_INPUT', '缺少有效的候选记忆标识或修订号。', 400)
    }
    const result = decision === 'reject'
      ? ctx.botsAdmin.changeConfiguration(assistantId, { action: 'forgetMemory', revision, id: memoryId })
      : ctx.botsAdmin.changeConfiguration(assistantId, {
          action: 'confirmMemory',
          revision,
          id: memoryId,
          text: String(body.text ?? ''),
          ...(typeof body.topic === 'string' && body.topic.trim() ? { topic: body.topic.trim() } : {}),
          ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
        })
    ctx.bus.emit('directory')
    response.json(result)
  })

  app.post('/api/bots/overview/proposals/review-fact', (request, response) => {
    const actor = extractActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    if (body.targetLayer === 'personal' || body.targetAssistantId) {
      throw new WorkbenchError('FORBIDDEN', '项目共享事实候选锁定原项目归属，严禁跨层改绑为个人单聊记忆。', 403)
    }
    const projectId = identifier.parse(body.projectId)
    const factId = typeof body.factId === 'string' && body.factId.trim() ? body.factId.trim() : ''
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const decision = body.decision === 'reject' ? 'reject' : 'confirm'
    if (!factId) throw new WorkbenchError('INVALID_INPUT', '缺少候选项目事实 ID。', 400)

    const result = decision === 'reject'
      ? ctx.memoryFacts.archiveOrDeleteFact(projectId, factId, 'reject', expectedRevision, actor)
      : ctx.memoryFacts.upsertFact(projectId, {
          expectedRevision,
          id: factId,
          topic: typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : '默认',
          text: String(body.text ?? ''),
          pinned: body.pinned !== false,
          state: 'saved',
        }, actor)
    ctx.bus.emit('directory')
    response.json(result)
  })
}
