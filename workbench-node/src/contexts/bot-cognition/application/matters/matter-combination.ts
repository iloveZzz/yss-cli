import { sha256, WorkbenchError } from '../../../../protocol.js'
import { isolatedReview, isolatedProof, currentTask } from '../../../../protocol/contracts/bot-channel-plan.js'
import { deliveryManifest } from '../../../../protocol/contracts/bot-matter-experience.js'
import type { ChannelMatter, MatterEvidence } from '../../../../protocol/contracts/bot-matter.js'
import type { StoredVerifierCredential, VerificationInputs } from '../../../execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { IsolationRuntime, MatterRuntimePorts } from './matter-runtime-ports.js'
import { coverage } from './matter-requirements.js'
import { deliveryFiles, previousCandidate, priorCombination } from './matter-repair-source.js'
import { uniqueId } from './matter-state.js'

function stale(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }

/** Re-read immutable revisions, never a model's file list or an arbitrary user path.
 * A deliberately limited sharing grant cannot yield a complete deliverable. */
export function frozenCombination(runtime: IsolationRuntime, ports: MatterRuntimePorts, m: ChannelMatter) {
  const review = isolatedReview(m)
  if (!review || !m.isolation || !m.specSource) stale('尚未取得独立成员核对当前全部输入的回执。')
  const { reviewer, task, inputs } = review
  runtime.assertRecipient(m,reviewer.assistantId,reviewer.projectId)
  const original = m.repairSource && priorCombination(runtime,m).review.inputs
  if (original && (original.length !== inputs.length || original.some(input =>
    !inputs.some(next => input.projectId === next.projectId && input.baseline === next.baseline))))
    stale('修复所用的工程或基线与原交付组合不一致。')
  const revisions = inputs.map(ref => {
    if (m.repairSource?.retained.some(r => r.id === ref.id)) {
      const { files, author } = previousCandidate(runtime,ports.delegation().trees,m,reviewer.assistantId,ref.projectId,ref)
      return { ...ref, author, files, inherited:{ deliveryId:m.repairSource.deliveryId,snapshotId:ref.id,paths:files.map(f=>f.path) } }
    }
    const writer = m.plan!.steps.find(s => s.write && currentTask(m,s)?.validation?.snapshot?.id === ref.id)
    const source = writer && currentTask(m,writer)
    if (!writer || !source?.validation || !['candidate','reused'].includes(source.candidate ?? '') ||
        !runtime.mayShareFiles(reviewer.assistantId,ref.projectId,ref.allowedFiles) ||
        !runtime.mayShareFiles(writer.assistantId,ref.projectId,ref.allowedFiles))
      stale('原候选不完整或成员已失去文件访问权。')
    runtime.assertRecipient(m,writer.assistantId,writer.projectId)
    const trees = ports.delegation().trees
    const { files, snapshotRef } = ref.sourceKind === 'baseline' ? trees.frozenBaseline(source)
      : trees.frozen(source.id,source.validation.digest,source.upstreamSnapshotIds ?? [])
    if (snapshotRef.id !== ref.id || snapshotRef.verificationDigest !== ref.verificationDigest ||
        files.length !== (ref.candidateFiles ?? ref.allowedFiles).length || files.some(f => !ref.allowedFiles.includes(f.path)) ||
        sha256(JSON.stringify(files)) !== ref.contentDigest || !scanStructuredSecrets('candidate-input',JSON.stringify(files)).clean)
      stale('候选内容或授权范围不足以交付完整受测版本。')
    return { ...ref, author:writer.assistantId, ...deliveryFiles(runtime,trees,m,reviewer.assistantId,ref,files) }
  })
  const candidates = revisions.map(c => c.inherited ? {
    ...c,snapshotContentDigest:c.contentDigest,contentDigest:sha256(JSON.stringify(c.files)),
  } : c)
  const snapshots = candidates.map(c => c.id)
  const digest = sha256(deliveryManifest(m,snapshots,candidates.map(c => c.contentDigest)))
  const upstream: VerificationInputs = {
    digest, files:candidates.flatMap(c => c.files.flatMap(f => f.after ?
      [{ projectId:c.projectId, path:f.path, text:f.after.text, digest:sha256(f.after.text) }] : [])),
    manifest: { specDigest:m.specSource.version, candidates:candidates.map(c => ({
      projectId:c.projectId, snapshot:c.id, baseline:c.baseline,
      changes:c.files.map(f => ({ path:f.path, deleted:!f.after, executable:f.after?.executable ?? false })),
    })) },
  }
  return { task, reviewer, candidates, upstream, snapshots }
}

type Frozen = ReturnType<typeof frozenCombination>

/** Join the native verifier's authenticated result to the exact reviewed
 * snapshots. Passing exit codes and generic build logs contain no AC proof. */
