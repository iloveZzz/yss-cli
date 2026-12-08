import { isDeepStrictEqual } from 'node:util'
import { archiveAcceptanceId } from '../domain/progress-acceptance-rules.js'
import {
  compareArchiveRecords, type ArchiveDecision, type ArchiveGoal, type ArchiveProof, type ArchiveRecords,
  type ArchiveReport, type ArchiveRule, type ArchiveStage, type ArchiveValidity,
} from '../infrastructure/progress-archive-records.js'
import { ArchivedObservations, matchesArchiveVersion } from './progress-observation.js'

export type ArchiveEvidenceContext = {
  records: ArchiveRecords; owner: string; sourceDigest: string | null;
  sourceRules: Map<string, ArchiveRule>; observations: ArchivedObservations; importedReports: Set<string>;
}

type Version = ArchiveReport['versions'][number]
type EvidenceRecord = { report: ArchiveReport; proof: ArchiveProof }
type Observed = { passed: Map<string, ArchiveReport>; failures: EvidenceRecord[]; resolutions: EvidenceRecord[] }
const acceptanceStage = (stage: ArchiveStage) => ['implementation', 'verification', 'delivery'].includes(stage)
const terminalCandidate = (goal: ArchiveGoal) => ['merged', 'environment'].includes(goal.target.kind)
const resultKind = (proof: ArchiveProof) => ['command', 'test', 'acceptance'].includes(proof.kind)
const hasReplay = (proof: ArchiveProof) => !!proof.replay?.trim()
const distinct = (values: Iterable<string>) => [...new Set(values)].sort()

export function inArchiveRound(records: ArchiveRecords, goal: ArchiveGoal, version: string) {
  return goal.goalVersion === version || (!records.canceled.has(goal.goalVersion) &&
    !!records.roundIds[version] && records.roundIds[version] === records.roundIds[goal.goalVersion])
}

function compatibleGoal(previous: ArchiveGoal, current: ArchiveGoal) {
  const participants = (goal: ArchiveGoal) => distinct(goal.participants.map(value => JSON.stringify([value.projectId, value.role])))
  return previous.scope === current.scope && (previous.target.kind === 'pending' ||
    previous.target.kind === current.target.kind && previous.target.reference === current.target.reference) &&
    isDeepStrictEqual(participants(previous), participants(current))
}

function applicableRules(context: ArchiveEvidenceContext, goal: ArchiveGoal) {
  return goal.adoptedAcceptance ? new Map(Object.entries(goal.adoptedAcceptance)) :
    context.sourceDigest === goal.specDigest ? context.sourceRules : undefined
}

function sameRule(context: ArchiveEvidenceContext, previous: ArchiveGoal, goal: ArchiveGoal, reference: string) {
  if (previous.specDigest === goal.specDigest) return true
  const old = applicableRules(context, previous)?.get(reference)
  const current = applicableRules(context, goal)?.get(reference)
  return !!old && isDeepStrictEqual(old, current)
}

function conditions(context: ArchiveEvidenceContext, goal: ArchiveGoal, reference: string) {
  const steps = goal.steps.filter(step => step.stage === 'verification' && step.acceptanceRefs.includes(reference))
  const projects = steps.length ? steps.map(step => step.projectId ?? context.owner) :
    goal.participants.filter(item => item.role !== 'spec').map(item => item.projectId)
  return [distinct(projects.length ? projects : [context.owner]), distinct(steps.flatMap(step => step.dependsOn))]
}

function sameConditions(context: ArchiveEvidenceContext, previous: ArchiveGoal, goal: ArchiveGoal, reference: string) {
  return compatibleGoal(previous, goal) && sameRule(context, previous, goal, reference) &&
    previous.acceptanceSignoffs.includes(reference) === goal.acceptanceSignoffs.includes(reference) &&
    isDeepStrictEqual(conditions(context, previous, reference), conditions(context, goal, reference))
}

