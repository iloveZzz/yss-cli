import { lifecycleStages } from '../../../../protocol.js'
import { WorkbenchError } from '../../../../protocol.js'
import {
  conflict, fingerprint, type DecisionInput, type DeliveryArtifact, type Goal, type OldRound, type ReportInput, type TeamAction,
} from '../../domain/team-protocol.js'
import { MAX_MANAGED_LOG_BYTES, MAX_MANAGED_PATCH_BYTES } from '../../../../kernel/security/sanitize.js'

type Entry = { id: string, actor: string, at: string, delegatedBy?: string }
type Version = Entry & { version: string, value: Goal, reason: string }
type Report = Entry & { input: ReportInput, attribution: 'current' | 'late' | 'observation' }
type Decision = Entry & { input: DecisionInput, condition: string, rule: string, evidence: string[] }
type Legacy = Entry & {
  observed: OldRound, state: 'pending' | 'redirected' | 'resolved',
  verified?: OldRound, reason?: string, source?: string,
}
type Binding = Entry & Pick<Extract<TeamAction, { kind: 'bindWork' }>, 'step' | 'goalVersion' | 'candidate' | 'source'>
type Invalidation = Entry & { reportId: string, item?: string, reason: string, source: string }
type Outcome = Entry & {
  kind: 'closed' | 'cancelled' | 'corrected' | 'restored',
  method?: 'automatic' | 'authorized', reason: string, source?: string, endpointReport?: string,
}
export type Round = {
  id: string, specId: string, projectId: string, revision: number, active: boolean,
  versions: Version[], reports: Report[], decisions: Decision[], conflicts: Legacy[],
  bindings: Binding[], invalidations: Invalidation[], outcomes: Outcome[],
}
export const currentVersion = (round: Round) => round.versions.at(-1)!
const covers = (old: OldRound, item?: string, step?: string) =>
  old.coverage !== 'selected' || (!!item && old.items.includes(item)) || (!!step && old.steps.includes(step))
const itemsIn = (goal: Goal) => goal.items.filter(item => !goal.exclusions.some(exclusion => exclusion.id === item.id))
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

function verification(round: Round, item: Goal['items'][number]) {
  const version = currentVersion(round)
  const condition = itemCondition(version, item.id)
  const rule = itemRule(version, item.id)
  const evidence = round.reports.flatMap(report => {
    if (report.attribution !== 'current' || report.input.step !== item.step || !valid(round, report.id, item.id) ||
      condition !== itemCondition(versionOf(round, report.input.goalVersion), item.id)) return []
    const artifact = report.input.deliveryArtifact
    const artifactStamp = artifact
      ? [artifact.frozenDigest, artifact.losslessTreeOid, artifact.patchArtifact?.digest ?? null, artifact.logArtifacts.map(row => row.digest)]
      : null
    return report.input.evidence.filter(entry => entry.item === item.id && entry.kind === item.evidenceKind)
      .map(entry => ({ reportId: report.id, reportAt: report.at, artifactStamp, ...entry }))
  })
  const failures = new Set<string>()
  for (const row of evidence) {
    if (row.result === 'fail') failures.add(row.reportId)
    else for (const corrected of row.resolves) failures.delete(corrected)
  }

  const passes = evidence.filter(entry => entry.result === 'pass')
  const latest = round.decisions.findLast(entry => entry.input.item === item.id)
  const returned = latest?.input.decision === 'return' && latest.rule === rule
  const returnedHasNewEvidence = Boolean(returned && latest && passes.some(entry => entry.reportAt > latest.at))
  const accepted = latest?.input.decision === 'accept' && latest.condition === condition &&
    latest.evidence.length > 0 && latest.evidence.every(id => passes.some(entry => entry.reportId === id))
  const sufficient = () => passes.length > 0 && !failures.size && (!item.originalRequired ||
    passes.some(value => Boolean(value.originalUrl) || (value.managedArtifacts?.length ?? 0) > 0))
  const passed = !returned && sufficient() && (!item.manual || accepted)
  const state = pending(round, item.id, item.step) ? 'ownershipPending'
    : returned ? 'returned'
      : failures.size ? 'failed'
        : passed ? 'passed'
          : latest?.input.decision === 'accept' && !accepted ? 'review'
            : sufficient() ? 'awaitingAcceptance' : 'missing'
  return {
    item, state, passed, returnedHasNewEvidence, decision: latest, condition, rule, evidence, passes, sufficient: sufficient(),
    itemVersion: fingerprint([version.version, latest?.id, evidence, round.invalidations.filter(entry =>
      entry.item === item.id || evidence.some(row => row.reportId === entry.reportId)),
    round.conflicts.filter(entry => covers(entry.observed, item.id, item.step)).map(entry => [entry.id, entry.state])]),
  }
}

