import { existsSync } from 'node:fs'
import {
  asDeliveryTask,
  asMandate,
  frozenDigest,
  type DeliveryReturnedOrigin,
  type DeliveryScope,
  type StoredDeliveryTask,
  type StoredEvidence,
  type StoredFrozenSnapshot,
} from '../../../delivery-autonomy/index.js'
import { inspectCandidateAudit, type DeliveryCandidate } from '../../../execution-sandbox/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { MAX_MANAGED_LOG_BYTES, MAX_MANAGED_PATCH_BYTES, relativizeLogText, scanManagedContent } from '../../../../kernel/security/sanitize.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import type { WorkbenchStore } from '../../../../store.js'
import { fingerprint, type DeliveryArtifact, type ManagedArtifactRef, type ReportInput } from '../../domain/team-protocol.js'
import type { Pending, StagedArtifactInput, TeamDevice } from '../team-device.js'
import {
  formatReturnReasonLines,
  isHttpUrl,
  mapFrozenChangesToArtifactFiles,
  returnDraftSchema,
  submitTeamReportDraftSchema,
  type ManagedArtifactPreview,
  type TeamBridgeDeliveryPort,
  type TeamBridgeDeliveryServicePort,
  type TeamBridgeL1DraftSink,
  type TeamReportDraftPreview,
  type TeamRoundView,
  type TeamSpecDetailView,
} from './team-bridge-types.js'

export interface TeamReportDraftContext {
  workbench: Workbench
  store: WorkbenchStore
  team: TeamDevice
  delivery: TeamBridgeDeliveryServicePort
  deliveryPort: TeamBridgeDeliveryPort
  l1DraftSink?: TeamBridgeL1DraftSink
  onChanged?: () => void
}

export function loadFrozenAndCandidate(
  deliveryPort: TeamBridgeDeliveryPort,
  task: StoredDeliveryTask,
  frozenId: string,
): {
  scope: DeliveryScope
  snapshot: StoredFrozenSnapshot
  candidate: DeliveryCandidate | null
} {
  const fid = opaqueId.parse(frozenId)
  const ref = task.freezes.find(f => f.id === fid)
  if (!ref) throw new WorkbenchError('NOT_FOUND', '找不到指定的冻结版本。', 404)
  const snapshot = deliveryPort.findFrozenSnapshot(fid)
  if (!snapshot) throw new WorkbenchError('RECOVERY_REQUIRED', '冻结版本快照记录缺失。', 409)
  const scope = task.scopes.find(s => s.revision === ref.revision)
  if (!scope || snapshot.deliveryId !== task.id || snapshot.version.id !== fid ||
      snapshot.version.revision !== ref.revision || snapshot.version.digest !== ref.digest ||
      (ref.format === 2 && (snapshot.version.format !== 2 || frozenDigest(snapshot) !== ref.digest))) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '冻结快照与原任务修订不一致。', 409)
  }
  const candidate = deliveryPort.findDeliveryCandidate(scope.candidateKey)
  return { scope, snapshot, candidate }
}

function verifyFrozenBinding(task: StoredDeliveryTask, snapshot: StoredFrozenSnapshot): void {
  const binding = task.teamBinding
  if (!binding?.bindingId || binding.mode !== 'teamBound' ||
      ['exitedReadOnly', 'ended', 'draftOffline'].includes(binding.bindingState ?? '') ||
      ['stopPending', 'canceling', 'canceled', 'passed'].includes(task.status) ||
      task.scopes.at(-1)?.revision !== snapshot.version.revision || task.freezes.at(-1)?.id !== snapshot.version.id ||
      (snapshot.teamBindingId ? snapshot.teamBindingId !== binding.bindingId :
        !binding.boundAt || snapshot.version.createdAt < binding.boundAt)) {
    throw new WorkbenchError('CONFLICT', '原作业已停写、结束或重绑，不能用新绑定上报旧候选。', 409)
  }
}

