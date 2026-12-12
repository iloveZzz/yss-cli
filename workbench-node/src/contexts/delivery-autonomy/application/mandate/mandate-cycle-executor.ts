import { existsSync, mkdirSync } from 'node:fs'
import {
  candidateProjectDirectory,
  inspectCandidateAudit,
  type DeliveryCandidate,
  type StoredVerifierCredential,
  type StoredVerifierSpec,
} from '../../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { evaluateMandateBudget } from '../../domain/mandate-state-machine.js'
import {
  isProcessGroupAlive,
  terminateProcessGroup,
  type StoredQueueItem,
} from '../../infrastructure/unified-queue.js'
import type { StoredFrozenSnapshot } from '../bot-delivery-types.js'
import {
  asMandate,
  BOT_MANDATE_KIND,
  mandateSessionsDir,
  type StoredMandate,
  type StoredMandateCycle,
} from '../bot-mandate-types.js'
import { handlePostFreezeReview } from './mandate-auto-review.js'
import {
  assertCapabilitiesReady,
  detectRuntimeDrift,
  evaluateVerifierOutcome,
  getMandateRecord,
  persistCycleSnapshotOnly,
  recordCredentialOnCycle,
  saveMandateAndCycle,
  suspendMandate,
  transitionMandateStatus,
  verifyLockedVerifiersUnchanged,
  type MandateRuntimeContext,
} from './mandate-helpers.js'
import { runMandateSubTurn } from './mandate-subturn-runner.js'

/**
 * Queue dispatch handler for `botMandate`: performs Checkpoint #2 pre-start drift verification,
 * then drives the bounded self-driving loop through auto-freeze and optional pre-approved `auto_review`.
 */
export async function handleMandateQueueDispatch(
  ctx: MandateRuntimeContext,
  queueItem: StoredQueueItem,
): Promise<void> {
  const mandateId = queueItem.ref.mandateId
  if (!mandateId) {
    ctx.queue.transitionInternal(queueItem.id, 'terminated', { pauseReason: '缺少 Mandate 引用。' })
    return
  }
  const execPromise = executeMandateQueueDispatch(ctx, mandateId, queueItem)
  ctx.activeDispatches.set(mandateId, execPromise)
  try {
    await execPromise
  } finally {
    ctx.activeDispatches.delete(mandateId)
  }
}

