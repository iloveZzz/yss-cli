import { asDeliveryTask, type DeliveryHandoffOrigin } from '../../../delivery-autonomy/index.js'
import {
  applyLosslessPatchToCandidate,
  pinProjectCheckout,
  prepareCandidateWorktree,
  removeCandidateWorktree,
  verifyCommitExists,
  type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type WorkbenchStore } from '../../../../store.js'
import type { Role } from '../../domain/team-protocol.js'
import { stepBlocker } from './team-step-continuity.js'
import { command } from '../../infrastructure/forge.js'
import type { Pending, TeamDevice } from '../team-device.js'
import {
  handoffInitSchema,
  type TeamBridgeDeliveryPort,
  type TeamBridgeDeliveryServicePort,
  type TeamOverviewContext,
  type TeamSpecDetailView,
} from './team-bridge-types.js'

export interface TeamHandoffContext {
  workbench: Workbench
  store: WorkbenchStore
  team: TeamDevice
  delivery: TeamBridgeDeliveryServicePort
  deliveryPort: TeamBridgeDeliveryPort
  onChanged?: () => void
  projectRepositoryIdentity(projectId: string): Promise<string>
}

/**
 * Initialize a cross-member handoff repair task on another device from a managed `.patch` (FR-07.2 / AC-10).
 * Strictly enforces `report + origin`, non-delegated, assignee match, non-invalidated source report,
 * baselineHead existence, byte-exact `losslessTreeOid` verification, fresh B `bindingId`, and clean-slate task creation.
 */