// A single report carries one observation per item. Preserve all operations of the
// same measured kind and environment. A later success cannot hide an observed failure.
function measurement(rows: StoredEvidence[], itemId: string, readable: Set<string>) {
  const candidates = rows.filter(row => row.input.itemId === itemId &&
    (row.input.outcome === 'failed' || (row.input.outcome === 'passed' && row.input.kind && readable.has(row.id))))
  const latest = candidates.findLast(row => row.input.outcome === 'failed') ?? candidates.at(-1)
  if (!latest) return
  const matching = candidates.filter(row => row.input.outcome === latest.input.outcome &&
    row.input.kind === latest.input.kind && row.input.environment === latest.input.environment)
  const ops = [...new Map(matching.map(row => [row.input.method, row])).values()]
  const check = ops.map(row => row.input.method).join('\n')
  const observation = ops.map(row => row.input.observation).join('\n')
  if (check.length > 4000 || observation.length > 4000) {
    throw new WorkbenchError('CONFLICT', itemId + ' 的逐项操作或结果超过团队上报长度，须核对原件，不能截断。', 409)
  }
  return { latest, ops, check, observation }
}

/** Also runs when a saved report is retried outside the original Bot screen. */
export function verifyPendingDelivery(ctx: TeamReportDraftContext, row: Pending, accountId: string): void {
  if (!row.deliveryId || !row.frozenId) throw new WorkbenchError('CONFLICT', '无法核对原 Bot 报告来源。', 409)
  const { task } = ctx.delivery.getTaskRecord(row.deliveryId)
  const { snapshot, candidate, scope } = loadFrozenAndCandidate(ctx.deliveryPort, task, row.frozenId)
  verifyFrozenBinding(task, snapshot)
  if (!candidate || candidate.deliveryId !== task.id || candidate.key !== scope.candidateKey ||
      candidate.revision !== scope.revision || candidate.gitRoot !== scope.implement.checkout.gitRoot ||
      candidate.prefix !== scope.implement.checkout.prefix || candidate.baseHead !== snapshot.baseline) {
    throw new WorkbenchError('CONFLICT', '无法核对原隔离候选和冻结基线，暂缓上送。', 409)
  }
  const binding = task.teamBinding!
  const { action } = row
  const artifact = action.deliveryArtifact
  ctx.delivery.verifyFrozenInputs(task, snapshot)
  const reportedItems = action.items ?? binding.lockedItemIds
  const frozenItems = snapshot.itemIds ?? binding.lockedItemIds
  if (!reportedItems || !frozenItems || reportedItems.length !== frozenItems.length ||
      reportedItems.some(id => !frozenItems.includes(id)) ||
      (action.basis && (snapshot.version.format !== 2 || !snapshot.inputs || action.basis.repository !== binding.repository || action.basis.version !== snapshot.version.digest ||
        action.basis.component !== snapshot.component || fingerprint(action.basis.inputs) !== fingerprint(snapshot.inputs ?? [])))) {
    throw new WorkbenchError('CONFLICT', '原报告与实际受测交付版本、上游输入或冻结范围不一致。', 409)
  }
  if (action.basis) {
    const rows = task.evidences.filter(entry => entry.frozenId === row.frozenId && entry.revision === snapshot.version.revision)
    const readable = new Set(rows.filter(entry => ctx.deliveryPort.readEvidenceBasisText(entry.id, snapshot.version)).map(entry => entry.id))
    for (const entry of action.evidence) {
      const measured = measurement(rows, entry.item, readable)
      if (!measured || (measured.latest.input.kind ?? 'actual') !== entry.kind ||
          measured.check !== entry.check || measured.observation !== entry.observation ||
          measured.latest.input.environment !== entry.environment ||
          (measured.latest.input.outcome === 'passed' ? 'pass' : 'fail') !== entry.result) {
        throw new WorkbenchError('CONFLICT', '待上送凭证与原操作、结果或实际受测环境不符。', 409)
      }
    }
  }
  if (binding.accountId !== accountId || binding.teamSpecId !== row.specId || binding.projectId !== action.projectId ||
      binding.roundId !== action.roundId || binding.stepId !== action.step || binding.goalVersion !== action.goalVersion ||
      binding.bindingId !== action.bindingId || binding.roundCandidate !== action.candidate ||
      action.evidence.some(entry => !binding.lockedItemIds?.includes(entry.item)) ||
      (artifact && (artifact.repository !== binding.repository || artifact.frozenDigest !== snapshot.version.digest ||
        artifact.baselineHead !== snapshot.baseline || artifact.losslessTreeOid !== snapshot.losslessTreeOid))) {
    throw new WorkbenchError('CONFLICT', '当前账号、原作业或冻结候选与待上送报告不一致。', 409)
  }
  ctx.delivery.readBoundSpec(task, frozenItems)
}