async function executeMandateQueueDispatch(
  ctx: MandateRuntimeContext,
  mandateId: string,
  queueItem: StoredQueueItem,
): Promise<void> {
  const loaded = getMandateRecord(ctx, mandateId)
  const { mandate, cycle } = loaded
  if (mandate.status !== 'queued' && mandate.status !== 'running') {
    return
  }
  const { task: dispatchTask, candidate } = ctx.delivery.getTaskRecord(mandate.deliveryId)

  // Checkpoint #2: Pre-dequeue checks (Spec version change -> terminate; team drift / other drift / capability -> suspend).
  if (ctx.deps.teamBridge && dispatchTask.teamBinding?.mode === 'teamBound') {
    const teamCheck = await ctx.deps.teamBridge.checkTeamConsistency(dispatchTask, { allowCachedWhenOffline: true, persistDrift: true })
    if (!teamCheck.ok) {
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        'team_goal_drifted',
        teamCheck.reason || '团队目标已漂移，已挂起等待处置。',
        teamCheck.canRebind
          ? '仅团队目标微调且 specDigest 未变，请核对差异后显式重绑新版目标并重签继续。'
          : '团队 specDigest 已变或步骤/权限不再适用，仅可退出保留本机只读或取消任务。',
      )
      return
    }
  }
  try {
    await ctx.delivery.verifySpecUnchanged(mandate.deliveryId)
  } catch (error) {
    transitionMandateStatus(mandate, 'terminated')
    mandate.terminatedReason = error instanceof Error ? error.message : '原 Spec 已换版，排队 Mandate 作废。'
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
    })
    ctx.queue.transitionInternal(queueItem.id, 'terminated', { pauseReason: mandate.terminatedReason })
    return
  }

  try {
    await assertCapabilitiesReady(ctx, '出队启动前')
  } catch (error) {
    await suspendMandate(
      ctx,
      mandate,
      cycle,
      candidate,
      queueItem.id,
      'capability_unavailable',
      error instanceof Error ? error.message : '宿主隔离能力不可用。',
    )
    return
  }

  const driftReason = await detectRuntimeDrift(ctx, mandate, candidate)
  if (driftReason) {
    await suspendMandate(ctx, mandate, cycle, candidate, queueItem.id, 'external_drift', driftReason)
    return
  }
  if (!candidate || !existsSync(candidate.worktree)) {
    await suspendMandate(ctx, mandate, cycle, null, queueItem.id, 'external_drift', '候选工作区目录已丢失。')
    return
  }

  // Re-read before entering `running` to avoid clobbering concurrent `revoke()`.
  const liveBeforeRun = getMandateRecord(ctx, mandate.id)
  if (liveBeforeRun.mandate.status !== 'queued' && liveBeforeRun.mandate.status !== 'running') {
    return
  }
  transitionMandateStatus(liveBeforeRun.mandate, 'running')
  saveMandateAndCycle(ctx, liveBeforeRun.mandate, liveBeforeRun.cycle, {
    forbiddenStatuses: ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'],
  })

  const controller = new AbortController()
  ctx.activeControllers.set(liveBeforeRun.mandate.id, controller)

  try {
    await runSelfDriveLoop(ctx, liveBeforeRun.mandate, liveBeforeRun.cycle, candidate, queueItem, controller)
  } finally {
    ctx.activeControllers.delete(liveBeforeRun.mandate.id)
    // If emergency revoke was requested, verify OS process groups are genuinely gone before settling.
    const latest = getMandateRecord(ctx, liveBeforeRun.mandate.id)
    if (latest.mandate.status === 'revoking') {
      const leases = ctx.queue.leasesForItem(latest.queueItem ?? queueItem)
      const stillAlive: number[] = []
      for (const lease of leases) {
        if (isProcessGroupAlive(lease.pgid)) {
          const dead = await terminateProcessGroup(lease.pgid)
          if (dead) {
            ctx.queue.clearProcessLease(lease.id)
          } else {
            stillAlive.push(lease.pgid)
          }
        } else {
          ctx.queue.clearProcessLease(lease.id)
        }
      }
      if (stillAlive.length > 0) {
        transitionMandateStatus(latest.mandate, 'revoking_paused')
        latest.mandate.terminatedReason = `撤权检测到残留进程组未退出（pgid=${stillAlive.join(', ')}），待人工核实封闭。`
        saveMandateAndCycle(ctx, latest.mandate, latest.cycle)
        ctx.queue.transitionInternal(queueItem.id, 'revoking_paused', {
          closureVerified: false,
          pauseCategory: 'revoking_interrupted',
          pauseReason: latest.mandate.terminatedReason,
        })
      } else {
        transitionMandateStatus(latest.mandate, 'terminated')
        latest.mandate.terminatedReason = '紧急撤权已确认所有在途执行与验证进程封闭。'
        saveMandateAndCycle(ctx, latest.mandate, latest.cycle)
        ctx.queue.transitionInternal(queueItem.id, 'terminated', {
          closureVerified: true,
          pauseReason: latest.mandate.terminatedReason,
        })
      }
    }
  }
}

