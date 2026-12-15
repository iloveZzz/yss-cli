import { lifecycleStages } from '../../../../protocol.js'
import { WorkbenchError } from '../../../../protocol.js'
import {
  conflict, fingerprint, type DecisionInput, type DeliveryArtifact, type Goal, type OldRound, type ReportInput, type TeamAction,
} from '../../domain/team-protocol.js'
import { MAX_MANAGED_LOG_BYTES, MAX_MANAGED_PATCH_BYTES } from '../../../../kernel/security/sanitize.js'
import { adoptGoal, affectedSteps, independentFrom, itemsIn, mergeIndependentConditions, requiredEnvironment } from './adoption.js'

import type { Entry, Version, Report, Hold, Decision, Legacy, Binding, Invalidation, Outcome, Round } from './round-model.js'
export type { Round } from './round-model.js'

export const currentVersion = (round: Round) => round.versions.at(-1)!
const covers = (old: OldRound, item?: string, step?: string) =>
  old.coverage !== 'selected' || (!!item && old.items.includes(item)) || (!!step && old.steps.includes(step))
export const openOverlap = (goal: Goal, old: OldRound) => old.state !== 'ended' &&
  (old.state === 'unknown' || old.coverage === 'unknown' || old.coverage === 'all' ||
    itemsIn(goal).some(item => covers(old, item.id, item.step)) ||
    goal.steps.some(step => covers(old, undefined, step.id)))

export const confirmedOverlap = (goal: Goal, old: OldRound) =>
  old.state === 'active' && old.coverage !== 'unknown' && openOverlap(goal, old)

const pending = (round: Round, item?: string, step?: string) => round.conflicts.some(conflicting =>
  conflicting.state !== 'resolved' && covers(conflicting.verified ?? conflicting.observed, item, step))
const stepOf = (version: Version | undefined, id: string) => version?.value.steps.find(step => step.id === id)
const versionOf = (round: Round, version: string) => round.versions.find(value => value.version === version)
const stepCondition = (version: Version | undefined, stepId: string) => {
  const step = stepOf(version, stepId)
  return step && fingerprint([version?.value.candidate, step.id, step.repository, step.stage, step.title])
}
const itemRule = (version: Version | undefined, itemId: string) => {
  const item = version && itemsIn(version.value).find(item => item.id === itemId)
  const step = item && stepOf(version, item.step)
  return item && step && fingerprint([item.id, item.rule, item.evidenceKind, item.originalRequired, step.repository, step.stage])
}
const itemCondition = (version: Version | undefined, itemId: string) => {
  const item = version?.value.items.find(item => item.id === itemId)
  const rule = itemRule(version, itemId)
  return item && rule && fingerprint([rule, stepCondition(version, item.step)])
}
const valid = (round: Round, reportId: string, item?: string) => !round.invalidations.some(entry =>
  entry.reportId === reportId && (entry.item === undefined || entry.item === item))

const contributes = (report: Report) => report.attribution === 'current' ||
  (report.attribution === 'late' && report.reusable === true)
const hasOriginal = (entry: ReportInput['evidence'][number]) => !!entry.originalUrl || !!entry.managedArtifacts?.length

