import { setTimeout as delay } from 'node:timers/promises'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { unobserved, type SpecReader } from '../../../protocol/spec-reader.js'
import { delegationTree as git, type VerificationInputs } from '../../../contexts/execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import { conflict } from '../../../contexts/team-forge/index.js'
import { hash, type Candidate, type Execution, type Session, type State } from './board-progress-model.js'
import { now } from './acceptance-board-source.js'
import { progressFile, referencesVerifier } from './board-progress-config.js'

/** The isolation probe failed *before* the verifier was started. A timeout,
 * process loss or ambiguous receipt must never be retried through this path. */
export class VerificationUnavailable extends Error {}

type Verifiers = Session['ctx']['verifiers']
const checking = new WeakMap<Verifiers, ReturnType<Verifiers['capability']>>()
function capability(service: Verifiers) {
  const previous = checking.get(service)
  if (previous) return previous
  const operation = service.capability(true).finally(() => checking.delete(service))
  checking.set(service, operation)
  return operation
}

export async function waitForVerification(ctx: Session['ctx'], signal: AbortSignal) {
  const deadline = Date.now() + 10 * 60_000
  while (!ctx.isClosing() && Date.now() < deadline) {
    await delay(Math.min(30_000, deadline - Date.now()), undefined, { signal, ref: false })
    if (ctx.isClosing() || Date.now() >= deadline) break
    const status = await capability(ctx.verifiers)
    signal.throwIfAborted()
    if (status.ready && !ctx.isClosing() && Date.now() < deadline) return true
  }
  return false
}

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
    if (!lane) {
      // verifyHome materializes this exact immutable HEAD in an isolated tree.
      // No files from the user's working directory become verification inputs.
      if (!binding.targets.length) {
        if (candidate) conflict('本次只允许验收现有版本，不允许生成或验证修改候选。')
        candidates.push({ projectId: project, baseline: checkout.head, snapshot: hash([checkout.identity]), changes: [] })
      }
      continue
    }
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

const checkLabel = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ')

// Only an explicit list in the AC definition declares machine-matchable
// scenarios. A title, prose, previous evidence or adjacent FR is not a list.
function requiredChecks(view: SpecReader, clause: string) {
  const ac = view.acs.find((c) => c.id === clause)
  if (!ac) conflict('验收条件原文不可用，请核对来源和版本。')
  const required = new Set<string>()
  for (const [index, label] of (ac.headers ?? []).entries()) {
    const header = label.replace(/[\s*_\x60]/g, '')
    if (!/^(?:(?:必验|必测|必要|必需)(?:场景|检查项|项)|(?:验收)?(?:场景|检查项)清单|场景编号|required(?:checks|scenarios))$/i.test(header)) continue
    const cell = ac.cells?.[index]?.trim()
    if (!cell || /^(?:AC|FR)-/i.test(cell) && header === '场景编号') continue
    for (const value of cell.split(/<br\s*\/?>|[、;；,，\n]/i)) {
      const name = checkLabel(value.replace(/[\x60*]/g, '').replace(/^\s*(?:[-+]|\d+[.)])\s+/, ''))
      if (name && name !== '-' && name !== '—') required.add(name)
    }
  }
  return [...required]
}

export const unresolvedCheck = '原联合核验的退出或凭证待核对，已保留现场，未重新执行或写回。'

// Legacy pending IDs could have been inferred from another run's inputs and
// time. Never backfill provenance from the ID or the contents of its log.
function pendingReceipt(run: State) {
  const check = run.pendingCheck
  if (check?.source === 'direct' || (check?.source === 'batch' && run.step === 'current')) return check.receipt
}

// A real process result and AC coverage are separate. A missing scenario can
// be reported by a completed run, but an absent original log cannot prove exit.
function originalCredential(
  ctx: Session['ctx'],
  run: State,
  receipt: string,
  combination: string,
  binding?: Session['binding']
) {
  const c = ctx.verifiers.getCredential(receipt).credential
  if (
    c.id !== receipt ||
    (run.config && (c.projectId !== run.config.jointProject || c.verifierId !== run.config.jointVerifier)) ||
    (binding && (c.projectId !== binding.review.project || c.verifierConfigDigest !== binding.joint)) ||
    c.upstreamDigest !== combination ||
    c.application ||
    c.mandateId ||
    c.deliveryId ||
    c.filterTarget ||
    c.logTruncated ||
    c.worktreeDigestBefore !== c.worktreeDigestAfter ||
    c.sideEffect.detected ||
    c.signal ||
    !Number.isInteger(c.exitCode) ||
    (c.status === 'passed' ? c.exitCode !== 0 : c.status !== 'failed' || c.exitCode === 0)
  )
    conflict('缺少对应版本的完整联合核验凭证，暂未验证。')
  return c
}