function requiredProjects(context: ArchiveEvidenceContext, goal: ArchiveGoal, report: ArchiveReport) {
  const projects = new Set<string>()
  if (report.projectId) projects.add(report.projectId)
  if (!report.projectId || report.stage === 'delivery' && terminalCandidate(goal)) {
    for (const person of goal.participants) if (person.role !== 'spec') projects.add(person.projectId)
  }
  if (report.stage === 'verification' && report.role === 'integration') {
    for (const person of goal.participants) if (person.role === 'backend' || person.role === 'frontend') projects.add(person.projectId)
  }
  if (!projects.size) projects.add(context.owner)
  return projects
}

function needsExactVersion(goal: ArchiveGoal, report: ArchiveReport) {
  return report.role === 'integration' || report.evidence.some(item => item.kind === 'merge' || item.kind === 'environment') ||
    terminalCandidate(goal) && (report.stage === 'verification' || report.stage === 'delivery')
}

function observedScope(report: ArchiveReport, project: string) {
  const input = report.inputPaths.find(item => item.projectId === project)
  const checked = report.checkedInputs.find(item => item.projectId === project)
  return input && checked && input.observedDigest === checked.digest ? { paths: input.paths, digest: checked.digest } : undefined
}

function scopedValidity(context: ArchiveEvidenceContext, report: ArchiveReport, project: string): ArchiveValidity {
  const saved = observedScope(report, project)
  if (!saved) return 'unverified'
  const current = context.observations.scope(project, saved.paths)
  return !current ? 'unverified' : [current.legacy, current.portable].includes(saved.digest) ? 'current' : 'needsSync'
}

async function engineeringValidity(context: ArchiveEvidenceContext, report: ArchiveReport, project: string, exact: boolean): Promise<ArchiveValidity> {
  const reported = report.versions.find(item => item.projectId === project)
  if (!reported) return 'unverified'
  const scoped = report.inputPaths.some(item => item.projectId === project)
  if (scoped && !exact) return scopedValidity(context, report, project)
  const actual = await context.observations.version(project)
  if (!actual) return 'unverified'
  if (!matchesArchiveVersion(reported, actual)) return 'needsSync'
  return scoped ? scopedValidity(context, report, project) : 'current'
}

export function mergeArchiveValidity(values: ArchiveValidity[]): ArchiveValidity {
  if (values.includes('needsSync')) return 'needsSync'
  if (values.includes('needsReview')) return 'needsReview'
  return !values.length || values.includes('unverified') ? 'unverified' : 'current'
}

function sameCheckedScope(old: ArchiveReport, next: ArchiveReport, project: string) {
  const previous = observedScope(old, project)
  const current = observedScope(next, project)
  return !!previous && !!current && previous.digest === current.digest &&
    isDeepStrictEqual(distinct(previous.paths), distinct(current.paths))
}

function equivalentVersion(old: Version, next: Version) {
  return isDeepStrictEqual(old, next) ||
    (!!old.commit && !!old.workingTreeDigest && matchesArchiveVersion(next, { commit: old.commit, workingTreeDigest: old.workingTreeDigest })) ||
    (!!next.commit && !!next.workingTreeDigest && matchesArchiveVersion(old, { commit: next.commit, workingTreeDigest: next.workingTreeDigest }))
}

const referencedIds = (report: ArchiveReport) => report.evidence.filter(item => item.kind === 'other' && item.reference.startsWith('report:'))
  .map(item => item.reference.slice('report:'.length))
const covers = (report: ArchiveReport, reference: string) => report.scopeRefs.includes(reference) || report.evidence.some(item =>
  item.outcome === 'passed' && (item.reference === reference || item.acceptanceRefs.includes(reference)))

export function failedStageResult(report: ArchiveReport, goal: ArchiveGoal) {
  if (!['done', 'skipped'].includes(report.progress)) return false
  if (report.evidence.some(item => item.outcome === 'failed')) return true
  if (report.stage !== 'delivery') return false
  if (goal.target.kind === 'pending') return true
  if (!terminalCandidate(goal)) return false
  if (report.progress === 'skipped') return true
  const kind = goal.target.kind === 'merged' ? 'merge' : 'environment'
  const results = report.evidence.filter(item => item.kind === kind && item.outcome === 'passed')
  const ref = goal.target.reference
  return !!ref && results.length > 0 && !results.some(item => item.reference === ref) &&
    !(kind === 'merge' && report.id.startsWith('remote:') && report.scopeRefs.includes(ref))
}