async function runSelfDriveLoop(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
  cycle: StoredMandateCycle,
  candidate: DeliveryCandidate,
  queueItem: StoredQueueItem,
  controller: AbortController,
): Promise<void> {
  const candidateDir = candidateProjectDirectory(candidate)
  const sessionsDir = mandateSessionsDir(ctx.store.directory, mandate.deliveryId, mandate.id)
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
  const allLockedVerifiers = new Map<string, StoredVerifierSpec>(
    [...mandate.verifiers.required, ...mandate.verifiers.optional].map(v => [v.id, v]),
  )

  let nextFeedbackNote: string | null = cycle.pendingQuestion?.answer
    ? `操作者已答复原业务问题「${cycle.pendingQuestion.prompt}」：\n${cycle.pendingQuestion.answer}\n请据此继续完成交付。`
    : null

  while (!controller.signal.aborted) {
    // Budget check before starting next sub-turn via pure mandate-state-machine evaluator.
    const budgetEval = evaluateMandateBudget(
      {
        roundsUsed: cycle.roundsUsed,
        activeDurationMs: cycle.activeElapsedMs,
        consecutiveSameErrorCount: cycle.consecutiveSameErrorCount,
        tokensUsed: cycle.tokensReported ?? undefined,
      },
      mandate.budget,
    )
    if (budgetEval.exceeded) {
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        budgetEval.reason,
        budgetEval.detail,
        budgetEval.reason === 'same_error_circuit_breaker'
          ? '请核查报错并决定签发新修订（可选干净上下文）或退出回归手工。'
          : '可审批追加预算签发新修订续跑，或退出回归手工。',
      )
      return
    }

    // Team consistency check before each sub-turn (FR-02 / AC-03).
    if (ctx.deps.teamBridge) {
      const { task: liveTask } = ctx.delivery.getTaskRecord(mandate.deliveryId)
      if (liveTask.teamBinding?.mode === 'teamBound') {
        const teamCheck = await ctx.deps.teamBridge.checkTeamConsistency(liveTask, { allowCachedWhenOffline: true, persistDrift: true })
        if (!teamCheck.ok) {
          await suspendMandate(
            ctx,
            mandate,
            cycle,
            candidate,
            queueItem.id,
            'team_goal_drifted',
            teamCheck.reason || '团队目标已漂移，已停止后续自驱子轮并挂起。',
            teamCheck.canRebind
              ? '仅团队目标微调且 specDigest 未变，请核对差异后显式重绑新版目标并重签继续。'
              : '团队 specDigest 已变或步骤/权限不再适用，仅可退出保留本机只读或取消任务。',
          )
          return
        }
      }
    }

    // Drift check before each sub-turn.
    try {
      await ctx.delivery.verifySpecUnchanged(mandate.deliveryId)
    } catch (error) {
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        'external_drift',
        error instanceof Error ? error.message : '原 Spec 版本已变更。',
      )
      return
    }
    const drift = await detectRuntimeDrift(ctx, mandate, candidate)
    if (drift) {
      await suspendMandate(ctx, mandate, cycle, candidate, queueItem.id, 'external_drift', drift)
      return
    }

    // FR-02.3: Category B safe-boundary check (project shared fact sensitive retraction OR repo fact clean -> blocked_or_removed).
    const categoryBReason = ctx.mandateRepo.factInvalidation(mandate.id, mandate.revisionNo) ?? ctx.pendingCategoryBSuspend.get(mandate.id)
    if (categoryBReason) {
      ctx.pendingCategoryBSuspend.delete(mandate.id)
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        'project_facts_invalidated',
        `项目事实敏感撤回或随仓拒载待核对：${categoryBReason}`,
        '请核对最新项目事实后签发新修订（推荐干净上下文模式）续跑。',
      )
      return
    }
    const liveRepoFacts = ctx.deps.cognition?.loadRepoProjectFacts
      ? ctx.deps.cognition.loadRepoProjectFacts(candidateDir)
      : { files: [], securityState: 'clean' as const }
    if (mandate.repoFactsSecurityState === 'clean' && liveRepoFacts.securityState === 'blocked_or_removed') {
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        'project_facts_invalidated',
        '候选工作区中的随仓工程事实（CONTEXT.md / docs/project-facts.md）触发密钥拒载或安全拦截，已挂起等待核对。',
        '请清理敏感内容或核对后签发新修订（推荐干净上下文模式）续跑。',
      )
      return
    }

    const { suspendTrigger } = await runMandateSubTurn(ctx, {
      mandate,
      cycle,
      candidate,
      candidateDir,
      sessionsDir,
      queueItem,
      controller,
      allLockedVerifiers,
      feedbackNote: nextFeedbackNote,
    })
    nextFeedbackNote = null

    if (controller.signal.aborted) return

    const invalidation = ctx.mandateRepo.factInvalidation(mandate.id, mandate.revisionNo)
    if (invalidation) {
      await suspendMandate(ctx, mandate, cycle, candidate, queueItem.id, 'project_facts_invalidated', invalidation)
      return
    }
    if (suspendTrigger) {
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        suspendTrigger.category,
        suspendTrigger.message,
        suspendTrigger.minimalRequest ?? null,
      )
      return
    }

    // Check current candidate worktree digest and backfill any required verifiers missing for this exact tree (FR-02.1 / AC-02).
    const postTurnAudit = await inspectCandidateAudit(candidate, {
      includePatch: false,
      expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
    })
    const latestTreeDigest = postTurnAudit.worktreeDigest
    cycle.lastKnownTreeDigest = latestTreeDigest

    const passingForLatest = new Map<string, string>()
    const failedForLatest = new Map<string, StoredMandateCycle['credentials'][number]>()
    for (const rec of cycle.credentials) {
      // Only unfiltered (full) verifier passes satisfy required full-suite freeze gates (FR-02.1 / AC-02).
      if (!rec.filterTarget && rec.worktreeDigestAfter === latestTreeDigest) {
        if (rec.status === 'passed') {
          passingForLatest.set(rec.verifierId, rec.id)
          failedForLatest.delete(rec.verifierId)
        } else {
          failedForLatest.set(rec.verifierId, rec)
        }
      }
    }

    const failedFeedback: string[] = []
    for (const reqVerifier of mandate.verifiers.required) {
      const failedRec = failedForLatest.get(reqVerifier.id)
      if (failedRec && !passingForLatest.has(reqVerifier.id)) {
        let detail = ''
        try {
          const { credential, logText } = ctx.verifiers.getCredential(failedRec.id)
          detail = `，exitCode=${credential.exitCode ?? 'null'}）：\n${logText.slice(-4000)}`
        } catch {
          detail = '）'
        }
        failedFeedback.push(`- 验证项 ${reqVerifier.id}（${failedRec.status}${detail}`)
      }
    }

    // Skip backfill if a required verifier already failed on this exact worktree digest (avoid double-counting same-error circuit breaker).
    const missingRequired = failedFeedback.length > 0
      ? []
      : mandate.verifiers.required.filter(v => !passingForLatest.has(v.id))

    for (const reqVerifier of missingRequired) {
      if (controller.signal.aborted) return
      // Checkpoint #4 before automatic backfill verification.
      try {
        await assertCapabilitiesReady(ctx, '自动补跑必跑验证前')
      } catch (error) {
        await suspendMandate(
          ctx,
          mandate,
          cycle,
          candidate,
          queueItem.id,
          'capability_unavailable',
          error instanceof Error ? error.message : '受控验证隔离能力缺失。',
        )
        return
      }
      const vDrift = verifyLockedVerifiersUnchanged(ctx, mandate)
      if (vDrift) {
        await suspendMandate(ctx, mandate, cycle, candidate, queueItem.id, 'external_drift', vDrift)
        return
      }

      const backfillStart = Date.now()
      let cred: StoredVerifierCredential
      try {
        cred = await ctx.verifiers.runVerifier({
          store: ctx.store,
          projectId: mandate.implement.projectId,
          mainCheckoutRoot: mandate.implement.checkout.rootPath,
          commonGitDir: mandate.implement.checkout.gitBaseline.commonDir,
          candidate,
          verifier: reqVerifier,
          filterTarget: null,
          timeoutMs: Math.min(mandate.budget.verifierTimeoutMs, reqVerifier.defaultTimeoutMs),
          deliveryId: mandate.deliveryId,
          mandateId: mandate.id,
          mandateRevision: mandate.revisionNo,
          signal: controller.signal,
        })
      } catch (error) {
        cycle.activeElapsedMs += Math.max(0, Date.now() - backfillStart)
        const msg = error instanceof Error ? error.message : String(error)
        await suspendMandate(
          ctx,
          mandate,
          cycle,
          candidate,
          queueItem.id,
          'verifier_runner_error',
          `自动补跑必跑验证时运行器异常（Fail-Closed）：${msg}`,
        )
        return
      }
      cycle.activeElapsedMs += Math.max(0, Date.now() - backfillStart)
      recordCredentialOnCycle(cycle, cred)
      cycle.lastKnownTreeDigest = cred.worktreeDigestAfter
      persistCycleSnapshotOnly(ctx, mandate.id, cycle)

      const stopCheck = evaluateVerifierOutcome(mandate, cycle, cred)
      if (stopCheck) {
        await suspendMandate(
          ctx,
          mandate,
          cycle,
          candidate,
          queueItem.id,
          stopCheck.category,
          stopCheck.message,
          stopCheck.minimalRequest ?? null,
        )
        return
      }

      if (cred.status === 'passed' && cred.worktreeDigestAfter === latestTreeDigest) {
        passingForLatest.set(reqVerifier.id, cred.id)
      } else {
        failedFeedback.push(
          `- 验证项 ${reqVerifier.id}（${cred.status}，exitCode=${cred.exitCode ?? 'null'}）：\n${cred.logExcerpt.slice(-4000)}`,
        )
      }
    }

    // If any required verifier failed, feed native failure output back to next self-drive sub-turn (unless budget exhausted).
    if (failedFeedback.length > 0 || passingForLatest.size < mandate.verifiers.required.length) {
      if (controller.signal.aborted) return
      try {
        saveMandateAndCycle(ctx, mandate, cycle, {
          forbiddenStatuses: ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'],
        })
      } catch (error) {
        if (error instanceof WorkbenchError && (error.code === 'CONCURRENT_CHANGE' || error.code === 'CONFLICT')) {
          return
        }
        throw error
      }
      nextFeedbackNote = `以下必跑受控验证项针对当前候选工作树未通过，请仅在白名单路径内修复后重新验证：\n${failedFeedback.join('\n')}`
      continue
    }

    if (controller.signal.aborted) return
    const liveBeforeFreeze = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
    if (!liveBeforeFreeze || liveBeforeFreeze.status !== 'running') {
      return
    }

    // All required verifiers PASSED against the exact same latestTreeDigest -> run pre-freeze audit & auto-freeze (FR-04.1)!
    const nativeCredentials = mandate.verifiers.required.map((v) => {
      const credId = passingForLatest.get(v.id)!
      const { credential, logText } = ctx.verifiers.getCredential(credId)
      return {
        id: credential.id,
        verifierId: credential.verifierId,
        verifierName: credential.verifierName,
        logText,
        durationMs: credential.durationMs,
        argv: credential.argv,
      }
    })

    // Team consistency check right before auto-freeze (FR-02 / AC-03).
    if (ctx.deps.teamBridge) {
      const { task: preFreezeTask } = ctx.delivery.getTaskRecord(mandate.deliveryId)
      if (preFreezeTask.teamBinding?.mode === 'teamBound') {
        const teamCheck = await ctx.deps.teamBridge.checkTeamConsistency(preFreezeTask, { allowCachedWhenOffline: true, persistDrift: true })
        if (!teamCheck.ok) {
          await suspendMandate(
            ctx,
            mandate,
            cycle,
            candidate,
            queueItem.id,
            'team_goal_drifted',
            teamCheck.reason || '团队目标已漂移，已阻断自动冻结并挂起等待处置。',
            teamCheck.canRebind
              ? '仅团队目标微调且 specDigest 未变，请核对差异后显式重绑新版目标并重签继续。'
              : '团队 specDigest 已变或步骤/权限不再适用，仅可退出保留本机只读或取消任务。',
          )
          return
        }
      }
    }

    let frozen: StoredFrozenSnapshot
    try {
      const committed = await ctx.delivery.commitMandateFreeze({
        deliveryId: mandate.deliveryId,
        mandateId: mandate.id,
        mandateRevision: mandate.revisionNo,
        expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
        allowedWritePaths: mandate.implement.writePaths,
        acknowledgedStartingPaths: mandate.startingPaths,
        nativeCredentials,
      })
      frozen = committed.frozen
    } catch (error) {
      if (controller.signal.aborted) return
      await suspendMandate(
        ctx,
        mandate,
        cycle,
        candidate,
        queueItem.id,
        'freeze_audit_failed',
        error instanceof Error ? error.message : '冻结核查未通过。',
      )
      return
    }

    if (controller.signal.aborted) return
    const liveAfterFreeze = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
    if (!liveAfterFreeze || liveAfterFreeze.status !== 'running') {
      return
    }

    // Transition `running -> frozen` AND immediately release the implementation project write lock (FR-04.1)!
    mandate.frozenId = frozen.version.id
    transitionMandateStatus(mandate, 'frozen')
    const settledOid = typeof frozen.losslessTreeOid === 'string'
      ? frozen.losslessTreeOid
      : (typeof frozen.digest === 'string' ? frozen.digest : null)
    try {
      saveMandateAndCycle(ctx, mandate, cycle, {
        forbiddenStatuses: ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'],
        settledOid,
      })
    } catch (error) {
      if (error instanceof WorkbenchError && (error.code === 'CONCURRENT_CHANGE' || error.code === 'CONFLICT')) {
        return
      }
      throw error
    }
    ctx.queue.transitionInternal(queueItem.id, 'completed', {
      pauseReason: null,
    })
    // FR-04.3: Retain any unconsumed queued notes on freeze without ever auto-unfreezing.
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_frozen')
    ctx.deps.episodicLog?.record({
      scopeKind: 'mandate',
      projectId: mandate.implement.projectId,
      deliveryId: mandate.deliveryId,
      mandateId: mandate.id,
      specId: mandate.specId,
      title: `Mandate v${mandate.revisionNo} 自动冻结成功`,
      summary: `完成 ${cycle.roundsUsed} 轮自驱并冻结 ${frozen.changes.length} 项改动（${frozen.changes.slice(0, 5).map(c => c.path).join(', ')}）`,
      filesChangedCount: frozen.changes.length,
      outcome: 'frozen',
    })

    // Handle default exit vs pre-approved chained read-only cross-repo review (FR-04.2~04.4 / AC-07).
    await handlePostFreezeReview(ctx, mandate, cycle, frozen, controller.signal)
    return
  }
}

/** Abort all in-flight Mandate controllers and wait for process closure during graceful server shutdown. */
export async function closeMandateExecutions(ctx: MandateRuntimeContext): Promise<void> {
  for (const ctrl of ctx.activeControllers.values()) {
    ctrl.abort()
  }
  ctx.activeControllers.clear()
  const inFlight = [...ctx.activeDispatches.values()]
  if (inFlight.length > 0) {
    await Promise.allSettled(inFlight)
  }
}
