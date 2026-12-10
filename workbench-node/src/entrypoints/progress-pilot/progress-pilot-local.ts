import { archiveReportProjects, type SpecGovernanceRepository, type Workbench } from '../../contexts/spec-governance/index.js'
import { sha256, WorkbenchError } from '../../protocol.js'
import type { PilotBasis, PilotCompare, PilotEvidence, PilotFacts, PilotItem, PilotProject, PilotStage } from '../../protocol/progress-pilot.js'
import type { ModelRow } from '../../store.js'

export const fingerprint = (value: unknown) => sha256(JSON.stringify(value))
export const row = (value: unknown): ModelRow => value && typeof value === 'object' && !Array.isArray(value)
  ? value as ModelRow : {}
export const rows = (value: unknown) => Array.isArray(value) ? value.map(row) : []
export const str = (value: unknown) => typeof value === 'string' ? value : ''
const strings = (value: unknown) => Array.isArray(value) ? value.filter((part): part is string => typeof part === 'string') : []
export const pilotPath = (source: 'local' | 'team', id: string) =>
  (source === 'team' ? '/specs/team/' : '/specs/') + encodeURIComponent(id)

export function allowedSpec(workbench: Workbench, id: string) {
  const spec = workbench.spec(id)
  if (spec.active !== true || workbench.project(str(spec.projectId)).active !== true) {
    throw new WorkbenchError('NOT_FOUND', '当前无法查阅该规格。', 404)
  }
  return spec
}

export function readLocalPilot(specGovernance: SpecGovernanceRepository, id: string, signal: AbortSignal) {
  return specGovernance.readLocalArchive(id, signal)
}
type Lifecycle = Awaited<ReturnType<typeof readLocalPilot>>

export function localProjectVisible(specGovernance: SpecGovernanceRepository, project: string) {
  return specGovernance.archiveProjectVisible(project)
}

function projects(workbench: Workbench, specGovernance: SpecGovernanceRepository, goal: ModelRow, owner: string): PilotProject[] {
  const participants = rows(goal.participants).filter(item => localProjectVisible(specGovernance, str(item.projectId)))
    .map(item => ({ id: str(item.projectId), label: str(item.label) || str(workbench.project(str(item.projectId)).name), role: str(item.role) }))
  return participants.length ? participants : [{ id: owner, label: str(workbench.project(owner).name) }]
}

function localCitation(visible: (project: string) => boolean, scope: { specId: string; projectId: string; adopted: string; acceptedTargets: Set<string> },
  report: ModelRow, item: string, links: Map<string, { path: string; query?: Record<string, string> }>) {
  if (!report.id || report.specDigest !== scope.adopted || !scope.acceptedTargets.has(str(report.goalVersion))) return []
  const applicable = rows(report.evidence).map((proof, index) => ({ proof, index }))
    .filter(({ proof }) => strings(proof.acceptanceRefs).includes(item) || proof.reference === item && str(proof.replay).trim())
  if (!applicable.length) return []
  if (!archiveReportProjects(report, scope.projectId).every(visible)) return [{ id: fingerprint(['restricted', item]), label: '原凭证权限待核对', state: 'restricted' as const }]
  return applicable.map(({ proof, index }): PilotEvidence => {
    const id = fingerprint([scope.specId, report.id, item, index, proof])
    // Lifecycle references are free text. Only the original record is a verified navigation target.
    links.set(id, { path: pilotPath('local', scope.specId), query: { tab: 'lifecycle', stage: str(report.stage), progressReport: str(report.id) } })
    return { id, label: str(proof.label) || '进展报告中的凭证', at: str(report.recordedAt),
      state: 'available', link: { id, label: '查看原进展报告' } }
  })
}

const localItemState: Record<string, PilotItem['state']> = {
  missing: 'missing', failed: 'failed', rejected: 'failed', passed: 'passed',
  pendingReview: 'review', pendingSignoff: 'awaitingAcceptance',
}

