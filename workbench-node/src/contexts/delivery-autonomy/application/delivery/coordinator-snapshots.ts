import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { assertNoStructuredSecrets } from '../../../../kernel/runtime/memory-security.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { CandidateSnapshotRef } from '../../../../protocol/contracts/bot-matter.js'
import type { WorkbenchStore } from '../../../../store.js'
import type { ScopedVerifierService, VerificationInputs } from '../../../execution-sandbox/index.js'
import type { CoordinatorChildRecord, CoordinatorMandateRecord } from '../../infrastructure/bot-coordinator-mandate.js'
import type { DeliveryRepository, MandateRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import { frozenDigest, type StoredFrozenSnapshot } from '../bot-delivery-types.js'
import { asMandate, pathCoveredBy, type StoredMandate } from '../bot-mandate-types.js'
import type { BotDeliveryService } from './bot-delivery-service.js'
import { serviceDigest } from '../mandate/mandate-runtime-identity.js'

const hash = (value: unknown) => sha256(JSON.stringify(value))
function block(reason: string): never { throw new WorkbenchError('CONFLICT', reason, 409) }

/** Reconstruct only explicitly shared immutable blobs. Neither workspace paths nor unrestricted diffs are shared. */
export class CoordinatorSnapshots {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly delivery: BotDeliveryService,
    private readonly records: DeliveryRepository,
    private readonly mandates: MandateRepository,
    private readonly verifiers: ScopedVerifierService,
  ) {}

  bind(child: CoordinatorChildRecord) {
    if (!child.deliveryId) block('请绑定原交付任务。')
    const binding = this.delivery.getTaskRecord(child.deliveryId).task.teamBinding
    if (binding?.mode === 'teamBound') {
      if (child.teamBinding && (child.teamBinding.mode !== binding.mode || child.teamBinding.bindingId !== binding.bindingId)) {
        block('原团队步骤与本次申报不符。')
      }
      // These flags are persisted only after the mandatory online check has succeeded.
      child.teamBinding = {
        mode: binding.mode, roundId: binding.roundId ?? null, stepId: binding.stepId ?? null,
        bindingId: binding.bindingId ?? null, hasReportPermission: true,
        hasOriginPermission: !!child.sharedPaths?.length, delegatedBy: null,
      }
    } else if (child.teamBinding?.mode === 'teamBound') block('本机交付不可代作团队绑定。')
    return this.capture(child)
  }

  capture(child: CoordinatorChildRecord) {
    if (!child.deliveryId) block('请绑定原交付任务。')
    const { task, scope } = this.delivery.getTaskRecord(child.deliveryId)
    const paths = child.allowedPaths.map(normalizeRelativePath)
    if (scope.implement.projectId !== child.projectId || !paths.length ||
        paths.some(p => !pathCoveredBy(p, scope.implement.paths.map(normalizeRelativePath))) ||
        child.sharedPaths?.some(p => !pathCoveredBy(normalizeRelativePath(p), paths))) block('子仓读写或共享路径超出原交付范围。')
    const actor = this.delivery.inspectAssistantConfig(scope.implement.assistantId, child.projectId, paths, true)
    if (actor.effectiveConfigDigest !== scope.implement.effectiveConfigDigest || actor.runtimeHost !== scope.implement.runtimeHost) {
      block('原交付助手、模型或目录授权已变化。')
    }
    const service = serviceDigest(this.store.directory, actor.runtimeHost, scope.implement.model)
    const verifiers = this.verifiers.listProjectVerifiers(child.projectId).items
    const checks = child.requiredVerifiers.map(id => verifiers.find(v => v.enabled && v.id === id)?.configDigest ?? block('必跑验证项已停用或缺失。'))
    if (new Set(child.requiredVerifiers).size !== checks.length) block('请勿重复选择验证项。')
    return hash([task.source.version, task.source.artifactDigest, task.teamBinding?.bindingId,
      scope, actor.effectiveConfigDigest, service, checks, paths, child.sharedPaths, child.dependsOn])
  }

  /** The first round is reserved by the dispatcher. Debit subsequent real rounds once before the host is invoked. */
  chargeRound(parent: CoordinatorMandateRecord, child: CoordinatorChildRecord, mandate: StoredMandate, round: number) {
    if (child.activeMandateId !== mandate.id) block('原委托尚未完成跨仓登记。')
    const cycle = this.records.find('botDeliveryCycle', mandate.id)
    if (!cycle || cycle.mandateId !== mandate.id || typeof cycle.activeElapsedMs !== 'number') block('无法核实原子仓执行时长。')
    const time = Math.max(0, cycle.activeElapsedMs - (child.billedActiveMs ?? 0))
    const rounds = Math.max(0, round - (child.billedRounds ?? 1))
    if (parent.usedTotalRounds + rounds > parent.globalBudget.maxTotalRounds ||
        child.usedRounds + rounds > child.budget.maxRounds ||
        parent.usedTotalActiveDurationMs + time >= parent.globalBudget.maxTotalActiveDurationMs ||
        child.usedActiveDurationMs + time >= child.budget.maxActiveDurationMs) block('跨仓委托轮次或时长预算已用完。')
    if (!rounds && !time) return
    parent.usedTotalRounds += rounds
    child.usedRounds += rounds
    child.billedRounds = Math.max(round, child.billedRounds ?? 1)
    parent.usedTotalActiveDurationMs += time
    child.usedActiveDurationMs += time
    child.billedActiveMs = (child.billedActiveMs ?? 0) + time
    parent.updatedAt = new Date().toISOString()
    this.mandates.save('botCoordinatorMandate', parent.id, { ...parent })
  }

  private verified(parent: CoordinatorMandateRecord, up: CoordinatorChildRecord) {
    if (up.status !== 'frozen' || !up.deliveryId || !up.activeMandateId || !up.frozenVersionId || !up.frozenOid) {
      block('依赖工程尚未完成真实冻结，豁免或外部登记不能自动派发。')
    }
    const { task, scope } = this.delivery.getTaskRecord(up.deliveryId)
    const snapshot = this.records.find('botDeliveryFrozen', up.frozenVersionId) as StoredFrozenSnapshot | null
    const origin = asMandate(this.mandates.find('botDeliveryMandate', up.activeMandateId))
    if (!origin || !snapshot || snapshot.proofVersion !== 1 || !['ready_accept', 'frozen', 'auto_review'].includes(origin.status) ||
        origin.deliveryId !== task.id || origin.frozenId !== up.frozenVersionId || origin.implement.projectId !== up.projectId ||
        origin.specVersion !== task.source.version || origin.candidateKey !== scope.candidateKey ||
        task.source.specId !== parent.specId || task.source.version !== parent.specDigest ||
        !['review', 'passed'].includes(task.status) || scope.implement.projectId !== up.projectId ||
        task.freezes.at(-1)?.id !== up.frozenVersionId || task.freezes.at(-1)?.digest !== snapshot.version.digest ||
        snapshot.version.revision !== scope.revision || snapshot.deliveryId !== task.id ||
        snapshot.version.id !== up.frozenVersionId || snapshot.version.format !== 2 || !snapshot.worktreeDigest ||
        !snapshot.baseline || snapshot.losslessTreeOid !== up.frozenOid || snapshot.version.digest !== frozenDigest(snapshot) ||
        !snapshot.verifierRuns?.length || !up.requiredVerifiers.length ||
        snapshot.verifierRuns.length !== origin.verifiers.required.length ||
        up.requiredVerifiers.some(id => !origin.verifiers.required.some(v => v.id === id))) {
      block('上游冻结结果、范围或真实验证记录已变，请核对原委托。')
    }
    if (!origin.coordinatorId || origin.coordinatorId !== parent.id &&
        this.mandates.find('botCoordinatorMandate', origin.coordinatorId)?.familyId !== parent.familyId) {
      block('上游凭证未归属于原跨仓委托。')
    }
    if (task.teamBinding?.mode === 'teamBound' && (task.teamBinding.bindingState !== 'bound' ||
        !up.teamBinding?.hasOriginPermission || up.teamBinding.delegatedBy ||
        !snapshot.teamBindingId || task.teamBinding.bindingId !== snapshot.teamBindingId ||
        snapshot.teamBindingId !== up.teamBinding.bindingId)) block('上游受控原件授权已失效。')
    const active = this.verifiers.listProjectVerifiers(up.projectId).items
    const required = origin.verifiers.required.map(locked => {
      const run = snapshot.verifierRuns!.find(row => row.verifierId === locked.id)
      if (!run || !active.some(v => v.enabled && v.id === locked.id && v.configDigest === locked.configDigest)) {
        block('上游必跑验证项缺失或配置已改变。')
      }
      const { credential: c } = this.verifiers.getCredential(run.id)
      const upstream = snapshot.upstreamSnapshots?.length ? hash(snapshot.upstreamSnapshots) : undefined
      if (c.status !== 'passed' || c.filterTarget || c.sideEffect.detected || c.logBlobSha256 !== run.logDigest ||
          c.id !== run.id || c.deliveryId !== task.id || c.projectId !== up.projectId ||
          c.mandateId !== origin.id || c.mandateRevision !== origin.revisionNo ||
          c.verifierId !== locked.id || c.verifierConfigDigest !== locked.configDigest || c.upstreamDigest !== upstream ||
          c.worktreeDigestBefore !== snapshot.worktreeDigest || c.worktreeDigestAfter !== snapshot.worktreeDigest ||
          c.measurements?.some(row => row.result !== 'pass' && row.specDigest === task.source.version)) {
        block('上游凭证与受测内容、采用组合或验证结果不符。')
      }
      return [c.id, c.verifierConfigDigest, c.runnerDigest, c.logBlobSha256, c.upstreamDigest]
    })
    return { snapshot, origin, verificationDigest: hash(required) }
  }

  collect(parent: CoordinatorMandateRecord, child: CoordinatorChildRecord) {
    const cache = new Map<string, { refs: CandidateSnapshotRef[], files: VerificationInputs['files'] }>()
    const visiting = new Set<string>()
    const read = (recipient: CoordinatorChildRecord) => {
      if (visiting.has(recipient.projectId)) block('上游拓扑存在循环。')
      const known = cache.get(recipient.projectId)
      if (known) return known
      if (!recipient.deliveryId) block('缺少原交付任务。')
      if (recipient.bindingDigest !== this.capture(recipient)) block('原交付范围、助手或必跑验证项已变更，请重新核对授权。')
      visiting.add(recipient.projectId)
      const { task, scope } = this.delivery.getTaskRecord(recipient.deliveryId)
      if (task.source.specId !== parent.specId || task.source.version !== parent.specDigest ||
          scope.implement.projectId !== recipient.projectId) block('交付工程或来源版本不再匹配。')
      let bytes = 0
      const files: VerificationInputs['files'] = []
      const refs: CandidateSnapshotRef[] = recipient.dependsOn.map(projectId => {
        const up = parent.children.find(c => c.projectId === projectId)
        if (!up?.sharedPaths?.length) block('请在原跨仓委托明确允许该下游使用的上游文件。')
        const { snapshot, origin, verificationDigest } = this.verified(parent, up)
        const { refs: inherited } = read(up)
        if (hash(inherited) !== hash(snapshot.upstreamSnapshots ?? [])) block('上游冻结使用的依赖已经变化。')
        const shared = up.sharedPaths.map(normalizeRelativePath)
        const visible = snapshot.changes.filter(c => c.after && pathCoveredBy(c.path, shared))
        const allowedFiles = visible.map(c => c.path)
        if (!visible.length || up.sharedPaths.some(path => !pathCoveredBy(normalizeRelativePath(path), up.allowedPaths.map(normalizeRelativePath))) ||
            new Set(allowedFiles).size !== visible.length) block('上游可共享文件为空、重复或超出授权。')
        const actor = this.delivery.inspectAssistantConfig(scope.implement.assistantId, projectId, allowedFiles, false)
        for (const change of visible) {
          const { path, afterBlobSha256: digest, afterByteLength: size } = change
          if (!digest || typeof size !== 'number' || size < 0 || ![0o100644, 0o100755].includes(change.afterDescriptor?.mode ?? 0) ||
              normalizeRelativePath(path) !== path || !pathCoveredBy(path, origin.implement.writePaths)) block('上游文件不在已验证的普通文件范围内。')
          bytes += size
          if (bytes > 64 * 1024 || files.length >= 64) block('请收窄授权文件。每个下游最多接收 64 个文件，合计不超过 64 KiB。')
          const blob = this.store.readArtifactBlob(digest, size)
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blob)
          if (text.includes('\0') || sha256(text) !== digest) block('仅可使用已核对的 UTF-8 纯文本快照。')
          assertNoStructuredSecrets('coordinator-snapshot', path + '\n' + text)
          files.push({ projectId, path, digest, text })
        }
        const ref: Omit<CandidateSnapshotRef, 'id'> = {
          sourceKind: 'delivery', sourceTaskId: snapshot.deliveryId, sourceAttempt: origin.revisionNo,
          projectId, baseline: snapshot.baseline, candidateRevision: snapshot.version.id,
          contentDigest: hash(visible.map(c => [c.path, c.afterBlobSha256])), verificationDigest,
          allowedFiles, upstreamSnapshotIds: inherited.map(r => r.id),
        }
        const id = hash([parent.familyId, recipient.projectId, recipient.deliveryId, scope.implement.assistantId,
          actor.effectiveConfigDigest, snapshot.version.digest, ref])
        return { ...ref, id }
      })
      visiting.delete(recipient.projectId)
      const result = { refs, files }
      cache.set(recipient.projectId, result)
      return result
    }
    return read(child)
  }

  inputs(parent: CoordinatorMandateRecord, mandate: StoredMandate): VerificationInputs | undefined {
    const child = parent.children.find(c => c.deliveryId === mandate.deliveryId && c.projectId === mandate.implement.projectId)
    if (!child || child.status !== 'running' || parent.supersededBy || (child.activeMandateId && child.activeMandateId !== mandate.id)) {
      block('跨仓任务已变更、暂停或撤销。')
    }
    const { refs, files } = this.collect(parent, child)
    if (hash(refs) !== hash(mandate.upstreamSnapshots ?? [])) block('上游快照已过期，须重新核对。')
    return refs.length ? { digest: hash(refs), files } : undefined
  }
}