function verification(round: Round, item: Goal['items'][number], affected = affectedSteps(round)) {
  const version = currentVersion(round)
  const condition = itemCondition(version, item.id)
  const rule = itemRule(version, item.id)
  const applicable = new Set([version.version, ...independentFrom(round, item.step, item.id, true)])
  const failures = new Set<string>()
  const observations = round.reports.flatMap(report => {
    if ((!contributes(report) && report.attribution !== 'reverified') || !valid(round, report.id, item.id)) return []
    const input = report.input
    const row = input.evidence.find(entry => entry.item === item.id)
    if (!row) return []
    const original = versionOf(round, input.goalVersion)
    const tested = original?.value.items.find(entry => entry.id === item.id)
    if (!original || !tested || row.kind !== tested.evidenceKind) return []
    const environment = requiredEnvironment(original.value, tested)
    if (round.acceptancePolicy && environment && row.environment !== environment) return []
    // Failures travel with the requirement until an actual retest references them.
    if (row.result === 'fail') failures.add(report.id)
    else if (!tested.originalRequired || hasOriginal(row)) for (const id of row.resolves) failures.delete(id)
    const current = !!condition && applicable.has(input.goalVersion) && input.step === item.step &&
      condition === itemCondition(original, item.id)
    const artifact = input.deliveryArtifact
    const artifactStamp = artifact
      ? [artifact.frozenDigest, artifact.losslessTreeOid, artifact.patchArtifact?.digest ?? null, artifact.logArtifacts.map(row => row.digest)]
      : null
    return [{ reportId: report.id, reportAt: report.at, artifactStamp, current, ...row }]
  })
  const evidence = observations.filter(row => row.current || failures.has(row.reportId))
  const latest = round.decisions.findLast(entry => entry.input.item === item.id)
  const returned = latest?.input.decision === 'return'
  const passes = evidence.filter(row => row.current && row.result === 'pass' && (!item.originalRequired || hasOriginal(row)) &&
    (!returned || row.resolves.includes(latest.id)))
  const sufficient = passes.length > 0 && !failures.size
  const returnedHasNewEvidence = returned && sufficient
  const accepted = latest?.input.decision === 'accept' && latest.condition === condition &&
    latest.evidence.length > 0 && latest.evidence.every(id => passes.some(entry => entry.reportId === id))
  const ownership = pending(round, item.id, item.step)
  const paused = !condition || affected.has(item.step)
  const passed = !ownership && !paused && !returned && sufficient && (!item.manual || accepted)
  const revoked = round.invalidations.some(entry => entry.item === item.id ||
    (!entry.item && round.reports.some(report => report.id === entry.reportId &&
      report.input.evidence.some(row => row.item === item.id))))
  const state = ownership ? 'ownershipPending'
    : paused ? 'impactPending'
      : returned ? 'returned'
        : failures.size ? 'failed'
          : passed ? 'passed'
            : sufficient ? 'awaitingAcceptance'
              : revoked || latest?.input.decision === 'accept' ? 'review' : 'missing'
  return {
    item, state, passed, returnedHasNewEvidence, decision: latest, condition, rule, evidence, passes, sufficient,
    unresolved: returned || failures.size > 0,
    itemVersion: fingerprint([version.version, latest?.id, evidence, round.invalidations.filter(entry =>
      entry.item === item.id || evidence.some(row => row.reportId === entry.reportId)),
    round.conflicts.filter(entry => covers(entry.observed, item.id, item.step)).map(entry => [entry.id, entry.state]),
    round.holds?.filter(hold => hold.steps.includes(item.step)).map(hold => [hold.id, hold.resolution?.id])]),
  }
}

