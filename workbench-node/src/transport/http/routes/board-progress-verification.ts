import { sha256, WorkbenchError } from '../../../protocol.js'
import { delegationTree as git, type VerificationInputs } from '../../../contexts/execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import { conflict } from '../../../contexts/team-forge/index.js'
import { hash, type Candidate, type Execution, type Session, type State } from './board-progress-model.js'
import { now } from './acceptance-board-source.js'

type Lane = Session['binding']['targets'][number]
export function requestFor(e: Execution, lane: Lane, candidate: Candidate) {
  const { project, member, files, config, verifier } = lane
  const { job, digest, key } = candidate
  return {
    job,
    digest,
    key,
    project,
    member,
    files,
    config,
    verifier,
    signal: e.signal,
    current: async () => {
      await e.check()
      return e.run.candidates[project]?.job === job
    },
  }
}

// Only the nominated paths are made visible to the joint verifier. It receives
// immutable, digest-bound text copies and a manifest, never the original roots.
export async function inputs(session: Session, candidate?: Execution): Promise<VerificationInputs> {
  const { ctx, config, binding, version } = session
  const files: VerificationInputs['files'] = []
  const candidates: NonNullable<VerificationInputs['manifest']>['candidates'] = []
  let bytes = 0
  const projects = new Set([config.jointProject, ...binding.targets.map((l) => l.project)])
  for (const project of projects) {
    const checkout = await ctx.botsAdmin.checkout(project)
    if (checkout.identity !== binding.checkouts[project]) conflict('受测工程的检出、分支或暂存区已变化，请重新核对。')
    const lane = binding.targets.find((t) => t.project === project)
    if (!lane) continue
    const pending = candidate?.run.candidates[project]
    const overlay =
      candidate && pending && !pending.written
        ? await ctx.botDelegation.boardRuns.candidateFiles(requestFor(candidate, lane, pending))
        : []
    const changes = lane.files.map((path) => {
      const change = overlay.find((c) => c.path === path)
      const row = change
        ? change.content === null
          ? null
          : { text: new TextDecoder('utf8', { fatal: true }).decode(change.content), executable: change.executable }
        : git.diskImage(checkout.path, path)
      if (row) {
        bytes += Buffer.byteLength(row.text)
        if (bytes > 12 * 1024 * 1024 || !scanStructuredSecrets('联合核验', row.text).clean)
          conflict('受测文件超过组合大小限制或包含敏感内容，已阻止传递。')
        files.push({ projectId: project, path, text: row.text, digest: sha256(row.text) })
      }
      return { path, deleted: !row, executable: !!row?.executable }
    })
    const snapshot = hash([
      checkout.identity,
      changes,
      files.filter((f) => f.projectId === project).map((f) => f.digest),
    ])
    candidates.push({ projectId: project, baseline: checkout.head, snapshot, changes })
  }
  const manifest = { specDigest: version, candidates }
  return { manifest, files, digest: hash([manifest, binding.checkouts[config.jointProject], binding.joint]) }
}

export function trusted(
  ctx: Session['ctx'],
  binding: Session['binding'],
  run: State,
  receipt: string,
  combination: string
) {
  const c = ctx.verifiers.getCredential(receipt).credential
  if (
    c.id !== receipt ||
    c.projectId !== binding.review.project ||
    c.verifierConfigDigest !== binding.joint ||
    c.upstreamDigest !== combination ||
    c.mandateId ||
    c.deliveryId ||
    c.filterTarget ||
    c.logTruncated ||
    c.worktreeDigestBefore !== c.worktreeDigestAfter ||
    c.sideEffect.detected ||
    !['passed', 'failed'].includes(c.status)
  )
    conflict('缺少对应版本的完整联合核验凭证，暂未验证。')
  const rows = c.measurements?.filter((m) => m.specDigest === run.version && m.item === run.clause) ?? []
  if (
    !rows.length ||
    rows.some((m) => m.upstreamDigest !== combination) ||
    run.checks?.some((check) => !rows.some((m) => m.check === check))
  )
    conflict('验证器缺少本条款或原场景的实测记录，请核对验收编号和受测版本。')
  const failed = rows.filter((m) => m.result === 'fail')
  if (c.status !== 'passed' && !failed.length) conflict('联合验证进程失败，当前条款结论无法核实。')
  const detail = rows.map((m) => [m.result === 'pass' ? '通过' : '失败', m.check, m.observation].join(' · ')).join('\n')
  if (!scanStructuredSecrets('验收摘要', detail).clean) conflict('实测摘要含敏感信息，请先脱敏。')
  const affected = new Set<string>()
  for (const { failureFile: f } of failed) {
    if (!f || !binding.targets.some((t) => t.project === f.projectId && t.files.includes(f.path))) continue
    affected.add(f.projectId)
  }
  return {
    passed: !failed.length,
    checks: rows.map((m) => m.check),
    detail: detail.slice(0, 4000),
    affected: [...affected],
    at: c.finishedAt,
    receipt,
    combination,
  }
}