export async function initCrossMemberHandoff(
  ctx: TeamHandoffContext,
  rawInput: unknown,
): Promise<{
  deliveryId: string
  bindingId: string
  handoffOrigin: DeliveryHandoffOrigin
  candidate: DeliveryCandidate
}> {
  const input = handoffInitSchema.parse(rawInput)
  const detailRes = await ctx.team.detail(input.teamSpecId, input.roundId) as unknown as {
    value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string
  }
  if (detailRes.freshness !== 'online') {
    throw new WorkbenchError('UNAVAILABLE', '发起跨成员接力修复需在线连接团队服务。', 503)
  }
  const detail = detailRes.value
  const round = detail.round
  if (!round || !round.active || detail.spec.projectId !== input.projectId || detail.spec.id !== input.teamSpecId ||
      round.id !== input.roundId || round.specId !== input.teamSpecId || round.projectId !== input.projectId) {
    throw new WorkbenchError('CONFLICT', '目标团队轮次不存在、已结束或项目不匹配。', 409)
  }
  if (!detail.permissions.includes('report') || !detail.permissions.includes('origin')) {
    throw new WorkbenchError('FORBIDDEN', '跨成员接力修复要求当前团队账号同时具备项目 report 与 origin 权限（受托账号禁止接力）。', 403)
  }
  const step = round.goal.value.steps.find(s => s.id === input.stepId)
  if (!step) {
    throw new WorkbenchError('NOT_FOUND', `团队轮次中不存在步骤 ${input.stepId}。`, 404)
  }
  if (step.assignee && step.assignee !== detailRes.accountId) {
    throw new WorkbenchError(
      'FORBIDDEN',
      `步骤 ${input.stepId} 当前指派给 ${step.assignee}，需先由项目负责人改派给当前账号后方可发起接力修复（您仍可只读下载查看补丁）。`,
      403,
    )
  }

  const blocked = stepBlocker(round, input.stepId, detailRes.accountId)
  if (blocked) throw new WorkbenchError('CONFLICT', blocked, 409)
  const sourceReport = round.reports.find(r => r.id === input.reportId && r.input.step === input.stepId)
  if (!sourceReport) {
    throw new WorkbenchError('NOT_FOUND', '找不到指定的来源步骤报告。', 404)
  }
  if (sourceReport.invalidated || round.invalidations.some(i => i.reportId === sourceReport.id && i.item === undefined)) {
    throw new WorkbenchError('CONFLICT', '该来源报告已被负责人作废，禁止将其作为有效基线发起跨成员接力修复。', 409)
  }
  const artifact = sourceReport.input.deliveryArtifact
  if (!artifact?.patchArtifact?.digest || !artifact.baselineHead || !artifact.losslessTreeOid) {
    throw new WorkbenchError('CONFLICT', '来源报告未附带有效的受控 .patch 原件或无损树 OID，无法初始化接力工作区。', 409)
  }

  // Check local project repository matches artifact.repository AND has baselineHead commit
  const localRepo = await ctx.projectRepositoryIdentity(input.implementProjectId)
  if (localRepo !== artifact.repository || localRepo !== step.repository) {
    throw new WorkbenchError(
      'CONFLICT',
      `本机所选工程仓库（${localRepo}）与来源补丁仓库（${artifact.repository}）不一致。`,
      409,
    )
  }
  const project = ctx.workbench.project(input.implementProjectId)
  const rootPath = getRoot(project)
  const pinned = await pinProjectCheckout(input.implementProjectId, rootPath)
  const hasBaseline = await verifyCommitExists(pinned.gitRoot, artifact.baselineHead)
  if (!hasBaseline) {
    throw new WorkbenchError(
      'CONFLICT',
      `本机 Git 仓库缺少来源基线提交 ${artifact.baselineHead.slice(0, 12)}，请先同步远端仓库后重试（原检出零改动）。`,
      409,
    )
  }

  const sourceInfo = await ctx.delivery.source(input.localSpecId)
  const excluded = new Set(round.goal.value.exclusions.map(e => e.id))
  const stepItems = round.goal.value.items.filter(item => item.step === input.stepId && !excluded.has(item.id))
  const selected = new Set(sourceInfo.items.map(i => i.id))
  if (sourceInfo.source.version !== round.goal.value.specDigest ||
      stepItems.some(item => item.required && !selected.has(item.id))) {
    throw new WorkbenchError('CONFLICT', '接力任务的本机材料或必验项与当前团队步骤不匹配。', 409)
  }
  const finalItems = stepItems.filter(item => selected.has(item.id)).map(item => item.id)

  // Download managed .patch (verifies origin permission + SHA-256)
  const downloaded = await ctx.team.downloadArtifact(input.projectId, artifact.patchArtifact.digest)

  const fresh = await ctx.team.detail(input.teamSpecId, input.roundId)
  if (fresh.freshness !== 'online' || fresh.accountId !== detailRes.accountId || fresh.delegatedBy ||
      !fresh.value.permissions.includes('report') || !fresh.value.permissions.includes('origin') ||
      fresh.value.round?.revision !== round.revision || fresh.value.round?.id !== input.roundId) {
    throw new WorkbenchError('CONFLICT', '下载期间团队轮次、账号或授权已变化，请重新核对接力来源。', 409)
  }

  // Prepare isolated worktree at baselineHead and verify lossless patch application + tree OID
  const deliveryId = newId()
  const pinnedAtBaseline = { ...pinned, expectedHead: artifact.baselineHead }
  const candidate = await prepareCandidateWorktree({
    dataDir: ctx.store.directory,
    deliveryId,
    revision: 1,
    pinned: {
      ...pinnedAtBaseline,
      expectedHead: pinned.expectedHead,
    },
  })

  try {
    // Detach/reset the isolated candidate branch strictly onto `artifact.baselineHead` (never touches main checkout!).
    const resetOut = await command('git', ['-C', candidate.worktree, 'reset', '--hard', artifact.baselineHead], AbortSignal.timeout(15_000))
    if (resetOut.code !== 0) {
      throw new WorkbenchError('CONFLICT', `无法在隔离候选工作树检出基线提交 ${artifact.baselineHead.slice(0, 12)}。`, 409)
    }
    candidate.baseHead = artifact.baselineHead

    await applyLosslessPatchToCandidate(candidate, downloaded.body, artifact.losslessTreeOid)

    // Establish a brand-new bindingId attributed strictly to member B!
    const bindingReceipt = await ctx.team.action({
      kind: 'bindWork',
      operationId: newId(),
      projectId: input.projectId,
      roundId: round.id,
      goalVersion: round.goal.version,
      step: input.stepId,
      ...(finalItems.length && { items: finalItems }),
      candidate: round.goal.value.candidate,
      source: `跨成员接力修复 ${deliveryId}（源自 ${sourceReport.actor}/${sourceReport.id}）`,
    }) as { recordId: string }

    const handoffOrigin: DeliveryHandoffOrigin = {
      roundId: round.id,
      stepId: input.stepId,
      reportId: sourceReport.id,
      originalActor: sourceReport.actor,
      patchDigest: artifact.patchArtifact.digest,
      baselineHead: artifact.baselineHead,
      losslessTreeOid: artifact.losslessTreeOid,
    }

    // Create brand-new read-only starting delivery task attributed to B (zero session/grant inheritance!)
    await ctx.delivery.createHandoffTask({
      deliveryId,
      specId: input.localSpecId,
      specVersion: sourceInfo.source.version,
      draft: {
        goal: input.goal || `跨成员接力修复（源自 ${sourceReport.actor} · 步骤 ${input.stepId}）`,
        deliverable: input.deliverable || `基于受控补丁 ${artifact.patchArtifact.digest.slice(0, 12)} 接力修复并补齐验证证据`,
        items: finalItems,
        implement: {
          projectId: input.implementProjectId,
          assistantId: input.assistantId,
          base: artifact.baselineHead,
          paths: input.paths,
        },
        review: null,
        reviewQuestion: null,
      },
      candidate,
      teamBinding: {
        mode: 'teamBound',
        projectId: input.projectId,
        teamSpecId: detail.spec.id,
        roundId: round.id,
        goalVersion: round.goal.version,
        stepId: input.stepId,
        repository: step.repository,
        specDigest: round.goal.value.specDigest,
        roundCandidate: round.goal.value.candidate,
        lockedItemIds: finalItems,
        bindingId: bindingReceipt.recordId,
        bindingState: 'bound',
        driftReason: null,
        driftSpecChanged: false,
        accountId: detailRes.accountId,
        boundAt: new Date().toISOString(),
      },
      handoffOrigin,
    })

    ctx.onChanged?.()
    return { deliveryId, bindingId: bindingReceipt.recordId, handoffOrigin, candidate }
  } catch (error) {
    await removeCandidateWorktree(candidate).catch(() => {})
    throw error
  }
}