export type LocalPilot = {
  facts: Partial<PilotFacts>; links: Map<string, { path: string; query?: Record<string, string> }>;
  evidence: Map<string, PilotEvidence>; canContinue: boolean;
}

export function localFacts(workbench: Workbench, specGovernance: SpecGovernanceRepository, id: string, spec: ModelRow, read: Lifecycle,
  selected?: PilotBasis): LocalPilot {
  const links: LocalPilot['links'] = new Map()
  const evidence = new Map<string, PilotEvidence>()
  const base: LocalPilot = { facts: {}, links, evidence, canContinue: false }
  const owner = str(spec.projectId)
  if (!read || read.spec.sourceHealth !== 'available' && (!selected || !localProjectVisible(specGovernance, owner))) {
    return { ...base, facts: { state: 'unknown', problem: 'Spec 来源或原生命周期暂时无法核对。' } }
  }

  const progress = row(read.progress)
  const history = read.progressHistory
  const issue = specGovernance.localIssueRound(id, {})
  const selectedIssue = row(issue.summary)
  const remote = row(progress.remoteIssue)
  const issueRound = progress.issueConflict === true ? '' : str(selectedIssue.round || remote.round)
  const issueScope = row(issue.scope)
  const goalByVersion = new Map(rows(history.goals).map(goal => [str(goal.goalVersion), goal]))
  const current = row(progress.goal)
  const roundIds = row(history.roundIds)
  const currentRound = str(progress.roundId || roundIds[str(current.goalVersion)] || current.goalVersion)
  const currentBasis = issueRound ? {
    source: 'issue' as const, original: issueRound, round: issueRound, target: str(current.goalVersion),
    adopted: str(issueScope.adopted || current.specDigest), endpoint: str(row(current.target).label), candidate: [], status: 'unverified',
    revision: str(selectedIssue.revision) || String(read.revision), readAt: new Date().toISOString(),
  } : undefined
  const goal = selected ? row(goalByVersion.get(selected.target)) : current

  if (selected && (!goal.goalVersion || (selected.source === 'local' && str(roundIds[selected.target] || goal.goalVersion) !== selected.round &&
    !(selected.target === current.goalVersion && currentRound === selected.round))
    || (selected.source === 'issue' && !specGovernance.localIssueRound(id, { round: selected.round }).summary))) return base

  if (!selected && currentBasis) {
    const link = { id: 'origin', label: '打开原工单入口' }
    links.set(link.id, { path: pilotPath('local', id), query: { tab: 'lifecycle', round: issueRound } })
    return { ...base, facts: {
      basis: currentBasis, state: 'unknown', original: link,
      problem: '当前记录由主工单承接，本试点暂不支持发起研判，请从原工单入口查阅。',
    } }
  }
  if (!goal.goalVersion) return { ...base, facts: { state: 'unopened' } }

  const roundId = selected?.round ?? currentRound
  const decisions = rows(history.decisions).filter(record => record.stage === 'delivery')
    .sort((left, right) => str(right.recordedAt).localeCompare(str(left.recordedAt)))
  const acceptedCandidate = (version: string, requested?: string[]) => {
    const latest = row(progress.lastDelivery)
    const goal = goalByVersion.get(version) ?? current
    const matching = decisions.filter(record => record.goalVersion === version && record.scope === goal.scope)
    const records = latest.goalVersion === version ? [latest, ...matching.filter(record => record.id !== latest.id)] : matching
    const versions = (requested ? records : records.slice(0, 1)).filter(decision => decision.decision === 'confirm').flatMap(decision => {
      const snapshot = row(specGovernance.readOwnedRecord('lifecycleAcceptedCandidate', str(decision.id)))
      if (snapshot.decisionId !== decision.id) return []
      return rows(snapshot.versions).filter(item => localProjectVisible(specGovernance, str(item.projectId)))
        .map(item => str(item.commit || item.workingTreeDigest)).filter(value => value && (!requested || requested.includes(value)))
    })
    return [...new Set(versions)]
  }
  const adopted = str(goal.specDigest)
  const target = str(goal.goalVersion)
  const currentGoal = !currentBasis && target === current.goalVersion && roundId === currentRound
  const reports = rows(history.reports).filter(report => report.specDigest === adopted)
  const visibility = new Map<string, boolean>()
  const isVisible = (project: string) => {
    if (!visibility.has(project)) visibility.set(project, localProjectVisible(specGovernance, project))
    return visibility.get(project) === true
  }
  const acceptedTargets = new Set([target])
  for (const goalVersion of goalByVersion.keys()) {
    if (roundIds[goalVersion] === roundId && goalByVersion.get(goalVersion)?.specDigest === adopted) acceptedTargets.add(goalVersion)
  }
  const candidate = acceptedCandidate(target, selected?.candidate)
  const basis: PilotBasis = { source: selected?.source ?? 'local', original: id, round: roundId, target, adopted,
    endpoint: str(row(goal.target).label || row(goal.target).kind), candidate, status: currentGoal ? str(progress.status) : 'historical',
    revision: currentGoal ? str(progress.evidenceDigest) || String(read.revision) : target, readAt: new Date().toISOString() }
  const projectList = projects(workbench, specGovernance, goal, owner)
  const reportById = new Map(reports.map(report => [str(report.id), report]))
  const citations = (report: ModelRow, ac: string) => localCitation(isVisible,
    { specId: id, projectId: owner, adopted, acceptedTargets }, report, ac, links)
  const coverage = row(progress.acceptance)
  const applicable = new Map(rows(coverage.items).map(item => [str(item.reference), item]))
  const late = new Set(rows(history.lateReports).map(item => item.reportId))
  const restrictedReports = reports.filter(item => acceptedTargets.has(str(item.goalVersion)) && !late.has(item.id) &&
    item.targetedReview == null && !str(item.id).startsWith('activity:') &&
    ['implementation', 'verification', 'delivery'].includes(str(item.stage)) &&
    !archiveReportProjects(item, owner).every(isVisible))
  const sameMaterial = coverage.adoptedSourceCurrent === true
  const conflict = currentGoal && rows(progress.conflicts).length > 0
  const canContinue = currentGoal && sameMaterial && !conflict && !['canceled', 'done'].includes(str(progress.status))
  const itemList = (version: ModelRow, effective: boolean): PilotItem[] => {
    const rules = Object.keys(row(version.adoptedAcceptance))
    const refs = effective && applicable.size ? [...applicable.keys()] : (rules.length ? rules : strings(version.acceptanceRefs))
      .filter(ac => !rows(version.acceptanceExclusions).some(ex => ex.reference === ac))
    return refs.map(ac => {
      const item = effective ? row(applicable.get(ac)) : {}
      const selectedReports = effective
        ? [...new Set([str(item.reportId), ...strings(item.failureReportIds)])].map(reportId => row(reportById.get(reportId)))
        : reports.filter(report => report.goalVersion === version.goalVersion)
      const evidenceRows = [...new Map([...selectedReports.flatMap(report => citations(report, ac)),
        ...(effective ? restrictedReports.flatMap(report => citations(report, ac)) : [])].map(proof => [proof.id, proof])).values()]
      evidenceRows.filter(proof => proof.state === 'available').forEach(proof => evidence.set(proof.id, proof))
      const assigned = [...new Set([
        ...rows(version.steps).filter(step => strings(step.acceptanceRefs).includes(ac)).map(step => str(step.projectId)),
        ...selectedReports.map(report => str(report.projectId)).filter(Boolean),
      ])].filter(project => projectList.some(entry => entry.id === project))
      const rule = str(row(row(version.adoptedAcceptance)[ac]).rule)
      const state = evidenceRows.some(proof => proof.state === 'restricted') ? 'restricted'
        : effective ? (localItemState[str(item.status)] ?? 'review') : 'review'
      return { id: ac, projects: assigned, state, evidence: evidenceRows, ...(rule && { rule }) }
    })
  }
  const items = itemList(goal, currentGoal && sameMaterial)
  if (selected) {
    for (const item of items) {
      for (const report of reports) {
        for (const proof of citations(report, item.id)) if (proof.state === 'available') evidence.set(proof.id, proof)
      }
    }
  }
  const stages: PilotStage[] = (currentGoal ? rows(progress.stages) : rows(goal.stages))
    .filter(stage => stage.applicable === true).map(stage => ({
      id: str(stage.stage), state: currentGoal ? str(stage.progress) : 'historical',
      ...(stage.validity ? { validity: str(stage.validity) } : {}),
    }))
  const original = { id: 'origin', label: '打开原生命周期' }
  links.set(original.id, { path: pilotPath('local', id), query: { tab: 'lifecycle' } })
  const comparisons: PilotCompare[] = []
  const historicGoals = rows(history.goals)
  const position = historicGoals.findIndex(old => old.goalVersion === target)
  for (const previous of historicGoals.slice(0, Math.max(0, position)).reverse()) {
    const version = str(previous.goalVersion)
    const round = str(roundIds[version] || version)
    if (round === roundId && previous.specDigest === adopted) continue
    const oldLink = { id: fingerprint([id, version, 'adopted']), label: '打开原采用正文' }
    links.set(oldLink.id, { path: pilotPath('local', id), query: { adopted: str(previous.specDigest) } })
    const oldAdopted = str(previous.specDigest)
    const candidateDecision = decisions.find(decision => decision.goalVersion === version)
    const oldCandidate = acceptedCandidate(version)
    const oldReports = rows(history.reports).filter(report => report.goalVersion === version)
    const oldScope = { specId: id, projectId: owner, adopted: oldAdopted, acceptedTargets: new Set([version]) }
    const oldItems = itemList(previous, false).map(item => {
      const citations = oldReports.flatMap(report => localCitation(isVisible, oldScope, report, item.id, links))
      const restricted = citations.find(proof => proof.state === 'restricted')
      return { ...item, state: restricted ? 'restricted' as const : item.state, evidence: restricted ? [restricted] : citations }
    })
    comparisons.push({ basis: { ...basis, round, adopted: str(previous.specDigest), target: version,
      candidate: oldCandidate, status: 'historical', revision: version, readAt: str(previous.createdAt) }, origin: oldLink,
      stages: rows(previous.stages).filter(stage => stage.applicable).map(stage => ({ id: str(stage.stage), state: 'historical' })),
      items: oldItems, problem: candidateDecision?.decision === 'confirm'
        ? '原轮已正式确认交付。下列凭证仅属于其采用范围。' : '旧轮凭证供回看，原交付结论待核对。' })
    break
  }
  const scoped = items.filter(item => item.state !== 'passed')
  const hidden = items.some(item => item.state === 'restricted')
  const covered = currentGoal && sameMaterial && !hidden && Number.isSafeInteger(coverage.total)
  return { ...base, canContinue, facts: {
    state: conflict ? 'conflict' : 'ready',
    basis, projects: projectList, items, stages, original, comparisons,
    coverage: covered ? { passed: Number(coverage.passed), total: Number(coverage.total) } : null,
    problem: currentGoal && !sameMaterial ? '原采用材料或覆盖分母待核对。' : undefined,
    recommendations: [
      ...(scoped.length ? [{ label: '核对尚未具备有效依据的验收项', items: scoped.map(item => item.id),
        projects: [...new Set(scoped.flatMap(item => item.projects))] }] : []),
      ...(str(progress.nextAction) && canContinue && !hidden ? [{ label: str(progress.nextAction), items: scoped.map(item => item.id),
        projects: [...new Set(scoped.flatMap(item => item.projects))] }] : []),
    ],
  } }
}