function progress(round: Round) {
  const version = currentVersion(round)
  const affected = affectedSteps(round)
  const holds = round.holds?.filter(hold => !hold.resolution) ?? []
  const items = [...itemsIn(version.value), ...version.detached ?? []].map(item => verification(round, item, affected))
  const required = items.filter(row => row.item.required)
  const steps = version.value.steps.map(step => {
    const prior = new Set([version.version, ...independentFrom(round, step.id, undefined, true)])
    const latest = round.reports.findLast(row => contributes(row) && row.input.step === step.id && valid(round, row.id))
    const report = round.reports.findLast(row => contributes(row) && row.input.goalVersion === version.version &&
      row.input.step === step.id && valid(round, row.id)) ??
      (latest && (latest.input.state === 'blocked' || (prior.has(latest.input.goalVersion) &&
        stepCondition(versionOf(round, latest.input.goalVersion), step.id) === stepCondition(version, step.id))) ? latest : undefined)
    const state = pending(round, undefined, step.id) ? 'ownershipPending' : affected.has(step.id) ? 'impactPending'
      : report?.input.state ?? 'todo'
    return { ...step, state, lastReport: report?.id, next: report?.input.next,
      independentFrom: independentFrom(round, step.id) }
  })
  const stages = lifecycleStages.flatMap(stage => {
    const applicable = steps.filter(step => step.stage === stage)
    if (!applicable.length) return []
    const completed = applicable.filter(step => step.state === 'done').length
    return [{ stage, completed, total: applicable.length }]
  })
  const target = version.value.target
  const endpoint = target.kind === 'pending' ? undefined : round.reports.findLast(row =>
    row.attribution === 'current' && valid(round, row.id) && row.input.candidate === version.value.candidate &&
    (!version.impact || row.input.goalVersion === version.version) &&
    stepCondition(versionOf(round, row.input.goalVersion), row.input.step) === stepCondition(version, row.input.step) &&
    !pending(round, undefined, row.input.step) && !affected.has(row.input.step) &&
    row.input.endpoint?.kind === target.kind && (!target.reference || row.input.endpoint.reference === target.reference))
  const ownership = required.some(row => row.state === 'ownershipPending') ||
    steps.some(step => step.required && step.state === 'ownershipPending')
  const blocked = ownership || !!holds.length || steps.some(step => step.state === 'blocked') ||
    items.some(row => row.unresolved || row.state === 'impactPending')
  const canClose = !blocked && !!endpoint && required.every(row => row.passed) &&
    steps.every(step => !step.required || step.state === 'done')
  const outcome = round.outcomes.at(-1)
  const status = !round.active
    ? outcome?.kind === 'closed' ? 'done' : outcome?.kind === 'cancelled' ? 'cancelled' : 'blocked'
    : blocked ? 'blocked' : round.reports.some(contributes) ? 'doing' : 'todo'
  const blockers = [
    ...holds.map(hold => hold.reason),
    ...(ownership ? ['有适用验收项或步骤归属待核对。'] : []),
    ...steps.filter(step => step.state === 'blocked').map(step => step.id + ' 阻塞'),
    ...steps.filter(step => step.required && ['doing', 'todo'].includes(step.state)).map(step => step.id + ' 尚未完成'),
    ...items.filter(row => (row.item.required && !row.passed) || row.unresolved).map(row =>
      row.item.id + (row.state === 'returned' ? ' 待复核退回' : row.state === 'impactPending' ? ' 影响范围待核对' :
        row.state === 'failed' ? ' 失败待复验' : ' 尚无当前有效通过结果')),
    ...(target.kind === 'pending' ? ['交付终点待明确。'] : !endpoint ? ['待核对当前候选达到约定终点的证据。'] : []),
  ]
  return {
    status, canClose, steps, stages, items, blockers, endpoint,
    acceptance: { passed: required.filter(row => row.passed).length, total: required.length },
  }
}

export function makeRound(specId: string, projectId: string, entry: Entry, goal: Goal): Round {
  return {
    id: entry.id, specId, projectId, revision: 1, active: true,
    acceptancePolicy: 'evidence', holds: [],
    versions: [{ ...entry, version: entry.id, revision: 1, value: { ...goal, autoClose: true }, reason: '开轮采用' }],
    reports: [], decisions: [], conflicts: [], bindings: [], invalidations: [], outcomes: [],
  }
}