/**
 * Assemble account-scoped team context for BotOverviewService (FR-08 / AC-12).
 * Respects offline cached preservation, report-only revocation, view revocation, and account switching.
 */
export async function buildTeamOverviewContext(
  team: TeamDevice,
  deliveryPort: TeamBridgeDeliveryPort,
): Promise<TeamOverviewContext> {
  if (!team.configured()) {
    return {
      configured: false,
      accountId: null,
      freshness: 'unavailable',
      readAt: null,
      permissionsByProject: new Map(),
      pendingByDelivery: new Map(),
      roundsBySpecKey: new Map(),
    }
  }

  const pendingSnap = await team.listAllPendingForCurrentAccount()
  if (!pendingSnap) {
    return {
      configured: true,
      accountId: null,
      freshness: 'unavailable',
      readAt: null,
      permissionsByProject: new Map(),
      pendingByDelivery: new Map(),
      roundsBySpecKey: new Map(),
    }
  }

  const permissionsByProject = new Map<string, Role[]>(
    pendingSnap.projects.map(p => [p.id, p.permissions]),
  )
  const pendingByDelivery = new Map<string, Array<Pending & { canSubmit: boolean }>>()
  for (const item of pendingSnap.items) {
    const key = item.deliveryId || `${item.action.projectId}:${item.specId}:${item.action.roundId}:${item.action.step}`
    const list = pendingByDelivery.get(key) ?? []
    list.push(item)
    pendingByDelivery.set(key, list)
  }

  // Collect distinct (projectId, teamSpecId, roundId) referenced by local team-bound tasks
  const deliveries = deliveryPort.listDeliveryTaskRows().map(asDeliveryTask)
  const roundKeys = new Map<string, { projectId: string, teamSpecId: string, roundId: string }>()
  for (const task of deliveries) {
    const b = task?.teamBinding
    if (!b || b.mode !== 'teamBound' || !b.projectId || !b.teamSpecId || !b.roundId) continue
    // Only fetch rounds for projects visible to the CURRENT account (view revocation / account switch isolation!).
    if (!permissionsByProject.has(b.projectId)) continue
    if (b.accountId && b.accountId !== pendingSnap.accountId) continue
    const key = `${b.projectId}:${b.teamSpecId}:${b.roundId}`
    if (!roundKeys.has(key)) roundKeys.set(key, { projectId: b.projectId, teamSpecId: b.teamSpecId, roundId: b.roundId })
  }

  const roundsBySpecKey = new Map<string, { detail: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string }>()
  await Promise.all([...roundKeys.entries()].map(async ([key, ref]) => {
    try {
      const res = await team.detail(ref.teamSpecId, ref.roundId) as unknown as {
        value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string
      }
      if (res.accountId !== pendingSnap.accountId) return
      roundsBySpecKey.set(key, { detail: res.value, freshness: res.freshness, readAt: res.readAt })
    } catch {
      // Offline or revoked: keep absent so revoked project stays hidden and offline uses cached if detail returned cached.
    }
  }))

  return {
    configured: true,
    accountId: pendingSnap.accountId,
    delegatedBy: pendingSnap.delegatedBy,
    freshness: pendingSnap.freshness,
    readAt: pendingSnap.readAt,
    permissionsByProject,
    pendingByDelivery,
    roundsBySpecKey,
  }
}