export function unresolved(ctx: Session['ctx'], run: State, binding?: Session['binding']) {
  const check = run.pendingCheck
  if (!check) return false
  const receipt = pendingReceipt(run)
  if (!receipt) return true
  try {
    originalCredential(ctx, run, receipt, check.combination, binding)
    return false
  } catch {
    return true
  }
}

export function trusted(
  ctx: Session['ctx'],
  binding: Session['binding'],
  run: State,
  receipt: string,
  combination: string,
  view: SpecReader
) {
  if (run.pendingCheck && pendingReceipt(run) !== receipt) conflict(unresolvedCheck)
  const c = originalCredential(ctx, run, receipt, combination, binding)
  const rows = c.measurements?.filter((m) => m.specDigest === run.version && m.item === run.clause) ?? []
  if (
    !rows.length ||
    rows.some((m) => m.upstreamDigest !== combination) ||
    run.checks?.some((check) => !rows.some((m) => m.check === check))
  )
    conflict('验证器缺少本条款或原场景的实测记录，请核对验收编号和受测版本。')
  if (rows.some((m) => unobserved(m.observation) ||
    /^(?:通过|已通过|未通过|成功|失败|pass(?:ed)?|fail(?:ed)?|ok)[。.!]?$/i.test(m.observation.trim())))
    conflict('缺少具体观察。请补充实际操作和结果，不能只填写通过或失败。')
  const failed = rows.filter((m) => m.result === 'fail')
  if (c.status !== 'passed' && !failed.length) conflict('联合验证进程失败，当前条款结论无法核实。')
  const measured = new Set(rows.map((row) => checkLabel(row.check)))
  const missing = requiredChecks(view, run.clause).filter((name) => !measured.has(name))
  let gap = ''
  if (missing.length) {
    const names = missing.join('、')
    gap = '缺少必验场景的实测记录' + (scanStructuredSecrets('待验场景', names).clean ? ' · ' + names.slice(0, 280) : '。')
    // Keep a measured counterexample, even when other checks remain outstanding.
    if (!failed.length) conflict(gap)
  }
  const detail = [
    ...(gap ? [gap] : []),
    ...rows.map((m) => [m.result === 'pass' ? '通过' : '失败', m.check, m.observation].join(' · ')),
  ].join('\n')
  if (!scanStructuredSecrets('验收摘要', detail).clean) conflict('实测摘要含敏感信息，请先脱敏。')
  const affected = new Set<string>()
  for (const { failureFile: f } of failed) {
    if (!f || !binding.targets.some((t) => t.project === f.projectId && t.files.includes(f.path))) {
      // A partially located failure is a request to clarify scope, not permission to edit.
      affected.clear()
      break
    }
    affected.add(f.projectId)
  }
  return {
    passed: !failed.length,
    checks: rows.map((m) => m.check),
    detail: detail.slice(0, 4000),
    affected: [...affected],
    locations: failed.map((m) => m.failureFile),
    at: c.finishedAt,
    receipt,
    combination,
  }
}

// A reporter may name a suspected source file. Only show suggestions that
// exist in the tested commit, are unchanged locally and exclude verifier code.
// Suggestions never participate in the execution grant.
async function repairSuggestions(e: Execution, result: ReturnType<typeof trusted>) {
  if (e.binding.targets.length || !result.locations.length) return
  const project = e.config.jointProject
  const paths = new Set<string>()
  for (const location of result.locations) {
    if (location?.projectId !== project || !progressFile.safeParse(location.path).success) return
    paths.add(location.path)
    if (paths.size > 20) return
  }
  try {
    const checkout = await e.ctx.botsAdmin.checkout(project)
    if (checkout.identity !== e.binding.checkouts[project]) return
    e.ctx.specGovernance.assertProjectPreparation(checkout.path, project)
    const files = [...paths]
    const scripts = e.ctx.verifiers.listProjectVerifiers(project).items.flatMap((item) => item.command)
    if (referencesVerifier(scripts, files)) return
    const original = git.committedFiles(checkout.path, checkout.head, files)
    for (const path of files) {
      const current = git.diskImage(checkout.path, path)
      if (!current || !git.sameImage(current, original.get(path) ?? null) ||
        !scanStructuredSecrets('待核对文件', path + '\n' + current.text).clean) return
    }
    return [{ project, files }]
  } catch {
    return
  }
}

