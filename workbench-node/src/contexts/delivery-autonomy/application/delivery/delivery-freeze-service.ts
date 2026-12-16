import { checkIsolatedPath, deliveryInputs } from './delivery-continuity.js'
import { MandateRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import { asMandate, BOT_MANDATE_KIND } from '../bot-mandate-types.js'
import { existsSync } from 'node:fs'
import type { z } from 'zod'
import {
  captureLosslessFrozenArtifacts,
  inspectCandidateAudit,
  verifyPinnedCheckout,
  type DeliveryCandidate,
  type CandidateAuditResult,
  type StoredVerifierCredential,
} from '../../../execution-sandbox/index.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import {
  basisToRecord,
  buildEvidenceBasis,
  readEvidenceBasisText,
  type FrozenBasisRef,
} from '../../infrastructure/bot-delivery-evidence.js'
import {
  assertPlatformSupported,
  basisInputOptionalSchema,
  currentOperator,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_MAX_ROUNDS,
  DELIVERY_TASK_KIND,
  evidenceInputSchema,
  frozenDigest,
  toBotCheckout,
  type StoredDeliveryTask,
  type StoredEvidence,
  type StoredFrozenChange,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
  type StoredReceipt,
} from '../bot-delivery-types.js'
import {
  assertDeliveryTaskVersion,
  assertProjectReadable,
  buildDeliveryTaskView,
  loadDeliveryTask,
  verifySpecSourceUnchanged,
  type DeliveryRuntimeContext,
} from './delivery-helpers.js'
async function confirmFrozenScope(
  ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, candidate: DeliveryCandidate,
  audit: CandidateAuditResult, snapshot: StoredFrozenSnapshot,
  automatic?: { mandateId: string, mandateRevision: number, nativeCredentials: ReadonlyArray<{ credential: StoredVerifierCredential }> },
) {
  const window = await verifySpecSourceUnchanged(ctx, task)
  if (window?.paths) {
    for (const file of audit.diff.allFiles ?? audit.diff.files) await checkIsolatedPath(candidate, window.paths, file)
  }
  const live = await inspectCandidateAudit(candidate, {
    includePatch: false, expectedArtifactPaths: snapshot.expectedArtifactPaths,
  })
  if (live.worktreeDigest !== audit.worktreeDigest || live.stagedFiles.length ||
      live.protectedFiles.length || live.unexpectedIgnoredFiles.length) {
    throw new WorkbenchError('CONFLICT', '冻结期间候选或文件范围已变化，保留现有成果并重新核对。', 409)
  }
  const latest = task.teamBinding?.mode === 'teamBound' ? await verifySpecSourceUnchanged(ctx, task) : window
  if (JSON.stringify(latest) !== JSON.stringify(window)) throw new WorkbenchError('CONFLICT', '冻结范围已变化，请重新核对。', 409)
  const mandate = automatic ? asMandate(new MandateRepository(ctx.store).find(BOT_MANDATE_KIND, automatic.mandateId)) : null
  if (automatic && (!mandate || mandate.deliveryId !== task.id || mandate.status !== 'running' ||
      mandate.revisionNo !== automatic.mandateRevision || mandate.specVersion !== task.source.version ||
      (mandate.candidateKey && mandate.candidateKey !== candidate.key) ||
      (mandate.teamBindingId && mandate.teamBindingId !== task.teamBinding?.bindingId))) {
    throw new WorkbenchError('CONFLICT', '原委托已撤权、暂停或绑定已变化。', 409)
  }
  snapshot.itemIds = window?.items ?? currentScope(task).items.map(row => row.id)
  Object.assign(snapshot, deliveryInputs(ctx.store, task, mandate ?? undefined))
  if (mandate && automatic) {
    snapshot.upstreamSnapshots = mandate.upstreamSnapshots
    const expected = mandate.upstreamSnapshots?.length ? sha256(JSON.stringify(mandate.upstreamSnapshots)) : undefined
    if (automatic.nativeCredentials.some(v => v.credential.upstreamDigest !== expected)) {
      throw new WorkbenchError('CONFLICT', '原生凭证并未验证本次采用的上游文件组合。', 409)
    }
    const runs = automatic.nativeCredentials.map(row => row.credential)
    const selected = new Set(snapshot.itemIds)
    snapshot.proofVersion = 1
    snapshot.verifierRuns = runs.map(run => ({
      id: run.id, verifierId: run.verifierId, logDigest: run.logBlobSha256,
      covered: (run.measurements ?? []).filter(row => row.specDigest === task.source.version && selected.has(row.item)),
    }))
    const locked = mandate.verifiers.required
    if (!locked.length || runs.length !== locked.length || locked.some(v => !runs.some(run =>
      run.verifierId === v.id && run.verifierConfigDigest === v.configDigest && !run.filterTarget &&
      (!run.measurements?.length || v.reportsAcceptance)))) {
      throw new WorkbenchError('CONFLICT', '冻结凭证与本次必跑验证及其配置不一致。', 409)
    }
    if (snapshot.losslessTreeOid && snapshot.inputs && runs.every(run => run.runnerDigest)) {
      snapshot.component = sha256(JSON.stringify([snapshot.losslessTreeOid, candidate.baseHead, candidate.prefix,
        runs.map(run => [run.verifierConfigDigest, run.runnerDigest])]))
    }
  }
  snapshot.version.digest = frozenDigest(snapshot)
}
/**
 * Auto-freeze candidate changes from a passing Mandate cycle and attach native Scoped Verifier credentials
 * directly into the delivery task's acceptance evidence model (FR-04.1, FR-09.2).
 */