/**
 * Build an unqueued local review draft after freeze (zero network egress — FR-03, FR-04, FR-05).
 */
export async function previewTeamReportDraft(
  ctx: TeamReportDraftContext,
  deliveryId: string,
  frozenId: string,
  options: { includePatch?: boolean, excludedLogIds?: readonly string[] } = {},
): Promise<{
  preview: TeamReportDraftPreview
  patchBytes: Uint8Array | null
  logBlobs: Map<string, { ref: ManagedArtifactRef, bytes: Uint8Array, evidenceId: string, itemId: string }>
  teamRound: TeamRoundView | null
}> {
  const { task } = ctx.delivery.getTaskRecord(deliveryId)
  const binding = task.teamBinding
  if (!binding || binding.mode !== 'teamBound') {
    throw new WorkbenchError('FORBIDDEN', '「仅本机演练」或未绑定团队轮次的任务严禁上送团队共享轮次。', 403)
  }
  if (binding.bindingState === 'exitedReadOnly') {
    throw new WorkbenchError('FORBIDDEN', '该任务已退出团队自驱并保留为本机只读参考，不可上送团队轮次。', 403)
  }
  if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.stepId || !binding.goalVersion) {
    throw new WorkbenchError('CONFLICT', '团队绑定元数据不完整。', 409)
  }

  const { scope, snapshot, candidate } = loadFrozenAndCandidate(ctx.deliveryPort, task, frozenId)
  const includePatch = options.includePatch ?? true
  const excludedSet = new Set(options.excludedLogIds ?? [])

  // 1. Check lossless frozen patch (ZERO byte alteration!)
  let worktreeDrifted = true
  if (candidate && existsSync(candidate.worktree) && snapshot.worktreeDigest) {
    try {
      const audit = await inspectCandidateAudit(candidate, {
        includePatch: false,
        expectedArtifactPaths: snapshot.expectedArtifactPaths ?? [],
      })
      worktreeDrifted = audit.worktreeDigest !== snapshot.worktreeDigest
    } catch {
      worktreeDrifted = true
    }
  }

  const hasLossless = Boolean(snapshot.losslessTreeOid && snapshot.patchBlobSha256)
  let rawPatchBytes: Uint8Array | null = null
  if (hasLossless && snapshot.patchBlobSha256) {
    try {
      rawPatchBytes = ctx.store.readArtifactBlob(snapshot.patchBlobSha256, snapshot.patchByteLength ?? undefined)
    } catch {
      rawPatchBytes = null
    }
  }
  const patchLosslessAvailable = Boolean(hasLossless && rawPatchBytes !== null)
  const patchByteLength = rawPatchBytes?.byteLength ?? snapshot.patchByteLength ?? 0
  const patchOversize = patchByteLength > MAX_MANAGED_PATCH_BYTES
  const patchScan = rawPatchBytes ? scanManagedContent('candidate.patch', rawPatchBytes) : null
  const patchDigest = rawPatchBytes ? sha256(rawPatchBytes) : null

  const patchPreview: ManagedArtifactPreview = {
    kind: 'patch',
    id: 'patch',
    name: 'candidate.patch',
    digest: patchDigest,
    byteLength: patchByteLength,
    limitBytes: MAX_MANAGED_PATCH_BYTES,
    oversize: patchOversize,
    losslessAvailable: patchLosslessAvailable,
    findings: patchScan?.findings ?? [],
    previewText: rawPatchBytes && !patchOversize && (patchScan?.clean ?? false)
      ? Buffer.from(rawPatchBytes.buffer, rawPatchBytes.byteOffset, Math.min(rawPatchBytes.byteLength, 32 * 1024)).toString('utf8')
      : undefined,
    included: includePatch,
  }

  // 2. Collect & relativize verifier/CI logs (NEVER modifies .patch!)
  const projectRoot = scope.implement.checkout.rootPath
  const gitRoot = scope.implement.checkout.gitRoot
  const worktreeRoot = candidate?.worktree ?? null
  const frozenEvidences = task.evidences.filter(e => e.frozenId === frozenId && e.revision === scope.revision)
  const logPreviews: ManagedArtifactPreview[] = []
  const logBlobs = new Map<string, { ref: ManagedArtifactRef, bytes: Uint8Array, evidenceId: string, itemId: string }>()
  const evidenceExternalUrl = new Map<string, string>()
  const readable = new Set<string>()

  for (const ev of frozenEvidences) {
    const basisData = ctx.deliveryPort.readEvidenceBasisText(ev.id, {
      id: snapshot.version.id,
      revision: snapshot.version.revision,
      digest: snapshot.version.digest,
    })
    const basisText = basisData?.text ?? null
    const rawRef = basisData?.basis.reference ?? null
    const extUrl = isHttpUrl(rawRef)
    if (extUrl) evidenceExternalUrl.set(ev.id, extUrl)
    if (!basisText) continue
    readable.add(ev.id)

    const { text: relativized, replacements } = relativizeLogText(basisText, {
      projectRoot,
      gitRoot,
      worktreeRoot,
    })
    const bytes = new Uint8Array(Buffer.from(relativized, 'utf8'))
    const logDigest = sha256(bytes)
    const kind: 'verifierLog' | 'ciLog' = ev.basisKind === 'ciResult' ? 'ciLog' : 'verifierLog'
    const name = `${ev.input.itemId}-${ev.id.slice(0, 8)}.log`
    const scan = scanManagedContent(name, bytes)
    const oversize = bytes.byteLength > MAX_MANAGED_LOG_BYTES
    const included = !excludedSet.has(ev.id)

    logPreviews.push({
      kind,
      id: ev.id,
      name,
      digest: logDigest,
      byteLength: bytes.byteLength,
      limitBytes: MAX_MANAGED_LOG_BYTES,
      oversize,
      findings: scan.findings,
      relativizedReplacements: replacements,
      previewText: !oversize && scan.clean ? relativized.slice(0, 16 * 1024) : undefined,
      included,
      evidenceId: ev.id,
      itemId: ev.input.itemId,
    })

    if (included) {
      logBlobs.set(ev.id, {
        ref: { digest: logDigest, kind, name, byteLength: bytes.byteLength },
        bytes,
        evidenceId: ev.id,
        itemId: ev.input.itemId,
      })
    }
  }

  // 3. Check Mandate auto_review warnings (FR-05.1 / AC-07 #1)
  let autoReviewWarning: string | null = null
  const mandate = ctx.deliveryPort
    .listMandateRows()
    .map(asMandate)
    .filter((m): m is NonNullable<typeof m> => m !== null && m.deliveryId === task.id && m.frozenId === frozenId)
    .at(-1)
  const reviewRecord = task.reviews.findLast(r => r.frozenId === frozenId)
  if (mandate && ['failed', 'timeout', 'stopped', 'skipped_drift'].includes(mandate.autoReviewStatus)) {
    autoReviewWarning = `存在未处理的跨仓只读核对异常（${mandate.autoReviewStatus}）：${mandate.autoReviewDetail || '请人工复核后再上送'}`
  } else if (reviewRecord && !reviewRecord.clear) {
    autoReviewWarning = `存在未处理的跨仓核对阻塞意见：${reviewRecord.basis.slice(0, 200)}`
  }

  // 4. Read team round (online or cached) to enrich AC metadata & unresolved fail report IDs
  let teamRound: TeamRoundView | null = null
  try {
    const detailRes = await ctx.team.detail(binding.teamSpecId, binding.roundId) as unknown as { value: TeamSpecDetailView }
    teamRound = detailRes.value.round
  } catch {
    teamRound = null
  }

  const originalGoal = teamRound?.goal.version === binding.goalVersion ? teamRound.goal :
    teamRound?.versions?.find(row => row.version === binding.goalVersion)
  const roundItemsMap = new Map((originalGoal?.value.items ?? []).filter(item => item.step === binding.stepId)
    .map(item => [item.id, item]))
  const stepItemIds = snapshot.itemIds ?? binding.lockedItemIds ?? scope.items.map(i => i.id)
  const items: TeamReportDraftPreview['items'] = []

  for (const itemId of stepItemIds) {
    const roundItem = roundItemsMap.get(itemId)
    const measured = measurement(frozenEvidences, itemId, readable)
    const latestEv = measured?.latest
    const attachedDigests: string[] = []
    for (const op of measured?.ops ?? []) {
      const logEntry = logBlobs.get(op.id)
      const logPrev = logPreviews.find(l => l.id === op.id)
      if (logEntry && logPrev && !logPrev.oversize && logPrev.findings.length === 0) {
        attachedDigests.push(logEntry.ref.digest)
      }
    }
    const originalUrl = latestEv ? evidenceExternalUrl.get(latestEv.id) : undefined
    const originalRequired = Boolean(roundItem?.originalRequired)
    const missingOriginalWarning = originalRequired && !originalUrl &&
      (!measured || measured.ops.length !== attachedDigests.length)
    if (missingOriginalWarning) attachedDigests.length = 0

    // A new pass cannot silently resolve failures that this repair did not address.
    const returned = task.returnedOrigin
    const replayed = (reportId?: string) => {
      const original = teamRound?.reports.findLast(report => (!reportId || report.id === reportId) &&
        report.input.evidence?.some(row => row.item === itemId))?.input.evidence?.find(row => row.item === itemId)
      return !!original?.check && measured?.check.includes(original.check)
    }
    const passed = latestEv?.input.outcome === 'passed' && latestEv.input.kind === roundItem?.evidenceKind && !missingOriginalWarning
    const unresolvedFails = teamRound?.goal.version === binding.goalVersion && passed &&
      returned && returned.roundId === binding.roundId &&
      returned.stepId === binding.stepId && returned.itemIds.includes(itemId)
      ? (teamRound?.progress.items.find(item => item.id === itemId && item.step === binding.stepId)?.evidence ?? [])
          .filter(entry => entry.result === 'fail' && returned.resolvesReportIds.includes(entry.reportId) && replayed(entry.reportId))
          .map(entry => entry.reportId)
      : []

    const decision = teamRound?.decisions.findLast(row => row.input.item === itemId)
    if (teamRound?.goal.version === binding.goalVersion && passed && replayed() &&
        decision?.input.decision === 'return' && returned?.roundId === binding.roundId && returned?.stepId === binding.stepId &&
        returned?.reasons.some(reason => reason.itemId === itemId && reason.at === decision.at &&
          reason.actor === decision.actor && reason.reason === decision.input.reason)) {
      unresolvedFails.push(decision.id)
    }
    items.push({
      itemId,
      outcome: latestEv ? (latestEv.input.outcome === 'passed' ? 'pass' : 'fail') : 'missing',
      evidenceKind: latestEv?.input.kind ?? 'actual',
      originalRequired,
      missingOriginalWarning,
      managedArtifacts: attachedDigests,
      ...(originalUrl ? { originalUrl } : {}),
      resolves: unresolvedFails,
      check: measured?.check || '缺少当前条目的实测操作',
      observation: measured?.observation || '当前冻结版本尚无可核实的逐项结果与原件',
      environment: latestEv?.input.environment,
      reference: `frozen:${frozenId}:${snapshot.version.digest}:${latestEv?.id ?? 'missing'}`,
    })
  }

  const blockingReasons: string[] = []
  for (const item of items) {
    const text = [item.check, item.observation, item.environment].join('\n')
    if (scanManagedContent('evidence.txt', Buffer.from(text, 'utf8')).findings.length) {
      blockingReasons.push(item.itemId + ' 的实测操作、结果或环境包含敏感凭据，请先核对原件。')
    }
  }
  if (includePatch) {
    if (!patchLosslessAvailable) {
      blockingReasons.push('当前冻结版本仅含旧版摘要，缺少无损 .patch 与 losslessTreeOid，禁止上传受控 .patch 原件（请取消勾选改为仅报摘要或附外部 MR/CI 链接）。')
    }
    if (worktreeDrifted) {
      blockingReasons.push('冻结后候选工作树发生漂移，请重新冻结后再上传受控 .patch 原件。')
    }
    if (patchOversize) {
      blockingReasons.push(`受控 .patch 原件体积 ${patchByteLength} 字节超过 4 MiB 上限，禁止截断上传；请取消勾选改为仅报摘要并附远端 Git/MR 链接。`)
    }
    if (patchPreview.findings.length > 0) {
      blockingReasons.push(`受控 .patch 原件命中敏感凭据（${patchPreview.findings.map(f => `${f.rule}@L${f.line}`).join(', ')}），已阻断上传。`)
    }
  }
  for (const log of logPreviews) {
    if (!log.included) continue
    if (log.oversize) {
      blockingReasons.push(`验证日志「${log.name}」体积 ${log.byteLength} 字节超过 256 KiB 上限，禁止截断上传；请取消勾选改为仅报摘要或附外部 CI 链接。`)
    }
    if (log.findings.length > 0) {
      blockingReasons.push(`验证日志「${log.name}」命中敏感凭据（${log.findings.map(f => `${f.rule}@L${f.line}`).join(', ')}），已阻断上传。`)
    }
  }

  return {
    preview: {
      deliveryId: task.id,
      frozenId,
      projectId: binding.projectId,
      teamSpecId: binding.teamSpecId,
      roundId: binding.roundId,
      goalVersion: binding.goalVersion,
      stepId: binding.stepId,
      bindingId: binding.bindingId ?? null,
      repository: binding.repository ?? '',
      baselineHead: snapshot.baseline,
      losslessTreeOid: snapshot.losslessTreeOid ?? null,
      frozenDigest: snapshot.version.digest,
      worktreeDrifted,
      autoReviewWarning,
      patch: patchPreview,
      logs: logPreviews,
      items,
      canSubmitWithSelectedArtifacts: blockingReasons.length === 0,
      blockingReasons,
    },
    patchBytes: rawPatchBytes,
    logBlobs,
    teamRound,
  }
}