// Only the original call can provide its receipt. Even a unique credential
// with identical inputs and a later timestamp may belong to another run.
export async function verify(e: Execution) {
  const { ctx, run, config, binding } = e
  await e.check()
  const check = run.pendingCheck
  let receipt = pendingReceipt(run)
  if (check && !receipt) conflict(unresolvedCheck)
  const source = () => inputs(e, run.step === 'candidate' ? e : undefined)
  const upstream = await source()
  if (run.waitingFor && run.waitingFor !== upstream.digest)
    conflict('等待期间受测版本已变化，已停止自动续办。请核对新版本。')
  delete run.waitingFor
  if (run.step === 'actual' && upstream.digest !== run.validated) conflict('目标文件与已验收候选不一致，未使用旧结果。')
  const pid = config.jointProject
  const review = binding.review
  if (check && check.combination !== upstream.digest) conflict('实测期间受测文件发生变化，请先核对工程。')
  // A combined check consumes the entire manifest and has no AC filter. Reuse
  // that one observation only inside this invocation and never for a write proof.
  if (!check && run.step === 'current') {
    receipt = e.batch?.observations.get(upstream.digest)
    if (receipt) {
      run.pendingCheck = { combination: upstream.digest, at: now(), receipt, source: 'batch' }
      e.save()
    }
  }
  if (!receipt) {
    const isolation = await capability(ctx.verifiers)
    await e.check()
    if (!isolation.ready) {
      if (isolation.missingCapabilities.includes('supported-platform-macos-arm64'))
        conflict('当前设备不支持受控验收，请使用已支持的隔离运行环境。')
      run.waitingFor = upstream.digest
      throw new VerificationUnavailable('隔离环境暂不可用，尚未运行检查。10 分钟内环境恢复会先核对权限和受测版本再继续。')
    }
    const checkout = await ctx.botsAdmin.checkout(pid)
    const recheck = async () => {
      await e.check()
      if (checkout.identity !== binding.checkouts[pid]) conflict('验收环境已变化。')
      return checkout.path
    }
    await recheck()
    const pending = { combination: upstream.digest, at: now() }
    run.pendingCheck = pending
    e.save()
    const result = await ctx.botDelegation.trees.verifyHome(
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
      {
        upstream,
        signal: e.signal,
        notStarted: () => {
          delete run.pendingCheck
          e.save()
        },
        confirm: (id) => {
          // Save the direct response before allowing the trial to be removed.
          originalCredential(ctx, run, id, upstream.digest, binding)
          run.pendingCheck = { ...pending, receipt: id, source: 'direct' }
          e.save()
        },
      }
    )
    if (!('id' in result) || !result.id || pendingReceipt(run) !== result.id || !['passed', 'failed'].includes(result.status))
      conflict(unresolvedCheck)
    receipt = result.id
  }
  await e.check()
  if ((await source()).digest !== upstream.digest) conflict('联合核验期间输入有变化，请核对工程。')
  if (run.step === 'current' && !check && run.pendingCheck?.source === 'direct')
    e.batch?.observations.set(upstream.digest, receipt)
  const stage = run.step === 'actual' ? '写回复验' : run.step === 'candidate' ? '候选联调' : '现状核验'
  let result: ReturnType<typeof trusted>
  try {
    result = trusted(ctx, binding, run, receipt, upstream.digest, e.reader())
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
  if (!run.evidence.some((item) => item.receipt === receipt)) {
    const repairs = await repairSuggestions(e, result)
    await e.check()
    const commit = !binding.targets.length && upstream.manifest?.candidates[0]?.baseline
    run.evidence.push({
      stage,
      result: result.passed ? 'passed' : 'failed',
      at: result.at,
      receipt,
      combination: result.combination,
      detail: commit ? '隔离实测已提交版本 ' + commit.slice(0, 12) + '，不含本机未提交文件。\n' + result.detail : result.detail,
      repairs,
    })
  }
  e.save()
  return result
}
