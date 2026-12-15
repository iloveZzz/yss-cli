import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyPinnedCheckout } from '../../../execution-sandbox/index.js'
import { getRoot } from '../../../spec-governance/index.js'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { DeliveryScope, StoredFrozenSnapshot } from '../bot-delivery-types.js'
import { executeDefaultMandateAutoReview } from '../bot-mandate-executors.js'
import {
  asMandate,
  BOT_MANDATE_KIND,
  pathCoveredBy,
  type AutoReviewExecutionContext,
  type LockedAutoReviewConfig,
  type MandateReadOnlyToolTrace,
  type StoredMandate,
  type StoredMandateCycle,
} from '../bot-mandate-types.js'
import { defaultParseAssistantOptions } from '../delivery/delivery-helpers.js'
import {
  saveMandateAndCycle,
  suspendMandate,
  transitionMandateStatus,
  type MandateRuntimeContext,
} from './mandate-helpers.js'

export function lockAutoReviewConfig(
  ctx: MandateRuntimeContext,
  scope: DeliveryScope,
  input: { enabled: boolean, materials: string[], question?: string | null },
): LockedAutoReviewConfig {
  if (!input.enabled) return { enabled: false }
  if (!scope.review) {
    throw new WorkbenchError('INVALID_INPUT', '当前交付任务未配置跨仓只读核对目标，无法开启链式核对。')
  }
  const reviewProject = ctx.workbench.project(scope.review.projectId)
  if (reviewProject.active === false) {
    throw new WorkbenchError('CONFLICT', '目标核对工程已停用，无法预批准链式核对。', 409)
  }
  const inspected = ctx.delivery.inspectAssistantConfig(
    scope.review.assistantId,
    scope.review.projectId,
    scope.review.paths,
    false,
  )
  const reviewRoot = getRoot(reviewProject)
  const materialDigests: Record<string, string> = {}
  for (const rawMat of [...new Set(input.materials.map(normalizeRelativePath))].sort()) {
    if (scope.review.paths.length > 0 && !pathCoveredBy(rawMat, scope.review.paths)) {
      throw new WorkbenchError('UNSAFE_PATH', `核对资料超出核对仓允许范围：${rawMat}`)
    }
    const abs = join(reviewRoot, rawMat)
    if (!existsSync(abs)) {
      throw new WorkbenchError('NOT_FOUND', `核对仓中找不到指定资料文件：${rawMat}`, 404)
    }
    materialDigests[rawMat] = sha256(readFileSync(abs))
  }
  return {
    enabled: true,
    projectId: scope.review.projectId,
    assistantId: scope.review.assistantId,
    assistantName: scope.review.assistantName,
    runtimeHost: inspected.runtimeHost,
    model: scope.review.model,
    thinkingLevel: scope.review.thinkingLevel,
    effectiveConfigDigest: inspected.effectiveConfigDigest,
    checkout: scope.review.checkout,
    paths: scope.review.paths,
    question: input.question ?? scope.draft.reviewQuestion ?? null,
    materialDigests,
  }
}

export async function verifyAutoReviewStillValid(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
): Promise<string | null> {
  const cfg = mandate.autoReview
  if (!cfg.enabled || !cfg.projectId || !cfg.assistantId || !cfg.checkout) {
    return '预批准链式核对配置不完整。'
  }
  try {
    await ctx.delivery.verifySpecUnchanged(mandate.deliveryId, mandate)
  } catch (error) {
    return error instanceof Error ? error.message : '原 Spec 已换版。'
  }
  const reviewProj = ctx.workbench.project(cfg.projectId)
  if (reviewProj.active === false) {
    return `目标核对工程 ${String(reviewProj.name ?? cfg.projectId)} 已停用。`
  }
  try {
    await verifyPinnedCheckout(cfg.checkout)
  } catch (error) {
    return error instanceof Error ? error.message : '目标核对工程检出基线已漂移。'
  }
  try {
    const inspected = ctx.delivery.inspectAssistantConfig(cfg.assistantId, cfg.projectId, cfg.paths ?? [], false)
    if (cfg.effectiveConfigDigest && inspected.effectiveConfigDigest !== cfg.effectiveConfigDigest) {
      return `核对 Bot（${cfg.assistantName ?? cfg.assistantId}）生效配置已变化。`
    }
  } catch (error) {
    return error instanceof Error ? error.message : '核对 Bot 已归档或无权限。'
  }
  const rootPath = getRoot(reviewProj)
  for (const [rel, expectedDigest] of Object.entries(cfg.materialDigests ?? {})) {
    const abs = join(rootPath, rel)
    if (!existsSync(abs)) return `预锁定的核对资料已丢失：${rel}`
    if (sha256(readFileSync(abs)) !== expectedDigest) {
      return `预锁定的核对资料内容已漂移：${rel}`
    }
  }
  return null
}