function verifyReport(round: Round, input: ReportInput, entry: Entry) {
  const version = versionOf(round, input.goalVersion)
  const step = stepOf(version, input.step)
  const binding = round.bindings.find(row => row.id === input.bindingId)
  const attributed = binding && binding.actor === entry.actor && binding.delegatedBy === entry.delegatedBy &&
    binding.goalVersion === input.goalVersion &&
    binding.candidate === input.candidate && binding.step === input.step
  if (input.bindingId && !attributed) conflict('无法将结果核对为该账号的原在途作业。')
  if (!step || !version || input.candidate !== version.value.candidate) conflict('报告所用候选、步骤或目标版本不适用。')
  const late = input.goalVersion !== currentVersion(round).version
  if (round.active && late && !attributed) conflict('目标版本已变化，缺少可核对的原在途作业绑定。')
  if (input.handoffOrigin && entry.delegatedBy) {
    throw new WorkbenchError('FORBIDDEN', '受托账号不可发起或上报跨成员接力修复。', 403)
  }
  const declaredArtifacts = new Set<string>()
  if (input.deliveryArtifact) {
    if (input.deliveryArtifact.repository !== step.repository) {
      conflict('步骤交付产物仓库与团队步骤目标仓库不一致。')
    }
    if (input.deliveryArtifact.patchArtifact) {
      if (input.deliveryArtifact.patchArtifact.kind !== 'patch' ||
        input.deliveryArtifact.patchArtifact.byteLength > MAX_MANAGED_PATCH_BYTES) {
        conflict('受控 .patch 原件类型无效或超过 4 MiB 上限。')
      }
      declaredArtifacts.add(input.deliveryArtifact.patchArtifact.digest)
    }
    for (const log of input.deliveryArtifact.logArtifacts) {
      if (log.kind === 'patch' || log.byteLength > MAX_MANAGED_LOG_BYTES) {
        conflict('受控验证日志原件类型无效或超过 256 KiB 上限。')
      }
      declaredArtifacts.add(log.digest)
    }
  }
  const hasAnyManagedRef = declaredArtifacts.size > 0 || input.evidence.some(row => (row.managedArtifacts?.length ?? 0) > 0)
  if (hasAnyManagedRef && entry.delegatedBy) {
    throw new WorkbenchError('FORBIDDEN', '受托账号不承接原件权限，禁止上传或引用受控原件。', 403)
  }
  for (const row of input.evidence) {
    for (const artifactDigest of row.managedArtifacts ?? []) {
      if (!declaredArtifacts.has(artifactDigest)) {
        conflict('验收项引用的受控原件未包含在本次报告交付产物清单中。')
      }
    }
  }
  if (!round.active) {
    if (!attributed && !input.historicalObservation) conflict('原轮已结束。请核对原作业绑定，或显式记录待核对观察。')
    return { attribution: attributed ? 'late' : 'observation' } as const
  }
  if (input.historicalObservation) conflict('待核对历史观察只能归入已经结束的原轮。')
  if (step.assignee && step.assignee !== (entry.delegatedBy ?? entry.actor)) {
    throw new WorkbenchError('FORBIDDEN', '当前账号没有该步骤的上报授权。', 403)
  }

  const items = itemsIn(version.value).filter(item => item.step === input.step)
  if (input.evidence.some(evidence => !items.some(item => item.id === evidence.item))) {
    conflict('报告引用了该步骤不适用的验收项。')
  }
  if (new Set(input.evidence.map(evidence => evidence.item)).size !== input.evidence.length) {
    conflict('每次报告对每个验收项只能提供一条观察。')
  }
  if (late && !independentFrom(round, input.step).includes(input.goalVersion)) {
    return { attribution: 'late', reusable: false } as const
  }
  if (affectedSteps(round).has(input.step)) conflict('依赖变化的影响尚未核清，请保留原报告。')
  if (pending(round, undefined, input.step) ||
    (input.evidence.length ? input.evidence.some(row => pending(round, row.item, input.step))
      : items.length > 0 && items.every(item => pending(round, item.id, input.step)))) {
    conflict('该范围归属待核对。独立范围可单独上报。')
  }
  for (const evidence of input.evidence) {
    const item = items.find(row => row.id === evidence.item)!
    const environment = requiredEnvironment(version.value, item)
    if (round.acceptancePolicy && item.evidenceKind === evidence.kind &&
      ((environment && evidence.environment !== environment) || (evidence.kind === 'environment' && !environment))) {
      conflict('请核实该验收项约定的环境及实际受测环境。', { item: item.id })
    }
    if (evidence.resolves.length) {
      const status = verification(round, item)
      if (evidence.result !== 'pass' || evidence.kind !== item.evidenceKind ||
        (item.originalRequired && !hasOriginal(evidence)) ||
        evidence.resolves.some(id => !(status.decision?.input.decision === 'return' && status.decision.id === id &&
          (!late || status.decision.input.goalVersion === input.goalVersion)) &&
          !status.evidence.some(row => row.reportId === id && row.result === 'fail' &&
            (!late || round.reports.find(report => report.id === id)?.input.goalVersion === input.goalVersion)))) {
        conflict('复验须按本轮适用条件重放原操作，关联对应退回或失败报告。')
      }
    }
  }
  if (input.endpoint && (input.state !== 'done' || input.endpoint.kind !== version.value.target.kind ||
    (version.value.target.reference && input.endpoint.reference !== version.value.target.reference) ||
    (['merge', 'environment'].includes(input.endpoint.kind) && !input.endpoint.originalUrl))) {
    conflict('终点证据须对应本轮约定的实际分支或环境，并附可核对原件。')
  }
  return late ? { attribution: 'late', reusable: true } as const : { attribution: 'current' } as const
}

