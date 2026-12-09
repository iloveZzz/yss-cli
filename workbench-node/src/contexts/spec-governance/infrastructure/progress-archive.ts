import { archiveAcceptanceRules } from '../domain/progress-acceptance-rules.js'
import { archiveCoverage, archiveReportValidity, inArchiveRound, mergeArchiveValidity, type ArchiveEvidenceContext } from '../application/progress-archive-evidence.js'
import { archiveReportProjects, compareArchiveRecords, readArchiveRecords, type ArchiveDecision, type ArchiveGoal, type ArchiveOverride,
  type ArchiveProgress, type ArchiveRecords, type ArchiveReport, type ArchiveStage, type ArchiveValidity } from './progress-archive-records.js'
import { ArchivedObservations } from '../application/progress-observation.js'
import { digest, lifecycleStages, sha256 } from '../../../protocol.js'
import { getRoot, type Workbench } from './workbench.js'

type SpecView = ReturnType<Workbench['specView']>
type StageProgress = {
  progress: ArchiveProgress; validity: ArchiveValidity; nextAction: string;
  override?: ArchiveOverride; conflict?: string;
}
type StageView = StageProgress & {
  stage: ArchiveStage; applicable: boolean; participants: StageProgress[];
  confirmationRequired: boolean; decision?: ArchiveDecision;
}

const completeProgress = (value: ArchiveProgress) => value === 'done' || value === 'skipped'
const complete = (stage: StageView) => completeProgress(stage.progress) && stage.validity === 'current' &&
  (!stage.confirmationRequired || stage.decision?.decision === 'confirm') &&
  stage.participants.every(item => completeProgress(item.progress) && item.validity === 'current')
const progressLabel = { unmarked: '未标注', todo: '待办', doing: '进行中', blocked: '阻塞', done: '完成', skipped: '跳过' }

function aggregateProgress(values: ArchiveProgress[]): ArchiveProgress {
  if (values.includes('doing')) return 'doing'
  if (values.includes('blocked')) return 'blocked'
  if (values.length && values.every(completeProgress)) return values.includes('done') ? 'done' : 'skipped'
  if (values.some(completeProgress)) return 'doing'
  return values.includes('todo') ? 'todo' : 'unmarked'
}

function participantsFor(goal: ArchiveGoal, stage: ArchiveStage) {
  if (stage === 'handoff' || stage === 'implementation') return goal.participants.filter(item => item.role === 'backend' || item.role === 'frontend')
  return stage === 'verification' ? goal.participants.filter(item => item.role !== 'spec') : []
}

const remoteUnscoped = (report: ArchiveReport) => report.id.startsWith('remote:') && report.validity === 'current' &&
  completeProgress(report.progress) && !report.checkedInputs.length
const localScoped = (report: ArchiveReport) => !report.id.startsWith('remote:') && report.checkedInputs.length > 0

function stageReport(records: ArchiveRecords, goal: ArchiveGoal, stage: ArchiveStage, project: string | null, role: ArchiveReport['role']) {
  const participantStage = role === 'spec' && (stage === 'implementation' || stage === 'verification') && participantsFor(goal, stage).length > 0
  const reports = records.reports.filter(item => item.stage === stage && item.role === role && item.projectId === project &&
    item.targetedReview == null && !item.id.startsWith('activity:') && !records.late.has(item.id) &&
    !(participantStage && item.id.startsWith('remote:')) && inArchiveRound(records, goal, item.goalVersion))
  const current = reports.filter(item => item.goalVersion === goal.goalVersion)
  const local = current.filter(item => !item.id.startsWith('remote:')).at(-1)
  return (local && localScoped(local) ? current.filter(item => !remoteUnscoped(item)) : current).at(-1) ?? reports.at(-1)
}

