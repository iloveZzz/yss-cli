import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  buildEvidenceBasis,
  basisToRecord,
  isEvidenceBasisAvailable,
  MAX_ACCEPTANCE_ITEMS,
  MAX_ACCEPTANCE_TEXT_BYTES,
  parseSpecAcceptanceItems,
  pathCoveredBy,
  readEvidenceBasisText,
  type DeliveryAcceptanceItem,
  type FrozenBasisRef,
} from './contexts/delivery-autonomy/index.js'
import { verifyGitHubCiRun } from './contexts/team-forge/index.js'
import { verifyGitLabCiJob } from './contexts/team-forge/index.js'
import { mergeRequestSources } from './contexts/team-forge/index.js'
import {
  candidateProjectDirectory,
  captureLosslessFrozenArtifacts,
  inspectCandidateAudit,
  inspectCandidateChanges,
  pinProjectCheckout,
  prepareCandidateWorktree,
  pruneOrphanDeliveryWorktrees,
  removeCandidateWorktree,
  verifyPinnedCheckout,
  WORKTREES_DIR,
  type DeliveryCandidate,
  type PinnedCheckout,
} from './contexts/execution-sandbox/index.js'
import { assertDeliveryTransition } from './contexts/delivery-autonomy/index.js'
import {
  getDefaultAgentRuntimeRegistry,
  isActiveAgentHost,
  startEditServer,
  type AgentHostKind,
  type EditServerHandle,
} from './contexts/agent-runtime/index.js'
import { normalizeRelativePath } from './kernel/paths.js'
import type { BotEpisodicLogService } from './contexts/bot-cognition/index.js'
import type { BotMemoryFactsService } from './contexts/bot-cognition/index.js'
import { createScopedReadOnlyTools } from './contexts/bot-cognition/index.js'
import {
  formatRepoFactsForPrompt,
  isRepoFactExplicitlyAuthorized,
  loadRepoProjectFacts,
} from './contexts/bot-cognition/index.js'
import type { BotSearchService } from './bot-search.js'
import { discoverDeliverySkills, parseBotAssistantOptions } from './contexts/bot-cognition/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from './kernel/storage/history.js'
import { assertProjectNotLockedByRecovery } from './kernel/storage/local-recovery-disposal.js'
import { recordedDeliveryLifecycle } from './kernel/storage/local-records.js'
import { digest as digestSchema, identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, Workbench } from './contexts/spec-governance/index.js'

import { buildRoundPrompt } from './contexts/delivery-autonomy/index.js'
import {
  ACCEPTANCE_REQUEST_KIND,
  acceptanceFields,
  asDeliveryTask,
  assertPlatformSupported,
  candidateBranch,
  candidatePath,
  commandSchema,
  createSchema,
  currentOperator,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_MAX_ROUNDS,
  DELIVERY_REQUEST_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  draftSchema,
  receiptMatches,
  roundInputSchema,
  sessionKey,
  sessionsDirForRound,
  targetSchema,
  toBotCheckout,
  type AcceptanceEntry,
  type AcceptanceFields,
  type AcceptanceRequest,
  type DeliveryHandoffOrigin,
  type DeliveryReturnedOrigin,
  type DeliveryScope,
  type DeliveryStatus,
  type DeliveryTeamBinding,
  type InFlightRun,
  type ResolvedTarget,
  type StoredAttempt,
  type StoredDeliveryTask,
  type StoredEvidence,
  type StoredFrozenChange,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
  type StoredReceipt,
  type StoredReview,
} from './contexts/delivery-autonomy/index.js'
export {
  asDeliveryTask,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_MAX_ROUNDS,
  DELIVERY_REQUEST_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  type AcceptanceEntry,
  type DeliveryScope,
  type ResolvedTarget,
  type StoredDeliveryTask,
  type StoredFrozenChange,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
} from './contexts/delivery-autonomy/index.js'

export class BotDeliveryService {
  private readonly activeRuns = new Map<string, InFlightRun>()
  private readonly dispatching = new Map<string, string>()
  private readonly canceling = new Set<string>()
  private readonly accepting = new Map<string, string>()
  private readonly preparingWorkspaces = new Set<string>()
  private closing = false
  private mandateOccupancyChecker?: (deliveryId: string) => boolean
  private memoryFacts?: BotMemoryFactsService
  private episodicLog?: BotEpisodicLogService
  private botSearch?: BotSearchService
  private teamBridge?: {
    resolveTeamBindingForCreate: (params: {
      deliveryId: string
      specId: string
      specDigest: string
      implementProjectId: string
      selectedItems: readonly string[]
      input?: {
        mode: 'teamBound' | 'localOnly'
        projectId?: string
        teamSpecId?: string
        roundId?: string
        goalVersion?: string
        stepId?: string
        offlineDraft?: boolean
      }
    }) => Promise<DeliveryTeamBinding | undefined>
    checkTeamConsistency: (
      task: StoredDeliveryTask,
      options?: { allowCachedWhenOffline?: boolean, persistDrift?: boolean },
    ) => Promise<{ ok: boolean, reason?: string }>
  }
  private projectWriteClaimAcquirer?: (
    rootPath: string,
    title: string,
  ) => Promise<{ canonicalKey?: string, release: () => void }> | { canonicalKey?: string, release: () => void }

  constructor(
    private readonly workbench: Workbench,
    private readonly onChanged?: () => void,
  ) {}

  setMandateOccupancyChecker(checker: (deliveryId: string) => boolean): void {
    this.mandateOccupancyChecker = checker
  }

  setMemoryFacts(service: BotMemoryFactsService): void {
    this.memoryFacts = service
  }

  setEpisodicLog(service: BotEpisodicLogService): void {
    this.episodicLog = service
  }

  setBotSearch(service: BotSearchService): void {
    this.botSearch = service
  }

  /** FR-02.3: Category B on project shared facts invalidates all un-sent prepared delivery attempts for that project (send -> 409). */
  invalidatePreparedAttemptsForProject(projectId: string, reason: string): number {
    let invalidated = 0
    const now = new Date().toISOString()
    for (const row of this.store.extensionRows(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(row)
      if (!task) continue
      const scope = currentScope(task)
      const bindsProject = scope.implement.projectId === projectId || scope.review?.projectId === projectId
      if (!bindsProject) continue
      let touched = false
      for (const attempt of task.attempts) {
        if (!attempt.jobId && !attempt.withdrawn && !attempt.projectFactsInvalidated) {
          attempt.projectFactsInvalidated = true
          attempt.projectFactsInvalidatedReason = reason
          touched = true
          invalidated += 1
        }
      }
      if (touched) {
        task.version += 1
        task.updatedAt = now
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
      }
    }
    if (invalidated > 0) this.onChanged?.()
    return invalidated
  }

  setTeamBridge(bridge: NonNullable<BotDeliveryService['teamBridge']>): void {
    this.teamBridge = bridge
  }

  setProjectWriteClaimAcquirer(
    acquirer: (
      rootPath: string,
      title: string,
    ) => Promise<{ canonicalKey?: string, release: () => void }> | { canonicalKey?: string, release: () => void },
  ): void {
    this.projectWriteClaimAcquirer = acquirer
  }

  /** Return true when the delivery task has an unsettled manual edit/admission/stop round (FR-01.2 / AC-13). */
  hasActiveManualRound(deliveryId: string): boolean {
    const task = this.loadTask(deliveryId)
    if (['running', 'admissionPending', 'stopPending', 'canceling'].includes(task.status)) return true
    if (Array.from(this.activeRuns.values()).some(r => r.deliveryId === task.id)) return true
    return task.attempts.some(
      a => a.input.role === 'implement' && a.input.edit && !a.withdrawn && a.jobId !== null && a.settledLocallyAt === null,
    )
  }

  /** Expose loaded task, active scope, and candidate record for Mandate orchestration. */
  getTaskRecord(deliveryId: string): { task: StoredDeliveryTask, scope: DeliveryScope, candidate: DeliveryCandidate | null } {
    const task = this.loadTask(deliveryId)
    const scope = currentScope(task)
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    return { task, scope, candidate }
  }

  /** Public wrapper for inspecting and digesting an assistant's effective configuration for Mandate pinning/drift checks. */
  inspectAssistantConfig(
    assistantId: string,
    projectId: string,
    paths: readonly string[],
    requireEdit: boolean,
  ) {
    return this.inspectAssistantScope(assistantId, projectId, paths, requireEdit)
  }

  /** Public wrapper for verifying that a delivery task's adopted Spec version and artifactDigest have not drifted. */
  verifySpecUnchanged(deliveryId: string): Promise<void> {
    return this.verifySpecSourceUnchanged(this.loadTask(deliveryId))
  }

  /**
   * Auto-freeze candidate changes from a passing Mandate cycle and attach native Scoped Verifier credentials
   * directly into the delivery task's acceptance evidence model (FR-04.1, FR-09.2).
   */
  async commitMandateFreeze(params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    expectedArtifactPaths: readonly string[]
    allowedWritePaths: readonly string[]
    acknowledgedStartingPaths?: readonly string[]
    nativeCredentials: ReadonlyArray<{
      id: string
      verifierId: string
      verifierName: string
      logText: string
      durationMs: number
      argv: string[]
    }>
  }): Promise<{ frozen: StoredFrozenSnapshot, evidenceIds: string[] }> {
    const task = this.loadTask(params.deliveryId)
    const scope = currentScope(task)
    await this.verifySpecSourceUnchanged(task)
    await verifyPinnedCheckout(scope.implement.checkout)

    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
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
    const outOfScope = diff.files
      .map(f => f.path)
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
    const frozenDigest = sha256(JSON.stringify([candidate.baseHead, lossless.losslessTreeOid, changes, diff.diff, manualBasis]))
    const project = this.workbench.project(scope.implement.projectId)
    const checkout = toBotCheckout(project, scope.implement.checkout)
    const version: StoredFrozenRef = {
      id: frozenId,
      digest: frozenDigest,
      revision: scope.revision,
      createdAt: now,
      anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
    }
    const snapshot: StoredFrozenSnapshot = {
      version,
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

    // Attach passing native verifier credentials to all selected acceptance items (FR-09.2).
    if (params.nativeCredentials.length > 0) {
      const combinedLog = params.nativeCredentials
        .map(c => `=== [${c.verifierId}] ${c.verifierName} (${c.durationMs}ms) ===\n$ ${c.argv.join(' ')}\n${c.logText}`)
        .join('\n\n')
        .slice(0, 90 * 1024)
      for (const item of scope.items) {
        const evidenceId = newId()
        const built = buildEvidenceBasis(
          {
            kind: 'commandOutput',
            reference: `mandate:${params.mandateId}:v${params.mandateRevision}:${params.nativeCredentials.map(c => c.id).join(',')}`,
            text: combinedLog || '(Scoped Verifier passed)',
          },
          { id: version.id, revision: version.revision, digest: version.digest },
        )
        records.push({ kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) })
        blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
        task.evidences.push({
          id: evidenceId,
          revision: scope.revision,
          frozenId: version.id,
          input: {
            itemId: item.id,
            jobId: params.mandateId,
            outcome: 'passed',
            method: `Scoped Verifier 原生受控验证（${params.nativeCredentials.map(c => c.verifierId).join(', ')}）`,
            environment: 'macOS Apple Silicon Seatbelt 双重凭据隔离 + 断网',
            observation: `Mandate v${params.mandateRevision} 全部必跑受控验证项针对同一候选工作树摘要通过，零源码副作用。`,
          },
          checkout,
          operator: `Scoped Verifier (${params.mandateId})`,
          createdAt: now,
          basisKind: built.basis.kind,
        })
        evidenceIds.push(evidenceId)
      }
    }

    task.freezes.push(version)
    task.status = 'review'
    task.version += 1
    task.updatedAt = now
    records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    this.store.commitEffects({ records, blobs })
    this.onChanged?.()
    return { frozen: snapshot, evidenceIds }
  }