function advanceLegacy(round: Round, action: Extract<TeamAction, { kind: 'legacy' | 'resolveLegacy' }>, entry: Entry) {
  const index = round.conflicts.findIndex(row => row.observed.kind === action.legacy.kind && row.observed.id === action.legacy.id)
  const previous = round.conflicts[index]
  if (action.kind === 'legacy') {
    if (!confirmedOverlap(currentVersion(round).value, action.legacy)) {
      conflict('未发现需要暂停的范围，请核对旧轮状态和覆盖范围。')
    }
    // Keep earlier observations and decisions. Scope discovered later may add a new pause.
    if (previous?.state === 'pending' && fingerprint(previous.observed) === fingerprint(action.legacy)) return
    round.conflicts.push({ ...entry, observed: action.legacy, state: 'pending' })
    return
  }
  const unresolved = round.conflicts.filter(row => row.observed.kind === action.legacy.kind &&
    row.observed.id === action.legacy.id && row.state === 'pending')
  if (!unresolved.length) conflict('当前没有对应的待核对归属。')
  const stillOverlaps = openOverlap(currentVersion(round).value, action.legacy)
  if ((action.resolution === 'redirect' && (action.legacy.state !== 'active' || !stillOverlaps || action.legacy.coverage === 'unknown')) ||
    (action.resolution === 'resume' && stillOverlaps)) {
    conflict('处置与核实的旧轮状态或范围不一致。')
  }
  for (const old of unresolved) {
    // Separate the observation and the disposition so the original observer remains visible.
    old.state = 'resolved'
    if (action.resolution === 'redirect') {
      round.conflicts.push({ ...entry, observed: old.observed, verified: action.legacy,
        state: 'redirected', reason: action.reason, source: action.source })
    }
  }
  if (action.resolution === 'resume') {
    round.conflicts.push({ ...entry, observed: action.legacy, verified: action.legacy,
      state: 'resolved', reason: action.reason, source: action.source })
  }
}

function resolveHold(round: Round, id: string, resolution: NonNullable<Hold['resolution']>) {
  const hold = round.holds?.find(row => row.id === id && !row.resolution)
  if (!hold) conflict('该影响已经处理或不存在，请核对原决定。')
  hold.resolution = resolution
}

function reverify(round: Round, action: Extract<TeamAction, { kind: 'reverify' }>, entry: Entry) {
  const version = currentVersion(round)
  const outcome = round.outcomes.at(-1)
  const evidence = action.evidence
  const item = itemsIn(version.value).find(row => row.id === evidence.item)
  if (round.active || outcome?.kind !== 'closed' || outcome.method !== 'automatic' ||
    !item || item.manual || verification(round, item).state !== 'review' ||
    action.candidate !== version.value.candidate) {
    conflict('只能补核自动结案原候选中凭证失效的客观项。')
  }
  const environment = requiredEnvironment(version.value, item)
  if (evidence.result !== 'pass' || evidence.kind !== item.evidenceKind ||
    (environment && evidence.environment !== environment) || (item.originalRequired && !evidence.originalUrl) ||
    evidence.managedArtifacts.length || evidence.resolves.length) {
    conflict('补核须提供适用原条件和环境的独立实测凭证。')
  }
  if (round.reports.some(report => report.input.evidence.some(row => row.item === item.id &&
    (row.reference === evidence.reference || (row.originalUrl && row.originalUrl === evidence.originalUrl))))) {
    conflict('请提供独立凭证，不能重复使用已有凭证。')
  }
  round.reports.push({ ...entry, attribution: 'reverified', input: {
    kind: 'report', projectId: round.projectId, roundId: round.id, operationId: action.operationId,
    step: item.step, candidate: action.candidate, goalVersion: version.version, state: 'done',
    historicalObservation: false, summary: '补核原候选验收依据', evidence: [evidence],
  } })
}