function mainReport(context: ArchiveEvidenceContext, goal: ArchiveGoal, stage: ArchiveStage) {
  const reports = [stageReport(context.records, goal, stage, null, 'spec'), stageReport(context.records, goal, stage, context.owner, 'spec')]
    .filter((item): item is ArchiveReport => !!item)
  const current = (item: ArchiveReport) => Number(item.goalVersion === goal.goalVersion)
  const scoped = reports.some(item => current(item) && localScoped(item))
  return reports.filter(item => !scoped || !remoteUnscoped(item))
    .sort((a, b) => current(a) - current(b) || compareArchiveRecords(a, b)).at(-1)
}

function applyOverride(context: ArchiveEvidenceContext, goal: ArchiveGoal, stage: ArchiveStage, project: string | null, view: StageProgress) {
  const override = context.records.overrides.findLast(item => item.goalVersion === goal.goalVersion && item.stage === stage &&
    item.projectId === project && item.clearedAt == null)
  if (!override) return
  view.override = override
  if (view.progress !== override.progress) {
    view.conflict = `人工更正优先，自动证据进度为 ${progressLabel[view.progress]}`
    if (override.progress === 'done') view.validity = 'unverified'
  }
  if (override.progress === 'skipped' && view.validity === 'unverified') view.validity = 'current'
  view.progress = override.progress
}

async function progressOf(context: ArchiveEvidenceContext, goal: ArchiveGoal, report?: ArchiveReport): Promise<StageProgress> {
  const nextAction = '核对当前阶段范围并记录进展'
  if (!report) return { progress: 'unmarked', validity: 'unverified', nextAction }
  if (!archiveReportProjects(report, context.owner).every(project => context.observations.projectAvailable(project))) {
    return { progress: report.progress, validity: 'unverified', nextAction }
  }
  return { progress: report.progress, validity: await archiveReportValidity(context, goal, report), nextAction: report.nextAction }
}

async function stageView(context: ArchiveEvidenceContext, spec: SpecView, goal: ArchiveGoal, stage: ArchiveStage): Promise<StageView> {
  const scope = goal.stages.find(item => item.stage === stage)
  const applicable = scope?.applicable === true
  const confirmationRequired = stage === 'spec' || stage === 'verification' || stage === 'delivery'
  if (!applicable && (stage !== 'delivery' || goal.target.kind === 'local')) {
    return { stage, applicable, confirmationRequired: stage === 'delivery', progress: 'skipped',
      validity: scope ? 'current' : 'unverified', nextAction: '', participants: [] }
  }
  const contentFits = spec.content.scope === goal.scope && context.sourceDigest === goal.specDigest
  const confirmed = stage === 'spec' && spec.content.status === 'confirmed'
  const report = mainReport(context, goal, stage)
  const observed = await progressOf(context, goal, report)
  const useReport = !!report && (stage !== 'spec' || !contentFits ||
    (observed.validity === 'current' && (!confirmed || observed.progress === 'blocked')))
  const view: StageView = { ...(useReport || !report ? observed : await progressOf(context, goal)),
    stage, applicable, confirmationRequired: confirmationRequired && !(confirmed && contentFits), participants: [] }
  if (!useReport && stage === 'spec' && context.sourceDigest && ['ready', 'confirmed'].includes(spec.content.status)) {
    view.progress = 'done'
    view.validity = 'current'
    view.nextAction = confirmed && contentFits ? '' : '核对当前目标范围的规格材料'
  }
  view.participants = await Promise.all(participantsFor(goal, stage).map(async item => {
    const observed = await progressOf(context, goal, stageReport(context.records, goal, stage, item.projectId, item.role))
    applyOverride(context, goal, stage, item.projectId, observed)
    return observed
  }))
  if (view.participants.length) {
    const group = useReport ? [view, ...view.participants] : view.participants
    view.progress = aggregateProgress(group.map(item => item.progress))
    view.validity = mergeArchiveValidity(group.map(item => item.validity))
  }
  applyOverride(context, goal, stage, null, view)
  const latest = context.records.decisions.findLast(item => item.stage === stage && item.origin === 'manual' &&
    !item.acceptanceRefs.length && (item.goalVersion === goal.goalVersion ? item.scope === goal.scope : inArchiveRound(context.records, goal, item.goalVersion)))
  if (latest?.decision === 'reject' && stage !== 'delivery') {
    view.progress = 'blocked'
    view.decision = latest
    if (latest.goalVersion !== goal.goalVersion) view.validity = 'needsReview'
  }
  return view
}

