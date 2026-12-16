import { getDefaultAgentRuntimeRegistry, startEditServer } from '../../../agent-runtime/index.js'
import {
  inspectCandidateAudit,
  type DeliveryCandidate,
  type StoredVerifierCredential,
  type StoredVerifierSpec,
} from '../../../execution-sandbox/index.js'
import { newId } from '../../../../store.js'
import {
  isProcessGroupAlive,
  terminateProcessGroup,
  type StoredQueueItem,
} from '../../infrastructure/unified-queue.js'
import { executeDefaultMandateSubTurn } from '../bot-mandate-executors.js'
import {
  pathCoveredBy,
  pathHitsForbidden,
  type MandateReadOnlyToolTrace,
  type MandateSuspendCategory,
  type StoredMandate,
  type StoredMandateCycle,
  type SubTurnExecutionContext,
  type SubTurnExecutionResult,
} from '../bot-mandate-types.js'
import {
  defaultIsRepoFactExplicitlyAuthorized,
  type DeliverySkillDescriptor,
} from '../delivery/delivery-helpers.js'
import {
  assertMandateAuthority,
  assertCapabilitiesReady,
  getMandateRecord,
  evaluateVerifierOutcome,
  persistCycleSnapshotOnly,
  recordCredentialOnCycle,
  verifyLockedVerifiersUnchanged,
  type MandateRuntimeContext,
} from './mandate-helpers.js'
import { checkIsolatedPath } from '../delivery/delivery-continuity.js'
import type { DeliveryWindow } from '../bot-delivery-types.js'
import { buildMandateSubTurnPrompt } from './mandate-prompt.js'

export interface MandateSubTurnOutcome {
  readonly suspendTrigger: { category: MandateSuspendCategory, message: string, minimalRequest?: string } | null
}