// Read back the credential after interruption. A repeated run cannot claim an
// older candidate check as a post-write observation, even for identical blobs.
export async function verify(e: Execution) {
  const { ctx, run, config, binding } = e
  await e.check()
  const source = () => inputs(e, run.step === 'candidate' ? e : undefined)
  const upstream = await source()
  if (run.step === 'actual' && upstream.digest !== run.validated) conflict('目标文件与已验收候选不一致，未使用旧结果。')
  const pid = config.jointProject
  const review = binding.review
  const check = run.pendingCheck
  if (check && check.combination !== upstream.digest) conflict('实测期间受测文件发生变化，请先核对工程。')
  let receipt = check?.receipt
  if (check && !receipt) {
    receipt = ctx.verifiers.findCombinationCredential(upstream.digest, binding.joint, pid, check.at)
    if (!receipt) conflict('原联合核验的退出或回执待核对，已保留执行现场。')
  }
  // A combined check consumes the entire manifest and has no AC filter. Reuse
  // that one observation only inside this invocation and never for a write proof.
  if (!check && run.step === 'current') receipt = e.batch?.observations.get(upstream.digest)
  if (!receipt) {
    const checkout = await ctx.botsAdmin.checkout(pid)
    const recheck = async () => {
      await e.check()
      if (checkout.identity !== binding.checkouts[pid]) conflict('验收环境已变化。')
      return checkout.path
    }
    await recheck()
    run.pendingCheck = { combination: upstream.digest, at: now() }
    e.save()
    const result = await ctx.botDelegation.trees
      .verifyHome(
        {
          action: 'run',
          conversationId: review.conversation,
          projectId: pid,
          homeId: run.id,
          checkout: checkout.identity,
          verifierId: config.jointVerifier,
          configDigest: binding.joint,
        },
        recheck,
        { upstream, signal: e.signal }
      )
      .catch((err) => {
        // A completed local rejection can be retried explicitly. On process loss the marker survives.
        if (!e.signal.aborted) {
          delete run.pendingCheck
          e.save()
        }
        throw err
      })
    if (!('id' in result) || !result.id) conflict('联合核验未返回执行凭证。')
    receipt = result.id
  }
  run.pendingCheck = { combination: upstream.digest, at: run.pendingCheck?.at ?? now(), receipt }
  e.save()
  await e.check()
  if ((await source()).digest !== upstream.digest) conflict('联合核验期间输入有变化，请核对工程。')
  if (run.step === 'current' && !check) e.batch?.observations.set(upstream.digest, receipt)
  const stage = run.step === 'actual' ? '写回复验' : run.step === 'candidate' ? '候选联调' : '现状核验'
  let result: ReturnType<typeof trusted>
  try {
    result = trusted(ctx, binding, run, receipt, upstream.digest)
  } catch (err) {
    if (!run.evidence.some((item) => item.receipt === receipt)) {
      run.evidence.push({
        stage,
        result: 'unverified',
        at: now(),
        receipt,
        combination: upstream.digest,
        detail: err instanceof WorkbenchError ? err.message.slice(0, 400) : '原始凭证无法核实。',
      })
      e.save()
    }
    throw err
  }
  run.checks = [...new Set([...(run.checks ?? []), ...result.checks])]
  if (!run.evidence.some((item) => item.receipt === receipt))
    run.evidence.push({
      stage,
      result: result.passed ? 'passed' : 'failed',
      at: result.at,
      receipt,
      combination: result.combination,
      detail: result.detail,
    })
  e.save()
  return result
}