function referencedReports(context: ArchiveEvidenceContext, current: ArchiveGoal, report: ArchiveReport) {
  const originals: ArchiveReport[] = []
  let exact = false
  for (const id of referencedIds(report)) {
    const old = context.records.reports.find(entry => entry.id === id && entry.goalVersion !== report.goalVersion && !entry.id.startsWith('activity:'))
    const oldGoal = context.records.goals.find(item => item.goalVersion === old?.goalVersion)
    if (!old || !oldGoal || old.stage !== report.stage || old.role !== report.role ||
        (old.projectId ?? context.owner) !== (report.projectId ?? context.owner) || (!report.projectId !== !old.projectId && report.role !== 'spec') ||
        old.progress !== 'done' || old.validity !== 'current' || failedStageResult(old, oldGoal) || referencedIds(old).length) return
    const projects = requiredProjects(context, current, report)
    if (acceptanceStage(report.stage) && [...projects].some(project => !report.versions.some(version => version.projectId === project))) return
    if (old.specDigest !== report.specDigest && !sameCheckedScope(old, report, context.owner)) return
    const sameCandidate = needsExactVersion(oldGoal, old) || needsExactVersion(current, report)
    exact ||= sameCandidate
    if (sameCandidate && (oldGoal.target.kind !== current.target.kind || oldGoal.target.reference !== current.target.reference ||
        old.versions.length !== report.versions.length)) return
    if (old.versions.some(entry => !report.versions.some(version => version.projectId === entry.projectId)) ||
        report.versions.some(version => !old.versions.some(entry => entry.projectId === version.projectId &&
          entry.commit === version.commit && equivalentVersion(entry, version)) && (sameCandidate || !sameCheckedScope(old, report, version.projectId))) ||
        old.inputPaths.some(item => !sameCheckedScope(old, report, item.projectId))) return
    if (oldGoal.scope !== current.scope && !report.scopeRefs.length) return
    originals.push(old)
  }
  if (exact && report.evidence.some(item => ['merge', 'environment'].includes(item.kind) && item.outcome === 'passed' &&
      !originals.some(old => old.evidence.some(evidence => evidence.kind === item.kind && evidence.reference === item.reference && evidence.outcome === 'passed')))) return
  const acceptance = current.acceptanceRefs.filter(id => covers(report, id))
  if (originals.length && ((acceptanceStage(report.stage) && current.acceptanceRefs.length && !acceptance.length) ||
      [...report.scopeRefs, ...acceptance].some(id => !originals.some(old => covers(old, id))))) return
  return { originals, exact }
}

const staleValidity = (stage: ArchiveStage): ArchiveValidity =>
  ['handoff', 'implementation', 'verification', 'delivery'].includes(stage) ? 'needsSync' : 'needsReview'

export async function archiveReportValidity(context: ArchiveEvidenceContext, goal: ArchiveGoal, report: ArchiveReport, stageOutcome = true): Promise<ArchiveValidity> {
  if (context.records.late.has(report.id)) return 'unverified'
  if (report.goalVersion !== goal.goalVersion) {
    const previous = context.records.goals.find(value => value.goalVersion === report.goalVersion)
    if (!previous || report.stage === 'delivery' || previous.target.kind !== 'pending' ||
        !inArchiveRound(context.records, goal, previous.goalVersion) || !compatibleGoal(previous, goal)) return staleValidity(report.stage)
  }
  if (report.specDigest !== goal.specDigest) return staleValidity(report.stage)
  if (report.validity !== 'current') return report.validity
  if (report.goalVersion === goal.goalVersion && report.versions.length && context.importedReports.has(report.id)) {
    const exact = needsExactVersion(goal, report)
    const shared = mergeArchiveValidity(await Promise.all(report.versions.map(item => engineeringValidity(context, report, item.projectId, exact))))
    if (shared !== 'current') return shared === 'needsSync' ? staleValidity(report.stage) : shared
  }
  const reuse = referencedReports(context, goal, report)
  if (!reuse || report.progress === 'unmarked') return 'unverified'
  if (context.sourceDigest !== report.specDigest) {
    const status = scopedValidity(context, report, context.owner)
    if (!context.sourceDigest || status !== 'current') return status === 'needsSync' ? staleValidity(report.stage) : 'unverified'
  }
  if (stageOutcome && failedStageResult(report, goal)) return 'needsReview'
  if (report.versions.length && (reuse.originals.length || report.progress === 'done' && acceptanceStage(report.stage))) {
    const exact = reuse.originals.length ? reuse.exact : needsExactVersion(goal, report)
    return mergeArchiveValidity(await Promise.all(report.versions.map(item => engineeringValidity(context, report, item.projectId, exact))))
  }
  return 'current'
}

