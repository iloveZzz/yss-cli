import { checkProjectAccess } from '../project-access.js'
import type { Express } from 'express'
import { extractActor, registerBotHandoffRoutes } from './bot-handoff.js'
import { loadRepoProjectFacts } from '../../../contexts/bot-cognition/index.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { getRoot } from '../../../contexts/spec-governance/index.js'
import type { BotsRoutesContext } from '../context.js'

export function registerBotIterationRoutes(app: Express, ctx: BotsRoutesContext): void {
  registerBotHandoffRoutes(app, ctx)
  app.get('/api/bots/memory-upgrade', ctx.localRead(async request => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    if ((view?.kind !== 'owner' && view?.kind !== 'local') || actor.delegatedBy ||
        actor.allowedProjectIds || !actor.hasProjectReportPermission)
      throw new WorkbenchError('FORBIDDEN', '仅本机所有者可查看升级备份。', 403)
    request.res?.set('Cache-Control', 'no-store')
    return ctx.memoryFacts.personalUpgradeSummary()
  }))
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
    response.json(out)
  })

  app.post('/api/bots/watchers/:id/check', ctx.localRead(async (request) => {
    const out = await ctx.watchers.runCheckOnce(opaqueId.parse(request.params.id))
    return out
  }))

  app.post('/api/bots/watchers/:id/read', (request, response) => {
    const updated = ctx.watchers.markRead(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/pause', (request, response) => {
    const updated = ctx.watchers.pause(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/resume', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.watchers.resume(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/stop', (request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const reason = typeof (request.body as Record<string, unknown> | undefined)?.reason === 'string'
      ? String((request.body as Record<string, unknown>).reason)
      : 'manual_stopped'
    const out = ctx.watchers.stopOrClose(opaqueId.parse(request.params.id), reason, stalled)
    response.json(out)
  })

  // === FR-16 / AC-20: MR Review Drafts (pending_approval -> explicit human approve-post, zero blind post) ===
  app.get('/api/bots/mr-review-drafts', (request, response) => {
    const actor = extractActor(request)
    const deliveryId = typeof request.query.deliveryId === 'string' && request.query.deliveryId
      ? opaqueId.parse(request.query.deliveryId) : undefined
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const mrKey = typeof request.query.mrKey === 'string' && request.query.mrKey.trim()
      ? request.query.mrKey.trim() : undefined
    const includeStale = request.query.includeStale === '1'
    const includeTerminal = request.query.includeTerminal === '1'
    response.json({
      items: ctx.mrReviewDrafts.list({
        deliveryId,
        projectId,
        mrKey,
        includeStale,
        includeTerminal,
        allowedProjectIds: actor.allowedProjectIds,
      }),
    })
  })

  app.post('/api/bots/mr-review-drafts/:id/approve-post', async (request, response, next) => {
    try {
      const actor = extractActor(request)
      const bodyObj = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      const editedMarkdown = typeof bodyObj.reportMarkdown === 'string' ? bodyObj.reportMarkdown : undefined
      const updated = await ctx.mrReviewDrafts.approveAndPost(opaqueId.parse(request.params.id), {
        editedMarkdown,
        actor: { delegatedBy: actor.delegatedBy, readOnly: !actor.hasProjectReportPermission },
        verifyRemoteState: async (draft) => {
          const refreshed = await ctx.triage.refresh(draft.deliveryId, undefined, { useLlm: false })
          if (refreshed.binding.status === 'auth_revoked' || refreshed.binding.status === 'unbound') {
            return {
              mrStatus: 'open',
              headSha: refreshed.headSha ?? refreshed.binding.lastHeadSha ?? null,
              authValid: false,
              authError: refreshed.error?.message || '远端 MR 绑定或登录凭证已失效，已中止外发。',
            }
          }
          if (refreshed.error) {
            return {
              mrStatus: 'open',
              headSha: refreshed.headSha ?? refreshed.binding.lastHeadSha ?? null,
              authValid: false,
              authError: refreshed.error.message,
            }
          }
          const mrStatus = (refreshed.binding.lastMrStatus === 'merged' || refreshed.binding.lastMrStatus === 'closed')
            ? refreshed.binding.lastMrStatus
            : 'open'
          return {
            mrStatus,
            headSha: refreshed.headSha ?? refreshed.binding.lastHeadSha ?? null,
            authValid: true,
          }
        },
        postComment: async (draft, commentBody) => {
          return await ctx.triage.postApprovedReviewComment(draft.deliveryId, commentBody)
        },
      })
      response.json(updated)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/bots/mr-review-drafts/:id/discard', (request, response) => {
    const actor = extractActor(request)
    const bodyObj = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const reason = typeof bodyObj.reason === 'string' ? bodyObj.reason : undefined
    const updated = ctx.mrReviewDrafts.discard(
      opaqueId.parse(request.params.id),
      { delegatedBy: actor.delegatedBy, readOnly: !actor.hasProjectReportPermission },
      reason,
    )
    response.json(updated)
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
    response.json(note)
  })

  app.patch('/api/bots/queued-notes/:id', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.queuedNotes.edit(opaqueId.parse(request.params.id), request.body, { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/withdraw', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.queuedNotes.withdraw(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/requeue', (request, response) => {
    const updated = ctx.queuedNotes.requeueRetained(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/bots/conversations/:id/queued-notes/send', ctx.localRead(async (request) => {
    const convId = opaqueId.parse(request.params.id)
    const actor = extractActor(request)
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止发送个人单聊队列条目。', 403)
    }
    const view = ctx.bots.conversation(convId)
    const conv = view.conversation as Record<string, unknown>
    const projectId = (conv.checkout as { projectId?: unknown } | null)?.projectId
    if (conv.unavailableProject || (typeof projectId === 'string' && ctx.workbench.project(projectId).active !== true)) {
      throw new WorkbenchError('CONFLICT', '原会话的绑定项目不可用，队列补充已保留。', 409)
    }
    const assistantId = typeof request.body?.assistantId === 'string' ? request.body.assistantId : conv.ownerId
    if (conv.runtime == null && (assistantId === conv.ownerId || !request.body?.expectedRuntime || !Array.isArray(request.body?.expectedNotes))) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '请核对频道接手成员、模型和队列内容后发送。', 409)
    }
    const { notes, combinedPrompt } = ctx.queuedNotes.consumeReadyToSend(convId, request.body?.expectedNotes)
    try {
      const draft = (conv.draft && typeof conv.draft === 'object' ? conv.draft : {}) as Record<string, unknown>
      const job = await ctx.botRounds.start(
        convId,
        {
          expectedRuntime: request.body?.expectedRuntime,
          expectedDefaultId: request.body?.expectedDefaultId,
          requestId: `qsend_${notes[0]!.id.slice(0, 18)}`,
          prompt: combinedPrompt,
          assistantId,
          version: Number(conv.version ?? 0),
          draftVersion: Number(draft.version ?? 0),
          grantId: null, // Strictly read-only
        },
        { fromQueuedNote: true },
      )
      return { notes, job }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      ctx.queuedNotes.revertConsumedToRetained(notes.map(n => n.id), `手动只读续跑未能启动：${msg}`)
      throw error
    }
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
    return review
  }))

  app.post('/api/bots/cognitive-reviews/:id/stop', (request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.cognitiveReviews.stop(opaqueId.parse(request.params.id), stalled)
    response.json(out)
  })

  // === FR-06.1 & FR-06.2: Personal Memory Journal & Project Shared Facts ===
  app.get('/api/bots/assistants/:id/memory-journal', (request, response) => {
    const assistantId = identifier.parse(request.params.id)
    response.json({ items: ctx.memoryFacts.listJournal('personal', assistantId) })
  })

  app.get('/api/projects/:projectId/facts', ctx.localRead(async (request) => {
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'read')
    const local = ctx.memoryFacts.getProjectFacts(projectId)
    let repoFacts = null
    try {
      const project = ctx.workbench.project(projectId)
      if (project.active === true) {
        const root = getRoot(project)
        if (root) repoFacts = loadRepoProjectFacts(root)
      }
    } catch {
      repoFacts = null
    }
    return { ...local, repoFacts }
  }))

  // FR-08.2: Export selected local project facts as Markdown fragment (read-only: allowed for view, DSH read-only, delegatedBy, stalled).
  app.get('/api/projects/:projectId/facts/export', ctx.localRead(async (request) => {
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'read')
    const rawIds = typeof request.query.factIds === 'string' && request.query.factIds.trim()
      ? request.query.factIds.split(',').map(s => s.trim()).filter(Boolean)
      : undefined
    return ctx.memoryFacts.exportMarkdownFragment(projectId, rawIds)
  }))

  app.post('/api/projects/:projectId/facts/:factId/lock', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const locked = body.locked === true
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.setFactLocked(projectId, request.params.factId, locked, expectedRevision, actor)
    return out
  }))

  app.post('/api/projects/:projectId/facts/suppressions/clear', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    if (actor.delegatedBy || !actor.hasProjectReportPermission) {
      throw new WorkbenchError('FORBIDDEN', '仅具备项目 report 权限的成员可清除项目事实抑重记录。', 403)
    }
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const cleared = ctx.memoryFacts.clearSuppressions('project_fact', projectId)
    return { ok: true, cleared }
  }))

  app.post('/api/projects/:projectId/facts', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const out = ctx.memoryFacts.upsertFact(projectId, request.body, {
      delegatedBy: actor.delegatedBy,
      hasProjectReportPermission: actor.hasProjectReportPermission,
    })
    return out
  }))

  app.post('/api/projects/:projectId/facts/:factId/archive', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'archive', expectedRevision, actor)
    return out
  }))

  app.post('/api/projects/:projectId/facts/:factId/reject', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'reject', expectedRevision, actor)
    return out
  }))

  app.delete('/api/projects/:projectId/facts/:factId', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const rawRev = request.query.expectedRevision
    const expectedRevision = typeof rawRev === 'string' && rawRev ? Number(rawRev) : undefined
    const out = ctx.memoryFacts.archiveOrDeleteFact(projectId, request.params.factId, 'delete', expectedRevision, actor)
    return out
  }))

  app.post('/api/projects/:projectId/facts/undo', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const projectId = identifier.parse(request.params.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const out = ctx.memoryFacts.undoProjectFact(projectId, expectedRevision, actor, opaqueId.parse(body.targetId))
    return out
  }))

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
    const type = rawType === 'conversation_round'
      || rawType === 'episodic_log'
      || rawType === 'delivery_summary'
      || rawType === 'personal_memory'
      || rawType === 'project_fact'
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
      offset: typeof request.query.offset === 'string' ? Number(request.query.offset) : undefined,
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
        '该待答属于已授权编辑轮、频道、多字段表单/草稿收集卡或 Mandate 挂起等事项，禁止在总览原地提交，请跳转原页办理。',
        409,
      )
    }
    if (matched.inlineProposal.questionCardType) {
      const card = ctx.structuredInputs.submit(requestId, { value: body.value }, {
        delegatedBy: actor.delegatedBy,
        fromOverviewInline: true,
      })
      response.json(card)
      return
    }
    const out = ctx.botRounds.answerInput(jobId, { requestId, value: body.value })
    response.json(out)
  })

  app.post('/api/bots/overview/proposals/sign-l1-draft', ctx.localRead(async (request) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const draftId = opaqueId.parse(body.draftId)
    const updated = await ctx.l1Drafts.convert(draftId, body, {
      disallowInlineLocalOnlySwitch: true,
      requireRealMandate: true,
    })
    return updated
  }))

  app.post('/api/bots/assistants/:id/memories/batch-review', ctx.localRead(async request => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    if (actor.delegatedBy || !actor.hasProjectReportPermission || (view?.kind !== 'owner' && view?.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '仅本人可在本机审核助手记忆。', 403)
    const body = request.body
    if (body?.scope === 'project') await checkProjectAccess(ctx, request, identifier.parse(body.projectId), 'write')
    return ctx.botsAdmin.changeConfiguration(identifier.parse(request.params.id), { ...body, action: 'batchReviewMemory' })
  }))
  app.post('/api/bots/conversations/:id/history-references/preview', ctx.localRead(async request => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    if (actor.delegatedBy || (view?.kind !== 'owner' && view?.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '请在本机普通单聊中选择历史资料。', 403)
    const cid = opaqueId.parse(request.params.id)
    const kind = request.body?.kind
    const q = request.body?.q ?? ''
    if (!['history', 'decision', 'project_fact', 'delivery_summary'].includes(kind) || typeof q !== 'string' || q.length > 256)
      throw new WorkbenchError('INVALID_INPUT', '请核对引用类别和检索词。', 400)
    const pid = (ctx.bots.conversation(cid).conversation.checkout as { projectId?: string } | null)?.projectId
    if (pid) await checkProjectAccess(ctx, request, pid, 'read')
    return ctx.botSearch.historyReferences(cid, q, kind, actor.allowedProjectIds)
  }))

  app.post('/api/bots/overview/proposals/review-memory', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    if (actor.delegatedBy || !actor.hasProjectReportPermission || (view?.kind !== 'owner' && view?.kind !== 'local')) {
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
    if (body.scope === 'project') await checkProjectAccess(ctx, request, identifier.parse(body.projectId), 'write')
    const result = decision === 'reject'
      ? ctx.botsAdmin.changeConfiguration(assistantId, { action: 'forgetMemory', revision, id: memoryId })
      : ctx.botsAdmin.changeConfiguration(assistantId, {
          action: 'confirmMemory', scope: body.scope, projectId: body.projectId, category: body.category, supersedes: body.supersedes,
          revision,
          id: memoryId,
          text: String(body.text ?? ''),
          ...(typeof body.topic === 'string' && body.topic.trim() ? { topic: body.topic.trim() } : {}),
          ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
        })
    return result
  }))

  app.post('/api/bots/overview/proposals/review-fact', ctx.localRead(async (request) => {
    const actor = extractActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    if (body.targetLayer === 'personal' || body.targetAssistantId) {
      throw new WorkbenchError('FORBIDDEN', '项目共享事实候选锁定原项目归属，严禁跨层改绑为个人单聊记忆。', 403)
    }
    const projectId = identifier.parse(body.projectId)
    await checkProjectAccess(ctx, request, projectId, 'report')
    const factId = typeof body.factId === 'string' && body.factId.trim() ? body.factId.trim() : ''
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
    const decision = body.decision
    if ((decision !== 'reject' && decision !== 'confirm') || expectedRevision === undefined)
      throw new WorkbenchError('INVALID_INPUT', '请提交明确的审核决定及候选事实版本。', 400)
    if (!factId) throw new WorkbenchError('INVALID_INPUT', '缺少候选项目事实 ID。', 400)

    const result = decision === 'reject'
      ? ctx.memoryFacts.archiveOrDeleteFact(projectId, factId, 'reject', expectedRevision, actor)
      : ctx.memoryFacts.upsertFact(projectId, {
          expectedRevision,
          id: factId,
          confirmCandidateOnly: true,
          topic: typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : '默认',
          text: String(body.text ?? ''),
          pinned: body.pinned !== false,
          state: 'saved',
        }, actor)
    return result
  }))

  // === FR-05: Deterministic Zero-LLM Episodic Work Logs ===
  app.get('/api/bots/episodic-logs', (request, response) => {
    const actor = extractActor(request)
    const view = ctx.sessionView(request.get('authorization'))
    const scopeKind = request.query.scopeKind === 'solo'
      || request.query.scopeKind === 'channel'
      || request.query.scopeKind === 'delivery'
      || request.query.scopeKind === 'mandate'
      ? request.query.scopeKind : undefined
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const assistantId = typeof request.query.assistantId === 'string' && request.query.assistantId
      ? identifier.parse(request.query.assistantId) : undefined
    const conversationId = typeof request.query.conversationId === 'string' && request.query.conversationId
      ? opaqueId.parse(request.query.conversationId) : undefined
    const limit = typeof request.query.limit === 'string' && request.query.limit ? Number(request.query.limit) : 50
    response.json({
      items: ctx.episodicLog.list({
        scopeKind,
        projectId,
        assistantId,
        conversationId,
        allowedProjectIds: actor.allowedProjectIds,
        delegatedBy: actor.delegatedBy,
        dshReadOnly: Boolean(view?.kind === 'dsh' && view.readOnly),
        limit,
      }),
    })
  })

  app.post('/api/mandates/:id/handoff', ctx.localRead(async (request) => {
    const mandateId = opaqueId.parse(request.params.id)
    const actor = extractActor(request)
    const { mandate, cycle } = ctx.mandates.getMandate(mandateId)
    if (actor.allowedProjectIds && !actor.allowedProjectIds.has(mandate.implement.projectId)) {
      throw new WorkbenchError('FORBIDDEN', '无权访问该 Mandate 所属工程。', 403)
    }
    const { task } = ctx.delivery.getTaskRecord(mandate.deliveryId)
    let effectiveDelegatedBy = actor.delegatedBy
    let hasProjectReportPermission = actor.hasProjectReportPermission
    let isDelegatedAssignee = false
    if (task.teamBinding?.mode === 'teamBound') {
      if (ctx.teamBridge.team.configured() && task.teamBinding.teamSpecId && task.teamBinding.roundId) {
        try {
          const detailRes = await ctx.teamBridge.team.detail(task.teamBinding.teamSpecId, task.teamBinding.roundId) as unknown as {
            value: {
              permissions: string[]
              round?: { goal: { value: { steps: Array<{ id: string, assignee?: string }> } } } | null
            }
            accountId: string
            delegatedBy?: string | null
          }
          const teamDelegatedBy = detailRes.delegatedBy ?? null
          if (actor.delegatedBy && teamDelegatedBy && actor.delegatedBy !== teamDelegatedBy) {
            throw new WorkbenchError('FORBIDDEN', '请求声明的委托人与当前团队凭证主体不一致，拒绝办理（403）。', 403)
          }
          effectiveDelegatedBy = actor.delegatedBy ?? teamDelegatedBy
          hasProjectReportPermission = hasProjectReportPermission && detailRes.value.permissions.includes('report')
          const step = detailRes.value.round?.goal.value.steps.find(s => s.id === task.teamBinding!.stepId)
          const matchesAccount = !task.teamBinding.accountId || task.teamBinding.accountId === detailRes.accountId
          const matchesAssignee = Boolean(
            step && (!step.assignee || step.assignee === (teamDelegatedBy ?? detailRes.accountId)),
          )
          if (effectiveDelegatedBy) {
            isDelegatedAssignee = matchesAccount && matchesAssignee
          }
        } catch (error) {
          if (error instanceof WorkbenchError && (error.status === 401 || error.status === 403 || error.status === 404)) {
            throw new WorkbenchError('FORBIDDEN', error.message || '当前团队账号无权为该 Mandate 生成交接摘要。', 403)
          }
          if (effectiveDelegatedBy) {
            const headerAssignee = request.get('x-yss-delegated-assignee')
            const headerAccountId = request.get('x-yss-account-id')
            const matchesAccount = !headerAccountId || !task.teamBinding.accountId || task.teamBinding.accountId === headerAccountId
            isDelegatedAssignee = matchesAccount && (headerAssignee === '1' || headerAssignee === 'true')
          }
        }
      } else if (effectiveDelegatedBy) {
        const headerAssignee = request.get('x-yss-delegated-assignee')
        const headerAccountId = request.get('x-yss-account-id')
        const matchesAccount = !headerAccountId || !task.teamBinding.accountId || task.teamBinding.accountId === headerAccountId
        isDelegatedAssignee = matchesAccount && (headerAssignee === '1' || headerAssignee === 'true')
      }
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const safeContextText = [
      `Spec: ${mandate.specId} (${mandate.specVersion})`,
      `项目: ${mandate.implement.projectId}`,
      `挂起原因: ${cycle.suspendedCategory ?? 'none'} - ${cycle.suspendedMessage ?? ''}`,
      ...cycle.subTurns.slice(-4).map(t => `子轮#${t.roundNo} (${t.stopReason}): ${t.textExcerpt.slice(0, 800)}`),
      ...cycle.credentials.slice(-6).map(c => `验证 ${c.verifierId}: ${c.status}`),
    ].join('\n\n')
    const draft = await ctx.handoff.generateForMandateCleanRevision({
      mandateId: mandate.id,
      deliveryId: mandate.deliveryId,
      projectId: mandate.implement.projectId,
      title: `Mandate v${mandate.revisionNo} 干净续跑交接`,
      safeContextText,
      manualSections: body.sections as Record<string, unknown> | undefined,
      actor: {
        delegatedBy: effectiveDelegatedBy,
        hasProjectReportPermission,
        isDelegatedAssignee,
      },
    })
    return { draft }
  }))

  // === FR-06: Explicit /learn & Closure-Guided Smart Distillation ===
  function evolutionActor(request: import('express').Request) {
    return {
      ...extractActor(request),
      checkProjectAccess: (id: string, mode: 'read' | 'report') => checkProjectAccess(ctx, request, id, mode),
    }
  }

  function canReadProjects(request: import('express').Request) {
    const seen = new Map<string, Promise<boolean>>()
    return async (ids: string[]) => {
      for (const id of ids) {
        if (!seen.has(id)) seen.set(id, checkProjectAccess(ctx, request, id, 'read').then(() => true, () => false))
        if (!(await seen.get(id))) return false
      }
      return true
    }
  }

  app.get('/api/bots/distill', ctx.localRead(async (request) => {
    const actor = evolutionActor(request)
    const targetKind = request.query.targetKind === 'conversation'
      || request.query.targetKind === 'delivery'
      || request.query.targetKind === 'mandate'
      || request.query.targetKind === 'cognitive_review'
      ? request.query.targetKind : undefined
    const targetId = typeof request.query.targetId === 'string' && request.query.targetId
      ? opaqueId.parse(request.query.targetId) : undefined
    const canRead = canReadProjects(request)
    const items = []
    for (const run of ctx.memoryEvolution.listDistillRuns(targetKind, targetId, actor)) {
      if (!run.projectId || await canRead([run.projectId])) items.push(run)
    }
    return { items }
  }))

  app.get('/api/bots/distill/:id', ctx.localRead(async (request) => {
    const actor = evolutionActor(request)
    const run = ctx.memoryEvolution.getDistillRun(opaqueId.parse(request.params.id), actor)
    if (run.projectId) await actor.checkProjectAccess(run.projectId, 'read')
    return { run: ctx.memoryEvolution.getDistillRun(run.id, actor) }
  }))

  app.post('/api/bots/distill', ctx.localRead(async (request) => {
    const actor = evolutionActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const targetKind = body.targetKind === 'conversation'
      || body.targetKind === 'delivery'
      || body.targetKind === 'mandate'
      || body.targetKind === 'cognitive_review'
      ? body.targetKind : null
    const targetId = typeof body.targetId === 'string' && body.targetId.trim() ? opaqueId.parse(body.targetId) : ''
    if (!targetKind || !targetId) {
      throw new WorkbenchError('INVALID_INPUT', '请指定有效的蒸馏目标类型（targetKind）与标识（targetId）。', 400)
    }
    const detached = body.async === true
    const run = await ctx.memoryEvolution.runDistill(targetKind, targetId, actor, detached)
    return detached ? { runId: run.id, run } : { run }
  }))

  app.post('/api/bots/distill/:id/stop', (request, response) => {
    const runId = opaqueId.parse(request.params.id)
    const actor = evolutionActor(request)
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.memoryEvolution.stopDistill(runId, stalled, actor)
    response.json(out)
  })

  // === FR-07: On-Demand Guided Memory Tidy-up ===
  app.get('/api/bots/tidy-plans', ctx.localRead(async (request) => {
    const actor = evolutionActor(request)
    const scope = request.query.scope === 'personal' || request.query.scope === 'project_fact'
      ? request.query.scope : undefined
    const ownerId = typeof request.query.ownerId === 'string' && request.query.ownerId
      ? identifier.parse(request.query.ownerId) : undefined
    const canRead = canReadProjects(request)
    const items = []
    for (const plan of ctx.memoryEvolution.listTidyPlans(scope, ownerId, actor)) {
      if (await canRead(plan.projectIds ?? (plan.scope === 'project_fact' ? [plan.ownerId] : []))) items.push(plan)
    }
    return { items }
  }))

  app.post('/api/bots/tidy-plans', ctx.localRead(async (request) => {
    const actor = evolutionActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const scope = body.scope === 'personal' || body.scope === 'project_fact' ? body.scope : null
    const ownerId = typeof body.ownerId === 'string' && body.ownerId.trim() ? identifier.parse(body.ownerId) : ''
    if (!scope || !ownerId) {
      throw new WorkbenchError('INVALID_INPUT', '请指定有效的记忆体检范围（scope）与归属标识（ownerId）。', 400)
    }
    const plan = await ctx.memoryEvolution.runTidyAnalysis(scope, ownerId, actor)
    return { plan }
  }))

  app.post('/api/bots/tidy-plans/:id/apply', ctx.localRead(async (request) => {
    const planId = opaqueId.parse(request.params.id)
    const actor = evolutionActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    const selectedOpIds = Array.isArray(body.selectedOpIds)
      ? body.selectedOpIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : []
    const plan = ctx.memoryEvolution.getTidyPlan(planId)
    if (plan.scope === 'project_fact') await actor.checkProjectAccess(plan.ownerId, 'report')
    else for (const id of plan.projectIds ?? []) await actor.checkProjectAccess(id, 'read')
    const out = ctx.memoryEvolution.applyTidyPlan(planId, selectedOpIds, actor)
    return out
  }))

  app.post('/api/bots/tidy-plans/:id/dismiss', ctx.localRead(async (request) => {
    const planId = opaqueId.parse(request.params.id)
    const actor = evolutionActor(request)
    const plan = ctx.memoryEvolution.getTidyPlan(planId)
    if (plan.scope === 'project_fact') await actor.checkProjectAccess(plan.ownerId, 'report')
    else for (const id of plan.projectIds ?? []) await actor.checkProjectAccess(id, 'read')
    return { plan: ctx.memoryEvolution.dismissTidyPlan(planId, actor) }
  }))

  app.post('/api/bots/tidy-plans/:id/stop', (request, response) => {
    const planId = opaqueId.parse(request.params.id)
    const actor = evolutionActor(request)
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.memoryEvolution.stopTidy(planId, stalled, actor)
    response.json(out)
  })
}