/**
 * Explicitly enqueue (with immutable local staged snapshots) and optionally submit a reviewed team report draft (FR-04, FR-05).
 */
export async function submitTeamReportDraft(
  ctx: TeamReportDraftContext,
  deliveryId: string,
  frozenId: string,
  rawInput: unknown,
): Promise<{
  operationId: string
  pending: Pending
  preview: TeamReportDraftPreview
}> {
  const input = submitTeamReportDraftSchema.parse(rawInput)
  const { task } = ctx.delivery.getTaskRecord(deliveryId)
  const binding = task.teamBinding
  if (!binding || binding.mode !== 'teamBound') {
    throw new WorkbenchError('FORBIDDEN', '「仅本机演练」或未绑定团队轮次的任务严禁上送团队共享轮次。', 403)
  }
  if (binding.bindingState === 'exitedReadOnly') {
    throw new WorkbenchError('FORBIDDEN', '该任务已退出团队自驱并保留为本机只读参考，不可上送团队轮次。', 403)
  }
  if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.goalVersion || !binding.stepId || !binding.roundCandidate || !binding.repository) {
    throw new WorkbenchError('CONFLICT', '团队绑定元数据不完整。', 409)
  }

  const { snapshot } = loadFrozenAndCandidate(ctx.deliveryPort, task, frozenId)
  verifyFrozenBinding(task, snapshot)
  const { preview, patchBytes, logBlobs } = await previewTeamReportDraft(ctx, deliveryId, frozenId, {
    includePatch: input.includePatch,
    excludedLogIds: input.excludedLogIds,
  })

  if (!preview.canSubmitWithSelectedArtifacts) {
    throw new WorkbenchError('CONFLICT', preview.blockingReasons.join(' '), 409, {
      blockingReasons: JSON.stringify(preview.blockingReasons),
    })
  }

  const staged: StagedArtifactInput[] = []
  let patchRef: ManagedArtifactRef | undefined
  if (input.includePatch && patchBytes && preview.patch.digest) {
    patchRef = {
      digest: preview.patch.digest,
      kind: 'patch',
      name: preview.patch.name,
      byteLength: patchBytes.byteLength,
    }
    staged.push({ ...patchRef, bytes: patchBytes })
  }

  const logRefs: ManagedArtifactRef[] = []
  const dedupLogDigest = new Set<string>()
  for (const entry of logBlobs.values()) {
    if (dedupLogDigest.has(entry.ref.digest)) continue
    dedupLogDigest.add(entry.ref.digest)
    logRefs.push(entry.ref)
    staged.push({ ...entry.ref, bytes: entry.bytes })
  }

  const files = mapFrozenChangesToArtifactFiles(snapshot.changes)

  const deliveryArtifact: DeliveryArtifact | undefined = snapshot.losslessTreeOid
    ? {
        repository: binding.repository,
        baselineHead: snapshot.baseline,
        losslessTreeOid: snapshot.losslessTreeOid,
        frozenDigest: snapshot.version.digest,
        files,
        ...(patchRef ? { patchArtifact: patchRef } : {}),
        logArtifacts: logRefs,
        externalLinks: input.externalLinks,
      }
    : undefined

  const evidence: ReportInput['evidence'] = preview.items
    .filter(row => row.outcome !== 'missing')
    .map(row => ({
      item: row.itemId,
      kind: row.evidenceKind,
      check: row.check,
      observation: row.observation,
      ...(row.environment ? { environment: row.environment } : {}),
      result: row.outcome as 'pass' | 'fail',
      reference: row.reference,
      ...(row.originalUrl ? { originalUrl: row.originalUrl } : {}),
      managedArtifacts: deliveryArtifact ? row.managedArtifacts : [],
      resolves: row.resolves,
    }))

  const summary = input.summary || `Bot 交付 ${task.id} 冻结版本 ${frozenId.slice(0, 8)} 上报（${files.length} 个文件变更）`
  const environments = new Set(evidence.map(row => row.environment).filter(Boolean))
  const action: ReportInput = {
    kind: 'report',
    operationId: '',
    projectId: binding.projectId,
    roundId: binding.roundId,
    goalVersion: binding.goalVersion,
    step: binding.stepId,
    candidate: binding.roundCandidate,
    state: input.state,
    ...(snapshot.itemIds?.length && { items: snapshot.itemIds }),
    ...(deliveryArtifact && snapshot.version.format === 2 && snapshot.inputs && { basis: {
      repository: binding.repository, version: snapshot.version.digest, inputs: snapshot.inputs,
      ...(snapshot.component && { component: snapshot.component }),
      ...(environments.size === 1 && { environment: [...environments][0] }),
    } }),
    summary,
    ...(input.next ? { next: input.next } : {}),
    ...(binding.bindingId ? { bindingId: binding.bindingId } : {}),
    historicalObservation: false,
    evidence,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    ...(deliveryArtifact ? { deliveryArtifact } : {}),
    ...(task.handoffOrigin
      ? {
          handoffOrigin: {
            roundId: task.handoffOrigin.roundId,
            step: task.handoffOrigin.stepId,
            reportId: task.handoffOrigin.reportId,
            originalActor: task.handoffOrigin.originalActor,
            patchDigest: task.handoffOrigin.patchDigest,
          },
        }
      : {}),
  }

  if (ctx.delivery.getTaskRecord(task.id).task.version !== task.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '组装报告期间交付任务已变化，保留原成果并重新核对。', 409)
  }
  // Identical retries, including retries after a goal amendment, reconcile the original receipt.
  const operationId = fingerprint([deliveryId, frozenId, action])
  action.operationId = operationId
  const saved = await ctx.team.saveReport(binding.teamSpecId, action, staged, {
    deliveryId: task.id,
    frozenId,
  })
  if (input.saveOnly) {
    ctx.onChanged?.()
    return { operationId, pending: saved, preview }
  }
  const submitted = await ctx.team.submit(binding.teamSpecId, binding.projectId, operationId)
  ctx.onChanged?.()
  return { operationId, pending: submitted, preview }
}