function webResult(reference: string) {
  const url = URL.parse(reference)
  return !!url && ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password
}

function proofRefs(context: ArchiveEvidenceContext, report: ArchiveReport, proof: ArchiveProof) {
  if (hasReplay(proof)) return new Set([proof.reference, ...proof.acceptanceRefs])
  const available = webResult(proof.reference) || report.checkedEvidence.includes(proof.reference) &&
    context.observations.hasResultFile(report.projectId ?? context.owner, proof.reference)
  return new Set(available ? proof.acceptanceRefs : [])
}

function reportGoal(context: ArchiveEvidenceContext, current: ArchiveGoal, report: ArchiveReport) {
  if (!acceptanceStage(report.stage) || report.targetedReview != null || report.id.startsWith('activity:') ||
      context.records.late.has(report.id) || report.validity !== 'current' || !inArchiveRound(context.records, current, report.goalVersion)) return
  return context.records.goals.find(goal => goal.goalVersion === report.goalVersion && goal.specDigest === report.specDigest && compatibleGoal(goal, current))
}

async function isResolved(context: ArchiveEvidenceContext, observed: Observed, failure: EvidenceRecord): Promise<boolean> {
  for (const candidate of observed.resolutions) {
    if (compareArchiveRecords(candidate.report, failure.report) <= 0) continue
    for (const resolution of candidate.proof.resolvesFailures) {
      if (resolution.reportId !== failure.report.id) continue
      if (resolution.disposition === 'inapplicable') return true
      const proof = candidate.proof
      const old = failure.proof
      if (proof.outcome !== 'passed' || !hasReplay(proof) ||
          (old.replay !== proof.replay && (hasReplay(old) || old.reference !== proof.reference))) continue
      const changed = failure.report.versions.some(version => candidate.report.versions.some(next =>
        version.projectId === next.projectId && !equivalentVersion(version, next)))
      const original = failure.report.versions
      if (!changed || !original.length) continue
      const back = await Promise.all(original.map(async version => matchesArchiveVersion(version, await context.observations.version(version.projectId))))
      if (back.some(value => !value)) return true
    }
  }
  return false
}

function latestDecisions(context: ArchiveEvidenceContext, current: ArchiveGoal, reference: string) {
  let currentDecision: ArchiveDecision | undefined
  let oldDecision: ArchiveDecision | undefined
  for (const decision of context.records.decisions) {
    if (decision.origin !== 'manual' || decision.stage !== 'verification' || !decision.acceptanceRefs.includes(reference) ||
        !inArchiveRound(context.records, current, decision.goalVersion)) continue
    const old = context.records.goals.find(goal => goal.goalVersion === decision.goalVersion)
    if (!old) continue
    oldDecision = decision
    if (sameConditions(context, old, current, reference)) currentDecision = decision
  }
  return { currentDecision, oldDecision }
}