export async function handlePostFreezeReview(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
  cycle: StoredMandateCycle,
  frozen: StoredFrozenSnapshot,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return
  const liveInitial = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
  if (!liveInitial || liveInitial.status !== 'frozen') return

  const invalidated = () => ctx.mandateRepo.factInvalidation(mandate.id, mandate.revisionNo)
  const suspend = () => {
    if (!mandate.queueItemId) throw new WorkbenchError('CONFLICT', '项目事实已撤回，无法核实授权单队列，已停止自动审查。', 409)
    return suspendMandate(ctx, mandate, cycle, null, mandate.queueItemId, 'project_facts_invalidated', invalidated()!)
  }
  if (invalidated()) return suspend()
  if (!mandate.autoReview.enabled) {
    mandate.autoReviewStatus = 'not_requested'
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
    })
    return
  }

  // Secondary strong re-check before dispatching pre-approved read-only cross-repo review (FR-04.3 / AC-07).
  const driftReason = await verifyAutoReviewStillValid(ctx, mandate)
  if (signal.aborted) return
  if (invalidated()) return suspend()
  if (driftReason) {
    mandate.autoReviewStatus = 'skipped_drift'
    mandate.autoReviewDetail = driftReason
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
    })
    return
  }

  transitionMandateStatus(mandate, 'auto_review')
  mandate.autoReviewStatus = 'running'
  saveMandateAndCycle(ctx, mandate, cycle, {
    forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
  })

  const autoReviewToolCalls: MandateReadOnlyToolTrace[] = []
  try {
    const reviewRoot = mandate.autoReview.checkout!.rootPath
    const res = await ctx.autoReviewExecutor({
      mandate,
      frozen,
      reviewRoot,
      signal,
      onReadOnlyToolTrace: (evt) => {
        autoReviewToolCalls.push(evt)
      },
    })
    const liveAfterReview = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
    if (signal.aborted || !liveAfterReview || liveAfterReview.status !== 'auto_review') return
    if (invalidated()) return suspend()
    ctx.delivery.recordMandateAutoReview({
      deliveryId: mandate.deliveryId,
      mandateId: mandate.id,
      mandateRevision: mandate.revisionNo,
      frozenId: frozen.version.id,
      report: res.report,
    })
    if (autoReviewToolCalls.length > 0) {
      cycle.autoReviewToolCalls = autoReviewToolCalls
    }
    mandate.autoReviewStatus = 'completed'
    mandate.autoReviewReport = res.report
    mandate.autoReviewDetail = '预批准只读跨仓核对已完成，请于原 Spec 验收页审阅报告并明确确认无阻塞后通过验收。'
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
    })
  } catch (error) {
    const liveOnErr = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
    if (liveOnErr?.status === 'auto_review' && invalidated()) return suspend()
    if (!liveOnErr || ['terminated', 'superseded', 'revoking', 'revoking_paused'].includes(liveOnErr.status)) {
      return
    }
    if (autoReviewToolCalls.length > 0) {
      cycle.autoReviewToolCalls = autoReviewToolCalls
    }
    const msg = error instanceof Error ? error.message : String(error)
    const isTimeout = error instanceof WorkbenchError && error.code === 'TIMEOUT'
    const isStopped = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
    // Always preserve frozen candidate and transition to ready_accept (FR-04.4 / AC-07).
    mandate.autoReviewStatus = isStopped ? 'stopped' : isTimeout ? 'timeout' : 'failed'
    mandate.autoReviewDetail = `自动只读核对未完成（${mandate.autoReviewStatus}）：${msg}；已保留实现仓冻结候选，可手工重派只读核对。`
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'terminated', 'superseded'],
    })
  }
}

export async function runDefaultAutoReviewExecutor(
  ctx: MandateRuntimeContext,
  execCtx: AutoReviewExecutionContext,
): Promise<{ report: string }> {
  const cfg = execCtx.mandate.autoReview
  let readonlyTools: AutoReviewExecutionContext['readonlyTools'] = null
  const cognition = ctx.deps.cognition
  if (ctx.deps.botSearch && cognition?.createScopedReadOnlyTools && cfg.projectId && cfg.assistantId) {
    const parseOpts = cognition.parseBotAssistantOptions ?? defaultParseAssistantOptions
    const reviewOpts = parseOpts(ctx.findAssistantOptions(cfg.assistantId))
    const skillPathAllowed = (path: string) => pathCoveredBy(path, cfg.paths ?? [])
    const reviewSkills = cognition.discoverDeliverySkills
      ? await cognition.discoverDeliverySkills(ctx.workbench, cfg.assistantId, cfg.projectId,
          execCtx.reviewRoot, reviewOpts, skillPathAllowed)
      : []
    readonlyTools = cognition.createScopedReadOnlyTools({
      sessionKey: `auto-review:${execCtx.mandate.id}`,
      workbench: ctx.workbench,
      store: ctx.store,
      searchService: ctx.deps.botSearch,
      scope: { kind: 'auto_review', projectId: cfg.projectId },
      skillCheckoutRoot: execCtx.reviewRoot,
      skillPathAllowed,
      enabledSkills: reviewSkills,
      onTrace: (evt) => {
        execCtx.onReadOnlyToolTrace?.({ at: new Date().toISOString(), ...evt })
      },
    })
  }
  return executeDefaultMandateAutoReview(ctx.store.directory, { ...execCtx, readonlyTools })
}