export function applyRound(
  round: Round,
  action: Exclude<TeamAction, { kind: 'grant' | 'open' | 'alias' }>,
  entry: Entry,
  latest: boolean,
  originalReadable: (origin?: string) => boolean,
): void {
  const version = currentVersion(round)
  const rebasedFrom = action.kind === 'goal' && action.goalVersion !== version.version ? action.goalVersion : undefined
  if (action.kind === 'goal' && rebasedFrom) action = mergeIndependentConditions(round, action)
  if (action.kind !== 'report' && action.goalVersion !== version.version) conflict('目标版本已变化，请重新核对。')
  if ('revision' in action && action.revision !== round.revision) conflict('团队修订已经更新，请保留输入并重新核对。')
  if (!round.active && !['report', 'reverify', 'invalidate'].includes(action.kind)) conflict('此团队轮已经结束。')
  if (round.active && !latest) conflict('这已经不是当前在办轮次。')
  switch (action.kind) {
    case 'goal': {
      const status = progress(round)
      if (status.steps.some(step => step.state === 'blocked' && !action.goal.steps.some(next => next.id === step.id))) {
        conflict('不能移除尚未处理阻塞的步骤。')
      }
      const next = adoptGoal(version, action, new Set(status.items.filter(row => row.unresolved).map(row => row.item.id)))
      for (const row of round.conflicts.filter(row => row.state !== 'resolved')) {
        const covered = row.verified ?? row.observed
        const oldKeys = new Set(itemsIn(version.value).filter(item => covers(covered, item.id, item.step)).map(item => item.id))
        const oldSteps = new Set(version.value.steps.filter(step => covers(covered, undefined, step.id)).map(step => step.id))
        if (itemsIn(next.value).some(item => covers(covered, item.id, item.step) && !oldKeys.has(item.id)) ||
          next.value.steps.some(step => covers(covered, undefined, step.id) && !oldSteps.has(step.id))) {
          conflict('新增范围仍有旧轮归属待核对。')
        }
      }
      for (const id of action.resolveHolds ?? []) resolveHold(round, id, { ...entry, reason: action.reason, source: entry.id })
      if (fingerprint(next.value) === fingerprint(version.value) &&
        fingerprint(next.detached) === fingerprint(version.detached ?? [])) {
        if (!action.resolveHolds?.length) return
      } else {
        round.versions.push({ ...entry, ...next, version: entry.id, revision: round.revision + 1, rebasedFrom, reason: action.reason })
      }
      break
    }
    case 'hold': {
      if (new Set(action.steps).size !== action.steps.length || action.steps.some(id => !stepOf(version, id))) {
        conflict('暂停范围须对应当前可核对的步骤。')
      }
      const { steps, source, reason, goalVersion } = action
      const holds = round.holds ??= []
      if (holds.some(row => !row.resolution && row.source === source && row.reason === reason &&
        fingerprint(row.steps) === fingerprint(steps))) return
      holds.push({ ...entry, steps, source, reason, goalVersion })
      break
    }
    case 'resolveHold':
      resolveHold(round, action.holdId, { ...entry, reason: action.reason, source: action.source })
      break
    case 'bindWork': {
      const step = stepOf(version, action.step)
      if (!step || action.candidate !== version.value.candidate || pending(round, undefined, action.step) ||
        affectedSteps(round).has(action.step) || itemsIn(version.value).some(item =>
          item.step === step.id && pending(round, item.id, step.id))) {
        conflict('作业未对应当前可办理的步骤及候选。')
      }
      if (step.assignee && step.assignee !== (entry.delegatedBy ?? entry.actor)) {
        throw new WorkbenchError('FORBIDDEN', '当前账号没有该步骤的上报授权。', 403)
      }
      const { step: stepId, goalVersion, candidate, source } = action
      round.bindings.push({ ...entry, step: stepId, goalVersion, candidate, source })
      break
    }
    case 'report':
      round.reports.push({ ...entry, input: action, ...verifyReport(round, action, entry) })
      break
    case 'decision': {
      const item = itemsIn(version.value).find(item => item.id === action.item)
      if (!item || pending(round, item.id, item.step)) conflict('该验收项不适用或归属待核对。')
      const status = verification(round, item)
      if (status.state === 'impactPending') conflict('依赖影响尚未核对，该项暂不能签收或退回。')
      if (round.acceptancePolicy && !item.manual) conflict('该验收项按适用实测依据核实，无需人工签收。')
      if (action.itemVersion !== status.itemVersion) conflict('该项依据或决定已变化，请重新核对。')
      const accepted = status.passes.filter(row => !item.originalRequired || (
        action.checkedOriginals.includes(row.reportId) && (
          (!!row.originalUrl && originalReadable(row.originProjectId)) ||
          ((row.managedArtifacts?.length ?? 0) > 0 && originalReadable(round.projectId))
        )
      ))
      if (action.decision === 'accept' && (status.passed || !status.sufficient || !accepted.length)) {
        conflict('该项缺少当前适用的实际凭证，或验收人无法读取必要原件。')
      }
      round.decisions.push({ ...entry, input: action, condition: status.condition!, rule: status.rule!,
        evidence: action.decision === 'accept' ? [...new Set(accepted.map(row => row.reportId))] : [] })
      break
    }
    case 'legacy':
    case 'resolveLegacy':
      advanceLegacy(round, action, entry)
      break
    case 'cancel':
      round.active = false
      round.outcomes.push({ ...entry, kind: 'cancelled', reason: action.reason, source: action.source })
      break
    case 'close': {
      const status = progress(round)
      if (!status.canClose) conflict('本轮仍有适用验收、步骤、阻断问题或终点待核对。')
      round.active = false
      round.outcomes.push({ ...entry, kind: 'closed', method: 'authorized', reason: action.reason,
        source: action.source, endpointReport: status.endpoint?.id })
      break
    }
    case 'invalidate': {
      const report = round.reports.find(row => row.id === action.reportId && (contributes(row) || row.attribution === 'reverified'))
      if (!report || (!action.wrongResult && !valid(round, action.reportId, action.item)) ||
        (action.item && !report.input.evidence.some(row => row.item === action.item))) {
        conflict('找不到该轮次中适用的原证据。')
      }
      const outcome = round.outcomes.at(-1)
      if (action.wrongResult && outcome?.kind !== 'closed') conflict('只能纠正已结案原轮的验收结果。')
      if (outcome?.kind === 'closed' && (outcome.method !== 'automatic' || round.decisions.some(decision =>
        decision.input.decision === 'accept' && decision.evidence.includes(action.reportId) &&
        (!action.item || decision.input.item === action.item)))) {
        conflict('本轮已完成人工验收，原结论须保留。')
      }
      round.invalidations.push({ ...entry, reportId: action.reportId, item: action.item, reason: action.reason, source: action.source })
      if (action.wrongResult) {
        round.outcomes.push({ ...entry, kind: 'corrected', reason: action.reason, source: action.source })
      }
      break
    }
    case 'reverify':
      reverify(round, action, entry)
      break
    case 'restore':
      conflict('原轮结论和更正记录保留，补核凭证不能恢复原轮写入权限。')
  }
  if (round.active && currentVersion(round).value.autoClose &&
    ['report', 'decision', 'goal', 'resolveLegacy', 'resolveHold'].includes(action.kind)) {
    const status = progress(round)
    if (status.canClose) {
      round.active = false
      round.outcomes.push({ ...entry, kind: 'closed', method: 'automatic', reason: 'YSS 自动核实',
        endpointReport: status.endpoint?.id })
    }
  }
  round.revision++
}