export async function runMandateSubTurn(
  ctx: MandateRuntimeContext,
  params: {
    mandate: StoredMandate
    cycle: StoredMandateCycle
    candidate: DeliveryCandidate
    candidateDir: string
    sessionsDir: string
    queueItem: StoredQueueItem
    controller: AbortController
    allLockedVerifiers: ReadonlyMap<string, StoredVerifierSpec>
    feedbackNote: string | null
    window?: DeliveryWindow
  },
): Promise<MandateSubTurnOutcome> {
  const {
    mandate,
    cycle,
    candidate,
    candidateDir,
    sessionsDir,
    queueItem,
    controller,
    allLockedVerifiers,
    feedbackNote,
  } = params

  const roundNo = cycle.roundsUsed + 1
  const subTurnStartMs = Date.now()
  const subTurnStartedAt = new Date().toISOString()
  const filesWritten: string[] = []
  const verifiersCalled: string[] = []
  let suspendTrigger: { category: MandateSuspendCategory, message: string, minimalRequest?: string } | null = null
  const subTurnAbort = new AbortController()
  const linkAbort = () => subTurnAbort.abort()
  controller.signal.addEventListener('abort', linkAbort, { once: true })

  const triggerSuspendNow = (category: MandateSuspendCategory, message: string, minimalRequest?: string) => {
    if (!suspendTrigger) suspendTrigger = { category, message, minimalRequest }
    editServer.disarm()
    subTurnAbort.abort()
  }

  const lockedSkillsAsDiscovered: DeliverySkillDescriptor[] = (mandate.lockedSkills ?? []).map(s => ({
    ...s,
    available: true,
    reason: null,
    enabled: true,
  }))
  const readOnlyToolCalls: MandateReadOnlyToolTrace[] = []
  const cognition = ctx.deps.cognition
  const allowRepoFactFn = cognition?.isRepoFactExplicitlyAuthorized ?? defaultIsRepoFactExplicitlyAuthorized
  const scopedReadOnlyTools = ctx.deps.botSearch && cognition?.createScopedReadOnlyTools
    ? cognition.createScopedReadOnlyTools({
        sessionKey: `mandate:${mandate.id}:r${roundNo}`,
        workbench: ctx.workbench,
        store: ctx.store,
        searchService: ctx.deps.botSearch,
        scope: { kind: 'mandate', projectId: mandate.implement.projectId },
        skillCheckoutRoot: candidateDir,
        skillPathAllowed: path => pathCoveredBy(path, mandate.implement.readPaths),
        forbiddenDirs: mandate.implement.forbiddenDirs,
        enabledSkills: lockedSkillsAsDiscovered,
        onTrace: (evt) => {
          readOnlyToolCalls.push({ at: new Date().toISOString(), ...evt })
        },
      })
    : null

  const checkWriter = async () => {
    if (mandate.coordinatorId) await ctx.deps.recheckCoordinator?.(mandate)
    const window = await ctx.delivery.verifySpecUnchanged(mandate.deliveryId, mandate)
    const current = ctx.delivery.inspectAssistantConfig(mandate.implement.assistantId, mandate.implement.projectId,
      mandate.implement.writePaths, true)
    if (current.effectiveConfigDigest !== mandate.implement.effectiveConfigDigest) throw new Error('助手配置或授权已变动。')
    assertMandateAuthority(ctx, mandate)
    const latest = getMandateRecord(ctx, mandate.id).mandate
    if (controller.signal.aborted || latest.status !== 'running' || latest.revisionNo !== mandate.revisionNo) {
      throw new Error('原委托已暂停、撤权或更换修订。')
    }
    return window
  }
  const host = mandate.implement.runtimeHost ?? 'dsh'
  const controlled = !!getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly
  const editServer = await startEditServer({
    root: candidateDir, host, controlledHost: 'mandate', textToolErrorCodes: controlled, skipUnchangedWrites: controlled,
    readOnly: false,
    verifyToolAccess: controlled ? async name => {
      controller.signal.throwIfAborted()
      if (name !== 'edit' && name !== 'write' && name !== 'run_verifier') await checkWriter()
    } : undefined,
    beforeWrite: async change => {
      const verify = () => checkWriter().catch(error => {
        triggerSuspendNow('team_goal_drifted', error instanceof Error ? error.message : '无法核实团队步骤。')
        throw error
      })
      const window = await verify()
      if (!window?.paths) return
      // A denied paused item must not cancel a proven independent write in this same job.
      await checkIsolatedPath(candidate, window.paths, change)
      if (JSON.stringify(window) !== JSON.stringify(await verify())) throw new Error('续办范围已变化，请按当前范围重试。')
    },
    // FR-08.2 / CM-Q10: CONTEXT.md / docs/project-facts.md writable ONLY when explicitly listed in mandate.implement.writePaths!
    allowRepoFactWrite: rel => allowRepoFactFn(rel, mandate.implement.writePaths),
    canReadPath: rel =>
      !pathHitsForbidden(rel, mandate.implement.forbiddenDirs) &&
      pathCoveredBy(rel, mandate.implement.readPaths),
    canWritePath: rel =>
      !pathHitsForbidden(rel, mandate.implement.forbiddenDirs) &&
      pathCoveredBy(rel, mandate.implement.writePaths),
    // FR-04.2: Scoped read-only retrieval tools return structured 403 error and NEVER trigger onBoundaryViolation!
    ...(scopedReadOnlyTools
      ? {
          onSearchMemoryAndHistory: scopedReadOnlyTools.onSearchMemoryAndHistory,
          onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
          onReadSkill: scopedReadOnlyTools.onReadSkill,
        }
      : {}),
    onBoundaryViolation: (evt) => {
      triggerSuspendNow(
        'path_out_of_bounds',
        evt.reason,
        evt.kind === 'write' ? `请求将 ${evt.path} 加入写入白名单` : `请求将 ${evt.path} 加入允许读取范围`,
      )
    },
    onFileWritten: async (evt) => {
      filesWritten.push(evt.path)
      try {
        const postWriteAudit = await inspectCandidateAudit(candidate, {
          includePatch: false,
          expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
        })
        cycle.lastKnownTreeDigest = postWriteAudit.worktreeDigest
        persistCycleSnapshotOnly(ctx, mandate.id, cycle)
      } catch {
        // Post-turn / verifier audit will capture the digest if intermediate snapshot fails.
      }
    },
    onAskQuestion: async (input) => {
      cycle.pendingQuestion = {
        id: newId(),
        prompt: input.prompt,
        reason: input.reason,
        options: input.options,
        askedAt: new Date().toISOString(),
        answer: null,
        answeredAt: null,
      }
      triggerSuspendNow(
        'business_question',
        `实现 Bot 提出业务待答问题：${input.prompt}`,
        input.reason || '请在原问题卡提交答复后沿用原修订续跑。',
      )
      return '（已转入挂起待答复）'
    },
    onRunVerifier: async (input) => {
      const locked = allLockedVerifiers.get(input.verifierId)
      if (!locked) {
        const msg = `验证越权：验证项「${input.verifierId}」未在当前 Mandate v${mandate.revisionNo} 中锁定。`
        triggerSuspendNow('verifier_unauthorized', msg, `如需允许，请签发新修订锁定验证项 ${input.verifierId}`)
        return { text: msg, isError: true }
      }
      try {
        ctx.verifiers.validateFilterTarget(locked, candidateDir, input.target)
      } catch (error) {
        const msg = error instanceof Error ? error.message : '受控验证筛选参数未通过结构化校验。'
        triggerSuspendNow('verifier_unauthorized', `验证越权：${msg}`)
        return { text: msg, isError: true }
      }
      // Checkpoint #4: Fail-Closed capability & verifier config check before every verifier run (FR-08.3 / AC-15).
      try {
        await assertCapabilitiesReady(ctx, '受控验证执行前')
      } catch (error) {
        const msg = error instanceof Error ? error.message : '受控验证隔离能力缺失。'
        triggerSuspendNow('capability_unavailable', msg)
        return { text: msg, isError: true }
      }
      const vDrift = verifyLockedVerifiersUnchanged(ctx, mandate)
      if (vDrift) {
        triggerSuspendNow('external_drift', vDrift)
        return { text: vDrift, isError: true }
      }

      try {
        await checkWriter()
      } catch (error) {
        const message = error instanceof Error ? error.message : '原团队步骤或委托不可用。'
        triggerSuspendNow('team_goal_drifted', message)
        return { text: message, isError: true }
      }
      verifiersCalled.push(locked.id)
      let cred: StoredVerifierCredential
      try {
        cred = await ctx.verifiers.runVerifier({
          upstream: ctx.deps.readUpstream?.(mandate),
          store: ctx.store,
          projectId: mandate.implement.projectId,
          mainCheckoutRoot: mandate.implement.checkout.rootPath,
          commonGitDir: mandate.implement.checkout.gitBaseline.commonDir,
          candidate,
          verifier: locked,
          filterTarget: input.target ?? null,
          timeoutMs: Math.min(mandate.budget.verifierTimeoutMs, locked.defaultTimeoutMs),
          deliveryId: mandate.deliveryId,
          mandateId: mandate.id,
          mandateRevision: mandate.revisionNo,
          signal: subTurnAbort.signal,
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        triggerSuspendNow('verifier_runner_error', `受控验证运行器异常（Fail-Closed）：${msg}`)
        return { text: msg, isError: true }
      }
      recordCredentialOnCycle(cycle, cred)
      cycle.lastKnownTreeDigest = cred.worktreeDigestAfter
      persistCycleSnapshotOnly(ctx, mandate.id, cycle)
      const stopCheck = evaluateVerifierOutcome(mandate, cycle, cred)
      if (stopCheck) {
        triggerSuspendNow(stopCheck.category, stopCheck.message, stopCheck.minimalRequest)
      }
      return {
        text: `verifier=${locked.id} status=${cred.status} exitCode=${cred.exitCode ?? 'null'} durationMs=${cred.durationMs}\n${cred.logExcerpt}`,
        isError: cred.status !== 'passed',
      }
    },
  })

  const leaseId = `acp-${mandate.id}-r${roundNo}`
  const invalidation = ctx.mandateRepo.factInvalidation(mandate.id, mandate.revisionNo)
  if (invalidation) {
    controller.signal.removeEventListener('abort', linkAbort)
    await editServer.close()
    return { suspendTrigger: { category: 'project_facts_invalidated', message: invalidation } }
  }
  if (controller.signal.aborted || getMandateRecord(ctx, mandate.id).mandate.status !== 'running') {
    controller.signal.removeEventListener('abort', linkAbort)
    await editServer.close()
    return { suspendTrigger: null }
  }
  const queuedBatch = ctx.deps.queuedNotes
    ? ctx.deps.queuedNotes.consumeForMandateSubTurn(mandate.id, roundNo)
    : { consumed: [], promptSection: null }
  const mergedFeedback = [feedbackNote, queuedBatch.promptSection].filter(Boolean).join('\n\n') || null
  const topicHitReasons: string[] = []
  const usage = {}
  let prompt: string
  try {
    prompt = buildMandateSubTurnPrompt(ctx, mandate, cycle, roundNo, mergedFeedback, candidateDir, topicHitReasons, usage, params.window)
  } catch (error) {
    controller.signal.removeEventListener('abort', linkAbort)
    await editServer.close()
    return { suspendTrigger: { category: 'external_drift', message: error instanceof Error ? error.message : '原材料不可用。' } }
  }

  let lastSpawnedPgid: number | null = null
  let observedHostCompacted = false
  let subResult: SubTurnExecutionResult = { sessionId: cycle.sessionId, text: '', stopReason: 'end_turn' }
  try {
    if (!controlled) editServer.arm()
    subResult = await ctx.subTurnExecutor({
      mandate,
      cycle,
      candidate,
      roundNo,
      prompt,
      editServer,
      sessionsDir,
      sessionId: cycle.sessionId,
      signal: subTurnAbort.signal,
      verifyRecipient: () => {
        subTurnAbort.signal.throwIfAborted()
        assertMandateAuthority(ctx, mandate)
        if (getMandateRecord(ctx, mandate.id).mandate.status !== 'running') throw new Error('原委托已停写。')
      },
      onHostCompacted: () => {
        observedHostCompacted = true
      },
      onProcessSpawned: (info) => {
        lastSpawnedPgid = info.pgid
        ctx.queue.recordProcessLease({
          id: leaseId,
          kind: 'acp',
          pgid: info.pgid,
          pid: info.pid,
          queueItemId: queueItem.id,
          deliveryId: mandate.deliveryId,
          mandateId: mandate.id,
          worktree: candidate.worktree,
          editServerPort: editServer.port,
          startedAt: new Date().toISOString(),
        })
      },
      onProcessExited: (closed) => {
        const groupDead =
          closed !== false && (lastSpawnedPgid === null || !isProcessGroupAlive(lastSpawnedPgid))
        if (groupDead) {
          ctx.queue.clearProcessLease(leaseId)
        }
      },
    })
  } catch (error) {
    if (!suspendTrigger && !controller.signal.aborted) {
      const msg = error instanceof Error ? error.message : String(error)
      suspendTrigger = { category: 'verifier_runner_error', message: `执行子轮异常中断：${msg}` }
    }
  } finally {
    controller.signal.removeEventListener('abort', linkAbort)
    editServer.disarm()
    await editServer.waitSettled(2_000)
    await editServer.close()
    if (lastSpawnedPgid === null || !isProcessGroupAlive(lastSpawnedPgid)) {
      ctx.queue.clearProcessLease(leaseId)
    } else {
      const terminated = await terminateProcessGroup(lastSpawnedPgid)
      if (terminated) {
        ctx.queue.clearProcessLease(leaseId)
      }
    }
  }

  // Accumulate active execution elapsed time ONLY while actively executing (AC-04).
  // Pure business_question pauses do not burn `maxRounds === 1` unless excessive question churn occurs.
  cycle.activeElapsedMs += Math.max(0, Date.now() - subTurnStartMs)
  const finalTrigger = suspendTrigger as { category: MandateSuspendCategory, message: string, minimalRequest?: string } | null
  if (finalTrigger?.category === 'business_question') {
    const nextQCount = (cycle.questionCount ?? 0) + 1
    cycle.questionCount = nextQCount
    if (nextQCount > Math.max(3, mandate.budget.maxRounds * 2)) {
      cycle.roundsUsed = roundNo
    }
  } else {
    cycle.roundsUsed = roundNo
  }
  if (observedHostCompacted || subResult.hostCompacted) {
    // FR-02.1: On unexpected host compaction, drop native sessionId so next sub-turn cold-rebuilds with full baseline.
    cycle.sessionId = null
    cycle.hostCompacted = true
  } else if (subResult.sessionId) {
    cycle.sessionId = subResult.sessionId
    cycle.hostCompacted = false
  }
  if (typeof subResult.tokensUsed === 'number' && Number.isFinite(subResult.tokensUsed)) {
    cycle.tokensReported = (cycle.tokensReported ?? 0) + subResult.tokensUsed
  }
  cycle.subTurns.push({
    roundNo,
    startedAt: subTurnStartedAt,
    finishedAt: new Date().toISOString(),
    stopReason: subResult.stopReason,
    textExcerpt: subResult.text.slice(0, 2000),
    filesWritten: [...new Set(filesWritten)],
    verifiersCalled: [...verifiersCalled],
    ...usage,
    ...(topicHitReasons.length > 0 ? { topicHitReasons } : {}),
    ...(readOnlyToolCalls.length > 0 ? { readOnlyToolCalls } : {}),
    ...(queuedBatch.consumed.length > 0
      ? {
          queuedNotesConsumed: queuedBatch.consumed.map(n => ({
            id: n.id,
            author: n.author,
            content: n.content,
            createdAt: n.createdAt,
          })),
        }
      : {}),
  })

  return { suspendTrigger: finalTrigger }
}

export function runDefaultSubTurnExecutor(
  ctx: MandateRuntimeContext,
  execCtx: SubTurnExecutionContext,
): Promise<SubTurnExecutionResult> {
  return executeDefaultMandateSubTurn(ctx.store.directory, execCtx)
}
