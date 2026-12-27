import type { SpecReader } from '../../../protocol/spec-reader.js'
import { conflict } from '../../../contexts/team-forge/index.js'
import { develop, independentReview, receiptOf } from './board-progress-bots.js'
import { inputs, requestFor, trusted, unresolvedCheck, verify } from './board-progress-verification.js'
import { hash, type Execution, type Session, type State } from './board-progress-model.js'
import { now } from './acceptance-board-source.js'

export function attest(session: Session, run: State, digest: string, candidate: boolean, view: SpecReader) {
  const proof = run.evidence.findLast((p) => p.stage === '独立验收')
  const joint = run.evidence.findLast(
    (p) => p.stage === (candidate ? '候选联调' : run.step === 'actual' ? '写回复验' : '现状核验')
  )
  const job = run.jobs.find(
    (j) => j.job === proof?.receipt && j.bot === session.binding.review.bot && j.stage === '独立验收'
  )
  if (
    !job ||
    !joint?.receipt ||
    joint.combination !== digest ||
    joint.result !== 'passed' ||
    proof?.combination !== digest ||
    proof.result !== 'passed' ||
    !trusted(session.ctx, session.binding, run, joint.receipt, digest, view).passed
  )
    conflict('本次受测版本缺少独立验收记录，请重新核实。')
  const answer = receiptOf(session, job)
  if (answer.status !== 'completed' || answer.reply !== 'YSS_REVIEW ' + joint.receipt + ' PASS')
    conflict('独立验收的原始回执不可用。')
}

async function write(e: Execution) {
  const { run, binding, ctx } = e
  if (!binding.targets.length) conflict('本次仅允许验收，未授权写回。')
  const service = ctx.botDelegation.boardRuns
  if (!run.validated || !Object.keys(run.candidates).length) conflict('缺少通过联调的候选。')
  const approved = run.validated
  const check = async () => {
    await e.check()
    attest(e, run, approved, true, e.reader())
  }
  // Reconcile a lost acknowledgement against the durable per-tree receipt first.
  // writeVerified checks the original operation before considering an unwritten target.
  for (const lane of binding.targets) {
    const c = run.candidates[lane.project]
    if (c?.written) await service.checkWritten({ ...requestFor(e, lane, c), id: c.written.id })
  }
  for (const lane of binding.targets) {
    const c = run.candidates[lane.project]
    if (!c || c.written) continue
    await check()
    if ((await inputs(e, e)).digest !== approved) conflict('候选验证后内容发生变化，保留已写回部分。')
    const req = requestFor(e, lane, c)
    c.pending = true
    e.save()
    const receipt = await service.writeVerified({
      ...req,
      current: async () => {
        await check()
        return req.current()
      },
    })
    c.written = receipt
    delete c.pending
    run.previous[lane.project] = { ...c }
    run.evidence.push({
      stage: '自动写回',
      at: receipt.at,
      result: 'passed',
      combination: approved,
      detail: lane.project + ' · 已写回，等待实际版本复验 · ' + receipt.head,
      receipt: receipt.id,
    })
    e.save()
  }
  run.step = 'actual'
  e.save()
}

async function developAffected(e: Execution) {
  const { run, binding } = e
  if (!binding.targets.length) conflict('本次仅允许验收，未授权修改工程。')
  const work = binding.targets.filter((t) => run.failures?.includes(t.project) && !run.candidates[t.project])
  if (!run.baseline || !run.failures?.length) conflict('缺少可定位的失败证据，未安排开发。')
  if ((await inputs(e)).digest !== run.baseline) conflict('研发前目标工程已变化，原反例需要复验。')
  // Concurrent projects use independent channel locks. Persist even a single accepted
  // candidate, so a late failure in another project never re-dispatches that job.
  const jobs = await Promise.allSettled(
    work.map(async (lane) => {
      const candidate = await develop(e, lane)
      run.candidates[lane.project] = candidate
      e.save()
    })
  )
  for (const j of jobs) if (j.status === 'rejected') throw j.reason
  if (run.failures.some((p) => !run.candidates[p])) conflict('有工程尚未交回可验证的候选。')
  run.step = 'candidate'
  e.save()
}

export async function advance(e: Execution): Promise<'passed' | 'failed'> {
  const { run } = e
  for (;;) {
    await e.check()
    const step = run.step
    if (run.pendingCheck && (step === 'write' || step === 'develop')) conflict(unresolvedCheck)
    run.phase =
      step === 'current'
        ? 'checking'
        : step === 'candidate'
          ? 'validating'
          : step === 'actual'
            ? 'retesting'
            : step === 'write'
              ? 'writing'
              : run.round
                ? 'repairing'
                : 'developing'
    run.reason = ''
    e.save()
    if (step === 'develop') {
      await developAffected(e)
      continue
    }
    if (step === 'write') {
      await write(e)
      continue
    }
    const result = await verify(e)
    if (result.passed) {
      const job = await independentReview(e, result)
      if ((await inputs(e, step === 'candidate' ? e : undefined)).digest !== result.combination)
        conflict('独立验收期间受测内容有变化，原结果不能采用。')
      await e.check()
      if (!run.evidence.some((p) => p.receipt === job))
        run.evidence.push({
          stage: '独立验收',
          at: now(),
          result: 'passed',
          receipt: job,
          combination: result.combination,
          detail: '已核对 ' + run.clause + ' · ' + result.checks.length + ' 项实测场景',
        })
      attest(e, run, result.combination, step === 'candidate', e.reader())
      delete run.pendingCheck
      run.validated = result.combination
      if (step !== 'candidate') return 'passed'
      run.step = 'write'
      e.save()
      continue
    }
    if (!e.binding.targets.length) {
      run.reason = run.evidence.findLast((row) => row.receipt === result.receipt)?.repairs?.length
        ? '实测已复现问题，已找到可能涉及的文件。确认修复范围后才能修改并复验。'
        : '实测已复现问题，尚未定位到可修改的文件。请核对反例，修正后可继续复验。'
      return 'failed'
    }
    if (step === 'candidate') conflict('候选联调失败，未写回。请核对失败场景和各仓候选。')
    if (run.round >= 3) {
      run.reason = '写回后已返修 3 轮，仍未通过。已保留改动，请查看失败场景并处理后复验。'
      return 'failed'
    }
    if (!result.affected.length) conflict('未能将全部反例定位到授权范围内的文件。本次未安排修改，请核对实测依据和修复范围。')
    // A repair round covers the entire failed combination. Debit once before spawning children.
    if (step === 'actual' || run.evidence.some((p) => p.stage === '自动写回')) run.round++
    run.cycle++
    run.baseline = result.combination
    delete run.diagnosis
    run.failureChecks = result.failureChecks
    run.failures = result.affected
    run.candidates = {}
    delete run.pendingCheck
    delete run.validated
    run.step = 'develop'
    e.save()
  }
}

export function runId(s: Pick<Session, 'identity' | 'spec' | 'version'>, clause: string) {
  return hash([s.identity, s.spec, s.version, clause])
}