export function measurements(m: ChannelMatter, frozen: Frozen, credential: StoredVerifierCredential, config: string) {
  const { reviewer, candidates, task, upstream, snapshots } = frozen
  if (!m.isolation || !m.specSource || !task.jobId || !credential.runnerDigest ||
      credential.application?.digest !== m.isolation.application?.digest ||
      credential.verifierConfigDigest !== config || credential.verifierId !== m.isolation.verifierId ||
      credential.projectId !== reviewer.projectId || credential.upstreamDigest !== upstream.digest ||
      credential.worktreeDigestBefore !== credential.worktreeDigestAfter || credential.sideEffect.detected ||
      credential.filterTarget || credential.logTruncated || !['passed','failed'].includes(credential.status))
    stale('验证环境不可用或原件、验证器及受测输入不一致，本次未能确认实测。')
  const rows = credential.measurements ?? []
  const spec = m.specSource
  const mapped = rows.filter(r => r.specDigest === spec.version && spec.acceptance.some(c => c.id === r.item))
  if (!mapped.length || mapped.length !== rows.length || mapped.some(r => r.upstreamDigest !== upstream.digest) ||
      credential.status === 'failed' && !mapped.some(r => r.result === 'fail') ||
      !scanStructuredSecrets('matter-evidence',JSON.stringify(mapped)).clean)
    stale('未取得覆盖本次输入及确认版的逐条实测。请检查验收验证器的 YSS_ACCEPTANCE 和 upstreamDigest。')
  const files = candidates.flatMap(c => c.files.map(f => ({ projectId:c.projectId,path:f.path })))
  const versions = Object.fromEntries(candidates.map(c => [c.projectId,c.id]))
  if (!Object.hasOwn(versions,reviewer.projectId)) versions[reviewer.projectId] = m.isolation.reviewerHead
  const dependsOn = Object.keys(versions)
  if (files.length > 100) stale('组合涉及文件过多，未截断或省略受测范围。')
  const evidence: MatterEvidence[] = []
  for (const check of m.checks) {
    const observations = mapped.filter(r => r.item === check.id)
    const failed = observations.filter(r => r.result === 'fail')
    if (!observations.length || coverage(check,{ names:dependsOn,files })) continue
    const owners = new Set(failed.map(r => files.find(f => f.projectId === r.failureFile?.projectId && f.path === r.failureFile.path)?.projectId))
    const ownerProjectId = owners.size === 1 ? [...owners][0] : undefined
    const steps = observations.map(r => r.check).join('\n')
    const actual = observations.map(r => r.observation).join('\n')
    if (actual.length > 32768 || steps.length > 32768) stale('实测记录超出可核对范围，未采纳截断结果。')
    evidence.push({
      id:uniqueId(), checkId:check.id, expected:check.expected, at:credential.finishedAt, steps, actual,
      passed:!failed.length, stale:false, measured:true, independent:true, files, versions, dependsOn,
      projectId:reviewer.projectId, assistantId:reviewer.assistantId, jobId:task.jobId,
      source:'受控组合验证 · ' + credential.id, environment:'本机隔离验证 · ' + credential.verifierName +
        ' · ' + credential.verifierConfigDigest.slice(0,10) + ' · ' + m.isolation.reviewerHead.slice(0,10),
      combination:{ item:check.id,specDigest:spec.version, snapshots,digest:upstream.digest,
        configDigest:config, verifierId:credential.verifierId, credentialId:credential.id, reviewerHead:m.isolation.reviewerHead, ownerProjectId },
    })
  }
  if (!evidence.length) stale('未取得可对应原条款的实测依据，请核对验收条件、验证输出与环境。')
  return evidence
}

export function verifyStored(runtime: IsolationRuntime, ports: MatterRuntimePorts, m: ChannelMatter) {
  const frozen = frozenCombination(runtime,ports,m)
  const proofs = m.checks.map(c => m.evidence.find(e => e.id === c.evidenceId && e.combination && !e.stale))
  const binding = proofs.find(Boolean)?.combination
  const verifier = ports.verifiers.listMatterVerifiers(frozen.reviewer.projectId,true,!!m.isolation?.application).items
    .find(v => v.id === binding?.verifierId && v.enabled && v.reportsAcceptance)
  if (!binding || !verifier || verifier.configDigest !== binding.configDigest) stale('原组合验证器不可用或配置已变化。')
  const { credential } = ports.verifiers.getCredential(binding.credentialId)
  const measured = measurements(m,frozen,credential,verifier.configDigest)
  if (proofs.some(e => e && !measured.some(p => p.checkId === e.checkId && p.actual === e.actual && p.steps === e.steps &&
      p.passed === e.passed && p.combination?.credentialId === e.combination?.credentialId && p.combination?.digest === e.combination?.digest)))
    stale('当前原件与受测记录不一致，未交付。')
  return { candidates:frozen.candidates, combination:binding, evidence:proofs, verified:isolatedProof(m) }
}