export async function commitMandateFreeze(
  ctx: DeliveryRuntimeContext,
  params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    stillRunning: () => boolean
    expectedArtifactPaths: readonly string[]
    allowedWritePaths: readonly string[]
    acknowledgedStartingPaths?: readonly string[]
    nativeCredentials: ReadonlyArray<{ credential: StoredVerifierCredential, logText: string }>
  },
): Promise<{ frozen: StoredFrozenSnapshot, evidenceIds: string[] }> {
  const task = loadDeliveryTask(ctx, params.deliveryId)
  const scope = currentScope(task)
  await verifySpecSourceUnchanged(ctx, task)
  await verifyPinnedCheckout(scope.implement.checkout)
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法自动冻结。', 409)
  }
  const audit = await inspectCandidateAudit(candidate, {
    includePatch: true,
    expectedArtifactPaths: params.expectedArtifactPaths,
  })
  if (audit.stagedFiles.length > 0) {
    throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在暂存区漂移（${audit.stagedFiles.slice(0, 6).join(', ')}）。`, 409)
  }
  if (audit.protectedFiles.length > 0) {
    throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在受保护路径变化（${audit.protectedFiles.slice(0, 6).join(', ')}）。`, 409)
  }
  if (audit.unexpectedIgnoredFiles.length > 0) {
    throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在未声明的被忽略越界文件（${audit.unexpectedIgnoredFiles.slice(0, 6).join(', ')}）。`, 409)
  }
  const diff = audit.diff
  if (diff.clean || diff.files.length === 0) {
    throw new WorkbenchError('CONFLICT', '冻结核查未通过：候选工作区有效业务差异为空。', 409)
  }
  const permittedPaths = [...params.allowedWritePaths, ...(params.acknowledgedStartingPaths ?? [])]
  const outOfScope = (diff.allFiles ?? diff.files)
    .flatMap(f => f.previousPath ? [f.path, f.previousPath] : [f.path])
    .filter(rel => !permittedPaths.some(p => rel === p || rel.startsWith(`${p}/`)))
  if (outOfScope.length > 0) {
    throw new WorkbenchError('CONFLICT', `冻结核查未通过：包含 Mandate 白名单外改动（${outOfScope.slice(0, 6).join(', ')}）。`, 409)
  }
  const now = new Date().toISOString()
  const frozenId = newId()
  const fullFiles = diff.allFiles ?? diff.files
  const lossless = await captureLosslessFrozenArtifacts(candidate, fullFiles)
  const changes: StoredFrozenChange[] = fullFiles.map((f) => {
    const blob = lossless.fileBlobs.get(f.path)
    return {
      path: f.path,
      ...(f.previousPath ? { previousPath: f.previousPath } : {}),
      before: f.kind === 'added' ? null : diff.baseHead,
      after: f.kind === 'removed' ? null : (f.afterDigest ?? 'modified'),
      afterBlobSha256: f.kind === 'removed' ? null : (blob?.sha256 ?? null),
      afterByteLength: f.kind === 'removed' ? null : (blob?.size ?? null),
      jobId: params.mandateId,
      beforeDescriptor: f.kind === 'added' ? null : { mode: f.beforeMode ?? 0o100644 },
      afterDescriptor: f.kind === 'removed' ? null : { mode: f.afterMode ?? 0o100644 },
    }
  })
  const manualBasis = `Mandate ${params.mandateId} (v${params.mandateRevision}) 自动冻结`
  const project = ctx.workbench.project(scope.implement.projectId)
  const checkout = toBotCheckout(project, scope.implement.checkout)
  const version: StoredFrozenRef = {
    id: frozenId,
    digest: '',
    format: 2,
    revision: scope.revision,
    createdAt: now,
    anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
  }
  const snapshot: StoredFrozenSnapshot = {
    version,
    ...(task.teamBinding?.bindingId && { teamBindingId: task.teamBinding.bindingId }),
    deliveryId: task.id,
    baseline: candidate.baseHead,
    prefix: candidate.prefix,
    checkout,
    expectedArtifactPaths: [...params.expectedArtifactPaths],
    manualBasis,
    changes,
    worktreeDigest: audit.worktreeDigest,
    losslessTreeOid: lossless.losslessTreeOid,
    patchBlobSha256: lossless.patchBlobSha256,
    patchByteLength: lossless.patchByteLength,
    diffText: diff.diff,
  }
  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
    { kind: DELIVERY_FROZEN_KIND, id: frozenId, payload: snapshot as ModelRow },
  ]
  const blobs: Array<{ sha256: string, bytes: Uint8Array }> = [...lossless.blobs]
  const evidenceIds: string[] = []

  await confirmFrozenScope(ctx, task, candidate, audit, snapshot, params)
  const selected = new Set(snapshot.itemIds)
  for (const { credential: run, logText } of params.nativeCredentials) {
    if (run.deliveryId !== task.id || run.mandateId !== params.mandateId || run.mandateRevision !== params.mandateRevision ||
        run.projectId !== scope.implement.projectId || run.status !== 'passed' || run.sideEffect.detected ||
        run.worktreeDigestBefore !== audit.worktreeDigest || run.worktreeDigestAfter !== audit.worktreeDigest) {
      throw new WorkbenchError('CONFLICT', '原生验证凭证与本次委托或实际受测候选不一致，须重新验证。', 409)
    }
    const covered = (run.measurements ?? []).filter(row => row.specDigest === task.source.version && selected.has(row.item))
    // Keep the full native log by reference. Each evidence basis contains only its own observed check.
    for (const row of covered) {
      if (run.logTruncated || sha256(logText) !== run.logBlobSha256) continue
      const evidenceId = newId()
      const built = buildEvidenceBasis({
        kind: 'commandOutput',
        reference: `mandate:${params.mandateId}:v${params.mandateRevision}:${run.id}`,
        text: JSON.stringify({ verifier: run.verifierId, logDigest: run.logBlobSha256, ...row }),
      }, version)
      records.push({ kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) })
      blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
      task.evidences.push({
        id: evidenceId, revision: scope.revision, frozenId: version.id, credentialId: run.id,
        input: {
          itemId: row.item, jobId: params.mandateId, kind: 'actual',
          outcome: row.result === 'pass' ? 'passed' : 'failed', method: row.check,
          environment: 'macOS Apple Silicon Seatbelt 断网沙箱', observation: row.observation,
        },
        checkout, operator: `Scoped Verifier (${params.mandateId})`, createdAt: now, basisKind: built.basis.kind,
      })
      evidenceIds.push(evidenceId)
    }
  }

  if (!params.stillRunning()) throw new WorkbenchError('CONFLICT', '委托已暂停或撤权，禁止冻结。', 409)
  assertDeliveryTaskVersion(ctx, task)
  task.freezes.push(version)
  task.status = 'review'
  task.version += 1
  task.updatedAt = now
  records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
  ctx.store.commitEffects({
    records, blobs, guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version - 1 }],
  })
  ctx.onChanged?.()
  return { frozen: snapshot, evidenceIds }
}

/** Fetch frozen snapshot details for a specific frozen revision ID, with acceptance verification status (FR-07.2). */
export function readFrozenSnapshot(
  ctx: DeliveryRuntimeContext,
  id: string,
  versionId: string,
  options: { requirePassed?: boolean } = {},
) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  const vid = opaqueId.parse(versionId)
  if (!task.freezes.some(f => f.id === vid)) {
    throw new WorkbenchError('NOT_FOUND', '找不到指定的冻结版本。', 404)
  }
  const snap = ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, vid) as StoredFrozenSnapshot | null
  if (!snap) throw new WorkbenchError('NOT_FOUND', '冻结快照数据已缺失。', 404)
  const matchingReceipts = task.receipts.filter(r => r.frozen.id === vid)
  const latestReceipt = matchingReceipts[matchingReceipts.length - 1] ?? null
  const passed = matchingReceipts.some(r => r.passed === true)
  if (options.requirePassed && !passed) {
    throw new WorkbenchError('CONFLICT', '该冻结版本尚未获得人工验收通过回执，拒绝作为已通过候选取件。', 409)
  }
  return {
    ...snap,
    lossless: Boolean(snap.patchBlobSha256),
    acceptance: {
      passed,
      receiptCount: matchingReceipts.length,
      latestReceipt,
    },
  }
}

/** Export a lossless `git apply`-compatible patch for a frozen version (W0-3 / W1-1). */
export function exportFrozenPatch(
  ctx: DeliveryRuntimeContext,
  id: string,
  versionId: string,
  options: { requirePassed?: boolean } = {},
) {
  const snap = readFrozenSnapshot(ctx, id, versionId, options) as StoredFrozenSnapshot & {
    lossless: boolean
    acceptance: { passed: boolean, receiptCount: number, latestReceipt: StoredReceipt | null }
  }
  let patch: string
  let lossless = false
  if (snap.patchBlobSha256) {
    const bytes = ctx.store.readArtifactBlob(snap.patchBlobSha256, snap.patchByteLength ?? undefined)
    patch = Buffer.from(bytes).toString('utf8')
    lossless = true
  } else {
    patch = typeof snap.diffText === 'string' ? snap.diffText : ''
  }
  return {
    deliveryId: snap.deliveryId,
    version: snap.version,
    baseline: snap.baseline,
    prefix: snap.prefix ?? '',
    lossless,
    losslessTreeOid: snap.losslessTreeOid ?? null,
    patch,
    byteLength: Buffer.byteLength(patch, 'utf8'),
    acceptance: snap.acceptance,
  }
}

/** Fetch detailed evidence text and basis metadata. */
export function readDeliveryEvidence(
  ctx: DeliveryRuntimeContext,
  id: string,
  evidenceId: string,
) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  const eid = opaqueId.parse(evidenceId)
  const row = task.evidences.find(e => e.id === eid)
  if (!row) throw new WorkbenchError('NOT_FOUND', '找不到指定验收凭证。', 404)
  const ref = task.freezes.find(f => f.id === row.frozenId)
  if (!ref) throw new WorkbenchError('NOT_FOUND', '凭证关联的冻结版本不存在。', 404)
  const basisData = readEvidenceBasisText(ctx.store, eid, {
    id: ref.id,
    revision: ref.revision,
    digest: ref.digest,
  })
  if (!basisData) {
    throw new WorkbenchError('NOT_FOUND', '该验收条目的凭证原文缺失或校验失败。', 404)
  }
  return {
    id: row.id,
    itemId: row.input.itemId,
    jobId: row.input.jobId,
    frozenId: row.frozenId,
    text: basisData.text,
    basis: {
      kind: basisData.basis.kind,
      reference: basisData.basis.reference,
      digest: basisData.basis.digest,
      frozenDigest: basisData.basis.frozenDigest,
      operator: row.operator,
      createdAt: row.createdAt,
    },
  }
}

export async function freezeDeliveryCandidate(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  manualBasisInput?: string | null,
) {
  if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'canceled') {
    throw new WorkbenchError('CONFLICT', '当前状态无法冻结候选版本。', 409)
  }
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止手工冻结候选版本。', 409)
  }
  const scope = currentScope(task)
  if (task.freezes.filter(f => f.revision === scope.revision).length >= DELIVERY_MAX_ROUNDS) {
    throw new WorkbenchError('CONFLICT', '当前修订的冻结版本数量已达上限。', 409)
  }
  await verifySpecSourceUnchanged(ctx, task)
  await verifyPinnedCheckout(scope.implement.checkout)
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法冻结改动。', 409)
  }
  const audit = await inspectCandidateAudit(candidate, { includePatch: true })
  if (audit.stagedFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在暂存区漂移，请清理后再冻结：${audit.stagedFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  if (audit.protectedFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在受保护路径变化，禁止冻结：${audit.protectedFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  if (audit.unexpectedIgnoredFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在未声明的被忽略越界文件，请清理后再冻结：${audit.unexpectedIgnoredFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  const diff = audit.diff
  if (diff.clean || diff.files.length === 0) {
    throw new WorkbenchError('CONFLICT', '当前候选工作区相对于基线没有任何文件改动，无法冻结。', 409)
  }
  if (scope.implement.paths.length > 0) {
    const outOfScope = (diff.allFiles ?? diff.files)
      .flatMap(f => f.previousPath ? [f.path, f.previousPath] : [f.path])
      .filter(rel => !scope.implement.paths.some(p => rel === p || rel.startsWith(`${p}/`)))
    if (outOfScope.length > 0) {
      throw new WorkbenchError(
        'CONFLICT',
        `候选工作区包含允许范围外的改动，禁止冻结：${outOfScope.slice(0, 8).join(', ')}`,
        409,
      )
    }
  }

  const writes = new Map<string, { afterDigest: string | null, jobId: string }>()
  for (const a of task.attempts) {
    if (a.revision !== scope.revision || !a.jobId) continue
    for (const evt of ctx.store.fileActivityEvents(a.jobId)) {
      if (evt.kind === 'agentFileWritten' && typeof evt.payload.path === 'string') {
        writes.set(evt.payload.path, {
          afterDigest: typeof evt.payload.afterDigest === 'string' ? evt.payload.afterDigest : null,
          jobId: a.jobId,
        })
      }
    }
  }

  const fullFiles = diff.allFiles ?? diff.files
  const lossless = await captureLosslessFrozenArtifacts(candidate, fullFiles)
  const changes: StoredFrozenChange[] = fullFiles.map((f) => {
    const w = writes.get(f.path)
    const matchedJob = w && (!f.afterDigest || !w.afterDigest || w.afterDigest === f.afterDigest) ? w.jobId : null
    const blob = lossless.fileBlobs.get(f.path)
    return {
      path: f.path,
      ...(f.previousPath ? { previousPath: f.previousPath } : {}),
      before: f.kind === 'added' ? null : diff.baseHead,
      after: f.kind === 'removed' ? null : (f.afterDigest ?? 'modified'),
      afterBlobSha256: f.kind === 'removed' ? null : (blob?.sha256 ?? null),
      afterByteLength: f.kind === 'removed' ? null : (blob?.size ?? null),
      jobId: matchedJob,
      beforeDescriptor: f.kind === 'added' ? null : { mode: f.beforeMode ?? 0o100644 },
      afterDescriptor: f.kind === 'removed' ? null : { mode: f.afterMode ?? 0o100644 },
    }
  })

  const manualBasis = manualBasisInput?.trim() || null
  const frozenId = newId()
  const now = new Date().toISOString()
  const project = ctx.workbench.project(scope.implement.projectId)
  const version: StoredFrozenRef = {
    id: frozenId,
    digest: '',
    format: 2,
    revision: scope.revision,
    createdAt: now,
    anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
  }
  const snapshot: StoredFrozenSnapshot = {
    version,
    ...(task.teamBinding?.bindingId && { teamBindingId: task.teamBinding.bindingId }),
    deliveryId: task.id,
    baseline: candidate.baseHead,
    prefix: candidate.prefix,
    checkout: toBotCheckout(project, scope.implement.checkout),
    manualBasis,
    changes,
    worktreeDigest: audit.worktreeDigest,
    losslessTreeOid: lossless.losslessTreeOid,
    patchBlobSha256: lossless.patchBlobSha256,
    patchByteLength: lossless.patchByteLength,
    diffText: diff.diff,
  }

  await confirmFrozenScope(ctx, task, candidate, audit, snapshot)
  assertDeliveryTaskVersion(ctx, task)
  task.freezes.push(version)
  task.status = 'review'
  task.version += 1
  task.updatedAt = now
  ctx.store.commitEffects({
    records: [
      { kind: DELIVERY_FROZEN_KIND, id: frozenId, payload: snapshot as ModelRow },
      { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
    ],
    blobs: lossless.blobs,
    guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version - 1 }],
  })
  ctx.deps?.episodicLog?.record({
    scopeKind: 'delivery',
    projectId: scope.implement.projectId,
    deliveryId: task.id,
    specId: task.source.specId,
    title: `冻结候选版本 · ${task.source.title}`,
    summary: `冻结 ${changes.length} 项文件改动（${changes.slice(0, 5).map(c => c.path).join(', ')}）`,
    filesChangedCount: changes.length,
    outcome: 'frozen',
  })
  return buildDeliveryTaskView(ctx, task)
}

async function verifyEvidenceScope(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, ref: StoredFrozenRef, item: string) {
  const snapshot = ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, ref.id) as StoredFrozenSnapshot | null
  const window = await verifySpecSourceUnchanged(ctx, task)
  if (!snapshot || snapshot.version.digest !== ref.digest || snapshot.deliveryId !== task.id ||
      (ref.format === 2 && (snapshot.version.format !== 2 || frozenDigest(snapshot) !== ref.digest)) ||
      (snapshot.itemIds && !snapshot.itemIds.includes(item)) || (window && !window.items.includes(item)) ||
      (snapshot.teamBindingId && snapshot.teamBindingId !== task.teamBinding?.bindingId)) {
    throw new WorkbenchError('CONFLICT', '验收项与原作业的冻结范围不符或已暂停。', 409)
  }
  deliveryInputs(ctx.store, task, undefined, snapshot)
}

export async function recordDeliveryEvidence(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  cmd: {
    frozenId: string
    input: z.infer<typeof evidenceInputSchema>
    basis?: z.infer<typeof basisInputOptionalSchema> | null
  },
) {
  const scope = currentScope(task)
  const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
  if (!frozenRef) {
    throw new WorkbenchError('CONFLICT', '只能针对当前修订的有效冻结版本登记凭证。', 409)
  }
  if (task.evidences.length >= DELIVERY_MAX_ROUNDS * 4) {
    throw new WorkbenchError('CONFLICT', '当前交付任务的验收凭证数已达上限。', 409)
  }
  if (!scope.items.some(i => i.id === cmd.input.itemId)) {
    throw new WorkbenchError('INVALID_INPUT', `当前范围不含验收项：${cmd.input.itemId}`)
  }
  const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.input.jobId)
  const rawFrozenForEvidence = ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
  const matchesMandateJob = Boolean(
    cmd.input.jobId === frozenRef.id
    || rawFrozenForEvidence?.changes?.some(c => c.jobId === cmd.input.jobId)
    || task.evidences.some(e => e.revision === scope.revision && e.frozenId === frozenRef.id && e.input.jobId === cmd.input.jobId),
  )
  if (!attempt && !matchesMandateJob) {
    throw new WorkbenchError('INVALID_INPUT', '凭证关联的交付作业不属于当前修订。')
  }
  await verifyPinnedCheckout(scope.implement.checkout)

  await verifyEvidenceScope(ctx, task, frozenRef, cmd.input.itemId)
  const evidenceId = newId()
  const now = new Date().toISOString()
  const project = ctx.workbench.project(scope.implement.projectId)
  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
  const blobs: Array<{ sha256: string, bytes: Uint8Array }> = []
  let basisKind: StoredEvidence['basisKind'] = null

  if (cmd.basis) {
    const built = buildEvidenceBasis(cmd.basis, {
      id: frozenRef.id,
      revision: frozenRef.revision,
      digest: frozenRef.digest,
    } satisfies FrozenBasisRef)
    basisKind = built.basis.kind
    records.push({ kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) })
    blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
  }

  const evRow: StoredEvidence = {
    id: evidenceId,
    revision: scope.revision,
    frozenId: frozenRef.id,
    input: { ...cmd.input, kind: cmd.input.kind ?? 'actual' },
    checkout: toBotCheckout(project, scope.implement.checkout),
    operator: currentOperator(),
    createdAt: now,
    basisKind,
  }
  assertDeliveryTaskVersion(ctx, task)
  task.evidences.push(evRow)
  task.version += 1
  task.updatedAt = now
  records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
  ctx.store.commitEffects({ records, blobs })
  return buildDeliveryTaskView(ctx, task)
}

export async function attachDeliveryEvidenceBasis(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  cmd: {
    evidenceId: string
    basis: z.infer<typeof basisInputOptionalSchema>
  },
) {
  const scope = currentScope(task)
  const ev = task.evidences.find(e => e.id === cmd.evidenceId && e.revision === scope.revision)
  if (!ev) throw new WorkbenchError('NOT_FOUND', '找不到当前修订下的待补录凭证记录。', 404)
  const frozenRef = task.freezes.find(f => f.id === ev.frozenId && f.revision === scope.revision)
  if (!frozenRef) throw new WorkbenchError('CONFLICT', '关联冻结版本已失效。', 409)
  await verifyPinnedCheckout(scope.implement.checkout)

  await verifyEvidenceScope(ctx, task, frozenRef, ev.input.itemId)
  const built = buildEvidenceBasis(cmd.basis, frozenRef)
  assertDeliveryTaskVersion(ctx, task)
  ev.basisKind = built.basis.kind
  task.version += 1
  task.updatedAt = new Date().toISOString()
  ctx.store.commitEffects({
    records: [
      { kind: 'botDeliveryEvidenceBasis', id: ev.id, payload: basisToRecord(built.basis) },
      { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
    ],
    blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
  })
  return buildDeliveryTaskView(ctx, task)
}

export async function verifyDeliveryCiEvidence(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  cmd:
    | {
        action: 'verifyGitlabCi'
        frozenId: string
        itemId: string
        jobId: string
        gitlabJobRef: string
        method?: string
        environment?: string
        observation?: string
      }
    | {
        action: 'verifyCi'
        frozenId: string
        itemId: string
        jobId: string
        ciRef: string
        platform: 'auto' | 'gitlab' | 'github'
        method?: string
        environment?: string
        observation?: string
      },
) {
  const scope = currentScope(task)
  const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
  if (!frozenRef) {
    throw new WorkbenchError('CONFLICT', '只能针对当前修订的有效冻结版本核实 CI 凭证。', 409)
  }
  if (task.evidences.length >= DELIVERY_MAX_ROUNDS * 4) {
    throw new WorkbenchError('CONFLICT', '当前交付任务的验收凭证数已达上限。', 409)
  }
  if (!scope.items.some(i => i.id === cmd.itemId)) {
    throw new WorkbenchError('INVALID_INPUT', `当前范围不含验收项：${cmd.itemId}`)
  }
  const rawFrozen = ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
  if (!rawFrozen || typeof rawFrozen.baseline !== 'string' || !Array.isArray(rawFrozen.changes)) {
    throw new WorkbenchError('CONFLICT', '找不到目标冻结版本快照，无法核对提交树。', 409)
  }
  const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.jobId)
  const matchesMandateJob = Boolean(
    cmd.jobId === frozenRef.id
    || rawFrozen.changes.some(c => c.jobId === cmd.jobId)
    || task.evidences.some(e => e.revision === scope.revision && e.frozenId === frozenRef.id && e.input.jobId === cmd.jobId),
  )
  if (!attempt && !matchesMandateJob) {
    throw new WorkbenchError('INVALID_INPUT', '凭证关联的交付作业不属于当前修订。')
  }
  await verifyPinnedCheckout(scope.implement.checkout)

  const ciVerifier = ctx.deps?.ciVerifier
  if (!ciVerifier) {
    throw new WorkbenchError('NOT_READY', '当前工作台未启用 CI 核验适配器。', 501)
  }

  const sources = await ciVerifier.mergeRequestSources(ctx.store, AbortSignal.timeout(15_000))
  const projectMeta = sources.projects.find(p => p.projectId === scope.implement.projectId)
  const candidateRepoIds = projectMeta
    ? [
        ...projectMeta.candidates.filter(c => c.selected).map(c => c.repositoryId),
        ...projectMeta.candidates.filter(c => !c.selected).map(c => c.repositoryId),
      ]
    : []
  const linkedRepos = candidateRepoIds
    .map(rid => sources.repositories.find(r => r.id === rid))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))

  const ciRef = cmd.action === 'verifyGitlabCi' ? cmd.gitlabJobRef : cmd.ciRef
  const requestedPlatform = cmd.action === 'verifyGitlabCi' ? 'gitlab' : cmd.platform
  const inferredFromUrl: 'gitlab' | 'github' | null = /\/-\/jobs\/\d+/i.test(ciRef)
    ? 'gitlab'
    : (/\/actions\/runs\/\d+/i.test(ciRef) || /\/runs\/\d+/i.test(ciRef) || /github\.com/i.test(ciRef))
      ? 'github'
      : null
  const targetPlatform = requestedPlatform !== 'auto'
    ? requestedPlatform
    : (inferredFromUrl ?? linkedRepos[0]?.platform ?? null)

  const repo = targetPlatform
    ? linkedRepos.find(r => r.platform === targetPlatform)
    : linkedRepos[0]
  if (!repo) {
    const label = targetPlatform === 'github' ? 'GitHub' : targetPlatform === 'gitlab' ? 'GitLab' : 'GitLab / GitHub'
    throw new WorkbenchError('INVALID_INPUT', `当前实现工程未关联有效的 ${label} 仓库，无法核实 CI 凭证。`)
  }

  const frozenInput = {
    id: frozenRef.id,
    revision: frozenRef.revision,
    digest: frozenRef.digest,
    baseline: rawFrozen.baseline,
    prefix: rawFrozen.prefix ?? scope.implement.checkout.prefix,
    losslessTreeOid: rawFrozen.losslessTreeOid ?? null,
    changes: rawFrozen.changes,
  }
  const resolveBlob = (hash: string, size?: number) => ctx.store.readArtifactBlob(hash, size)

  let outcome: 'passed' | 'unverified'
  let reference: string
  let basisText: string
  let reason: string
  let defaultMethod: string
  let defaultEnv: string

  if (repo.platform === 'github') {
    const result = await ciVerifier.verifyGitHubCiRun({
      repoRoot: scope.implement.checkout.rootPath,
      repo,
      frozen: frozenInput,
      ciRef,
      resolveBlob,
    })
    outcome = result.outcome
    reference = result.reference
    basisText = result.basisText
    reason = result.reason
    defaultMethod = `GitHub Actions 核验（#${result.targetId ?? '-'}）`
    defaultEnv = `${result.repoOrigin}/${result.repoSlug}`
  } else {
    const result = await ciVerifier.verifyGitLabCiJob({
      repoRoot: scope.implement.checkout.rootPath,
      repo,
      frozen: frozenInput,
      jobRef: ciRef,
      resolveBlob,
    })
    outcome = result.outcome
    reference = result.reference
    basisText = result.basisText
    reason = result.reason
    defaultMethod = `GitLab CI 核验（Job #${result.jobId ?? '-'}）`
    defaultEnv = `${result.repoOrigin}/${result.repoSlug}`
  }

  const built = buildEvidenceBasis(
    {
      kind: 'ciResult',
      reference,
      text: basisText,
    },
    {
      id: frozenRef.id,
      revision: frozenRef.revision,
      digest: frozenRef.digest,
    } satisfies FrozenBasisRef,
  )

  await verifyEvidenceScope(ctx, task, frozenRef, cmd.itemId)
  const evidenceId = newId()
  const now = new Date().toISOString()
  const project = ctx.workbench.project(scope.implement.projectId)
  const evRow: StoredEvidence = {
    id: evidenceId,
    revision: scope.revision,
    frozenId: frozenRef.id,
    input: {
      itemId: cmd.itemId,
      jobId: cmd.jobId,
      outcome: 'unverified',
      method: (cmd.method?.trim() || defaultMethod).slice(0, 2048),
      environment: (cmd.environment?.trim() || defaultEnv).slice(0, 2048),
      observation: (outcome === 'passed' ? 'CI 作业通过，尚缺对应验收项的操作和实测结果。' : '') +
        (cmd.observation?.trim() ? `${cmd.observation.trim()}\n${reason}` : reason).slice(0, 8 * 1024),
    },
    checkout: toBotCheckout(project, scope.implement.checkout),
    operator: currentOperator(),
    createdAt: now,
    basisKind: built.basis.kind,
  }
  assertDeliveryTaskVersion(ctx, task)
  task.evidences.push(evRow)
  task.version += 1
  task.updatedAt = now
  ctx.store.commitEffects({
    records: [
      { kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) },
      { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
    ],
    blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
  })
  return buildDeliveryTaskView(ctx, task)
}