function progress(round: Round) {
  const version = currentVersion(round)
  const items = itemsIn(version.value).map(item => verification(round, item))
  const required = items.filter(row => row.item.required)
  const steps = version.value.steps.map(step => {
    const report = round.reports.findLast(row => row.attribution === 'current' &&
      row.input.step === step.id && valid(round, row.id) &&
      stepCondition(versionOf(round, row.input.goalVersion), step.id) === stepCondition(version, step.id))
    return { ...step, state: pending(round, undefined, step.id) ? 'ownershipPending' : report?.input.state ?? 'todo',
      lastReport: report?.id, next: report?.input.next }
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
    stepCondition(versionOf(round, row.input.goalVersion), row.input.step) === stepCondition(version, row.input.step) &&
    !pending(round, undefined, row.input.step) &&
    row.input.endpoint?.kind === target.kind && (!target.reference || row.input.endpoint.reference === target.reference))
  const ownership = required.some(row => row.state === 'ownershipPending') ||
    steps.some(step => step.required && step.state === 'ownershipPending')
  const canClose = !ownership && !!endpoint && required.every(row => row.passed) &&
    steps.every(step => step.state !== 'blocked' && (!step.required || step.state === 'done')) &&
    !items.some(row => row.state === 'returned')
  const outcome = round.outcomes.at(-1)
  const status = !round.active
    ? outcome?.kind === 'closed' ? 'done' : outcome?.kind === 'cancelled' ? 'cancelled' : 'blocked'
    : ownership || steps.some(step => step.state === 'blocked') || items.some(row => ['returned', 'failed'].includes(row.state))
      ? 'blocked' : round.reports.some(report => report.attribution === 'current') ? 'doing' : 'todo'
  const blockers = [
    ...(ownership ? ['有适用验收项或步骤归属待核对。'] : []),
    ...steps.filter(step => step.state === 'blocked').map(step => step.id + ' 阻塞'),
    ...required.filter(row => !row.passed).map(row => row.item.id + ' 尚无当前有效通过结果'),
    ...items.filter(row => !row.item.required && row.state === 'returned').map(row => row.item.id + ' 待复核退回'),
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
    versions: [{ ...entry, version: entry.id, value: goal, reason: '开轮采用' }],
    reports: [], decisions: [], conflicts: [], bindings: [], invalidations: [], outcomes: [],
  }
}

function verifyReport(round: Round, input: ReportInput, entry: Entry) {
  const version = versionOf(round, input.goalVersion)
  const step = stepOf(version, input.step)
  const binding = round.bindings.find(row => row.id === input.bindingId)
  const attributed = binding && binding.actor === entry.actor && binding.goalVersion === input.goalVersion &&
    binding.candidate === input.candidate && binding.step === input.step
  if (input.bindingId && !attributed) conflict('无法将结果核对为该账号的原在途作业。')
  if (!step || !version || input.candidate !== version.value.candidate) conflict('报告所用候选、步骤或目标版本不适用。')
  if (round.active && input.goalVersion !== currentVersion(round).version) conflict('目标版本已变化。原报告保留待核对。')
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
    return attributed ? 'late' : 'observation'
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
  if (pending(round, undefined, input.step) ||
    (input.evidence.length ? input.evidence.some(row => pending(round, row.item, input.step))
      : items.length > 0 && items.every(item => pending(round, item.id, input.step)))) {
    conflict('该范围归属待核对。独立范围可单独上报。')
  }
  for (const evidence of input.evidence) {
    const item = items.find(row => row.id === evidence.item)!
    const observations = verification(round, item).evidence
    if (evidence.resolves.some(id => !observations.some(row => row.reportId === id && row.result === 'fail'))) {
      conflict('复验引用的反例不属于当前验收条件。')
    }
  }
  if (input.endpoint && (input.endpoint.kind !== version.value.target.kind ||
    (version.value.target.reference && input.endpoint.reference !== version.value.target.reference) ||
    (['merge', 'environment'].includes(input.endpoint.kind) && !input.endpoint.originalUrl))) {
    conflict('终点证据须对应本轮约定的实际分支或环境，并附可核对原件。')
  }
  return 'current'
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

export function applyRound(
  round: Round,
  action: Exclude<TeamAction, { kind: 'grant' | 'open' | 'alias' }>,
  entry: Entry,
  latest: boolean,
  originalReadable: (origin?: string) => boolean,
): void {
  const version = currentVersion(round)
  if (action.kind !== 'report' && action.goalVersion !== version.version) conflict('目标版本已变化，请重新核对。')
  if ('revision' in action && action.revision !== round.revision) conflict('团队修订已经更新，请保留输入并重新核对。')
  if (!round.active && !['report', 'restore', 'invalidate'].includes(action.kind)) conflict('此团队轮已经结束。')
  switch (action.kind) {
    case 'goal': {
      for (const row of round.conflicts.filter(row => row.state !== 'resolved')) {
        const covered = row.verified ?? row.observed
        const oldKeys = new Set(itemsIn(version.value).filter(item => covers(covered, item.id, item.step)).map(item => item.id))
        const oldSteps = new Set(version.value.steps.filter(step => covers(covered, undefined, step.id)).map(step => step.id))
        if (itemsIn(action.goal).some(item => covers(covered, item.id, item.step) && !oldKeys.has(item.id)) ||
          action.goal.steps.some(step => covers(covered, undefined, step.id) && !oldSteps.has(step.id))) {
          conflict('新增范围仍有旧轮归属待核对。')
        }
      }
      round.versions.push({ ...entry, version: entry.id, value: action.goal, reason: action.reason })
      break
    }
    case 'bindWork': {
      const step = stepOf(version, action.step)
      if (!step || action.candidate !== version.value.candidate || pending(round, undefined, action.step)) {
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
      round.reports.push({ ...entry, input: action, attribution: verifyReport(round, action, entry) })
      break
    case 'decision': {
      const item = itemsIn(version.value).find(item => item.id === action.item)
      if (!item || pending(round, item.id, item.step)) conflict('该验收项不适用或归属待核对。')
      const status = verification(round, item)
      if (action.itemVersion !== status.itemVersion) conflict('该项依据或决定已变化，请重新核对。')
      const accepted = status.passes.filter(row => !item.originalRequired || (
        action.checkedOriginals.includes(row.reportId) && (
          (!!row.originalUrl && originalReadable(row.originProjectId)) ||
          ((row.managedArtifacts?.length ?? 0) > 0 && originalReadable(round.projectId))
        )
      ))
      if (action.decision === 'accept' && (!status.sufficient || !accepted.length)) {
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
      const report = round.reports.find(row => row.id === action.reportId && row.attribution === 'current')
      if (!report || (action.item && !report.input.evidence.some(row => row.item === action.item))) {
        conflict('找不到该轮次中适用的原证据。')
      }
      const outcome = round.outcomes.at(-1)
      if (outcome?.kind === 'closed' && (outcome.method !== 'automatic' || round.decisions.some(decision =>
        decision.input.decision === 'accept' && decision.evidence.includes(action.reportId) &&
        (!action.item || decision.input.item === action.item)))) {
        conflict('本轮已完成人工验收，原结论须保留。')
      }
      round.invalidations.push({ ...entry, reportId: action.reportId, item: action.item, reason: action.reason, source: action.source })
      if (outcome?.kind === 'closed' && !progress(round).canClose) {
        round.outcomes.push({ ...entry, kind: 'corrected', reason: action.reason, source: action.source })
      }
      break
    }
    case 'restore':
      if (!latest || round.active || round.outcomes.at(-1)?.kind !== 'corrected') conflict('轮次已变化或无可恢复的自动结案。')
      round.active = true
      round.outcomes.push({ ...entry, kind: 'restored', reason: action.reason, source: action.source })
      break
  }
  if (round.active && currentVersion(round).value.autoClose &&
    (action.kind === 'report' || action.kind === 'decision') && progress(round).canClose) {
    round.active = false
    round.outcomes.push({ ...entry, kind: 'closed', method: 'automatic', reason: 'YSS 自动核实',
      endpointReport: progress(round).endpoint?.id })
  }
  round.revision++
}

export function roundView(round: Round, readable: (projectId?: string) => boolean) {
  const { id, specId, projectId, revision, active, versions, outcomes, bindings, invalidations } = round
  const { items, endpoint, ...view } = progress(round)
  const projectOriginReadable = readable(round.projectId)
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
    id, specId, projectId, revision, active, goal: currentVersion(round), versions, outcomes, bindings, invalidations,
    conflicts: round.conflicts.map(row => ({ ...row, observed: legacyReference(row.observed),
      ...(row.verified ? { verified: legacyReference(row.verified) } : {}) })),
    decisions: round.decisions,
    reports: round.reports.map(row => ({
      ...row,
      invalidated: !valid(round, row.id),
      input: {
        ...row.input,
        evidence: row.input.evidence.map(protectedReference),
        ...(row.input.endpoint ? { endpoint: protectedReference(row.input.endpoint) } : {}),
        ...(row.input.deliveryArtifact ? { deliveryArtifact: projectDeliveryArtifact(row.input.deliveryArtifact) } : {}),
      },
    })),
    progress: { ...view, endpointReport: endpoint?.id, items: items.map(({ item, state, passed, returnedHasNewEvidence, decision, itemVersion, evidence }) => ({
      ...item, state, passed, returnedHasNewEvidence, decision, itemVersion,
      evidence: evidence.map(({ reportAt: _at, artifactStamp: _stamp, ...entry }) => protectedReference(entry)),
    })) },
  }
}

