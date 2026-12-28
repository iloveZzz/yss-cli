import { TaskState } from './task-context/task-state.js'
import { runPlaybookTurn } from './playbook-turn.js'
import { redactToolFields } from '../../domain/trace-redaction.js'
import { personalForTurn } from '../../domain/memory-policy.js'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  getDefaultAgentRuntimeRegistry,
  type AgentHostKind,
} from '../../../agent-runtime/index.js'
import type { GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { prepareModelImagePayload } from '../../../../kernel/image-processor.js'
import { encodeDshRecord, recordedJob } from '../../../../kernel/storage/history.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import type { StoredBotWatcher } from '../../infrastructure/bot-watchers.js'
import { parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import {
  computeContextUsageSnapshot,
  type StoredConversationSession,
} from '../bot-context-sync.js'
import { asArray, asObject, PROFILE_INSTRUCTIONS } from '../local-bot-prompt.js'
import { createRoundGuiBroker } from './round-gui-word-bridge.js'
import { parseSkillApplication } from '../../../../protocol/bot-skill-interaction.js'
import { applySkillDraft } from './apply-skill-draft.js'
import { finalizeRound, isConversationBusy } from './round-job-coordinator.js'
import { startRoundEditServer, type RoundToolBridgeState } from './round-tool-bridge.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  BOT_SESSION_KIND,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'
import { resolvePriorTurns, withoutUnavailableBrowser } from './turn-context-assembler.js'

export async function executeRound(
  ctx: RoundRuntimeContext,
  params: ExecuteRoundParams,
): Promise<void> {
  const { jobId, convId, assistantId, nextRoundCount, host, controller, waiters } = params
  const privateCwd = join(ctx.store.directory, 'tmp', 'bot-cwd', convId)
  let task: TaskState | undefined
  let toolBridge: RoundToolBridgeState | undefined
  let guiBroker: GuiRoundBroker | undefined
  let finalStatus: string = 'completed'
  let finalError: { code: string, message: string } | null = null
  let resultPayload: ModelRow | null = null
  let observedHostCompacted = false
  let autoCompactionDisabled = false
  let compactionState = 'unknown'

  const readSkillsInTurn = new Set([
    ...params.priorReadSkillIds,
    ...params.selectedSkills.filter(skill => !skill.manualOnly).map(skill => skill.id),
  ])
  for (const skill of params.selectedSkills) {
    if (!skill.manualOnly) ctx.contextSync?.recordSkillRead(convId, skill.id)
  }

  try {
    params.verifyChannelDelivery?.()
    rmSync(privateCwd, { recursive: true, force: true })
    mkdirSync(privateCwd, { recursive: true })

    if (!params.separateAnswer && !params.automatedMatter && !params.channelMaterials && !params.matterExpert && !getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly) {
      try {
        guiBroker = await createRoundGuiBroker(ctx, params)
      } catch (err) {
        // The host can disconnect between preflight and broker creation. Keep lease and permission errors intact.
        if (!(err instanceof WorkbenchError) || err.code !== 'GUI_RUNTIME_NOT_READY' || !params.guiPolicy) throw err
        const chatOnly = withoutUnavailableBrowser(params.guiPolicy)
        if (!chatOnly) throw err
        params.guiPolicy = chatOnly
      }
    }

    const isolated = params.professional || params.receiptTransfer || params.automatedMatter
    let liveContextUsage = params.nativeResumed ? ctx.contextSync?.getSession(convId)?.contextUsage ?? null : null
    let automaticContext = params.automaticContext
    let observedReading = false
    let waitingForReading = false
    let lastPersistedUsageRatio: number | null = liveContextUsage?.ratio ?? null
    let lastPersistedWarningLevel = liveContextUsage?.warningLevel ?? 'unknown'

    const state = new TaskState(ctx, params)
    state.persist()
    task = state
    const inherited = state.summary()
    if (inherited) params.prompt += '\n\n' + inherited
    const openBridge = () => startRoundEditServer({
      task: state,
      ctx,
      params,
      privateCwd,
      readSkillsInTurn,
      guiBroker,
      getContextWatermark: () => liveContextUsage,
      onContextReduction: stats => {
        if (controller.signal.aborted || ctx.contextSync?.isConversationInvalidated(convId)) return
        if (!state.enabled) state.reduced(stats)
        liveContextUsage = null
        waitingForReading = true
        automaticContext = { trigger: 'projection', previousUsed: stats.used, previousSize: stats.size,
          changed: stats.changed, removed: stats.removed, deferredBulk: stats.used / stats.size >= 0.9 }
        ctx.store.commitEffects({ events: [{ jobId, kind: 'botContextReduced', payload: automaticContext, createdAt: new Date().toISOString() }] })
        ctx.onChanged?.()
      },
    })

    toolBridge = await openBridge()
    // Only the live board capability can return a checked result. Keep the
    // channel job and its receipt, without creating an agent turn or reply.
    const checked=toolBridge.checkDelivery && await params.boardCommands?.structured?.()
    const reviewFormat=!params.boardCommands ? '' : checked?.schema
      ? '\n仅返回一个 JSON 对象。reviews 按主条款及 also 顺序各一项。result 只能是 pass、fail 或 unverified。每项预期独占一个实测断言行，不可跨条款重复引用。无法对应就保留 unverified。index 为预期序号，line 为断言行号，均为整数。reason 限 1 到 500 字，observation 限 6 到 400 字。示例 {"reviews":[{"clause":"条款号","result":"unverified","reason":"一句结论","checks":[{"index":1,"line":12,"observation":"本行实际读到的结果"}]}]}。'
      : '\n每条独占一行 JSON，clause 在首位。单个用例用 {"clause":"条款号","result":"pass 或 fail 或 unverified","reason":"一句结论","checks":[[预期序号,断言行号,"具体观察"]]}。多个用例时每项改用 {"index":1,"case":"用例id","assertion":"断言id","expected":"原文","observation":"具体观察"}。'
    const application = (!params.isChannel || params.channelTarget?.assigned) && !params.automatedMatter && !params.receiptTransfer && parseSkillApplication(params.rawPrompt)
    if (checked?.answer) {
      toolBridge.verifyRecipient?.()
      await toolBridge.checkDelivery!()
      controller.signal.throwIfAborted()
      resultPayload={boardCheck:checked.answer}
    } else if (application) {
      resultPayload = await applySkillDraft(ctx, params, application, toolBridge.editServer)
    } else if (!params.automatedMatter && !params.receiptTransfer && params.rawPrompt.includes('申请应用话题草稿（')) {
      throw new WorkbenchError('INVALID_INPUT', '请单独发送完整的应用请求。含其他正文或多个目标时不会应用草稿。')
    } else {
      const startAt = new Date().toISOString()
      const currentRow = ctx.jobLedger.findJob(jobId)
      if (currentRow) {
        const current = recordedJob(currentRow)
        if (params.guiPolicy?.browserUnavailable) {
          const bot = asObject(current.bot)
          const effectiveSettings = asObject(bot.effectiveSettings)
          current.bot = { ...bot, effectiveSettings: { ...effectiveSettings, guiControl: {
            level: 'G0', effectiveVisionMode: 'disabled', recordTrace: false, recordVideo: false, notice: params.guiPolicy.notice,
          } } }
        }
        ctx.store.commitEffects({
          records: [
            {
              kind: 'job',
              id: jobId,
              payload: encodeDshRecord('job', { ...current, agentStartedAt: startAt, updatedAt: startAt }),
            },
          ],
          events: [{ jobId, kind: 'agentDispatched', payload: { startedAt: startAt }, createdAt: startAt }],
        })
      }

      // Prepare EXIF-stripped, auto-oriented, model-budget-adapted image blocks for multimodal prompt
      const prepareImages = () => {
        const preparedModelImages: Array<{ type: 'image', data: string, mimeType: string }> = []
        if (params.userImages && params.userImages.length > 0 && ctx.chatMedia) {
          for (const att of params.userImages) {
            const loaded = ctx.chatMedia.readImage(att.mediaId, { conversationId: convId, roundId: params.imageSourceJob ?? jobId })
            if (!loaded.ok) {
              throw new WorkbenchError('NOT_FOUND', `本轮附带的图片「${att.name}」不可读取（${loaded.reason}）。`, 404)
            }
            const prepped = prepareModelImagePayload(loaded.buffer, {
              maxEdge: params.modelImageResize?.maxDimension,
              maxBytes: params.modelImageResize?.maxBytes,
            })
            preparedModelImages.push({
              type: 'image',
              data: prepped.data,
              mimeType: prepped.mimeType,
            })
          }
        }
        return preparedModelImages
      }

      const registry = getDefaultAgentRuntimeRegistry()
      let sessionsDir = params.receiptTransfer || params.professional ? join(privateCwd, 'receipt-session')
        : params.sessionsDir
      if (params.receiptTransfer || params.professional) {
        mkdirSync(sessionsDir, { recursive: true })
        toolBridge.verifyRecipient?.()
      }
      if (ctx.contextSync?.isConversationInvalidated(convId))
        throw new WorkbenchError('CONFLICT', '原会话已失效，请新建干净会话。', 409)
      const runtime = registry.get(host)
      const automatedSandbox = runtime?.automatedSandboxMode ?? 'off'
      if (params.automatedMatter && (params.home || params.userImages?.length ||
          (automatedSandbox !== 'required' && params.sandboxMode === 'required'))) {
        throw new WorkbenchError('FORBIDDEN', '不能降低当前沙箱限制或向自动任务传递个人材料。', 403)
      }
      params.verifyChannelDelivery?.()
      const runSegment = async (toolBridge: RoundToolBridgeState, sessionsDir: string) => {
        const attempt = state.attempt
        const callBase = state.status.stats.calls
        const preparedModelImages = prepareImages()
        return runPlaybookTurn(ctx, params, {
          purpose: 'bot-round',
          dataDir: ctx.store.directory,
          runId: jobId,
          privateCwd,
          automatedMatter: params.automatedMatter,
          explorationDeadline: params.delegation && params.matterId && !params.matterExpert && !params.receivingSummary &&
            !params.automatedMatter && params.accessMode === 'readOnly' ? params.delegation.deadlineMs : undefined,
          workingDir: params.automatedMatter ? null : params.workingDir,
          sessionsDir: params.automatedMatter ? undefined : sessionsDir,
          sessionId: attempt || isolated || params.matterId && registry.get(host)?.ordinaryOnly ? null : params.priorDshSessionId,
          sessionFile: attempt || isolated || params.matterId && registry.get(host)?.ordinaryOnly ? null : params.priorPiSessionFile,
          reviewSchema:checked?.schema,
          prompt: (params.guiPolicy?.browserUnavailable
            ? toolBridge.prompt + '\n\n本轮浏览器不可用，请继续处理可完成的部分。不要连接个人浏览器或改用其他浏览器工具。'
            : toolBridge.prompt)+reviewFormat,
          ...(preparedModelImages.length > 0 ? { images: preparedModelImages } : {}),
          model: params.model,
          // Only the default for one fully prepared semantic review. Preserve
          // any explicit seat setting and all other runtime requests.
          thinkingLevel: params.thinkingLevel ?? (checked?.prepared && runtime?.preparedReviewThinkingLevel || null),
          readOnly: params.accessMode === 'readOnly',
          sandboxMode: params.automatedMatter ? automatedSandbox : params.sandboxMode,
          extensionPolicy: params.automatedMatter ? 'none' : params.extensionPolicy,
          extensionSkipReason: params.extensionSkipReason,
          hasProjectCheckout: params.hasValidCheckout,
          collaboration: params.channelCall ? {
            channelId: params.channelId ?? params.delegation?.sourceChannel,
            role: params.channelCall,
            tools: toolBridge.editServer.delegationTools?.map(t => t.name) ?? [],
          } : undefined,
          editServer: toolBridge.editServer,
          verifyRecipient: toolBridge.verifyRecipient,
          signal: state.signal,
          attemptId: attempt,
          contextControl: state.enabled,
          onProcessExited: closed => { if (attempt === state.attempt) state.exit(closed) },
          onConfiguration: (cfg) => {
            if (attempt) state.checkActivation(cfg.version ?? '')
            else state.setVersion(cfg.version ?? '')
            toolBridge.subagents?.bind(cfg)
            params.verifyChannelDelivery?.()
            if (attempt || params.channelCall || params.professional) {
              toolBridge?.verifyRecipient?.()
              if (params.model && (cfg.provider !== params.model.provider || cfg.model !== params.model.id))
                throw new WorkbenchError('CONCURRENT_CHANGE', '接收服务或实际模型已变化，请核对频道接收范围。', 409)
            }
            ctx.store.commitEffects({
              events: [
                {
                  jobId,
                  kind: 'acpConfiguration',
                  payload: {
                    host: cfg.host,
                    provider: cfg.provider,
                    model: cfg.model,
                    version: cfg.version,
                    thinkingLevel: cfg.thinkingLevel,
                    readOnly: cfg.readOnly,
                    sandboxMode: params.sandboxMode,
                    sandboxTriggerSource: params.sandboxTriggerSource,
                    extensionPolicy: params.extensionPolicy,
                  },
                  createdAt: new Date().toISOString(),
                },
              ],
            })
            ctx.onChanged?.()
          },
          onEvent: (kind, payload) => {
            if (attempt !== state.attempt) return
            if (attempt && payload && typeof payload === 'object') {
              const item = asObject(payload)
              payload = { ...item, attemptId: attempt,
                ...(typeof item.itemId === 'string' ? { itemId: 'resume-' + item.itemId } : {}),
                ...(typeof item.callIndex === 'number' ? { callIndex: item.callIndex + callBase } : {}),
                ...(kind === 'botModelCall' && typeof item.index === 'number' ? { index: item.index + callBase } : {}) }
            }
            if (kind === 'piUsage') payload = state.usage(asObject(payload))
            if (state.event(kind, asObject(payload)) === false) return
            if (kind === 'botModelCall' && asObject(payload).status === 'running') toolBridge?.nextModelRequest?.()
            if (kind === 'piTool' || kind === 'botModelCall') payload = redactToolFields(payload)
            if (kind === 'botSteerStatus') {
              const run = ctx.activeJobs.get(jobId)
              const event = asObject(payload)
              if (run && run.pendingSteerRequestId === event.requestId &&
                  (event.status === 'consumed' || event.status === 'accepted' || event.status === 'rejected')) delete run.pendingSteerRequestId
            }
            if (kind === 'hostCompactionState') {
              if (asObject(payload).status === 'started') ctx.handoff?.contexts.cancelPreparation(convId, assistantId)
              const state = asObject(payload)
              if (state.status === 'disabled') autoCompactionDisabled = true
              else {
                compactionState = String(state.status)
                if (compactionState === 'unknown') autoCompactionDisabled = false
              }
            }
            if (kind === 'hostCompacted' || kind === 'botHostCompacted') {
              observedHostCompacted = true
              waitingForReading = true
              liveContextUsage = null
            }
            if (kind === 'acpContextUsage' && payload && typeof payload === 'object') {
              const p = payload as { used?: unknown; size?: unknown }
              const usedVal = typeof p.used === 'number' && Number.isFinite(p.used) ? p.used : null
              const sizeVal = typeof p.size === 'number' && Number.isFinite(p.size) ? p.size : null
              if (usedVal !== null || sizeVal !== null || p.used === null) {
                const nextUsage = computeContextUsageSnapshot({
                  used: usedVal,
                  size: sizeVal,
                  model: params.model,
                })
                liveContextUsage = nextUsage
                observedReading = true
                waitingForReading = false
                const levelChanged = nextUsage.warningLevel !== lastPersistedWarningLevel
                const ratioDelta =
                  nextUsage.ratio !== null && lastPersistedUsageRatio !== null
                    ? Math.abs(nextUsage.ratio - lastPersistedUsageRatio)
                    : nextUsage.ratio !== null
                      ? 1
                      : 0
                if (levelChanged || ratioDelta >= 0.02) {
                  lastPersistedUsageRatio = nextUsage.ratio
                  lastPersistedWarningLevel = nextUsage.warningLevel
                  const existingSess = ctx.directoryRepo.find(BOT_SESSION_KIND, convId)
                  if (existingSess && !isolated && !attempt) {
                    ctx.directoryRepo.save(BOT_SESSION_KIND, convId, {
                      ...existingSess,
                      contextUsage: nextUsage,
                      updatedAt: new Date().toISOString(),
                    } as ModelRow)
                  }
                }
              }
            }
            ctx.store.commitEffects({
              events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
            })
            ctx.onChanged?.()
          },
        }, turn => registry.runTurn(host,turn)).finally(() => toolBridge?.subagents?.finish())
      }
      let res: Awaited<ReturnType<typeof runSegment>>
      try {
        res = await runSegment(toolBridge, sessionsDir)
        if (state.frozen) throw new WorkbenchError('CONFLICT', '本段已暂停。', 409)
      } catch (error) {
        if (controller.signal.aborted) throw error
        if (error instanceof WorkbenchError && error.code === 'MODEL_CONTEXT_OVERFLOW' &&
            state.enabled && state.status.capabilities.requestHold && !state.frozen)
          state.freeze('模型明确报告上下文超限')
        if (!state.frozen) throw error
        toolBridge.editServer.disarm()
        await toolBridge.editServer.close()
        if (!state.canResume || !state.exited || !params.rebuildPrompt ||
            !await toolBridge.editServer.waitSettled() || toolBridge.wasQuestionDisconnected())
          throw new WorkbenchError('CONFLICT', state.blockedReason + '。未能安全切换执行段，进度已保留。', 409)
        await toolBridge.verifyRecovery()
        const receipts = await toolBridge.checkWrites()
        if (receipts.uncertain || receipts.changed || receipts.verified !== receipts.recorded ||
            [...params.diffs.values()].some(file => file.mixed))
          throw new WorkbenchError('CONFLICT', '原段写入无法完整核实，已保存进度，未重放操作。', 409)
        toolBridge.releaseApprovalClaim()
        params.priorWrites = { paths: new Set([...(params.priorWrites?.paths ?? []), ...params.diffs.keys()]), unknown: false }
        params.prompt = state.resume(params.rebuildPrompt())
        params.nativeResumed = false
        sessionsDir = join(privateCwd, 'resume-' + jobId)
        mkdirSync(sessionsDir, { mode: 0o700 })
        observedReading = waitingForReading = autoCompactionDisabled = observedHostCompacted = false
        compactionState = 'unknown'
        liveContextUsage = lastPersistedUsageRatio = null
        lastPersistedWarningLevel = 'unknown'
        toolBridge = await openBridge()
        await toolBridge.verifyRecovery()
        res = await runSegment(toolBridge, sessionsDir)
        if (state.frozen) throw new WorkbenchError('CONFLICT', state.blockedReason ?? '续办再次受阻。', 409)
      }
      await toolBridge.checkDelivery?.()
      const nextSessionFile = isolated || state.attempt ? undefined : res.sessionFile ?? registry.prepareSession(host, { sessionsDir }).sessionFile
      const liveSession = ctx.contextSync?.getSession(convId)
      const usageSnapshot = computeContextUsageSnapshot({
        used: waitingForReading || (res.hostCompacted && !observedHostCompacted)
          ? null : res.latestContextUsed ?? (observedReading ? liveContextUsage?.used : null),
        size: res.latestContextSize ?? liveContextUsage?.size,
        model: res.model ?? params.model,
      })
      const turnCompacted = observedHostCompacted || Boolean(res.hostCompacted)
      if (turnCompacted && !observedHostCompacted) {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'hostCompacted',
              payload: { host, notice: '检测到宿主发生压缩，下轮将自动冷重建并重注静态基线。' },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      }
      const nextSession: StoredConversationSession = {
        host,
        assistantId,
        roundCount: nextRoundCount,
        matterId: params.matterId ?? null,
        staticBaselineDigest: params.staticBaselineDigest,
        ...(!state.attempt && res.sessionId ? { dshSessionId: res.sessionId } : {}),
        ...(nextSessionFile ? { piSessionFile: nextSessionFile } : {}),
        contextMode: params.contextMode,
        seenMemories: params.seenMemories,
        seenProjectFacts: params.seenProjectFacts,
        seenSkills: params.seenSkills,
        seenRepoFactsDigest: params.seenRepoFactsDigest,
        seenRepoFactsSecurityState: params.seenRepoFactsSecurityState,
        readSkillIds: [...readSkillsInTurn],
        hostCompacted: turnCompacted,
        rebuildRequired: !!state.attempt || automaticContext?.trigger === 'projection' || !!params.transientContext || !autoCompactionDisabled || compactionState === 'started' || compactionState === 'failed' || params.historyGap || turnCompacted,
        compactionState: turnCompacted ? 'completed' : compactionState,
        autoCompactionDisabled,
        ...(params.usedManualSkill ? { usedManualSkill: true } : {}),
        invalidatedNeedsFresh: liveSession?.invalidatedNeedsFresh === true,
        invalidatedReason: liveSession?.invalidatedReason ?? null,
        invalidatedAt: liveSession?.invalidatedAt ?? null,
        contextUsage: usageSnapshot,
        ...(automaticContext ? { automaticContext } : {}),
        updatedAt: new Date().toISOString(),
      }
      if (!isolated && !liveSession?.invalidatedNeedsFresh)
        ctx.directoryRepo.save(BOT_SESSION_KIND, convId, nextSession as unknown as ModelRow)
      const children = toolBridge.subagents?.summary()
      const parentTokens = 'turnTokens' in res ? res.turnTokens : res.tokensUsed
      resultPayload = {
        ...(children && { subagents: children, tokensUsed: parentTokens != null && children.tokens !== null
          ? parentTokens + children.tokens : null }),
        sessionId: isolated || state.attempt ? undefined : res.sessionId,
        ...(!isolated && nextSessionFile ? { sessionFile: nextSessionFile } : {}),
        stopReason: res.stopReason,
        model: res.model,
        contextUsage: usageSnapshot,
        ...(turnCompacted ? { hostCompacted: true } : {}),
      }
    }
  } catch (error) {
    if ((observedHostCompacted || task?.frozen || task?.attempt) && !params.professional && !params.automatedMatter && !params.receiptTransfer) {
      const prevSess = ctx.directoryRepo.find(BOT_SESSION_KIND, convId)
      ctx.directoryRepo.save(BOT_SESSION_KIND, convId, {
        ...(prevSess ?? {}),
        host,
        assistantId,
        rebuildRequired: true,
        hostCompacted: observedHostCompacted,
        updatedAt: new Date().toISOString(),
      } as ModelRow)
    }
    if (task?.frozen && !controller.signal.aborted && error instanceof WorkbenchError && error.code === 'CANCELED')
      error = new WorkbenchError('CONFLICT', task.blockedReason ?? '续办再次受阻，进度已保存。', 409)
    const msg = error instanceof Error ? error.message : String(error)
    const receiverChanged = !!params.matterId && error instanceof WorkbenchError && error.code === 'CONCURRENT_CHANGE'
    const unverified = error instanceof WorkbenchError && error.context?.nativeExit === 'unverified'
    const isCancel = (!receiverChanged && !unverified && controller.signal.aborted) || (error instanceof WorkbenchError && error.code === 'CANCELED')
    finalStatus = isCancel ? 'canceled' : 'failed'
    finalError = isCancel
      ? null
      : {
          code: unverified ? 'native_exit_unverified' : error instanceof WorkbenchError ? error.code : 'IO',
          message: msg,
        }
  } finally {
    if (!controller.signal.aborted && (toolBridge?.wasQuestionDisconnected() || waiters.size > 0)) {
      if (finalError?.code !== 'native_exit_unverified') {
        finalStatus = 'interrupted'
        if (!params.matterId || finalError?.code !== 'CONCURRENT_CHANGE') {
          finalError = { code: 'INTERRUPTED', message: '等待答复时宿主连接中断。原问题可用于准备续办。' }
        }
      }
      toolBridge?.editServer.disarm()
      controller.abort()
    }
    ctx.structuredInputs?.expireForJob(jobId, finalStatus)
    await toolBridge?.editServer.close()
    // A disconnected HTTP client can leave an async write check or rollback running.
    if (toolBridge && getDefaultAgentRuntimeRegistry().get(host)?.tracksWorkspaceWrites) {
      await toolBridge.editServer.waitSettled(Infinity)
      if (params.uncertainWrites?.size && finalStatus === 'completed') {
        finalStatus = 'interrupted'
        finalError = { code: 'INTERRUPTED', message: '写入回执不完整，请核对原轮结果，勿重复提交。' }
      }
      if (params.diffs.size || params.uncertainWrites?.size) {
        resultPayload = { ...resultPayload, writeReceipt: await toolBridge.checkWrites() }
      }
    }
    await guiBroker?.cleanup({ crashed: finalStatus === 'failed' || finalStatus === 'interrupted' })
    rmSync(privateCwd, { recursive: true, force: true })
    toolBridge?.releaseApprovalClaim()
    params.writeClaim?.release()
  }

  const terminalContext = task?.terminal(finalStatus)
  if (task) resultPayload = { ...resultPayload, contextStatus: task.status }
  finalizeRound(ctx, {
    terminalContext,
    params,
    finalStatus,
    finalError,
    resultPayload,
    guiBroker,
  })
  if (params.contextMode === 'auto' && finalStatus === 'completed' && resultPayload?.contextUsage && !params.matterId &&
      !params.delegation && !params.receiptTransfer && !params.automatedMatter && !params.matterExpert &&
      !params.fromQueuedNote && !params.separateAnswer && !params.ignoredMemoryIds?.length && !params.unknownReceipt) {
    try {
      const usage = resultPayload.contextUsage as import('../bot-context-sync.js').ContextUsageSnapshot
      ctx.handoff?.contexts.observeContext(convId, assistantId, host, usage,
        !!resultPayload.hostCompacted || compactionState === 'started', observedHostCompacted && usage.ratio !== null)
    } catch {
      // Optional preparation must never change the result of a committed round.
    }
  }
}

/**
 * FR-01.2 / Wave 3.5 FR-02.3: Execute one strictly read-only Heartbeat follow-up using the
 * real assistant & solo-chat context (zero file writes, zero edit grant, zero draft mutation,
 * zero setup/question tools).
 */
export async function runReadOnlyHeartbeat(
  ctx: RoundRuntimeContext,
  watcher: StoredBotWatcher,
): Promise<string> {
  const convId = watcher.conversationId
  if (!convId) {
    throw new WorkbenchError('INVALID_INPUT', 'Heartbeat 缺少目标单聊会话 ID。')
  }
  if (ctx.contextSync?.isConversationInvalidated(convId)) {
    throw new WorkbenchError('CONFLICT', '原会话上下文已失效，请新建干净会话后按需重设。', 409)
  }
  if (isConversationBusy(ctx, convId)) {
    throw new WorkbenchError('CONFLICT', '单聊会话当前忙碌，禁止抢占。', 409)
  }
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (conv?.contextMode === 'temporary') throw new WorkbenchError('FORBIDDEN', '临时话题不支持后台跟进。', 403)
  if (!conv || conv.archived === true) {
    throw new WorkbenchError('CONFLICT', '目标单聊会话不存在或已归档。', 409)
  }
  const catalogRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistants = asArray(catalogRaw?.assistants)
  const assistant = assistants.find(a => a.id === conv.ownerId && a.archived !== true)
  if (!assistant) {
    throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档。', 409)
  }
  const assistantId = String(assistant.id)
  const assistantSettings = asObject(assistant.settings)
  const assistantName = String(assistantSettings.name ?? assistantId)
  const profile = typeof assistantSettings.profile === 'string' ? assistantSettings.profile : 'custom'
  const profileInstruction = PROFILE_INSTRUCTIONS[profile] ?? ''
  const assistantInstruction = String(assistantSettings.instruction ?? '')
  const options = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId))
  const pid = String(asObject(conv.checkout).projectId ?? '') || null
  if (conv.delegationIsolated || conv.unavailableProject || (watcher.projectId ?? null) !== pid ||
    (pid && ctx.store.find('projects', pid)?.active !== true))
    throw new WorkbenchError('CONFLICT', '跟进范围已变化，请重新核实。', 409)
  const savedMemories = personalForTurn(options, pid, true)
    .filter(m => m.pinned !== false).map(m => String(m.text))
  const priorTurns = resolvePriorTurns(ctx, convId).slice(-4)
  const runtime = asObject(conv.runtime ?? assistantSettings.runtime)
  const registry = getDefaultAgentRuntimeRegistry()
  const preferredHost = registry.resolveDefaultHost(runtime.host)
  const rawModel = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
    ? (runtime.model as { provider?: unknown, id?: unknown })
    : null
  const requestedModel = rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
    ? { provider: rawModel.provider, id: rawModel.id }
    : null
  if (registry.get(preferredHost)?.ordinaryOnly) throw new WorkbenchError('NOT_READY', '当前助手的宿主不支持定时跟进。', 503)
  if (registry.requiresExplicitModel(preferredHost) && !requestedModel) {
    const hostName = registry.get(preferredHost)?.displayName ?? preferredHost
    throw new WorkbenchError('INVALID_INPUT', `该 ${hostName} 助手尚未选择模型，无法执行自动跟进。`, 400)
  }

  const resolved = await registry.resolveAvailableHost(ctx.store.directory, {
    preferredHost,
    selectedModel: requestedModel,
    requireIsolated: false,
  })
  const host: AgentHostKind | null = resolved?.host ?? null
  const actualModel = resolved?.model ?? null

  const heartbeatPrompt = [
    `你是 YSS 工作台助手「${assistantName}」，正在执行一次严格只读的定时单聊跟进（Heartbeat）。`,
    '绝对禁令：不得修改任何文件、不得申请编辑授权、不得发起工具调用或配置提案，仅输出一段简明扼要的中文跟进观察摘要（不超过 300 字）。',
    profileInstruction ? `# Profile 默认规则\n${profileInstruction}` : '',
    assistantInstruction.trim() ? `# 角色指令\n${assistantInstruction.trim()}` : '',
    savedMemories.length ? `# 已保存长期偏好\n${savedMemories.map((m, i) => `${i + 1}. ${m}`).join('\n')}` : '',
    priorTurns.length
      ? `# 最近单聊上下文\n${priorTurns.map((t, i) => `第 ${i + 1} 轮 用户：${t.prompt.slice(0, 400)}\n助手：${t.reply.slice(0, 600)}`).join('\n\n')}`
      : '# 最近单聊上下文\n（尚无历史对话）',
    `# 本次跟进检查目标\n${watcher.prompt || watcher.title}`,
  ].filter(Boolean).join('\n\n')

  if (!host) {
    // Host temporarily unavailable: surface as transient_error in BotWatcherService so checksUsed is NOT decremented.
    throw new WorkbenchError('NOT_READY', '本机 Pi/DSH 宿主当前未就绪，本次 Heartbeat 记为临时异常（不扣减检查次数）。', 503)
  }

  const runId = newId()
  const privateCwd = join(ctx.store.directory, 'tmp', 'bot-heartbeat-cwd', runId)
  mkdirSync(privateCwd, { recursive: true })
  try {
    if (ctx.contextSync?.isConversationInvalidated(convId))
      throw new WorkbenchError('CONFLICT', '原会话已失效，请新建干净会话。', 409)
    if (parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId)).revision !== options.revision ||
      (pid && ctx.store.find('projects', pid)?.active !== true))
      throw new WorkbenchError('CONFLICT', '跟进前记忆或工程已变化。', 409)
    const res = await registry.runTurn(host, {
      dataDir: ctx.store.directory,
      runId,
      privateCwd,
      prompt: heartbeatPrompt,
      model: actualModel,
      readOnly: true,
    })
    const text = (res.text || '').trim().slice(0, 1200)
    return text || `只读跟进完成（${assistantName}）：当前会话暂无新增待办变化。`
  } finally {
    try { rmSync(privateCwd, { recursive: true, force: true }) } catch {}
  }
}