/**
 * Pure-local zero-network cached TeamOverviewContext for home summary aggregation.
 * Respects account & cached project permission isolation (never invokes remote HTTP).
 */
export function buildCachedTeamOverviewContext(
  team: TeamDevice,
  deliveryPort: TeamBridgeDeliveryPort,
): TeamOverviewContext {
  if (!team.configured()) {
    return {
      configured: false,
      accountId: null,
      freshness: 'unavailable',
      readAt: null,
      permissionsByProject: new Map(),
      pendingByDelivery: new Map(),
      roundsBySpecKey: new Map(),
    }
  }
  const snap = team.listCachedOverviewSnapshot()
  if (!snap) {
    return {
      configured: true,
      accountId: null,
      freshness: 'unavailable',
      readAt: null,
      permissionsByProject: new Map(),
      pendingByDelivery: new Map(),
      roundsBySpecKey: new Map(),
    }
  }
  const permissionsByProject = new Map<string, Role[]>(
    snap.projects.map(p => [p.id, p.permissions]),
  )
  const pendingByDelivery = new Map<string, Array<Pending & { canSubmit: boolean }>>()
  for (const item of snap.items) {
    const key = item.deliveryId || `${item.action.projectId}:${item.specId}:${item.action.roundId}:${item.action.step}`
    const list = pendingByDelivery.get(key) ?? []
    list.push(item)
    pendingByDelivery.set(key, list)
  }
  const roundsBySpecKey = new Map<string, { detail: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string }>()
  const deliveries = deliveryPort.listDeliveryTaskRows().map(asDeliveryTask)
  for (const task of deliveries) {
    const b = task?.teamBinding
    if (!b || b.mode !== 'teamBound' || !b.projectId || !b.teamSpecId || !b.roundId) continue
    const perms = permissionsByProject.get(b.projectId)
    if (!perms) continue
    if (b.accountId && b.accountId !== snap.accountId) continue
    const key = `${b.projectId}:${b.teamSpecId}:${b.roundId}`
    if (roundsBySpecKey.has(key)) continue
    try {
      const cached = team.readCachedDetail(b.teamSpecId, b.projectId, perms, b.roundId)
      if (cached) {
        roundsBySpecKey.set(key, {
          detail: cached.value as unknown as TeamSpecDetailView,
          freshness: 'cached',
          readAt: cached.readAt,
        })
      }
    } catch {
      // Ignore unreadable local round cache.
    }
  }
  return {
    configured: true,
    accountId: snap.accountId,
    delegatedBy: snap.delegatedBy,
    freshness: 'cached',
    readAt: snap.readAt,
    permissionsByProject,
    pendingByDelivery,
    roundsBySpecKey,
  }
}
