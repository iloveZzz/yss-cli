import { setTimeout as delay } from 'node:timers/promises'
import { WorkbenchError } from '../../../protocol.js'
import { acceptanceChecks, acceptanceMethod, checkLabel, declaredChecks, experienceInstruction, verificationNeeds } from '../../../protocol/acceptance-criteria.js'
import { unobserved, type SpecReader } from '../../../protocol/spec-reader.js'
import { delegationTree as git, verificationSources as sources } from '../../../contexts/execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import { conflict } from '../../../contexts/team-forge/index.js'
import type { Execution, Session, State } from './board-progress-model.js'
import { now } from './acceptance-board-source.js'
import { checkoutKey, inputs, sourcePath } from './board-progress-inputs.js'
export { inputs, previewChanges, requestFor } from './board-progress-inputs.js'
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

export function methodFor(view: SpecReader, clause: string) {
  const ac = view.acs.find(c => c.id === clause)
  if (!ac) conflict('验收条件原文不可用，请核对来源和版本。')
  return acceptanceMethod(ac)
}

// Neither a successful test nor an assistant verdict substitutes for an agreed human observation.
export function holdForReview(run: State, view: SpecReader, combination: string, receipt?: string, home = false) {
  const method = methodFor(view, run.clause)
  const ac = view.acs.find(c => c.id === run.clause)!
  const need = verificationNeeds(ac)
  // Native Home observations are local. A named environment needs an original
  // registered measurement, or the designated person's own observation.
  if (need.invalid || (need.environment && home && method.kind !== 'human')) {
    run.checkedInput = combination
    run.blocker = 'evidence'
    run.gap = 'environment'
    run.reason = need.invalid ? '验证范围或环境要求待核对，请查看原条款。' :
      '本机自动采证无法证明指定环境，请按原约定在目标环境补验并核对原件。'
    run.evidence.push({stage:'核对验证范围', at:now(), result:'unverified', combination, detail:run.reason})
    return true
  }
  if (method.kind === 'measured' || (method.kind === 'both' && !receipt)) return false
  const role = 'role' in method ? method.role : undefined
  run.checkedInput = combination
  run.reason = role
    ? (receipt ? '实测已齐。' : '') + experienceInstruction(role) + (need.environment ? '约定环境为「' + need.environment + '」。' : '')
    : '验收方式待核对，请确认本条需要的实测或体验。'
  run.blocker = 'evidence'
  run.evidence.push({ stage: receipt ? '实测后体验' : role ? '人工体验' : '核对验收方式',
    at: now(), result: 'unverified', detail: run.reason, experience: role, combination, receipt })
  return true
}

// The protocol shares list semantics with the reader, Home and registered verifiers.
export function requiredChecks(view: SpecReader, clause: string) {
  const ac = view.acs.find((c) => c.id === clause)
  if (!ac) conflict('验收条件原文不可用，请核对来源和版本。')
  return declaredChecks(ac)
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
  const ac = view.acs.find(row => row.id === run.clause)
  if (!ac) conflict('验收条件原文不可用。')
  const need = verificationNeeds(ac)
  if (need.invalid || rows.some(m =>
    (need.environment && m.environment !== need.environment) ||
    (need.declared && m.scope !== need.declared) ||
    (!need.declared && m.scope && (need.browser ? m.scope !== '跨端联调' : need.service && m.scope === '本地交互'))))
    conflict('实测记录与原条款的验证范围或指定环境不符，请核对原件。')
  const expected = acceptanceChecks(ac)
  if (!expected.length) conflict('缺少可核对的预期结果，请核实原条款。')
  // Existing single-result reporters may give the scenario their own name.
  // A numbered or multi-line expected result requires separate original observations.
  const missing = (expected.length > 1 || declaredChecks(ac).length ? expected : [])
    .filter(name => !measured.has(checkLabel(name)))
  let gap = ''
  if (missing.length) {
    const names = missing.join('、')
    gap = '缺少必验场景的实测记录' + (scanStructuredSecrets('待验场景', names).clean ? ' · ' + names.slice(0, 280) : '。')
    // Keep a measured counterexample, even when other checks remain outstanding.
    if (!failed.length) conflict(gap)
  }
  const detail = [
    ...(gap ? [gap] : []),
    ...rows.map((m) => [m.result === 'pass' ? '通过' : '失败', m.check, m.observation,
      m.scope, m.environment].filter(Boolean).join(' · ')),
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
    failureChecks: Object.fromEntries([...affected].map(project => [
      project, failed.filter(m => m.failureFile?.projectId === project)
        .map(m => m.check.slice(0, 160) + ' · ' + m.failureFile!.path).slice(0, 20),
    ])),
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
  const projects = new Set([e.config.jointProject, ...(e.config.inputs ?? []).map(i => i.project)])
  const groups = new Map<string, Set<string>>()
  for (const location of result.locations) {
    if (!location || !projects.has(location.projectId) || !e.allowed.has(location.projectId) ||
        (location.projectId !== e.config.jointProject && !sourcePath(location.path)) ||
        !progressFile.safeParse(location.path).success || !sources.safePath(location.path)) return
    const files = groups.get(location.projectId) ?? new Set<string>()
    files.add(location.path)
    if (files.size > 20) return
    groups.set(location.projectId, files)
  }
  const suggestions: { project: string; files: string[] }[] = []
  try {
    for (const [project, paths] of groups) {
      await e.access(project, 'read')
      const checkout = await e.ctx.botsAdmin.checkout(project)
      if (checkoutKey(e, checkout) !== e.binding.checkouts[project]) return
      e.ctx.specGovernance.assertProjectPreparation(checkout.path, project)
      const files = [...paths]
      const scripts = e.ctx.verifiers.listProjectVerifiers(project).items.flatMap((item) => item.command)
      if (referencesVerifier(scripts, files)) return
      git.assertUnstagedMany(checkout.path, files)
      const original = git.committedFiles(checkout.path, checkout.head, files)
      for (const path of files) {
        const current = git.diskImage(checkout.path, path)
        if (!current || !git.sameImage(current, original.get(path) ?? null) || !sources.safeText(current.text)) return
      }
      suggestions.push({ project, files })
    }
    return suggestions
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
      if (checkoutKey(e, checkout) !== binding.checkouts[pid]) conflict('验收环境已变化。')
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
        checkout: checkoutKey(e, checkout),
        verifierId: config.jointVerifier,
        configDigest: binding.joint,
      },
      recheck,
      {
        upstream,
        readOnlyHead: !binding.targets.length,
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
    const heads = upstream.manifest?.candidates.map(c => c.baseline.slice(0, 12)) ?? []
    const count = config.inputs?.reduce((n, i) => n + (i.files?.length ?? 0), 0) ?? 0
    const description = heads.length > 1 ? '隔离实测 ' + heads.length + ' 个工程的提交 ' + heads.join('、') :
      '隔离实测已提交版本 ' + heads[0]
    run.evidence.push({
      stage,
      result: result.passed ? 'passed' : 'failed',
      at: result.at,
      receipt,
      combination: result.combination,
      detail: binding.targets.length ? result.detail :
        description + (count ? '，另含明确选入的 ' + count + ' 个文件版本。' : '，不含本机未提交文件。') + '\n' + result.detail,
      versions: upstream.manifest?.candidates.map(c => ({
        project: c.projectId, head: c.baseline, snapshot: c.snapshot,
      })),
      repairs,
    })
  }
  e.save()
  return result
}