export async function archiveCoverage(context: ArchiveEvidenceContext, current: ArchiveGoal) {
  if (current.target.kind === 'handoff' || (!terminalCandidate(current) && !current.acceptanceRefs.length &&
      !current.stages.some(step => step.applicable && ['implementation', 'verification'].includes(step.stage)))) return
  const rules = applicableRules(context, current)
  const refs = rules?.size ? [...rules.keys()].sort() : distinct([...current.acceptanceRefs,
    ...current.steps.filter(item => acceptanceStage(item.stage)).flatMap(item => item.acceptanceRefs)]
    .filter(ref => !ref.includes('://') && !ref.startsWith('step:') && !ref.startsWith('report:')))
  const observed = new Map<string, Observed>(refs.filter(ref => !current.acceptanceExclusions.some(item => item.reference === ref))
    .map(ref => [ref, { passed: new Map(), failures: [], resolutions: [] }]))
  const material = context.sourceDigest === current.specDigest
  const projects = new Set(current.participants.filter(item => item.role !== 'spec').map(item => item.projectId))
  for (const report of context.records.reports) {
    const bound = reportGoal(context, current, report)
    if (!bound || report.progress === 'unmarked') continue
    const evidence = report.evidence.filter(resultKind)
    const reuse = referencedReports(context, bound, report)
    if (!evidence.length && !reuse?.originals.length) continue
    const required = requiredProjects(context, current, report)
    const exact = needsExactVersion(current, report)
    const verified = (await Promise.all([...required].map(project => engineeringValidity(context, report, project, exact))))
      .every(status => status === 'current')
    const staged = await archiveReportValidity(context, bound, report, false) === 'current'
    const qualifies = (verified && staged) || (!material && report.observedCandidate) ||
      (verified && material && report.specDigest !== current.specDigest && !exact && report.inputPaths.length === required.size)
    const coversRef = (ref: string) => {
      const steps = current.steps.filter(step => step.stage === 'verification' && step.acceptanceRefs.includes(ref))
      return steps.length ? steps.every(step => required.has(step.projectId ?? context.owner))
        : projects.size < 2 || [...projects].every(project => required.has(project))
    }
    for (const proof of evidence) {
      for (const ref of proofRefs(context, report, proof)) {
        const item = observed.get(ref)
        if (!item || !sameRule(context, bound, current, ref)) continue
        if (proof.outcome === 'passed' && qualifies && coversRef(ref)) item.passed.set(report.id, report)
        if (proof.outcome === 'failed' && (verified || report.observedCandidate)) item.failures.push({ report, proof })
        if (proof.resolvesFailures.length && (qualifies || report.observedCandidate) && coversRef(ref)) item.resolutions.push({ report, proof })
      }
    }
    if (verified && reuse) for (const old of reuse.originals) {
      const oldGoal = context.records.goals.find(value => value.goalVersion === old.goalVersion)
      if (!oldGoal) continue
      const failures = context.records.reports.filter(item => reportGoal(context, oldGoal, item))
      for (const proof of old.evidence.filter(item => resultKind(item) && item.outcome === 'passed')) {
        for (const ref of proofRefs(context, old, proof)) {
          if (!covers(report, ref) || !coversRef(ref) || !sameRule(context, oldGoal, current, ref) || failures.some(item =>
            item.evidence.some(check => resultKind(check) && check.outcome === 'failed' && proofRefs(context, item, check).has(ref)))) continue
          observed.get(ref)?.passed.set(report.id, report)
        }
      }
    }
  }
  const items = await Promise.all([...observed].map(async ([reference, item]) => {
    const failures = (await Promise.all(item.failures.map(async entry => await isResolved(context, item, entry) ? undefined : entry.report)))
      .filter((value): value is ArchiveReport => !!value).sort(compareArchiveRecords)
    const failed = failures.at(-1)
    const passed = [...item.passed.values()].sort(compareArchiveRecords).at(-1)
    const { currentDecision, oldDecision } = latestDecisions(context, current, reference)
    const rejected = (currentDecision ?? oldDecision)?.decision === 'reject'
    const signed = currentDecision?.decision === 'confirm' && item.passed.has(currentDecision.signedReports[reference] ?? '')
    const signoff = current.acceptanceSignoffs.includes(reference) ||
      ((material && context.sourceRules.get(reference)) || rules?.get(reference))?.signoff
    const fresh = context.records.goals.find(goal => goal.goalVersion === passed?.goalVersion)
    const observation = rejected ? (!failed && (currentDecision || fresh && sameConditions(context, fresh, current, reference)) ? passed : undefined)
      : failed ?? passed
    const status = rejected ? (currentDecision ? 'rejected' : 'pendingReview') : failed ? 'failed'
      : passed ? (signoff && !signed ? 'pendingSignoff' : 'passed') : 'missing'
    return { reference, status, reportId: observation?.id, failureReportIds: failures.map(item => item.id) }
  }))
  return { adoptedSourceCurrent: material, items, passed: items.filter(item => item.status === 'passed').length,
    total: rules && refs.length ? items.length : null }
}