/**
 * Build a read-only starting repair draft from returned or invalidated team ACs (FR-07.1 / AC-09).
 * NEVER starts writes or issues a Mandate automatically.
 */
export async function draftFromTeamReturn(
  ctx: TeamReportDraftContext,
  localSpecId: string,
  rawInput: unknown,
): Promise<{
  readOnlyStart: true
  specId: string
  l1DraftId?: string | null
  teamBinding: {
    mode: 'teamBound'
    projectId: string
    teamSpecId: string
    roundId: string
    goalVersion: string
    stepId: string
  }
  returnedOrigin: DeliveryReturnedOrigin
  suggestedDraft: {
    goal: string
    deliverable: string
    items: string[]
    implementProjectId: string | null
    assistantId: string | null
    paths: string[]
  }
}> {
  const input = returnDraftSchema.parse(rawInput)
  const spec = ctx.workbench.spec(opaqueId.parse(localSpecId))
  const detailRes = await ctx.team.detail(input.teamSpecId, input.roundId) as unknown as {
    value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string
  }
  const detail = detailRes.value
  const round = detail.round
  if (!round || !round.active) {
    throw new WorkbenchError('CONFLICT', '团队轮次已结束，无法基于退回起草修复。', 409)
  }
  const step = round.goal.value.steps.find(s => s.id === input.stepId)
  if (!step) {
    throw new WorkbenchError('NOT_FOUND', `团队轮次中找不到步骤 ${input.stepId}。`, 404)
  }

  const returnedItems = round.progress.items.filter(item =>
    item.step === input.stepId && (item.state === 'returned' || item.state === 'failed' || item.state === 'missing'))
  const invalidatedItems = input.reportId
    ? round.invalidations
        .filter(inv => inv.reportId === input.reportId)
        .flatMap(inv => inv.item ? [inv.item] : round.progress.items.filter(i => i.step === input.stepId).map(i => i.id))
    : []

  const targetItemIds = [...new Set([
    ...returnedItems.filter(i => i.state === 'returned' || i.state === 'failed').map(i => i.id),
    ...invalidatedItems,
  ])]
  if (targetItemIds.length === 0) {
    throw new WorkbenchError('CONFLICT', '当前步骤下没有待修复的退回或作废验收项。', 409)
  }

  const reasons: DeliveryReturnedOrigin['reasons'] = []
  const resolvesReportIds = new Set<string>()
  for (const itemId of targetItemIds) {
    const item = round.progress.items.find(i => i.id === itemId)
    if (item?.decision && item.decision.input.decision === 'return') {
      reasons.push({
        itemId,
        actor: item.decision.actor,
        at: item.decision.at,
        reason: item.decision.input.reason,
      })
    }
    for (const ev of item?.evidence ?? []) {
      if (ev.result === 'fail') resolvesReportIds.add(ev.reportId)
    }
  }
  if (input.reportId) {
    for (const inv of round.invalidations.filter(i => i.reportId === input.reportId)) {
      reasons.push({
        itemId: inv.item ?? targetItemIds[0]!,
        actor: inv.actor,
        at: inv.at,
        reason: `证据已作废：${inv.reason}`,
      })
    }
  }

  // Inherit local repo & paths from most recent task for this spec/step if available (read-only suggestion).
  const previousTask = ctx.deliveryPort.listDeliveryTaskRows()
    .map(asDeliveryTask)
    .filter((t): t is StoredDeliveryTask =>
      t !== null && t.source.specId === String(spec.id) && t.teamBinding?.stepId === input.stepId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const prevScope = previousTask?.scopes.at(-1)

  const reasonLines = formatReturnReasonLines(reasons)
  let l1DraftId: string | null = null
  const hasReturnedItem = returnedItems.some(i => i.state === 'returned' || i.state === 'failed')
  if (ctx.l1DraftSink && hasReturnedItem) {
    try {
      const res = ctx.l1DraftSink.openOrRecreateForTeamReturn({
        projectId: prevScope?.implement.projectId ?? detail.spec.projectId,
        specId: String(spec.id),
        deliveryId: previousTask?.id ?? null,
        roundId: round.id,
        stepId: input.stepId,
        itemVersion: `${round.goal.version}:${targetItemIds.slice().sort().join(',')}`,
        targetSpecDigest: round.goal.value.specDigest,
        eventType: 'returned',
        hasReportAndAssignee: detail.permissions.includes('report') && (!step.assignee || step.assignee === detailRes.accountId),
        resolvesReportId: [...resolvesReportIds][0] ?? null,
        bindingId: previousTask?.teamBinding?.bindingId ?? null,
        reason: reasonLines || `步骤 ${input.stepId} 收到退回意见`,
        affectedAcceptanceIds: targetItemIds,
        adoptedSpecClauses: [],
        suggestedAllowedPaths: prevScope?.implement.paths ?? [],
      })
      l1DraftId = res.draft?.id ?? null
    } catch {}
  }
  return {
    readOnlyStart: true,
    specId: String(spec.id),
    l1DraftId,
    teamBinding: {
      mode: 'teamBound',
      projectId: detail.spec.projectId,
      teamSpecId: detail.spec.id,
      roundId: round.id,
      goalVersion: round.goal.version,
      stepId: input.stepId,
    },
    returnedOrigin: {
      roundId: round.id,
      stepId: input.stepId,
      itemIds: targetItemIds,
      reasons,
      resolvesReportIds: [...resolvesReportIds],
    },
    suggestedDraft: {
      goal: `针对团队退回/作废项起草修复（${targetItemIds.join(', ')}）`,
      deliverable: `修复以下团队退回/作废问题并补齐验证证据：\n${reasonLines || targetItemIds.join(', ')}`,
      items: targetItemIds,
      implementProjectId: prevScope?.implement.projectId ?? null,
      assistantId: prevScope?.implement.assistantId ?? null,
      paths: prevScope?.implement.paths ?? [],
    },
  }
}