export function roundView(round: Round, readable: (projectId?: string) => boolean, canAccept = (_id: string) => false) {
  const { id, specId, projectId, revision, active, versions, outcomes, bindings, invalidations } = round
  const { items, endpoint, ...view } = progress(round)
  const projectOriginReadable = readable(round.projectId)
  const waiting = active ? items.filter(row => row.state === 'awaitingAcceptance' ||
    (row.state === 'returned' && row.returnedHasNewEvidence)) : []
  const toSign = waiting.filter(({ item, passes }) => canAccept(item.id) && (!item.originalRequired || passes.some(row =>
    (row.originalUrl && readable(row.originProjectId)) || (row.managedArtifacts?.length && projectOriginReadable))))
    .map(row => row.item.id)
  function protectedReference<T extends { originProjectId?: string, originalUrl?: string, managedArtifacts?: string[] }>(entry: T) {
    const { originalUrl, originProjectId: _project, managedArtifacts, ...shared } = entry
    const urlRestricted = Boolean(originalUrl && !readable(entry.originProjectId))
    const managedRestricted = Boolean(managedArtifacts && managedArtifacts.length > 0 && !projectOriginReadable)
    return {
      ...shared,
      ...(originalUrl && readable(entry.originProjectId) ? { originalUrl } : {}),
      ...(managedArtifacts && managedArtifacts.length > 0 && projectOriginReadable ? { managedArtifacts } : {}),
      ...(urlRestricted || managedRestricted ? { originalRestricted: true } : {}),
    }
  }
  function projectDeliveryArtifact(artifact: DeliveryArtifact) {
    const hasManaged = Boolean(artifact.patchArtifact || artifact.logArtifacts.length > 0)
    const stripDigest = <T extends { digest: string, kind: string, name: string, byteLength: number }>(ref: T) =>
      projectOriginReadable ? ref : { kind: ref.kind, name: ref.name, byteLength: ref.byteLength, restricted: true as const }
    return {
      repository: artifact.repository,
      baselineHead: artifact.baselineHead,
      losslessTreeOid: artifact.losslessTreeOid,
      frozenDigest: artifact.frozenDigest,
      files: artifact.files,
      ...(artifact.patchArtifact ? { patchArtifact: stripDigest(artifact.patchArtifact) } : {}),
      logArtifacts: artifact.logArtifacts.map(stripDigest),
      externalLinks: artifact.externalLinks.map(protectedReference),
      ...(hasManaged && !projectOriginReadable ? { artifactsRestricted: true } : {}),
    }
  }
  function legacyReference(value: OldRound) {
    const { url, ...observed } = value
    const { originalUrl, originalRestricted, ...rest } = protectedReference({ ...observed, originalUrl: url })
    return { ...rest, url: originalUrl, originalRestricted }
  }
  return {
    id, specId, projectId, revision, active, goal: currentVersion(round), versions, outcomes, invalidations,
    holds: round.holds ?? [], acceptancePolicy: round.acceptancePolicy,
    bindings: bindings.map(row => ({ ...row, specDigest: versionOf(round, row.goalVersion)?.value.specDigest })),
    conflicts: round.conflicts.map(row => ({ ...row, observed: legacyReference(row.observed),
      ...(row.verified ? { verified: legacyReference(row.verified) } : {}) })),
    decisions: round.decisions,
    reports: round.reports.map(row => ({
      ...row,
      invalidated: !valid(round, row.id),
      invalidatedItems: row.input.evidence.filter(item => !valid(round, row.id, item.item)).map(item => item.item),
      input: {
        ...row.input,
        evidence: row.input.evidence.map(protectedReference),
        ...(row.input.endpoint ? { endpoint: protectedReference(row.input.endpoint) } : {}),
        ...(row.input.deliveryArtifact ? { deliveryArtifact: projectDeliveryArtifact(row.input.deliveryArtifact) } : {}),
      },
    })),
    progress: {
      ...view, acceptance: { ...view.acceptance, pending: waiting.length, toSign }, endpointReport: endpoint?.id,
      items: items.map(({ item, state, passed, returnedHasNewEvidence, decision, itemVersion, evidence }) => ({
        ...item, state, passed, returnedHasNewEvidence, decision, itemVersion,
        evidence: evidence.map(({ reportAt: _at, artifactStamp: _stamp, current: _current, ...entry }) => protectedReference(entry)),
      })),
    },
  }
}