const decisionStages = ['spec', 'verification', 'delivery'] as const
const archiveKeyOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

async function portableBasis(context: ArchiveEvidenceContext, spec: SpecView, goal: ArchiveGoal, stage: typeof decisionStages[number]) {
  const reports = new Map<string, ArchiveReport>()
  for (const item of context.records.reports) {
    const relevant = stage === 'delivery' || item.stage === stage || stage === 'verification' && item.stage === 'implementation'
    if (!relevant || item.goalVersion !== goal.goalVersion || context.records.late.has(item.id) || item.id.startsWith('activity:')) continue
    reports.set(JSON.stringify([item.stage, item.projectId, item.role]), item)
  }
  const states = await Promise.all([...reports.values()].sort((a, b) => archiveKeyOrder(a.id, b.id)).map(async item =>
    [item.id, await archiveReportValidity(context, goal, item)]))
  const earlier = decisionStages.slice(0, decisionStages.indexOf(stage)).flatMap(key => {
    const item = context.records.decisions.findLast(item => item.goalVersion === goal.goalVersion && item.stage === key)
    return item ? [item.id] : []
  })
  const overrides = context.records.overrides.filter(item => item.goalVersion === goal.goalVersion && item.clearedAt == null &&
    (stage === 'delivery' || item.stage === stage || stage === 'verification' && item.stage === 'implementation'))
    .map(item => item.id).sort(archiveKeyOrder)
  const version = async (project: string) => {
    const result = await context.observations.version(project)
    return [result?.commit ?? null, result?.workingTreeDigest ?? null]
  }
  const versions = stage === 'spec' ? null : [await version(context.owner), await Promise.all(goal.participants.map(async item =>
    [item.role, item.label, await version(item.projectId)]))]
  return sha256(JSON.stringify(['workbench-lifecycle-basis-v1', goal.goalVersion, goal.scope,
    context.sourceDigest, spec.content.scope, spec.content.blockers, states, earlier, overrides, versions]))
}

async function sharedDecisions(workbench: Workbench, context: ArchiveEvidenceContext, spec: SpecView, goal: ArchiveGoal) {
  const value = workbench.store.extensionRows('lifecycleSyncProjection', '$.specId', goal.specId)[0]
  const conflicts = (Array.isArray(value?.conflicts) ? value.conflicts : []) as Array<{
    goalVersion: string; scope: string; stage: ArchiveStage; local: string; remote: string;
  }>
  const superseded = Array.isArray(value?.superseded) ? value.superseded : []
  const imported = value?.importedDecisions && typeof value.importedDecisions === 'object' && !Array.isArray(value.importedDecisions)
    ? new Map<string, unknown>(Object.entries(value.importedDecisions)) : new Map<string, unknown>()
  if (value?.importedReports && typeof value.importedReports === 'object') context.importedReports = new Set(Object.keys(value.importedReports))
  const unavailable = new Set([...superseded, ...conflicts.flatMap(item => [item.local, item.remote])])
  context.records = { ...context.records, decisions: context.records.decisions.filter(item => !unavailable.has(item.id)) }
  const verified = new Map<ArchiveStage, ArchiveDecision>()
  for (const stage of decisionStages) {
    const decisions = context.records.decisions.filter(item => item.stage === stage)
    const candidates = decisions.filter(item => item.goalVersion === goal.goalVersion && item.scope === goal.scope &&
      (imported.has(item.id) || !item.acceptanceRefs.length && item.stageEvidenceDigest))
    if (!candidates.length && !decisions.some(item => imported.has(item.id))) continue
    const expected = candidates.length ? await portableBasis(context, spec, goal, stage) : undefined
    const current = new Set(candidates.filter(item => {
      const saved = workbench.store.extensionById('lifecycleDecisionBasis', item.id)
      const basis = imported.has(item.id) ? imported.get(item.id) : saved?.decisionId === item.id ? saved.digest : undefined
      return digest.safeParse(basis).success && basis === expected
    }))
    context.records.decisions = context.records.decisions.filter(item => item.stage !== stage || !imported.has(item.id) || current.has(item))
    const confirmation = [...current].findLast(item => !item.acceptanceRefs.length)
    if (confirmation) verified.set(stage, confirmation)
  }
  return { verified, conflicts: conflicts.filter(item => item.goalVersion === goal.goalVersion && item.scope === goal.scope) }
}