  /**
   * Archive a completed pre-approved chained `auto_review` report onto the delivery task's reviews
   * so human acceptance on the Spec page can verify both native verifier credentials and the review report (FR-04.4 / FR-09.2).
   */
  recordMandateAutoReview(params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    frozenId: string
    report: string
  }): { reviewId: string, jobId: string } {
    const task = this.loadTask(params.deliveryId)
    const scope = currentScope(task)
    const now = new Date().toISOString()
    const jobId = newId()
    const reviewId = newId()
    const reportText = params.report.trim() || '(自动只读跨仓核对已完成，无额外文字回报)'

    task.reviews.push({
      id: reviewId,
      revision: scope.revision,
      frozenId: params.frozenId,
      jobId,
      clear: false,
      basis: `Mandate ${params.mandateId} (v${params.mandateRevision}) 预批准链式只读跨仓核对回报已归档（待操作者审阅并确认无阻塞）`,
      operator: `Mandate 自动只读核对 (${params.mandateId})`,
      createdAt: now,
    })
    task.version += 1
    task.updatedAt = now
    this.store.commitEffects({
      records: [{ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }],
      events: [
        {
          jobId,
          kind: 'item/completed',
          payload: {
            item: {
              id: newId(),
              type: 'agentMessage',
              phase: 'final_answer',
              text: reportText,
            },
          },
          createdAt: now,
        },
      ],
    })
    this.onChanged?.()
    return { reviewId, jobId }
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  acceptanceBasis(task: StoredDeliveryTask, frozen: StoredFrozenRef) {
    const scope = currentScope(task)
    const evidence = task.evidences.filter(row => row.revision === scope.revision && row.frozenId === frozen.id)
    const missing = []
    let readyAt = frozen.createdAt
    for (const item of scope.items) {
      const rows = evidence.filter(row => row.input.itemId === item.id)
      const valid = rows.find(row => row.input.outcome === 'passed'
        && isEvidenceBasisAvailable(this.store, row.id, frozen))
      if (valid) {
        if (valid.createdAt > readyAt) readyAt = valid.createdAt
        continue
      }
      const outcome = rows.at(-1)?.input.outcome
      const reason = outcome === 'passed' ? '凭证原件缺失'
        : outcome === 'failed' ? '验证失败'
          : outcome === 'unverified' ? '待核实'
            : outcome === 'notRun' ? '尚未执行'
              : task.evidences.some(row => row.frozenId !== frozen.id && row.input.itemId === item.id && row.input.outcome === 'passed')
                ? '仅有旧版凭证' : '尚未执行'
      missing.push({ id: item.id, reason })
    }
    const reviewRequired = Boolean(scope.review)
    const review = task.reviews.findLast(row => row.revision === scope.revision && row.frozenId === frozen.id)
    const reviewClear = Boolean(review?.clear && this.hasReport(review.jobId))
    if (reviewClear && review && review.createdAt > readyAt) readyAt = review.createdAt
    return { missing, reviewRequired, reviewClear, review, readyAt }
  }

  private acceptanceRequest(requestId: string): AcceptanceRequest | null {
    return this.store.extensionById(ACCEPTANCE_REQUEST_KIND, requestId) as AcceptanceRequest | null
  }

  private saveAcceptanceRequest(request: AcceptanceRequest): void {
    this.store.saveExtension(ACCEPTANCE_REQUEST_KIND, request.requestId, request)
  }

  private matchesAcceptance(request: AcceptanceRequest, task: StoredDeliveryTask, fields: AcceptanceFields, entry: AcceptanceEntry): boolean {
    return request.entry === entry && request.deliveryId === task.id
      && request.specId === fields.specId && request.specVersion === task.source.version
      && request.frozenId === fields.frozenId && request.passed === fields.passed && request.reason === fields.reason
  }

  prepareAcceptance(id: string, body: unknown, entry: AcceptanceEntry) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    if (task.teamBinding?.mode === 'teamBound') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '已绑定团队共享轮次的交付任务不可使用单机直接验收，请在核对后上送团队轮次，由获权验收人在 Electron 桌面或浏览器逐条签收。',
        403,
      )
    }
    const scope = currentScope(task)
    this.assertProjectReadable(scope.implement.projectId)
    const fields = acceptanceFields.strict().parse(body)
    if (task.source.specId !== fields.specId) {
      throw new WorkbenchError('INVALID_INPUT', '验收请求中的 Spec 与原任务不匹配。')
    }
    const frozen = task.freezes.findLast(row => row.revision === scope.revision)
    if (frozen?.id !== fields.frozenId || !this.store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
      throw new WorkbenchError('CONFLICT', '冻结候选已更新或不可访问，请重新读取原任务。', 409)
    }
    const existing = this.acceptanceRequest(fields.requestId)
    if (existing) {
      if (!this.matchesAcceptance(existing, task, fields, entry)) {
        throw new WorkbenchError('CONFLICT', '验收请求已绑定到其他办理记录。', 409)
      }
      return existing
    }
    if (!['draft', 'review'].includes(task.status) || task.blocked || this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError('CONFLICT', '原任务当前无法办理验收，请先核对在途步骤或阻塞。', 409)
    }
    if (task.receipts.some(receipt => receipt.frozen.id === frozen.id)) {
      throw new WorkbenchError('CONFLICT', '该冻结候选已有生效验收回执。', 409)
    }
    if (this.acceptanceRequests(task, entry).some(request => request.frozenId === frozen.id && request.state !== 'failed')) {
      throw new WorkbenchError('CONFLICT', '该候选有一条本入口验收请求尚待核对。', 409)
    }
    const request: AcceptanceRequest = {
      ...fields, deliveryId: task.id, entry, revision: frozen.revision,
      specVersion: task.source.version, createdAt: new Date().toISOString(), state: 'prepared',
    }
    this.saveAcceptanceRequest(request)
    return request
  }

  acceptanceRequests(task: StoredDeliveryTask, entry: AcceptanceEntry) {
    return (this.store.extensionRows(ACCEPTANCE_REQUEST_KIND, '$.deliveryId', task.id) as AcceptanceRequest[])
      .filter(request => request.entry === entry && request.specId === task.source.specId)
      .filter(request => !task.receipts.some(receipt => receiptMatches(receipt, request)))
      .map(({ entry: _entry, ...request }): Omit<AcceptanceRequest, 'entry'> => {
        if (request.state === 'prepared' && task.receipts.some(receipt => receipt.frozen.id === request.frozenId)) {
          return { ...request, state: 'failed', failure: '原决定尚未提交，该候选已有生效验收回执。' }
        }
        return request
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private async decide(id: string, cmd: AcceptanceFields & { version: number }, entry: AcceptanceEntry) {
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    const previous = task.receipts.find(receipt => receipt.requestId === cmd.requestId)
    if (previous) {
      if (previous.source.specId === cmd.specId && previous.frozen.id === cmd.frozenId
        && previous.passed === cmd.passed && previous.reason === cmd.reason) return this.buildView(task)
      throw new WorkbenchError('CONFLICT', '原验收请求已记录不同的决定。', 409)
    }
    const fields = { requestId: cmd.requestId, specId: cmd.specId, frozenId: cmd.frozenId, passed: cmd.passed, reason: cmd.reason }
    const request = this.acceptanceRequest(cmd.requestId) ?? this.prepareAcceptance(id, fields, entry)
    if (!this.matchesAcceptance(request, task, cmd, entry) || request.state === 'failed') {
      throw new WorkbenchError('CONFLICT', '原验收请求不可再次提交，请回查其结果。', 409)
    }
    const accepting = this.accepting.get(task.id)
    if (accepting) {
      const message = '原任务已有验收请求正在核对。'
      if (accepting !== cmd.requestId) this.saveAcceptanceRequest({ ...request, state: 'failed', failure: message })
      throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
    }
    this.accepting.set(task.id, cmd.requestId)
    try {
      this.saveAcceptanceRequest({ ...request, state: 'pending' })
      return await this.applyDecision(task, cmd)
    } catch (cause) {
      if (!this.loadTask(task.id).receipts.some(receipt => receiptMatches(receipt, request))) {
        this.saveAcceptanceRequest({
          ...request, state: 'failed',
          failure: cause instanceof WorkbenchError ? cause.message : '验收未能写回，请核对原任务后再次办理。',
        })
      }
      throw cause
    } finally {
      this.accepting.delete(task.id)
    }
  }

  private assertTaskVersion(task: StoredDeliveryTask) {
    if (this.loadTask(task.id).version !== task.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
    }
  }

  private async applyDecision(task: StoredDeliveryTask, cmd: AcceptanceFields & { version: number }) {
    if (task.teamBinding?.mode === 'teamBound') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '已绑定团队共享轮次的交付任务不可使用单机直接验收，请在核对后上送团队轮次，由获权验收人在 Electron 桌面或浏览器逐条签收。',
        403,
      )
    }
    if (task.version !== cmd.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
    }
    const scope = currentScope(task)
    const frozenRef = task.freezes.findLast(row => row.revision === scope.revision)
    if (frozenRef?.id !== cmd.frozenId || !this.store.hasExtension(DELIVERY_FROZEN_KIND, frozenRef.id)) {
      throw new WorkbenchError('CONFLICT', '只能针对当前最新的可读冻结版本做出验收结论。', 409)
    }
    if (!['draft', 'review'].includes(task.status) || task.blocked || this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError('CONFLICT', '原任务当前无法办理验收，请先处理原任务的在途步骤或阻塞。', 409)
    }
    if (task.receipts.some(receipt => receipt.frozen.id === frozenRef.id)) {
      throw new WorkbenchError('CONFLICT', '该冻结候选已有生效验收回执。', 409)
    }
    const currentEvidences = task.evidences.filter(e => e.revision === scope.revision && e.frozenId === frozenRef.id)
    if (cmd.passed) {
      await this.verifySpecSourceUnchanged(task)
      await verifyPinnedCheckout(scope.implement.checkout)
      const basis = this.acceptanceBasis(task, frozenRef)
      const missing = basis.missing[0]
      if (missing) {
        throw new WorkbenchError('CONFLICT', `验收项 ${missing.id} 尚缺少有效的通过凭证及凭证原文。`, 409)
      }
      if (basis.reviewRequired && !basis.reviewClear) {
        throw new WorkbenchError('CONFLICT', '独立只读核对尚未得出明确通过结论（clear=true）。', 409)
      }
      const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (!candidate || !existsSync(candidate.worktree)) {
        throw new WorkbenchError('CONFLICT', '候选工作区已丢失，无法核验冻结版本一致性。', 409)
      }
      const snap = this.store.extensionById(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
      const audit = await inspectCandidateAudit(candidate, {
        includePatch: true,
        expectedArtifactPaths: snap?.expectedArtifactPaths,
      })
      const diff = audit.diff
      if (!snap || diff.clean) {
        throw new WorkbenchError('CONFLICT', '冻结快照已缺失或工作区已回空。', 409)
      }
      if (audit.stagedFiles.length > 0 || audit.protectedFiles.length > 0 || audit.unexpectedIgnoredFiles.length > 0) {
        throw new WorkbenchError('CONFLICT', '候选工作区在冻结后出现暂存区或越界文件变化，请重新冻结后再做决定。', 409)
      }
      const recomputed = sha256(
        JSON.stringify(
          snap.losslessTreeOid
            ? [
                candidate.baseHead,
                snap.losslessTreeOid,
                snap.changes,
                diff.diff,
                snap.manualBasis ?? null,
              ]
            : [
                candidate.baseHead,
                snap.changes,
                diff.diff,
                snap.manualBasis ?? null,
              ],
        ),
      )
      const liveFiles = diff.allFiles ?? diff.files
      const liveByPath = new Map(liveFiles.map(f => [f.path, f]))
      const manifestMatches =
        snap.changes.length === liveFiles.length &&
        snap.changes.every((c) => {
          const live = liveByPath.get(c.path)
          if (!live) return false
          const liveAfter = live.kind === 'removed' ? null : (live.afterDigest ?? 'modified')
          return liveAfter === c.after
        })
      const treeMatches = !snap.worktreeDigest || snap.worktreeDigest === audit.worktreeDigest
      if (!manifestMatches || !treeMatches || recomputed !== snap.version.digest) {
        throw new WorkbenchError('CONFLICT', '候选工作区改动在冻结后发生了漂移，请重新冻结后再做决定。', 409)
      }
    }

    if (this.loadTask(task.id).version !== task.version || this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '验收核对期间原任务已更新，请重新读取。', 409)
    }
    this.assertProjectReadable(scope.implement.projectId)
    const jobIds = [...new Set(currentEvidences.map(e => e.input.jobId))]
    task.receipts.push({
      requestId: cmd.requestId,
      source: task.source,
      frozen: frozenRef,
      items: scope.items.map(i => i.id),
      evidenceIds: currentEvidences.map(e => e.id),
      jobIds,
      passed: cmd.passed,
      reason: cmd.reason.trim(),
      operator: currentOperator(),
      createdAt: new Date().toISOString(),
    })
    const nextStatus = cmd.passed ? 'passed' : 'returned'
    assertDeliveryTransition(task.status, nextStatus)
    task.status = nextStatus
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
    this.episodicLog?.record({
      scopeKind: 'delivery',
      projectId: scope.implement.projectId,
      deliveryId: task.id,
      specId: task.source.specId,
      title: `Spec 验收${cmd.passed ? '通过' : '退回'} · ${task.source.title}`,
      summary: cmd.reason.trim().slice(0, 240),
      filesChangedCount: 0,
      outcome: cmd.passed ? 'accepted' : 'rejected',
    })
    return this.buildView(task)
  }

  private loadTask(id: string): StoredDeliveryTask {
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, opaqueId.parse(id)))
    if (!task) throw new WorkbenchError('NOT_FOUND', 'Bot 交付任务不存在。', 404)
    return task
  }

  private assertProjectReadable(projectId: string) {
    if (this.workbench.project(projectId).active !== true) {
      throw new WorkbenchError('NOT_FOUND', '原任务关联的工程已不可访问。', 404)
    }
  }

  private loadJob(jobId: string): ModelRow | null {
    const raw = this.store.extensionById('job', jobId)
    return raw ? recordedJob(raw) : null
  }

  private hasReport(jobId: string): boolean {
    let cursor = 0
    for (;;) {
      const events = this.store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
      const last = events[events.length - 1]
      if (!last) return false
      if (
        events.some((evt) => {
          if (evt.kind !== 'item/completed') return false
          const item = evt.payload.item as Record<string, unknown> | undefined
          return item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim().length > 0
        })
      ) {
        return true
      }
      cursor = last.id
    }
  }

  private async resolveSource(specId: string): Promise<{
    source: Record<string, unknown> & { specId: string, title: string, version: string }
    items: DeliveryAcceptanceItem[]
    markdown: string
    spec: ModelRow
    project: ModelRow
  }> {
    const spec = this.workbench.spec(opaqueId.parse(specId))
    const project = this.workbench.project(String(spec.projectId))
    const rootPath = getRoot(project)
    const src = this.workbench.source(specId)
    const markdown = typeof src.text === 'string' ? src.text : ''
    const version = this.workbench.adoptedVersion(spec, rootPath)
    const pinned = await pinProjectCheckout(String(project.id), rootPath)
    const items = parseSpecAcceptanceItems(markdown)
    const artifactDigest = typeof spec.artifactDigest === 'string' ? spec.artifactDigest : sha256(markdown)
    return {
      source: {
        specId,
        title: String(spec.title ?? specId),
        checkout: toBotCheckout(project, pinned),
        version,
        artifactDigest,
      },
      items,
      markdown,
      spec,
      project,
    }
  }

  private inspectAssistantScope(
    assistantId: string,
    projectId: string,
    paths: readonly string[],
    requireEdit: boolean,
  ): {
    assistant: ModelRow
    settings: Record<string, unknown>
    permissionLimit: 'readOnly' | 'requestEdit'
    folderMode: 'default' | 'selected' | 'blocked'
    allowedFolders: string[]
    effectiveConfigDigest: string
    runtimeHost: 'dsh' | 'pi'
  } {
    const catalog = this.store.extensionById('botCatalog', 'main')
    const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
    const assistant = assistants.find(a => a.id === assistantId && a.archived !== true)
    if (!assistant) {
      throw new WorkbenchError('CONFLICT', `助手 ${assistantId} 不存在或已归档，请重新核对配置。`, 409)
    }
    const settings = (assistant.settings ?? {}) as Record<string, unknown>
    const runtime = (settings.runtime ?? {}) as Record<string, unknown>
    if (!isActiveAgentHost(runtime.host)) {
      throw new WorkbenchError('INVALID_INPUT', `Bot 交付当前要求助手 ${String(settings.name ?? assistantId)} 使用 DeepSeek Harness 或受隔离的 Pi 运行时。`)
    }
    const runtimeHost: AgentHostKind = runtime.host
    const rawOpts = this.store.extensionById('botAssistantOptions', assistantId)
    const permissionLimit: 'readOnly' | 'requestEdit' =
      rawOpts?.permission === 'readOnly' ? 'readOnly' : 'requestEdit'
    if (requireEdit && permissionLimit !== 'requestEdit') {
      throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 当前权限上限为仅只读，禁止授权编辑。`, 409)
    }
    const rawFolders =
      rawOpts?.folders && typeof rawOpts.folders === 'object' && !Array.isArray(rawOpts.folders)
        ? (rawOpts.folders as Record<string, Record<string, unknown>>)
        : {}
    const projFolder = rawFolders[projectId]
    const folderMode: 'default' | 'selected' | 'blocked' =
      projFolder?.mode === 'blocked' ? 'blocked' : projFolder?.mode === 'selected' ? 'selected' : 'default'
    const allowedFolders =
      folderMode === 'selected' && projFolder?.directories && typeof projFolder.directories === 'object' && !Array.isArray(projFolder.directories)
        ? Object.keys(projFolder.directories as Record<string, unknown>).map(normalizeRelativePath).sort()
        : []
    if (folderMode === 'blocked') {
      throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 已被禁止访问目标工程 ${projectId} 的文件。`, 409)
    }
    if (folderMode === 'selected') {
      if (allowedFolders.length === 0) {
        throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 在目标工程未配置有效允许目录。`, 409)
      }
      for (const rel of paths) {
        const covered = allowedFolders.some(dir => rel === dir || rel.startsWith(`${dir}/`))
        if (!covered) {
          throw new WorkbenchError('CONFLICT', `路径 ${rel} 超出助手 ${String(settings.name ?? assistantId)} 的允许目录范围。`, 409)
        }
      }
    }
    const skillsObj =
      rawOpts?.skills && typeof rawOpts.skills === 'object' && !Array.isArray(rawOpts.skills)
        ? (rawOpts.skills as Record<string, unknown>)
        : {}
    const effectiveConfigDigest = sha256(
      JSON.stringify({
        assistantId,
        version: typeof assistant.version === 'number' ? assistant.version : 0,
        archived: assistant.archived === true,
        instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
        profile: typeof settings.profile === 'string' ? settings.profile : 'custom',
        runtime,
        optionsRevision: typeof rawOpts?.revision === 'number' ? rawOpts.revision : 0,
        permissionLimit,
        folderMode,
        allowedFolders,
        skills: Object.keys(skillsObj).sort().map(k => [k, skillsObj[k]]),
      }),
    )
    return { assistant, settings, permissionLimit, folderMode, allowedFolders, effectiveConfigDigest, runtimeHost }
  }

  private verifyTargetStillValid(target: ResolvedTarget, requireEdit: boolean): void {
    const project = this.workbench.project(target.projectId)
    if (project.active === false) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? target.projectId)} 已停用或归档。`, 409)
    }
    const inspected = this.inspectAssistantScope(target.assistantId, target.projectId, target.paths, requireEdit)
    if (target.effectiveConfigDigest && inspected.effectiveConfigDigest !== target.effectiveConfigDigest) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        `助手 ${target.assistantName} 的生效配置（指令、权限、目录或技能）已发生变化，请重新核对后再执行。`,
        409,
      )
    }
  }

  private async verifySpecSourceUnchanged(task: StoredDeliveryTask): Promise<void> {
    const resolved = await this.resolveSource(task.source.specId)
    const expectedDigest = typeof task.source.artifactDigest === 'string' ? task.source.artifactDigest : null
    const currentDigest = typeof resolved.source.artifactDigest === 'string' ? resolved.source.artifactDigest : null
    if (resolved.source.version !== task.source.version || (expectedDigest && currentDigest && expectedDigest !== currentDigest)) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        '原 Spec 已采用新版本或材料已变化，禁止沿用旧任务修订继续执行，请从新版 Spec 发起任务。',
        409,
      )
    }
  }

  private async resolveTarget(
    raw: z.infer<typeof targetSchema>,
    _specProjectId: string,
    role: 'implement' | 'review' = 'implement',
  ): Promise<ResolvedTarget> {
    const project = this.workbench.project(raw.projectId)
    if (project.active === false) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? raw.projectId)} 已停用或归档。`, 409)
    }
    const rootPath = getRoot(project)
    const paths = [...new Set(raw.paths.map(normalizeRelativePath))].sort()
    const inspected = this.inspectAssistantScope(raw.assistantId, raw.projectId, paths, false)
    const settings = inspected.settings
    const runtime = (settings.runtime ?? {}) as Record<string, unknown>
    const rawModel = runtime.model as { provider?: string, id?: string } | null | undefined
    const model =
      rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
        ? { provider: rawModel.provider, id: rawModel.id }
        : null
    const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null
    const pinned = await pinProjectCheckout(raw.projectId, rootPath)
    return {
      projectId: raw.projectId,
      assistantId: raw.assistantId,
      assistantName: String(settings.name ?? raw.assistantId),
      runtimeHost: inspected.runtimeHost,
      model,
      thinkingLevel,
      instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
      checkout: pinned,
      base: raw.base?.trim() || null,
      paths: role === 'review' ? paths : paths,
      effectiveConfigDigest: inspected.effectiveConfigDigest,
      permissionLimit: inspected.permissionLimit,
      folderMode: inspected.folderMode,
      allowedFolders: inspected.allowedFolders,
    }
  }

  private filterScopeItems(
    allItems: DeliveryAcceptanceItem[],
    selectedIds: string[],
  ): DeliveryAcceptanceItem[] {
    const selected = new Set(selectedIds.map(s => s.trim().toUpperCase()))
    const missingId = [...selected].find(id => !allItems.some(item => item.id === id))
    if (missingId) {
      throw new WorkbenchError('INVALID_INPUT', `Spec 中不存在验收项：${missingId}`)
    }
    const filtered = allItems.filter(item => selected.has(item.id) || item.mandatory)
    if (filtered.length > MAX_ACCEPTANCE_ITEMS || filtered.some(i => Buffer.byteLength(i.text, 'utf8') > MAX_ACCEPTANCE_TEXT_BYTES)) {
      throw new WorkbenchError('INVALID_INPUT', '选定验收范围超过单轮可核对上限（48 项 / 12 KiB）。')
    }
    return filtered
  }

  private buildView(task: StoredDeliveryTask, requestedSpecId?: string) {
    if (requestedSpecId && task.source.specId !== requestedSpecId) {
      throw new WorkbenchError('CONFLICT', '交付任务与当前查看的 Spec 不匹配。', 409)
    }
    const scope = currentScope(task)
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    const candidateMissing = Boolean(candidate && !existsSync(candidate.worktree))
    const canRevise = task.status === 'draft' || task.status === 'review' || task.status === 'returned'

    const attempts = task.attempts
      .filter(a => a.readable && !a.withdrawn)
      .map((a) => {
        const job = a.jobId ? this.loadJob(a.jobId) : null
        const target = a.input.role === 'review' && scope.review ? scope.review : scope.implement
        const sess = this.store.extensionById(
          DELIVERY_SESSION_KIND,
          sessionKey(task.id, a.revision, a.input.role),
        )
        const sessionHost: AgentHostKind = isActiveAgentHost(sess?.host) ? sess.host : (a.runtimeHost ?? 'dsh')
        const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
        const sessionAvailable =
          sessionId !== null &&
          getDefaultAgentRuntimeRegistry().prepareSession(sessionHost, {
            sessionsDir: sessionsDirForRound(this.store.directory, task.id, a.revision, a.input.role),
            sessionId,
            sessionFile: typeof sess?.piSessionFile === 'string' ? sess.piSessionFile : null,
          }).available
        const jobError =
          job?.error && typeof job.error === 'object'
            ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
            : undefined
        return {
          id: a.id,
          requestId: a.requestId,
          revision: a.revision,
          role: a.input.role,
          edit: a.input.edit,
          readable: a.readable,
          withdrawn: a.withdrawn,
          stopRequested: a.stopRequested,
          settledLocallyAt: a.settledLocallyAt,
          frozenId: a.frozenId,
          job: job
            ? {
                id: String(job.id),
                status: String(job.status),
                assistant: target.assistantName,
                startedAt: typeof job.agentStartedAt === 'string' ? job.agentStartedAt : null,
                dispatchUncertain: job.agentDispatchUncertain === true,
                ...(jobError ? { error: jobError } : {}),
              }
            : null,
          sessionId,
          sessionAvailable,
        }
      })

    const currentFreezes = task.freezes.filter(f => f.revision === scope.revision)
    const latestFrozenRef = currentFreezes[currentFreezes.length - 1] ?? null
    const frozenDetail = latestFrozenRef
      ? (this.store.extensionById(DELIVERY_FROZEN_KIND, latestFrozenRef.id) as StoredFrozenSnapshot | null)
      : null

    let currentReport = false
    if (latestFrozenRef) {
      const reviewAttempt = [...task.attempts]
        .reverse()
        .find(a => a.revision === scope.revision && a.input.role === 'review' && a.frozenId === latestFrozenRef.id && a.jobId)
      if (reviewAttempt?.jobId) {
        const job = this.loadJob(reviewAttempt.jobId)
        if (job?.status === 'completed' && typeof job.agentStartedAt === 'string' && this.hasReport(reviewAttempt.jobId)) {
          currentReport = true
        }
      }
      if (!currentReport) {
        currentReport = task.reviews.some(
          r => r.revision === scope.revision && r.frozenId === latestFrozenRef.id && this.hasReport(r.jobId),
        )
      }
    }

    const project = this.workbench.project(scope.implement.projectId)
    const implementCheckout = toBotCheckout(project, scope.implement.checkout)
    const reviewCheckout = scope.review
      ? toBotCheckout(this.workbench.project(scope.review.projectId), scope.review.checkout)
      : null

    const evidence = task.evidences
      .map((ev) => {
        const ref = task.freezes.find(f => f.id === ev.frozenId && f.revision === ev.revision)
        const basisAvailable = ref
          ? isEvidenceBasisAvailable(this.store, ev.id, { id: ref.id, revision: ref.revision, digest: ref.digest })
          : false
        const current = latestFrozenRef !== null && ev.frozenId === latestFrozenRef.id
        const effectiveOutcome =
          ev.input.outcome === 'passed' && !basisAvailable ? 'unverified' : ev.input.outcome
        return {
          id: ev.id,
          frozenId: ev.frozenId,
          input: ev.input,
          checkout: ev.checkout,
          operator: ev.operator,
          createdAt: ev.createdAt,
          basisKind: ev.basisKind,
          basisAvailable,
          canAttachBasis: current && ev.basisKind === null,
          effectiveOutcome,
          current,
        }
      })

    const reviews = task.reviews.map((r) => {
      const events = this.store.eventsThrough(r.jobId, 0, Number.MAX_SAFE_INTEGER)
      let reportText = ''
      for (const evt of events) {
        if (evt.kind !== 'item/completed') continue
        const item = evt.payload.item as Record<string, unknown> | undefined
        if (typeof item?.text === 'string' && item.text.trim()) {
          reportText = item.text.trim()
        }
      }
      return {
        ...r,
        ...(reportText ? { reportExcerpt: reportText.slice(0, 8000) } : {}),
      }
    })

    return {
      id: task.id,
      version: task.version,
      status: task.status,
      source: task.source,
      blocked: task.blocked,
      canRevise,
      currentReport,
      scope: {
        revision: scope.revision,
        draft: scope.draft,
        items: scope.items,
        implement: {
          checkout: implementCheckout,
          base: scope.implement.base ?? scope.implement.checkout.expectedBranch ?? 'HEAD',
          paths: scope.implement.paths,
        },
        review: scope.review && reviewCheckout
          ? {
              checkout: reviewCheckout,
              base: scope.review.base ?? scope.review.checkout.expectedBranch ?? 'HEAD',
              paths: scope.review.paths,
            }
          : null,
      },
      candidate: {
        path: candidatePath(this.store.directory, scope.candidateKey),
        branch: candidateBranch(scope.candidateKey),
        created: Boolean(candidate),
        missing: candidateMissing,
      },
      rounds: attempts,
      attempts,
      frozen: frozenDetail,
      freezes: task.freezes,
      acceptanceBasis: latestFrozenRef && frozenDetail ? this.acceptanceBasis(task, latestFrozenRef) : null,
      evidence,
      reviews,
      receipts: task.receipts,
      ...(task.teamBinding ? { teamBinding: task.teamBinding } : {}),
      ...(task.handoffOrigin ? { handoffOrigin: task.handoffOrigin } : {}),
      ...(task.returnedOrigin ? { returnedOrigin: task.returnedOrigin } : {}),
    }
  }

  receiptsForJob(jobId: string) {
    const matches = []
    for (const row of this.store.extensionRows(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(row)
      if (!task) continue
      const receipts = task.receipts.filter(receipt => Array.isArray(receipt.jobIds) && receipt.jobIds.includes(jobId))
      if (!receipts.length) continue
      this.assertProjectReadable(currentScope(task).implement.projectId)
      for (const receipt of receipts) matches.push({ deliveryId: task.id, ...receipt })
    }
    return matches
  }

  /** List delivery task summaries, optionally filtered by `specId`. */
  list(specId?: string) {
    assertPlatformSupported()
    const filterId = specId ? opaqueId.parse(specId) : null
    const all = this.store.extensionRows(DELIVERY_TASK_KIND)
      .map(asDeliveryTask)
      .filter((t): t is StoredDeliveryTask => t !== null && (!filterId || t.source.specId === filterId))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    return all.map(t => ({
      id: t.id,
      specId: t.source.specId,
      title: t.source.title,
      goal: currentScope(t).draft.goal ?? null,
      status: t.status,
      createdAt: t.createdAt,
    }))
  }

  /** Load Spec source metadata, live Git checkout, and `AC-*` acceptance declarations. */
  async source(specId: string) {
    assertPlatformSupported()
    const resolved = await this.resolveSource(specId)
    return {
      source: resolved.source,
      items: resolved.items,
    }
  }

  /** Fetch full view of an existing delivery task. */
  get(id: string, specId?: string, entry?: AcceptanceEntry) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    return { ...this.buildView(task, specId), ...(entry && { acceptanceRequests: this.acceptanceRequests(task, entry) }) }
  }

  /** Fetch frozen snapshot details for a specific frozen revision ID, with acceptance verification status (FR-07.2). */
  frozen(id: string, versionId: string, options: { requirePassed?: boolean } = {}) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    const vid = opaqueId.parse(versionId)
    if (!task.freezes.some(f => f.id === vid)) {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的冻结版本。', 404)
    }
    const snap = this.store.extensionById(DELIVERY_FROZEN_KIND, vid) as StoredFrozenSnapshot | null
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
  frozenPatch(id: string, versionId: string, options: { requirePassed?: boolean } = {}) {
    const snap = this.frozen(id, versionId, options) as StoredFrozenSnapshot & {
      lossless: boolean
      acceptance: { passed: boolean, receiptCount: number, latestReceipt: StoredReceipt | null }
    }
    let patch: string
    let lossless = false
    if (snap.patchBlobSha256) {
      const bytes = this.store.readArtifactBlob(snap.patchBlobSha256, snap.patchByteLength ?? undefined)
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
  evidence(id: string, evidenceId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    const eid = opaqueId.parse(evidenceId)
    const row = task.evidences.find(e => e.id === eid)
    if (!row) throw new WorkbenchError('NOT_FOUND', '找不到指定验收凭证。', 404)
    const ref = task.freezes.find(f => f.id === row.frozenId)
    if (!ref) throw new WorkbenchError('NOT_FOUND', '凭证关联的冻结版本不存在。', 404)
    const basisData = readEvidenceBasisText(this.store, eid, {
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

  /** Fetch round details (job status, session resume state, transcript messages, trace steps). */
  round(id: string, attemptId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    const attempt = task.attempts.find(a => a.id === opaqueId.parse(attemptId))
    if (!attempt || !attempt.jobId) throw new WorkbenchError('NOT_FOUND', '交付轮次不存在。', 404)
    const job = this.loadJob(attempt.jobId)
    if (!job) throw new WorkbenchError('NOT_FOUND', '交付执行作业不存在。', 404)
    const events = this.store.eventsThrough(attempt.jobId, 0, Number.MAX_SAFE_INTEGER)
    const messages = events
      .filter(e => e.kind === 'item/completed')
      .map((e) => {
        const item = e.payload.item as Record<string, unknown> | undefined
        return { id: e.id, text: typeof item?.text === 'string' ? item.text : '' }
      })
      .filter(m => m.text.length > 0)
    const steps = events
      .filter(e => e.kind === 'piTool')
      .map(e => ({
        id: String(e.id),
        title: String(e.payload.name ?? 'tool'),
        status: String(e.payload.status ?? 'completed'),
      }))
    const sess = this.store.extensionById(
      DELIVERY_SESSION_KIND,
      sessionKey(task.id, attempt.revision, attempt.input.role),
    )
    const sessionHost: AgentHostKind = isActiveAgentHost(sess?.host) ? sess.host : (attempt.runtimeHost ?? 'dsh')
    const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
    const sessionAvailable =
      sessionId !== null &&
      getDefaultAgentRuntimeRegistry().prepareSession(sessionHost, {
        sessionsDir: sessionsDirForRound(this.store.directory, task.id, attempt.revision, attempt.input.role),
        sessionId,
        sessionFile: typeof sess?.piSessionFile === 'string' ? sess.piSessionFile : null,
      }).available
    const jobError =
      job.error && typeof job.error === 'object'
        ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
        : undefined
    return {
      job: {
        id: String(job.id),
        status: String(job.status),
        ...(jobError ? { error: jobError } : {}),
      },
      sessionId,
      sessionAvailable,
      messages: { items: messages, hasOlder: false },
      trace: { steps },
    }
  }

  /** Fetch prepared round preview (`DeliveryPreview`) before calling `send`. */
  preview(id: string, requestId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    this.assertProjectReadable(currentScope(task).implement.projectId)
    const rid = opaqueId.parse(requestId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt) throw new WorkbenchError('NOT_FOUND', '找不到指定的发轮预览。', 404)
    const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
    const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
    const project = this.workbench.project(target.projectId)
    return {
      id: task.id,
      requestId: attempt.requestId,
      previewDigest: attempt.previewDigest,
      plan: {
        project: toBotCheckout(project, target.checkout),
        baseline: target.checkout.expectedHead,
        candidatePath:
          attempt.input.role === 'implement'
            ? candidatePath(this.store.directory, scope.candidateKey)
            : null,
        paths: target.paths,
        actualModel: attempt.model,
        runtimeIdentity: attempt.runtimeIdentity,
        prompt: attempt.prompt,
        round: {
          edit: attempt.input.edit,
          assistantName: target.assistantName,
        },
      },
    }
  }

  /** Create a new Bot Delivery task record in draft status. */
  async create(id: string, body: unknown) {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    if (this.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
      throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
    }
    const parsed = createSchema.parse(body)
    const resolved = await this.resolveSource(parsed.specId)
    if (resolved.source.version !== parsed.specVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重建交付任务。', 409)
    }
    const items = this.filterScopeItems(resolved.items, parsed.draft.items)
    const implement = await this.resolveTarget(parsed.draft.implement, String(resolved.spec.projectId), 'implement')
    assertProjectNotLockedByRecovery(this.store, implement.projectId)
    const review = parsed.draft.review
      ? await this.resolveTarget(parsed.draft.review, String(resolved.spec.projectId), 'review')
      : null

    let teamBinding: DeliveryTeamBinding | undefined
    if (parsed.teamBinding) {
      if (parsed.teamBinding.mode === 'localOnly') {
        teamBinding = { mode: 'localOnly' }
      } else {
        if (!this.teamBridge) {
          throw new WorkbenchError('NOT_READY', '当前工作台未启用团队交付桥接。', 501)
        }
        const specDigest = resolved.source.version
        teamBinding = await this.teamBridge.resolveTeamBindingForCreate({
          deliveryId: taskId,
          specId: parsed.specId,
          specDigest,
          implementProjectId: parsed.draft.implement.projectId,
          selectedItems: parsed.draft.items,
          input: parsed.teamBinding,
        })
      }
    }

    const now = new Date().toISOString()
    const lifecycle = teamBinding?.mode === 'teamBound' ? undefined
      : recordedDeliveryLifecycle(this.store, parsed.specId, parsed.specVersion)
    const task: StoredDeliveryTask = {
      id: taskId,
      version: 1,
      status: 'draft',
      source: { ...resolved.source, ...(lifecycle && { lifecycle }) },
      createdAt: now,
      updatedAt: now,
      blocked: null,
      scopes: [
        {
          revision: 1,
          candidateKey: newId(),
          draft: parsed.draft,
          items,
          implement,
          review,
        },
      ],
      attempts: [],
      freezes: [],
      evidences: [],
      reviews: [],
      receipts: [],
      ...(teamBinding ? { teamBinding } : {}),
      ...(parsed.returnedOrigin ? { returnedOrigin: parsed.returnedOrigin as DeliveryReturnedOrigin } : {}),
    }
    this.store.saveExtension(DELIVERY_TASK_KIND, taskId, task as ModelRow)
    return this.buildView(task)
  }

  /** Create a brand-new read-only starting delivery task initialized from cross-member handoff (FR-07.2 / AC-10). */
  async createHandoffTask(params: {
    deliveryId: string
    specId: string
    specVersion: string
    draft: z.infer<typeof draftSchema>
    candidate: DeliveryCandidate
    teamBinding: DeliveryTeamBinding
    handoffOrigin: DeliveryHandoffOrigin
  }) {
    assertPlatformSupported()
    const taskId = opaqueId.parse(params.deliveryId)
    if (this.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
      throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
    }
    const resolved = await this.resolveSource(params.specId)
    if (resolved.source.version !== params.specVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重试跨成员接力。', 409)
    }
    const items = this.filterScopeItems(resolved.items, params.draft.items)
    const implement = await this.resolveTarget(params.draft.implement, String(resolved.spec.projectId), 'implement')
    const now = new Date().toISOString()
    const task: StoredDeliveryTask = {
      id: taskId,
      version: 1,
      status: 'draft',
      source: resolved.source,
      createdAt: now,
      updatedAt: now,
      blocked: null,
      scopes: [
        {
          revision: 1,
          candidateKey: params.candidate.key,
          draft: params.draft,
          items,
          implement,
          review: null,
        },
      ],
      attempts: [],
      freezes: [],
      evidences: [],
      reviews: [],
      receipts: [],
      teamBinding: params.teamBinding,
      handoffOrigin: params.handoffOrigin,
    }
    this.store.commitEffects({
      records: [
        { kind: DELIVERY_CANDIDATE_KIND, id: params.candidate.key, payload: params.candidate as ModelRow },
        { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
      ],
    })
    return this.buildView(task)
  }

  /** Execute one state-transition command on a delivery task with optimistic version lock. */
  async command(id: string, body: unknown, entry: AcceptanceEntry = 'workbench') {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    const cmd = commandSchema.parse(body)
    if (cmd.action === 'decide') return this.decide(taskId, cmd, entry)
    const task = this.loadTask(taskId)
    if (task.version !== cmd.version || this.accepting.has(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务正在核对或已更新，请刷新当前状态后重试。', 409)
    }

    if (cmd.action !== 'cancel' && (task.status === 'admissionPending' || task.status === 'canceling')) {
      throw new WorkbenchError('CONFLICT', '原派发或取消仍待核对，请先处理原请求。', 409)
    }

    switch (cmd.action) {
      case 'revise': {
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态不允许修改交付范围。', 409)
        }
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止修改交付范围。', 409)
        }
        const resolved = await this.resolveSource(task.source.specId)
        const items = this.filterScopeItems(resolved.items, cmd.draft.items)
        const implement = await this.resolveTarget(cmd.draft.implement, String(resolved.spec.projectId), 'implement')
        const review = cmd.draft.review
          ? await this.resolveTarget(cmd.draft.review, String(resolved.spec.projectId), 'review')
          : null
        this.assertTaskVersion(task)
        const nextRev = currentScope(task).revision + 1
        const lifecycle = task.source.version === resolved.source.version ? task.source.lifecycle : undefined
        task.source = lifecycle && typeof lifecycle === 'object' ? { ...resolved.source, lifecycle } : resolved.source
        task.scopes.push({
          revision: nextRev,
          candidateKey: newId(),
          draft: cmd.draft,
          items,
          implement,
          review,
        })
        task.status = 'draft'
        task.blocked = null
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
        return this.buildView(task)
      }

      case 'workspace': {
        const scope = currentScope(task)
        this.assertProjectReadable(scope.implement.projectId)
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态无法创建隔离候选工作树。', 409)
        }
        const existing = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
        if (existing && existsSync(existing.worktree)) {
          return this.buildView(task)
        }
        if (this.preparingWorkspaces.has(scope.candidateKey)) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '原候选工作区正在创建，请刷新后再核对。', 409)
        }
        this.preparingWorkspaces.add(scope.candidateKey)
        let candidate: DeliveryCandidate | undefined
        try {
          candidate = await prepareCandidateWorktree({
            dataDir: this.store.directory,
            deliveryId: task.id,
            revision: scope.revision,
            pinned: scope.implement.checkout,
            key: scope.candidateKey,
          })
          this.assertTaskVersion(task)
          this.assertProjectReadable(scope.implement.projectId)
          task.version += 1
          task.updatedAt = new Date().toISOString()
          this.store.commitEffects({
            records: [
              { kind: DELIVERY_CANDIDATE_KIND, id: candidate.key, payload: candidate as ModelRow },
              { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
            ],
          })
        } catch (error) {
          if (candidate) await removeCandidateWorktree(candidate).catch(() => {})
          throw error
        } finally {
          this.preparingWorkspaces.delete(scope.candidateKey)
        }
        return this.buildView(task)
      }

      case 'prepare': {
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态无法准备新一轮执行。', 409)
        }
        if (task.attempts.filter(a => a.readable && !a.withdrawn).length >= DELIVERY_MAX_ROUNDS) {
          throw new WorkbenchError('CONFLICT', `单个交付任务最多支持 ${DELIVERY_MAX_ROUNDS} 轮执行。`, 409)
        }
        if (task.attempts.some(a => a.requestId === cmd.requestId)) {
          throw new WorkbenchError('CONFLICT', '该请求标识已用于其他轮次，请重新生成。', 409)
        }
        const scope = currentScope(task)
        if (cmd.input.role === 'implement' && cmd.input.edit && this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError(
            'CONFLICT',
            '当前候选工作区存在占用中的 Mandate，请先退出自驱回归手工或完成撤权后再发起逐轮编辑。',
            409,
          )
        }
        if (cmd.input.role === 'implement' && cmd.input.edit && task.teamBinding?.mode === 'teamBound' && this.teamBridge) {
          const consistency = await this.teamBridge.checkTeamConsistency(task, { allowCachedWhenOffline: false, persistDrift: true })
          if (!consistency.ok) {
            throw new WorkbenchError('CONFLICT', consistency.reason || '团队目标已漂移或尚未在线建绑，禁止启动写入。', 409)
          }
        }
        if (cmd.input.role === 'review' && cmd.input.edit) {
          throw new WorkbenchError('INVALID_INPUT', '独立核对轮次只能以只读方式执行。')
        }
        await this.verifySpecSourceUnchanged(task)
        const target = cmd.input.role === 'review' ? scope.review : scope.implement
        if (!target) {
          throw new WorkbenchError('CONFLICT', '当前交付任务未配置独立核对助手。', 409)
        }
        this.verifyTargetStillValid(target, cmd.input.edit)
        await verifyPinnedCheckout(target.checkout)

        const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
        if (cmd.input.role === 'implement' && cmd.input.edit && (!candidate || !existsSync(candidate.worktree))) {
          throw new WorkbenchError('CONFLICT', '请先准备工作区隔离工作树（workspace）。', 409)
        }

        let frozenId: string | null = null
        let frozenSnapshot: StoredFrozenSnapshot | null = null
        if (cmd.input.role === 'review') {
          const revFreezes = task.freezes.filter(f => f.revision === scope.revision)
          const latest = revFreezes[revFreezes.length - 1]
          if (!latest) throw new WorkbenchError('CONFLICT', '请先冻结候选改动，再发起独立只读核对。', 409)
          frozenId = latest.id
          frozenSnapshot = this.store.extensionById(DELIVERY_FROZEN_KIND, latest.id) as StoredFrozenSnapshot | null
        }

        const registry = getDefaultAgentRuntimeRegistry()
        const host: AgentHostKind = target.runtimeHost ?? 'dsh'
        const probe = await registry.probe(host, {
          dataDir: this.store.directory,
          selectedModel: target.model,
        })
        if (!probe.status.available || !probe.runtimeIdentity) {
          throw new WorkbenchError(
            'NOT_READY',
            probe.status.message || registry.unavailableMessage(host),
            503,
          )
        }
        const actualModel = probe.status.model ?? target.model
        let specMarkdown = ''
        if (cmd.input.includeSpec) {
          const src = this.workbench.source(task.source.specId)
          specMarkdown = typeof src.text === 'string' ? src.text : ''
        }

        // GAP-03 & FR-08: Inject local project shared facts + Git repo project facts (strictly from isolated candidate worktree for implement edit, or checkout for read-only/review).
        const recallInput = `${scope.draft.goal}\n${scope.draft.deliverable}\n${cmd.input.note}\n${scope.items.map(i => i.text).join('\n')}`
        const projectFactBundle = this.memoryFacts
          ? this.memoryFacts.getInjectableFactsForProject(target.projectId, recallInput)
          : { resident: [], topicRecalled: [], topicHitReasons: [] }
        const projectFacts = [...projectFactBundle.resident, ...projectFactBundle.topicRecalled]
          .map(f => ({ topic: f.topic, text: f.text }))

        const repoFactsRoot =
          cmd.input.role === 'implement' && cmd.input.edit && candidate && existsSync(candidate.worktree)
            ? candidateProjectDirectory(candidate)
            : target.checkout.rootPath
        const repoFactsBundle = loadRepoProjectFacts(repoFactsRoot)
        const repoFactsBlock = formatRepoFactsForPrompt(repoFactsBundle, (relPath) => {
          if (!target.paths.length) return true
          return target.paths.some(p => relPath === p || relPath.startsWith(`${p}/`))
        })

        // FR-05.2: 48h project-layer Recent Work brief (zero solo/channel leakage).
        const recentBriefObj = this.episodicLog?.buildRecentWorkBrief({
          layer: 'project',
          projectId: target.projectId,
        }) ?? null
        const recentWorkBrief = recentBriefObj?.text ?? null

        // FR-02.2: Enabled skills lightweight pointer index scoped to target.projectId.
        const rawTargetOpts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', target.assistantId))
        const targetSkills = discoverDeliverySkills(this.workbench, target.assistantId, target.projectId,
          repoFactsRoot, rawTargetOpts, path => pathCoveredBy(path, target.paths))

        const prompt = buildRoundPrompt({
          task,
          scope,
          target,
          input: cmd.input,
          specMarkdown,
          frozenId,
          frozenSnapshot,
          projectFacts,
          repoFactsBlock,
          recentWorkBrief,
          skillIndex: targetSkills.map(s => ({ id: s.id, name: s.name, description: s.description, source: s.source })),
        })
        const previewDigest = sha256(
          JSON.stringify([
            task.id,
            scope.revision,
            cmd.input,
            host,
            probe.runtimeIdentity,
            actualModel,
            target.paths,
            prompt,
          ]),
        )

        const attempt: StoredAttempt = {
          id: newId(),
          requestId: cmd.requestId,
          revision: scope.revision,
          input: cmd.input,
          previewDigest,
          runtimeHost: host,
          runtimeIdentity: probe.runtimeIdentity,
          model: actualModel,
          thinkingLevel: target.thinkingLevel ?? probe.status.thinkingLevel,
          prompt,
          frozenId,
          readable: true,
          withdrawn: false,
          stopRequested: false,
          settledLocallyAt: null,
          jobId: null,
          repoFactsSecurityState: repoFactsBundle.securityState,
          contextInjection: {
            sessionResumed: false,
            coldRebuildReason: null,
            deltaSummary: [],
            residentMemoryCount: 0,
            dynamicMemoryCount: 0,
            residentFactCount: projectFactBundle.resident.length,
            dynamicFactCount: projectFactBundle.topicRecalled.length,
            repoFactCount: repoFactsBundle.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').length,
            recentWorkCount: recentBriefObj?.count ?? 0,
            skillIndexCount: targetSkills.length,
            topicHitReasons: projectFactBundle.topicHitReasons.map(r => `项目事实[${r.topic}]: ${r.hitReason}`),
            hasHandoffSummary: false,
          },
          createdAt: new Date().toISOString(),
        }
        this.assertTaskVersion(task)
        task.attempts.push(attempt)
        task.version += 1
        task.updatedAt = new Date().toISOString()

        this.store.commitEffects({
          records: [
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
            {
              kind: DELIVERY_REQUEST_KIND,
              id: cmd.requestId,
              payload: { deliveryId: task.id, attemptId: attempt.id, createdAt: attempt.createdAt },
            },
          ],
        })
        return this.preview(task.id, cmd.requestId)
      }

      case 'freeze': {
        if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'canceled') {
          throw new WorkbenchError('CONFLICT', '当前状态无法冻结候选版本。', 409)
        }
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止手工冻结候选版本。', 409)
        }
        const scope = currentScope(task)
        if (task.freezes.filter(f => f.revision === scope.revision).length >= DELIVERY_MAX_ROUNDS) {
          throw new WorkbenchError('CONFLICT', '当前修订的冻结版本数量已达上限。', 409)
        }
        await this.verifySpecSourceUnchanged(task)
        await verifyPinnedCheckout(scope.implement.checkout)
        const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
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
          const outOfScope = diff.files
            .map(f => f.path)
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
          for (const evt of this.store.fileActivityEvents(a.jobId)) {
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

        const manualBasis = cmd.manualBasis?.trim() || null
        const frozenId = newId()
        const frozenDigest = sha256(JSON.stringify([candidate.baseHead, lossless.losslessTreeOid, changes, diff.diff, manualBasis]))
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
        const version: StoredFrozenRef = {
          id: frozenId,
          digest: frozenDigest,
          revision: scope.revision,
          createdAt: now,
          anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
        }
        const snapshot: StoredFrozenSnapshot = {
          version,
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

        this.assertTaskVersion(task)
        task.freezes.push(version)
        task.status = 'review'
        task.version += 1
        task.updatedAt = now
        this.store.commitEffects({
          records: [
            { kind: DELIVERY_FROZEN_KIND, id: frozenId, payload: snapshot as ModelRow },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
          blobs: lossless.blobs,
        })
        this.episodicLog?.record({
          scopeKind: 'delivery',
          projectId: scope.implement.projectId,
          deliveryId: task.id,
          specId: task.source.specId,
          title: `冻结候选版本 · ${task.source.title}`,
          summary: `冻结 ${changes.length} 项文件改动（${changes.slice(0, 5).map(c => c.path).join(', ')}）`,
          filesChangedCount: changes.length,
          outcome: 'frozen',
        })
        return this.buildView(task)
      }

      case 'evidence': {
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
        const rawFrozenForEvidence = this.store.extensionById(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
        const matchesMandateJob = Boolean(
          cmd.input.jobId === frozenRef.id
          || rawFrozenForEvidence?.changes?.some(c => c.jobId === cmd.input.jobId)
          || task.evidences.some(e => e.revision === scope.revision && e.frozenId === frozenRef.id && e.input.jobId === cmd.input.jobId),
        )
        if (!attempt && !matchesMandateJob) {
          throw new WorkbenchError('INVALID_INPUT', '凭证关联的交付作业不属于当前修订。')
        }
        await verifyPinnedCheckout(scope.implement.checkout)

        const evidenceId = newId()
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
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
          input: cmd.input,
          checkout: toBotCheckout(project, scope.implement.checkout),
          operator: currentOperator(),
          createdAt: now,
          basisKind,
        }
        this.assertTaskVersion(task)
        task.evidences.push(evRow)
        task.version += 1
        task.updatedAt = now
        records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
        this.store.commitEffects({ records, blobs })
        return this.buildView(task)
      }

      case 'attachEvidence': {
        const scope = currentScope(task)
        const ev = task.evidences.find(e => e.id === cmd.evidenceId && e.revision === scope.revision)
        if (!ev) throw new WorkbenchError('NOT_FOUND', '找不到当前修订下的待补录凭证记录。', 404)
        const frozenRef = task.freezes.find(f => f.id === ev.frozenId && f.revision === scope.revision)
        if (!frozenRef) throw new WorkbenchError('CONFLICT', '关联冻结版本已失效。', 409)
        await verifyPinnedCheckout(scope.implement.checkout)

        const built = buildEvidenceBasis(cmd.basis, frozenRef)
        this.assertTaskVersion(task)
        ev.basisKind = built.basis.kind
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.commitEffects({
          records: [
            { kind: 'botDeliveryEvidenceBasis', id: ev.id, payload: basisToRecord(built.basis) },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
          blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
        })
        return this.buildView(task)
      }

      case 'verifyGitlabCi':
      case 'verifyCi': {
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
        const rawFrozen = this.store.extensionById(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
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

        const sources = await mergeRequestSources(this.store, AbortSignal.timeout(15_000))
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
        const resolveBlob = (hash: string, size?: number) => this.store.readArtifactBlob(hash, size)

        let outcome: 'passed' | 'unverified'
        let reference: string
        let basisText: string
        let reason: string
        let defaultMethod: string
        let defaultEnv: string

        if (repo.platform === 'github') {
          const result = await verifyGitHubCiRun({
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
          const result = await verifyGitLabCiJob({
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

        const evidenceId = newId()
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
        const evRow: StoredEvidence = {
          id: evidenceId,
          revision: scope.revision,
          frozenId: frozenRef.id,
          input: {
            itemId: cmd.itemId,
            jobId: cmd.jobId,
            outcome,
            method: (cmd.method?.trim() || defaultMethod).slice(0, 2048),
            environment: (cmd.environment?.trim() || defaultEnv).slice(0, 2048),
            observation: (cmd.observation?.trim() ? `${cmd.observation.trim()}\n${reason}` : reason).slice(0, 8 * 1024),
          },
          checkout: toBotCheckout(project, scope.implement.checkout),
          operator: currentOperator(),
          createdAt: now,
          basisKind: built.basis.kind,
        }
        this.assertTaskVersion(task)
        task.evidences.push(evRow)
        task.version += 1
        task.updatedAt = now
        this.store.commitEffects({
          records: [
            { kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
          blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
        })
        return this.buildView(task)
      }

      case 'review': {
        const scope = currentScope(task)
        const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
        if (!frozenRef) throw new WorkbenchError('CONFLICT', '找不到当前修订的目标冻结版本。', 409)
        if (task.reviews.length >= DELIVERY_MAX_ROUNDS * 2) {
          throw new WorkbenchError('CONFLICT', '此任务的核对结论数已达上限。', 409)
        }
        const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.jobId && a.frozenId === cmd.frozenId)
        const job = this.loadJob(cmd.jobId)
        const isManualReview = Boolean(
          attempt && attempt.input.role === 'review' && job && job.status === 'completed' && job.agentStartedAt && this.hasReport(cmd.jobId),
        )
        const isMandateAutoReview = Boolean(
          task.reviews.some(r => r.revision === scope.revision && r.frozenId === frozenRef.id && r.jobId === cmd.jobId) &&
            this.hasReport(cmd.jobId),
        )
        if (!isManualReview && !isMandateAutoReview) {
          throw new WorkbenchError('CONFLICT', '请核对当前冻结版本的只读核对轮完整回报。', 409)
        }
        task.reviews.push({
          id: newId(),
          revision: scope.revision,
          frozenId: frozenRef.id,
          jobId: cmd.jobId,
          clear: cmd.clear,
          basis: cmd.basis.trim(),
          operator: currentOperator(),
          createdAt: new Date().toISOString(),
        })
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
        return this.buildView(task)
      }

      case 'cancel': {
        if (task.status === 'canceled') return this.buildView(task)
        if (task.status === 'passed') throw new WorkbenchError('CONFLICT', '已通过验收的交付不可取消。', 409)
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，请先紧急撤权并核实进程封闭后再取消交付。', 409)
        }
        return await this.cancelTask(task)
      }
    }
  }

  private async cancelTask(task: StoredDeliveryTask) {
    if (this.canceling.has(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '父任务取消仍在核对。', 409)
    }
    this.canceling.add(task.id)
    try {
      if (task.status !== 'canceling') {
        assertDeliveryTransition(task.status, 'canceling')
        task.status = 'canceling'
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task)
        this.onChanged?.()
      }
      return await this.finishCancellation(task)
    } finally {
      this.canceling.delete(task.id)
    }
  }

  private async finishCancellation(task: StoredDeliveryTask) {
    const running = Array.from(this.activeRuns.values()).filter(r => r.deliveryId === task.id)
    for (const run of running) run.controller.abort()
    if (running.length) {
      await Promise.allSettled(running.map(r => r.done))
    }

    const refreshed = this.loadTask(task.id)
    const now = new Date().toISOString()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

    for (const attempt of refreshed.attempts) {
      attempt.stopRequested = true
      attempt.withdrawn = true
      if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
      if (attempt.jobId) {
        const job = this.loadJob(attempt.jobId)
        if (job && !terminalJobStatus(String(job.status))) {
          const canceledJob: ModelRow = { ...job, status: 'canceled', updatedAt: now }
          records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', canceledJob) })
          events.push({ jobId: String(job.id), kind: 'finished', payload: canceledJob, createdAt: now })
        }
      }
    }

    const candidatesToClean: DeliveryCandidate[] = []
    for (const scope of refreshed.scopes) {
      const c = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (c) candidatesToClean.push(c)
      records.push({ kind: DELIVERY_CANDIDATE_KIND, id: scope.candidateKey, payload: null })
      for (const role of ['implement', 'review'] as const) {
        rmSync(sessionsDirForRound(this.store.directory, refreshed.id, scope.revision, role), {
          recursive: true,
          force: true,
        })
        rmSync(join(this.store.directory, 'tmp', 'delivery-cwd', `${refreshed.id}-r${scope.revision}-${role}`), {
          recursive: true,
          force: true,
        })
      }
    }

    for (const candidate of candidatesToClean) {
      await removeCandidateWorktree(candidate)
    }

    refreshed.status = 'canceled'
    delete refreshed.dispatchRequestId
    refreshed.version += 1
    refreshed.updatedAt = now
    records.push({ kind: DELIVERY_TASK_KIND, id: refreshed.id, payload: refreshed as ModelRow })
    this.store.commitEffects({ records, events })
    return this.buildView(refreshed)
  }

  /** Dispatch a prepared delivery round (`POST /requests/:requestId/send`). */
  async send(id: string, requestId: string, body?: unknown) {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    const rid = opaqueId.parse(requestId)
    const sendCheck = body && typeof body === 'object' && !Array.isArray(body)
      ? z.object({ previewDigest: digestSchema.optional(), edit: z.boolean().optional() }).parse(body)
      : undefined
    const task = this.loadTask(taskId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt || attempt.withdrawn) {
      throw new WorkbenchError('NOT_FOUND', '找不到或已撤回指定的发轮请求。', 404)
    }
    if (attempt.jobId) return { jobId: attempt.jobId }
    if (attempt.projectFactsInvalidated) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        attempt.projectFactsInvalidatedReason || '绑定工程项目共享事实发生敏感撤回或随仓拒载，请重新预览确认。',
        409,
      )
    }
    if (sendCheck?.previewDigest && sendCheck.previewDigest !== attempt.previewDigest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '发轮预览摘要已过期，请重新预览后发送。', 409)
    }
    if (sendCheck?.edit !== undefined && sendCheck.edit !== attempt.input.edit) {
      throw new WorkbenchError('INVALID_INPUT', '请求权限与已准备预览不一致。')
    }
    if (!['draft', 'review'].includes(task.status) || this.dispatching.has(task.id)
      || Array.from(this.activeRuns.values()).some(run => run.deliveryId === task.id)) {
      throw new WorkbenchError('CONFLICT', '同一交付任务一次只能运行一轮 Bot。', 409)
    }
    if (attempt.input.role === 'implement' && attempt.input.edit && this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前候选工作区存在占用中的 Mandate，禁止并发派发逐轮编辑。',
        409,
      )
    }
    if (attempt.input.role === 'implement' && attempt.input.edit && task.teamBinding?.mode === 'teamBound' && this.teamBridge) {
      const consistency = await this.teamBridge.checkTeamConsistency(task, { allowCachedWhenOffline: false, persistDrift: true })
      if (!consistency.ok) {
        throw new WorkbenchError('CONFLICT', consistency.reason || '团队目标已漂移或尚未在线建绑，禁止启动写入。', 409)
      }
    }

    const scope = currentScope(task)
    if (scope.revision !== attempt.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '原预览所属修订已更换，请重新预览。', 409)
    }
    const previousStatus = task.status
    task.status = 'admissionPending'
    task.dispatchRequestId = rid
    task.updatedAt = new Date().toISOString()
    task.version += 1
    const admissionVersion = task.version
    this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task)
    this.dispatching.set(task.id, rid)
    this.onChanged?.()
    let writeClaim: { release: () => void } | null = null
    try {
      if (attempt.input.role === 'implement' && attempt.input.edit && this.projectWriteClaimAcquirer) {
        writeClaim = await this.projectWriteClaimAcquirer(scope.implement.checkout.rootPath, `Bot 交付手动编辑 · ${task.source.title}`)
      }
      await this.verifySpecSourceUnchanged(task)
      const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
      this.verifyTargetStillValid(target, attempt.input.edit)
      await verifyPinnedCheckout(target.checkout)

      const registry = getDefaultAgentRuntimeRegistry()
      const host: AgentHostKind = attempt.runtimeHost ?? target.runtimeHost ?? 'dsh'
      const probe = await registry.probe(host, {
        dataDir: this.store.directory,
        selectedModel: attempt.model,
      })
      if (!probe.status.available || probe.runtimeIdentity !== attempt.runtimeIdentity) {
        throw new WorkbenchError(
          'CONCURRENT_CHANGE',
          registry.configChangedMessage(host),
          409,
        )
      }

      const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (attempt.input.role === 'implement' && attempt.input.edit && (!candidate || !existsSync(candidate.worktree))) {
        throw new WorkbenchError('CONFLICT', '隔离工作树不存在，请先创建候选工作区。', 409)
      }
      // FR-02.3: Check live Git repo facts security transition (clean -> blocked_or_removed) before dispatch!
      const liveRepoRoot =
        attempt.input.role === 'implement' && attempt.input.edit && candidate && existsSync(candidate.worktree)
          ? candidateProjectDirectory(candidate)
          : target.checkout.rootPath
      const liveRepoBundle = loadRepoProjectFacts(liveRepoRoot)
      if (attempt.repoFactsSecurityState === 'clean' && liveRepoBundle.securityState === 'blocked_or_removed') {
        throw new WorkbenchError(
          'CONCURRENT_CHANGE',
          '随仓工程事实发生密钥拒载或安全拦截，请重新预览确认。',
          409,
        )
      }
      if (this.loadTask(task.id).version !== admissionVersion) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '派发核对期间原任务已更新，请重新读取。', 409)
      }

      const jobId = newId()
      const now = new Date().toISOString()
      const job: ModelRow = {
        id: jobId,
        agentSpecId: task.source.specId,
        agentHost: host,
        agentSelection: {
          deliveryId: task.id,
          deliveryRoundId: attempt.id,
          provider: attempt.model?.provider ?? registry.resolveDefaultModel(host, 'delivery')?.provider ?? 'deepseek-official',
          model: attempt.model?.id ?? registry.resolveDefaultModel(host, 'delivery')?.id ?? 'deepseek-v4-flash',
          ...(attempt.thinkingLevel ? { thinkingLevel: attempt.thinkingLevel } : {}),
          runtimeIdentity: attempt.runtimeIdentity,
        },
        agentStartedAt: null,
        kind: 'botDeliveryRound',
        title: `Bot 交付 · ${attempt.input.role === 'review' ? '只读核对' : '隔离实现'} · ${task.source.title}`,
        status: 'preparing',
        requestId: rid,
        roots: [target.checkout.rootPath],
        createdAt: now,
        updatedAt: now,
        result: null,
        error: null,
      }

      attempt.jobId = jobId
      task.status = 'running'
      delete task.dispatchRequestId
      task.version += 1
      task.updatedAt = now

      this.store.commitEffects({
        records: [
          { kind: 'job', id: jobId, payload: encodeDshRecord('job', job) },
          { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
        ],
        events: [
          {
            jobId,
            kind: 'agentDispatching',
            payload: {
              host: 'dsh',
              role: attempt.input.role,
              edit: attempt.input.edit,
              deliveryId: task.id,
              deliveryRoundId: attempt.id,
            },
            createdAt: now,
          },
        ],
      })

      const controller = new AbortController()
      const done = this.executeAttempt(task.id, attempt.id, jobId, controller.signal, writeClaim).catch(() => {
        // executeAttempt handles error settlement and cleanup internally.
      })
      this.activeRuns.set(jobId, { deliveryId: task.id, jobId, controller, done })
      done.finally(() => {
        if (this.activeRuns.get(jobId)?.done === done) this.activeRuns.delete(jobId)
      })

      return { jobId }
    } catch (error) {
      writeClaim?.release()
      const current = this.loadTask(task.id)
      if (current.version === admissionVersion && current.status === 'admissionPending') {
        delete current.dispatchRequestId
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, {
          ...current, status: previousStatus, version: admissionVersion + 1, updatedAt: new Date().toISOString(),
        })
        this.onChanged?.()
      }
      throw error
    } finally {
      this.dispatching.delete(task.id)
    }
  }

  /** Reconcile or request stop on a prepared/running delivery request. */
  async reconcile(id: string, requestId: string, stop: boolean): Promise<{ state: 'notAccepted' | 'stopPending' | 'accepted' }> {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const rid = opaqueId.parse(requestId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt) throw new WorkbenchError('NOT_FOUND', '找不到指定请求。', 404)
    if (task.status === 'canceling') {
      throw new WorkbenchError('CONFLICT', '父任务正在统一核对取消，请从父任务查看子请求。', 409)
    }

    if (!attempt.jobId) {
      if (attempt.withdrawn) return { state: 'notAccepted' }
      if (this.dispatching.has(task.id)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '原派发请求正在受理，写入占用保留至回执明确。', 409)
      }
      attempt.withdrawn = true
      attempt.stopRequested = stop
      task.version += 1
      task.updatedAt = new Date().toISOString()
      this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
      return { state: 'notAccepted' }
    }

    if (!stop) return { state: 'accepted' }
    const status = String(this.loadJob(attempt.jobId)?.status)
    if (terminalJobStatus(status) && (status !== 'recoveryRequired' || attempt.settledLocallyAt)) return { state: 'accepted' }
    const running = this.activeRuns.get(attempt.jobId)
    if (!running) {
      if (attempt.stopRequested && !attempt.settledLocallyAt) return { state: 'stopPending' }
      throw new WorkbenchError('RECOVERY_REQUIRED', '原轮执行与封闭结果待核对，请从原任务查看。', 409)
    }
    if (!running.controller.signal.aborted) this.cancelJob(attempt.jobId)
    return { state: 'stopPending' }
  }

  private async executeAttempt(
    deliveryId: string,
    attemptId: string,
    jobId: string,
    signal: AbortSignal,
    writeClaim?: { release: () => void } | null,
  ): Promise<void> {
    const task = this.loadTask(deliveryId)
    const attempt = task.attempts.find(a => a.id === attemptId)
    if (!attempt) {
      writeClaim?.release()
      return
    }
    const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
    const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (attempt.input.role === 'implement' && attempt.input.edit && !candidate) {
      writeClaim?.release()
      return
    }

    let editServer: EditServerHandle | undefined
    const privateCwd = join(
      this.store.directory,
      'tmp',
      'delivery-cwd',
      `${deliveryId}-r${attempt.revision}-${attempt.input.role}`,
    )
    let finalStatus = 'completed'
    let finalError: { code: string, message: string } | null = null
    let resultPayload: Record<string, unknown> | null = null
    const sessKey = sessionKey(deliveryId, attempt.revision, attempt.input.role)
    const existingSession = this.store.extensionById(DELIVERY_SESSION_KIND, sessKey)
    let observedHostCompacted = false

    try {
      const editRoot =
        attempt.input.role === 'review'
          ? target.checkout.rootPath
          : candidate && existsSync(candidate.worktree)
            ? candidateProjectDirectory(candidate)
            : target.checkout.rootPath
      const sessionsDir = sessionsDirForRound(this.store.directory, deliveryId, attempt.revision, attempt.input.role)
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
      const priorSessionId = typeof existingSession?.sessionId === 'string' ? existingSession.sessionId : null

      const allowedPaths = target.paths
      const rawTargetOpts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', target.assistantId))
      const skillPathAllowed = (path: string) => pathCoveredBy(path, allowedPaths)
      const enabledSkills = discoverDeliverySkills(this.workbench, target.assistantId, target.projectId,
        editRoot, rawTargetOpts, skillPathAllowed)
      const scopedReadOnlyTools = this.botSearch
        ? createScopedReadOnlyTools({
            sessionKey: `delivery:${deliveryId}:${jobId}`,
            workbench: this.workbench,
            store: this.store,
            searchService: this.botSearch,
            scope: { kind: 'delivery', projectId: target.projectId },
            skillCheckoutRoot: editRoot,
            skillPathAllowed,
            enabledSkills,
            onTrace: (evt) => {
              this.store.commitEffects({
                events: [
                  {
                    jobId,
                    kind: 'botReadOnlyToolCall',
                    payload: evt as unknown as ModelRow,
                    createdAt: new Date().toISOString(),
                  },
                ],
              })
            },
          })
        : null
      editServer = await startEditServer({
        root: editRoot,
        readOnly: !attempt.input.edit,
        // FR-08.2 / CM-Q10: CONTEXT.md & docs/project-facts.md writable ONLY when explicitly listed in allowedPaths inside isolated candidate worktree.
        allowRepoFactWrite: relPath => attempt.input.edit && isRepoFactExplicitlyAuthorized(relPath, allowedPaths),
        allowedPath: skillPathAllowed,
        ...(scopedReadOnlyTools
          ? {
              onSearchMemoryAndHistory: scopedReadOnlyTools.onSearchMemoryAndHistory,
              onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
              onReadSkill: scopedReadOnlyTools.onReadSkill,
            }
          : {}),
        onFileRead: (evt) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileRead',
                payload: { projectId: target.projectId, path: evt.path, digest: evt.digest, bytes: evt.bytes },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
        onFileWritten: (evt) => {
          // Throws directly on persistence failure so EditServer atomically rolls back workspace file.
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWritten',
                payload: {
                  projectId: target.projectId,
                  path: evt.path,
                  beforeDigest: evt.beforeDigest,
                  afterDigest: evt.afterDigest,
                  bytesWritten: evt.bytesWritten,
                  mode: evt.mode,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
        onFileWriteFailed: (evt) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWriteFailed',
                payload: { projectId: target.projectId, path: evt.path, reason: evt.reason },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
      })

      rmSync(privateCwd, { recursive: true, force: true })
      const startAt = new Date().toISOString()
      const currentJob = this.loadJob(jobId) ?? {}
      const runningJob: ModelRow = {
        ...currentJob,
        status: 'running',
        agentStartedAt: startAt,
        updatedAt: startAt,
      }
      this.store.commitEffects({
        records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', runningJob) }],
        events: [{ jobId, kind: 'agentDispatched', payload: { startedAt: startAt }, createdAt: startAt }],
      })

      const host: 'dsh' | 'pi' = attempt.runtimeHost ?? target.runtimeHost ?? 'dsh'
      const onConfiguration = (cfg: {
        host: string
        provider: string
        model: string
        version: string | null
        thinkingLevel: string | null
        readOnly: boolean
      }) => {
        this.store.commitEffects({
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
              },
              createdAt: new Date().toISOString(),
            },
          ],
        })
        this.onChanged?.()
      }
      const onEvent = (kind: string, payload: Record<string, unknown>) => {
        if (kind === 'hostCompacted' || kind === 'botHostCompacted') {
          observedHostCompacted = true
        }
        this.store.commitEffects({
          events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
        })
      }

      const registry = getDefaultAgentRuntimeRegistry()
      const wasHostCompacted = existingSession?.hostCompacted === true
      const preparedSession = !wasHostCompacted
        ? registry.prepareSession(host, {
            sessionsDir,
            sessionId: priorSessionId,
            sessionFile: typeof existingSession?.piSessionFile === 'string' ? existingSession.piSessionFile : null,
          })
        : null
      if (attempt.contextInjection) {
        this.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'botContextInjection',
              payload: {
                ...attempt.contextInjection,
                sessionResumed: Boolean(preparedSession),
                coldRebuildReason: wasHostCompacted ? '检测到上次宿主发生压缩，已强制冷重建并重注静态基线。' : attempt.contextInjection.coldRebuildReason,
              },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      }
      const deliverySandboxMode = rawTargetOpts.defaultSandbox ? 'required' as const : 'off' as const
      const res = await registry.runTurn(host, {
        dataDir: this.store.directory,
        runId: jobId,
        privateCwd,
        workingDir: editRoot,
        sessionsDir,
        sessionId: preparedSession?.sessionId ?? null,
        sessionFile: preparedSession?.sessionFile ?? null,
        sessionRef: preparedSession?.sessionRef ?? null,
        prompt: attempt.prompt,
        model: attempt.model,
        thinkingLevel: attempt.thinkingLevel,
        readOnly: !attempt.input.edit,
        delivery: true,
        sandboxMode: deliverySandboxMode,
        extensionPolicy: 'readonly_only',
        extensionSkipReason: 'delivery_or_mandate',
        hasProjectCheckout: Boolean(editRoot),
        editServer,
        signal,
        onConfiguration,
        onEvent,
      })
      const turnCompacted = observedHostCompacted || Boolean(res.hostCompacted)
      if (turnCompacted && !observedHostCompacted) {
        this.store.commitEffects({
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
      const nextSessionFile = res.sessionFile ?? registry.prepareSession(host, { sessionsDir }).sessionFile
      this.store.saveExtension(DELIVERY_SESSION_KIND, sessKey, {
        host,
        sessionId: res.sessionId,
        ...(nextSessionFile ? { piSessionFile: nextSessionFile } : {}),
        hostCompacted: turnCompacted,
        runtimeIdentity: attempt.runtimeIdentity,
        updatedAt: new Date().toISOString(),
      })
      resultPayload = {
        sessionId: res.sessionId,
        ...(nextSessionFile ? { sessionFile: nextSessionFile } : {}),
        stopReason: res.stopReason,
        model: res.model,
        ...(res.tokensUsed !== null ? { tokensUsed: res.tokensUsed } : {}),
        ...(turnCompacted ? { hostCompacted: true } : {}),
      }
    } catch (error) {
      if (observedHostCompacted) {
        this.store.saveExtension(DELIVERY_SESSION_KIND, sessKey, {
          ...(existingSession ?? {}),
          host: attempt.runtimeHost ?? target.runtimeHost ?? 'dsh',
          hostCompacted: true,
          runtimeIdentity: attempt.runtimeIdentity,
          updatedAt: new Date().toISOString(),
        })
      }
      const msg = error instanceof Error ? error.message : String(error)
      const isCancel =
        signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      finalStatus = isCancel ? 'canceled' : 'failed'
      finalError = isCancel
        ? null
        : {
            code: error instanceof WorkbenchError ? error.code : 'IO',
            message: msg,
          }
    } finally {
      await editServer?.close()
      rmSync(privateCwd, { recursive: true, force: true })
      writeClaim?.release()
    }

    if (this.closing) return

    const endAt = new Date().toISOString()
    const latestTask = this.loadTask(deliveryId)
    const latestAttempt = latestTask.attempts.find(a => a.id === attemptId)
    const latestJob = this.loadJob(jobId) ?? {}
    const settledJob: ModelRow = {
      ...latestJob,
      status: finalStatus,
      updatedAt: endAt,
      result: resultPayload,
      error: finalError,
    }
    if (latestAttempt) latestAttempt.settledLocallyAt = endAt
    if (latestTask.status === 'running' || latestTask.status === 'stopPending') {
      latestTask.status = latestTask.freezes.some(f => f.revision === currentScope(latestTask).revision)
        ? 'review'
        : 'draft'
    }
    latestTask.version += 1
    latestTask.updatedAt = endAt

    this.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', settledJob) },
        { kind: DELIVERY_TASK_KIND, id: latestTask.id, payload: latestTask as ModelRow },
      ],
      events: [
        { jobId, kind: 'deliveryAccessRevoked', payload: { at: endAt }, createdAt: endAt },
        { jobId, kind: 'agentSettled', payload: { status: finalStatus }, createdAt: endAt },
        { jobId, kind: 'finished', payload: settledJob, createdAt: endAt },
      ],
    })
    this.onChanged?.()
  }

  /** Enforce delivery round visibility checks when querying `/api/jobs*`. */
  checkJobVisibility(job: ModelRow): void {
    const sel = job.agentSelection as Record<string, unknown> | null | undefined
    const deliveryId = typeof sel?.deliveryId === 'string' ? sel.deliveryId : null
    if (!deliveryId) return
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, deliveryId))
    if (!task) throw new WorkbenchError('NOT_FOUND', '找不到关联的 Bot 交付任务。', 404)
    const attempt = task.attempts.find(a => a.requestId === job.requestId)
    if (!attempt || attempt.withdrawn || !attempt.readable) {
      throw new WorkbenchError('NOT_FOUND', '该交付轮次已撤回或不可访问。', 404)
    }
  }

  /**
   * Reconcile interrupted in-flight delivery tasks and prune orphan worktrees/branches on server startup.
   */
  async startupReconcile(): Promise<void> {
    const now = new Date().toISOString()
    const tasks = this.store.extensionRows(DELIVERY_TASK_KIND).map(asDeliveryTask).filter((t): t is StoredDeliveryTask => t !== null)
    const activeCandidates: DeliveryCandidate[] = []
    const knownGitRoots: string[] = []
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

    for (const task of tasks) {
      let dirty = false
      for (const scope of task.scopes) {
        knownGitRoots.push(scope.implement.checkout.gitRoot)
      }
      if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'admissionPending') {
        for (const attempt of task.attempts) {
          if (attempt.jobId && !this.activeRuns.has(attempt.jobId)) {
            const job = this.loadJob(attempt.jobId)
            if (job && !terminalJobStatus(String(job.status))) {
              const interrupted: ModelRow = { ...job, status: 'interrupted', updatedAt: now }
              records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', interrupted) })
              events.push({ jobId: String(job.id), kind: 'finished', payload: interrupted, createdAt: now })
            }
          }
          if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
        }
        task.status = task.status === 'canceling' ? 'canceled' : 'review'
        delete task.dispatchRequestId
        task.version += 1
        task.updatedAt = now
        dirty = true
      }

      if (task.status !== 'canceled') {
        const cur = currentScope(task)
        const cand = this.store.extensionById(DELIVERY_CANDIDATE_KIND, cur.candidateKey) as DeliveryCandidate | null
        if (cand) activeCandidates.push(cand)
      }
      if (dirty) records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    }

    if (records.length || events.length) {
      this.store.commitEffects({ records, events })
    }
    await pruneOrphanDeliveryWorktrees(this.store.directory, activeCandidates, knownGitRoots).catch(() => {})
  }

  /** Request cancellation of an active delivery job when triggered via `POST /api/jobs/:id/cancel`. */
  cancelJob(jobId: string): ModelRow | null {
    const running = this.activeRuns.get(jobId)
    if (!running) return null
    const now = new Date().toISOString()
    const job = this.loadJob(jobId) ?? {}
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, running.deliveryId))
    const attempt = task?.attempts.find(a => a.jobId === jobId)
    const stoppingJob: ModelRow = { ...job, status: 'stopping', updatedAt: now }
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: 'job', id: jobId, payload: encodeDshRecord('job', stoppingJob) },
    ]
    if (task && attempt) {
      if (task.status !== 'canceling') task.status = 'stopPending'
      attempt.stopRequested = true
      task.version += 1
      task.updatedAt = now
      records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    }
    this.store.commitEffects({ records })
    running.controller.abort()
    this.onChanged?.()
    return recordedJob(stoppingJob)
  }

  /** Abort and cleanly await all running delivery DSH child processes prior to shutdown. */
  async close(): Promise<void> {
    this.closing = true
    const running = Array.from(this.activeRuns.values())
    for (const r of running) r.controller.abort()
    await Promise.race([
      Promise.allSettled(running.map(r => r.done)),
      new Promise<void>(resolve => setTimeout(resolve, 4_000)),
    ])
  }
}
