import { z } from 'zod'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { inspectCandidateAudit, verifyPinnedCheckout, type DeliveryCandidate } from '../../../execution-sandbox/index.js'
import { basisToRecord, buildEvidenceBasis, EVIDENCE_BASIS_KIND } from '../../infrastructure/bot-delivery-evidence.js'
import {
  currentScope, DELIVERY_FROZEN_KIND, DELIVERY_MAX_ROUNDS, DELIVERY_TASK_KIND, frozenDigest,
  type DeliveryScope, type StoredAttempt, type StoredDeliveryTask, type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'
import { deliveryInputs } from './delivery-continuity.js'
import {
  assertDeliveryTaskVersion, verifySpecSourceUnchanged, verifyTargetStillValid, type DeliveryRuntimeContext,
} from './delivery-helpers.js'

const finding = z.object({
  item: z.string().trim().min(1).max(256),
  result: z.enum(['issue', 'needsTest', 'experience', 'blocked']),
  observation: z.string().trim().min(1).max(2048),
}).strict()

// Model output is advisory only. It has no representation for a passing test or a signature.
export function readFindings(ctx: DeliveryRuntimeContext, jobId: string, items: string[]) {
  const results = new Map<string, z.infer<typeof finding>>()
  let cursor = 0
  for (;;) {
    const events = ctx.store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
    if (!events.length) break
    for (const event of events) {
      cursor = event.id
      if (event.kind !== 'item/completed') continue
      const message = event.payload.item as ModelRow | undefined
      if (message?.type !== 'agentMessage' || typeof message.text !== 'string') continue
      for (const line of message.text.split(/\r?\n/)) {
        if (!line.startsWith('YSS_CHECK ') || line.length > 8192) continue
        try {
          const parsed = finding.safeParse(JSON.parse(line.slice('YSS_CHECK '.length)))
          if (parsed.success && items.includes(parsed.data.item)) results.set(parsed.data.item, parsed.data)
        } catch { /* Keep malformed responses available only in the original conversation. */ }
      }
    }
  }
  return [...results.values()]
}

function conflict(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

export function inspectionChecks(ctx: DeliveryRuntimeContext, scope: DeliveryScope) {
  const checks = scope.draft.checks ?? []
  if (!checks.length) return []
  if (scope.implement.folderMode !== 'default' || scope.implement.paths.length) {
    conflict('项目级验证命令需要完整工程范围。保留目录限制时，请取消勾选验证命令。')
  }
  const configured = ctx.deps?.verifiers?.listProjectVerifiers(scope.implement.projectId).items ?? []
  if (new Set(checks.map(c => c.id)).size !== checks.length) conflict('验证命令重复，请重新选择。')
  return checks.map(pin => {
    const match = configured.find(v => v.enabled && v.id === pin.id && v.configDigest === pin.configDigest)
    if (!match) conflict('已选验证命令已变化或停用，请核对新修订。')
    return match
  })
}

/** Baseline checks and rechecks always run on the exact version shown on the task. */
export async function inspectVersion(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, candidate: DeliveryCandidate | null,
  frozenId: string | null, items: string[]) {
  const scope = currentScope(task)
  const ref = task.freezes.findLast(row => row.revision === scope.revision)
  const snapshot = ref && ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, ref.id) as StoredFrozenSnapshot | null
  if (!ref || ref.id !== frozenId || !snapshot || snapshot.deliveryId !== task.id || snapshot.version.id !== ref.id ||
      snapshot.version.digest !== ref.digest || frozenDigest(snapshot) !== ref.digest ||
      !candidate || candidate.key !== scope.candidateKey || candidate.deliveryId !== task.id ||
      candidate.baseHead !== snapshot.baseline || candidate.revision !== scope.revision ||
      (scope.draft.purpose === 'verify' && !snapshot.baselineOnly) || ctx.isMandateOccupied(task.id)) {
    conflict('验收版本已变化或正被使用，请回到原任务核对。')
  }
  const window = await verifySpecSourceUnchanged(ctx, task)
  if (items.some(id => !scope.items.some(row => row.id === id) ||
      (snapshot.itemIds && !snapshot.itemIds.includes(id)) || (window && !window.items.includes(id)))) {
    conflict('验收范围已变化，请重新选择本轮可执行项。')
  }
  deliveryInputs(ctx.store, task, undefined, snapshot)
  await verifyPinnedCheckout(scope.implement.checkout)
  const audit = await inspectCandidateAudit(candidate, { includePatch: true, expectedArtifactPaths: snapshot.expectedArtifactPaths,
    ignoredArtifactPaths: snapshot.ignoredArtifactPaths })
  if (audit.stagedFiles.length || audit.protectedFiles.length || audit.unexpectedIgnoredFiles.length ||
      audit.worktreeDigest !== snapshot.worktreeDigest || frozenDigest(snapshot, audit.diff.diff, candidate.baseHead) !== ref.digest ||
      (snapshot.baselineOnly && !audit.diff.clean)) conflict('受测文件与锁定版本不一致，请核对版本后重新验收。')
  verifyTargetStillValid(ctx, scope.implement, false)
  assertDeliveryTaskVersion(ctx, task)
  return snapshot
}

export async function runInspection(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, attempt: StoredAttempt,
  candidate: DeliveryCandidate, signal: AbortSignal) {
  const scope = currentScope(task)
  const items = attempt.input.inspect!
  const snapshot = await inspectVersion(ctx, task, candidate, attempt.frozenId, items)
  const checks = inspectionChecks(ctx, scope)
  if (!checks.length) return
  const service = ctx.deps!.verifiers!
  const { projectId, checkout } = scope.implement
  for (const verifier of checks) {
    signal.throwIfAborted()
    if (service.hasActiveWorktreeLease(candidate.worktree)) conflict('此版本已有运行中的验证。')
    inspectionChecks(ctx, scope)
    const run = await service.runVerifier({
      store: ctx.store, projectId, deliveryId: task.id, candidate, verifier,
      mainCheckoutRoot: checkout.rootPath, commonGitDir: checkout.gitBaseline.commonDir,
      timeoutMs: verifier.defaultTimeoutMs, signal,
    })
    signal.throwIfAborted()
    const { credential } = service.getCredential(run.id)
    if (credential.deliveryId !== task.id || credential.projectId !== projectId || credential.verifierId !== verifier.id ||
        credential.verifierConfigDigest !== verifier.configDigest || credential.filterTarget || credential.sideEffect.detected ||
        credential.worktreeDigestBefore !== snapshot.worktreeDigest || credential.worktreeDigestAfter !== snapshot.worktreeDigest) {
      conflict('本次验证未能确认环境或文件一致性，不能采信结果。')
    }
    await inspectVersion(ctx, task, candidate, attempt.frozenId, items)
    inspectionChecks(ctx, scope)
    signal.throwIfAborted()
    const rows = (verifier.reportsAcceptance && !credential.logTruncated ? credential.measurements ?? [] : [])
      .filter(row => row.specDigest === task.source.version && items.includes(row.item) &&
        (credential.status === 'passed' || (credential.status === 'failed' && row.result === 'fail')))
    if (task.evidences.length + rows.length > DELIVERY_MAX_ROUNDS * 4) conflict('本任务的验证记录已达上限。')
    const records: { kind: string; id: string; payload: ModelRow }[] = []
    const blobs: { sha256: string; bytes: Uint8Array }[] = []
    for (const row of rows) {
      const id = newId()
      const built = buildEvidenceBasis({
        kind: 'commandOutput', reference: 'verifier:' + run.id,
        text: JSON.stringify({ ...row, verifier: verifier.name, logDigest: credential.logBlobSha256 }),
      }, snapshot.version)
      records.push({ kind: EVIDENCE_BASIS_KIND, id, payload: basisToRecord(built.basis) })
      blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
      task.evidences.push({
        id, revision: scope.revision, frozenId: snapshot.version.id, credentialId: run.id,
        input: { itemId: row.item, jobId: attempt.jobId!, kind: 'actual', method: row.check,
          outcome: row.result === 'pass' ? 'passed' : 'failed', environment: '本机隔离验证', observation: row.observation },
        checkout: snapshot.checkout, operator: verifier.name, basisKind: 'commandOutput', createdAt: credential.finishedAt,
      })
    }
    attempt.checks ??= []
    attempt.checks.push({
      name: verifier.name, credentialId: run.id, status: credential.status, covered: new Set(rows.map(row => row.item)).size,
    })
    task.version++
    task.updatedAt = new Date().toISOString()
    ctx.store.commitEffects({
      records: [...records, { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }], blobs,
      guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version - 1 }],
    })
    ctx.onChanged?.()
    if (credential.status !== 'passed') break
  }
}