function deliveryHistory(records: ArchiveRecords, goal: ArchiveGoal) {
  const manual = new Map<string, ArchiveDecision>()
  for (const item of records.decisions) {
    if (item.origin === 'manual' && item.stage === 'delivery' &&
        records.goals.some(old => old.goalVersion === item.goalVersion && old.scope === item.scope)) manual.set(item.goalVersion, item)
  }
  const last = records.decisions.findLast(item => item.stage === 'delivery' && item.decision === 'confirm' &&
    inArchiveRound(records, goal, item.goalVersion) && (manual.get(item.goalVersion) === item ||
      !manual.has(item.goalVersion) && item.origin === 'automatic'))
  return { last, current: manual.get(goal.goalVersion) }
}

function sourceForArchive(workbench: Workbench, spec: SpecView) {
  try {
    return workbench.observeArchivedVersion(spec.record, getRoot(workbench.project(String(spec.record.projectId))))
  } catch { /* Keep the archived records readable when the current material cannot be captured. */ }
}

export async function readLocalArchive(workbench: Workbench, id: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const { store } = workbench
  const revision = store.revision()
  const spec = workbench.specView(workbench.spec(id), store.rows('confirmations'))
  const archive = readArchiveRecords(store, id)
  const base = { revision, spec: { sourceHealth: spec.sourceHealth }, progressHistory: archive.history }
  const goal = archive.current
  if (!goal || spec.sourceHealth !== 'available') return { ...base, progress: undefined }
  const roundId = archive.roundIds[goal.goalVersion]
  const remote = store.extensionRows('issueLifecycleBinding', '$.specId', id).filter(item => item.localRound === roundId)
  const source = sourceForArchive(workbench, spec)
  if (source) {
    const confirmed = spec.content.confirmations.some(item =>
      item.scope === source.scope && (
        item.artifactDigest === source.digest ||
        (source.normalizedDigest && (item.artifactDigest === source.normalizedDigest || item.normalizedDigest === source.normalizedDigest))
      ))
    spec.content.status = confirmed ? 'confirmed' : 'ready'
    spec.content.scope = source.scope
    spec.content.blockers = []
    spec.content.needsReconfirmation = !confirmed && spec.content.confirmations.length > 0
  }
  const context: ArchiveEvidenceContext = { records: archive, owner: String(spec.record.projectId),
    sourceDigest: source?.digest ?? null, sourceRules: source ? archiveAcceptanceRules(source.text) : new Map(),
    observations: new ArchivedObservations(workbench, signal), importedReports: new Set() }
  const shared = await sharedDecisions(workbench, context, spec, goal)
  const [stages, acceptance] = await Promise.all([
    Promise.all(lifecycleStages.map(stage => stageView(context, spec, goal, stage))), archiveCoverage(context, goal),
  ])
  signal.throwIfAborted()
  if (revision !== store.revision() || source?.digest !== sourceForArchive(workbench, spec)?.digest) return

  const delivery = stages.find(stage => stage.stage === 'delivery')!
  const scoped = stages.filter(stage => stage.applicable || stage.stage === 'delivery')
  const { current, last } = deliveryHistory(context.records, goal)
  const pending = goal.target.kind === 'pending'
  const canceled = archive.canceled.has(goal.goalVersion)
  const deliveryOverride = delivery.override
  const corrected = stages.flatMap(stage => [stage, ...stage.participants])
    .some(stage => stage.override && !completeProgress(stage.override.progress))
  const conflicts = stages.flatMap(stage => [stage, ...stage.participants]).flatMap(stage => stage.conflict ? [stage.conflict] : [])

  for (const stage of scoped) if (!stage.decision) stage.decision = shared.verified.get(stage.stage)

  if (!delivery.applicable) {
    const applicable = scoped.filter(stage => stage !== delivery)
    const scopedOnly = goal.target.kind === 'local' || goal.target.kind === 'handoff'
    const validity = applicable.map(stage => stage.validity)
    if (!scopedOnly) validity.push(delivery.validity)
    const signedHandoff = spec.content.status === 'confirmed' && spec.content.scope === goal.scope && context.sourceDigest === goal.specDigest
    const ready = !pending && (goal.target.kind !== 'handoff' || signedHandoff) && applicable.every(complete) &&
      (scopedOnly || completeProgress(delivery.progress) && delivery.validity === 'current')
    delivery.validity = mergeArchiveValidity(validity)
    delivery.progress = ready ? 'done' : ['doing', 'blocked'].includes(delivery.progress) ? delivery.progress : 'todo'
    if (pending) delivery.nextAction = '明确本轮完成终点，已授权步骤可以继续'
  }
  if (current && !shared.conflicts.length) {
    delivery.decision = current
    if (current.decision === 'reject') delivery.progress = 'blocked'
    else if (!deliveryOverride) { delivery.progress = 'done'; delivery.nextAction = '' }
  } else if (acceptance && (acceptance.total == null || acceptance.passed !== acceptance.total)) {
    delivery.validity = mergeArchiveValidity([delivery.validity, 'unverified'])
    delivery.nextAction = '核对本轮验收范围和未通过的原始凭证'
  }
  for (const item of shared.conflicts) {
    for (const stage of [stages.find(stage => stage.stage === item.stage), delivery]) {
      if (!stage) continue
      stage.progress = 'blocked'
      stage.validity = 'needsReview'
      stage.nextAction = '核对生命周期同步中的两个决定及现用证据'
    }
    conflicts.push('生命周期同步决定待处理')
  }
  if (remote.length > 1) conflicts.push('本机留存了多个主工单轮次')

  const hasReview = context.records.reports.some(item => item.goalVersion === goal.goalVersion && item.targetedReview != null && !context.records.late.has(item.id))
  const confirmedAutomatically = !current && delivery.decision?.origin === 'automatic' && delivery.progress === 'done' &&
    context.sourceDigest === goal.specDigest && !hasReview && !goal.steps.length &&
    (!acceptance || acceptance.total != null && acceptance.passed === acceptance.total) && scoped.every(complete)
  const terminal = (current?.decision === 'confirm' || confirmedAutomatically) && !corrected && !pending && !shared.conflicts.length
  const anyProgress = (value: ArchiveProgress) => scoped.some(stage => stage.progress === value || stage.participants.some(item => item.progress === value))
  const status = canceled ? 'canceled' : terminal ? 'done' : anyProgress('doing') ? 'doing' : anyProgress('blocked') ? 'blocked'
    : scoped.some(stage => completeProgress(stage.progress)) ? 'doing' : 'todo'
  const primary = !canceled && !terminal ? scoped.find(stage => !complete(stage)) : undefined
  const nextAction = spec.content.needsReconfirmation ? '由 Agent 核实关联材料和适用范围' : primary?.nextAction ?? ''
  const progress = { goal, roundId, status, acceptance, nextAction, conflicts, lastDelivery: last,
    remoteIssue: remote.length === 1 ? remote[0]?.summary : undefined, issueConflict: remote.length > 1,
    stages: stages.map(({ stage, applicable, progress, validity }) => ({ stage, applicable, progress, validity })) }
  return { ...base, progress: { ...progress, evidenceDigest: sha256(JSON.stringify(progress)) } }
}
