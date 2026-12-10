import type { Response } from 'express'
import { z } from 'zod'
import { OpenUiStreamHub } from '../../kernel/openui/stream-hub.js'
import { pilotLocalActionRequestSchema, pilotSubmitRequestSchema } from '../../protocol/contracts/openui-analysis.js'
import { wireObject } from '../../protocol/wire.js'
import { pilotDelivery, type PilotDeliveryAccess, type PilotLocalActionTarget, type PilotServerContext, type PilotSessionView } from './progress-pilot-delivery.js'
import { allowedSpec, fingerprint, localFacts, pilotPath, readLocalPilot, str } from './progress-pilot-local.js'
import { PilotGenerationError, pilotGenerator, type PilotGenerator } from './progress-pilot-model.js'
import { onlineTeam, teamFacts } from './progress-pilot-team.js'
import { digest, opaqueId, WorkbenchError } from '../../protocol.js'
import {
  PILOT_REASON_LABELS,
  serializePilotOpenUi,
  type PilotBasis,
  type PilotCapability,
  type PilotClausesSnapshot,
  type PilotEvidence,
  type PilotFacts,
  type PilotFinding,
  type PilotFrClause,
  type PilotFrDrift,
  type PilotModelMetrics,
  type PilotPlan,
  type PilotResult,
  type PilotRoute,
  type PilotRun,
  type PilotSource,
  type PilotViewBlock,
} from '../../protocol/progress-pilot.js'
import type { ModelRow } from '../../store.js'
import { TeamDevice } from '../../team/device.js'
import { localIdentity } from '../../team/local-source.js'
import { id as sharedId } from '../../team/protocol.js'

export const pilotSource = z.enum(['local', 'team'])
export const pilotSubmit = pilotSubmitRequestSchema
const pilotOpenQuery = wireObject({ link: z.string().min(1).max(64), basisKey: digest, result: opaqueId.optional() })
type Input = z.infer<typeof pilotSubmit>
type Scope = { source: PilotSource; id: string }
type Projection = PilotDeliveryAccess & { actor: string; facts: PilotFacts; links: Map<string, PilotRoute>; evidence: Map<string, PilotEvidence> }
type StoredComparison = { basis: PilotBasis; items: string[]; evidence: string[] }
type StoredFinding = PilotFinding & { projects?: string[]; general?: true; task?: string; comparison?: StoredComparison }
type ReadOriginal = (basis: PilotBasis) => Promise<Projection>
type StoredResult = Omit<PilotResult, 'findings'> & { findings: StoredFinding[] }
type Stored = ModelRow & {
  specId: string; actor: string; source: PilotSource; hash: string;
  result: StoredResult;
}
type Inflight = {
  hash: string; actor: string; scope: Scope; original: PilotBasis; basisKey: string;
  promise: Promise<void>; preview?: PilotPlan;
}
type FailedRecord = { message: string; hash: string; until: number; model?: PilotModelMetrics }

const recordKind = 'personalSpecProgressAnalysis'
const permissionError = () => new WorkbenchError('NOT_FOUND', '当前无法查阅该研判记录。', 404)
const staleError = () => new WorkbenchError('CONFLICT', '依据已更新，请先核对当前轮次与采用版。', 409)
const sourceError = () => new WorkbenchError('UNAVAILABLE', '无法核对原轮的当前访问范围。', 503)
const stateLabels = { missing: '缺凭证', failed: '未通过', awaitingAcceptance: '待签收',
  review: '待核实', passed: '已通过', restricted: '访问受限' } as const

function generalFinding(text: string): StoredFinding {
  return { text, general: true, items: [], evidence: [] }
}

function sanitizePlan(plan: PilotPlan | undefined, projection: Projection, dropFollowUps: boolean): { plan: PilotPlan | undefined; redacted: boolean } {
  if (!plan?.blocks?.length) return { plan, redacted: false }
  const projectIds = new Set(projection.facts.projects.map(item => item.id))
  const readableItems = readableItemIds(projection)
  const readableFrs = new Set(
    (projection.facts.clauses?.hasSourceDocument ? projection.facts.clauses.frs : []).map(item => item.id),
  )
  const linkIds = new Set(projection.facts.delivery.map(item => item.link?.id).filter((id): id is string => !!id))
  const hasRestricted = projection.facts.items.some(item => item.state === 'restricted')
  let redacted = false
  const blocks: PilotViewBlock[] = []
  for (const block of plan.blocks) {
    if (block.type === 'FollowUpSuggestions') {
      if (dropFollowUps || hasRestricted || redacted || projection.facts.state !== 'ready') {
        redacted = redacted || dropFollowUps || hasRestricted
        continue
      }
      blocks.push(block)
      continue
    }
    if (block.type === 'SummaryCallout') {
      const project = block.project && projectIds.has(block.project) ? block.project : undefined
      if (block.project && !project) redacted = true
      const acIds = block.acIds?.filter(id => readableItems.has(id))
      if (block.acIds && acIds && acIds.length !== block.acIds.length) redacted = true
      const frIds = block.frIds?.filter(id => readableFrs.has(id))
      if (block.frIds && frIds && frIds.length !== block.frIds.length) redacted = true
      const compareIndex = block.compareIndex !== undefined && block.compareIndex < projection.facts.comparisons.length
        ? block.compareIndex : undefined
      if (block.compareIndex !== undefined && compareIndex === undefined) redacted = true
      blocks.push({
        type: 'SummaryCallout',
        reason: block.reason,
        ...(project ? { project } : {}),
        ...(acIds?.length ? { acIds } : {}),
        ...(compareIndex !== undefined ? { compareIndex } : {}),
        ...(frIds?.length ? { frIds } : {}),
      })
      continue
    }
    if (block.type === 'ClauseCoveragePanel') {
      if (!readableFrs.size) {
        redacted = true
        continue
      }
      const frIds = block.frIds?.filter(id => readableFrs.has(id))
      if (block.frIds && frIds && frIds.length !== block.frIds.length) redacted = true
      blocks.push({
        type: 'ClauseCoveragePanel',
        ...(frIds?.length ? { frIds } : {}),
        ...(block.onlyUncovered !== undefined ? { onlyUncovered: block.onlyUncovered } : {}),
        ...(block.onlyDrifted !== undefined ? { onlyDrifted: block.onlyDrifted } : {}),
        ...(block.onlyOqBlocked !== undefined ? { onlyOqBlocked: block.onlyOqBlocked } : {}),
      })
      continue
    }
    if (block.type === 'AcEvidenceMatrix') {
      const project = block.project && projectIds.has(block.project) ? block.project : undefined
      if (block.project && !project) redacted = true
      const highlightAcIds = block.highlightAcIds?.filter(id => readableItems.has(id))
      const expandAcIds = block.expandAcIds?.filter(id => readableItems.has(id))
      if ((block.highlightAcIds && highlightAcIds && highlightAcIds.length !== block.highlightAcIds.length) ||
          (block.expandAcIds && expandAcIds && expandAcIds.length !== block.expandAcIds.length)) redacted = true
      const frId = block.frId && readableFrs.has(block.frId) ? block.frId : undefined
      if (block.frId && !frId) redacted = true
      blocks.push({
        type: 'AcEvidenceMatrix',
        ...(project ? { project } : {}),
        ...(block.onlyBlocked !== undefined ? { onlyBlocked: block.onlyBlocked } : {}),
        ...(highlightAcIds?.length ? { highlightAcIds } : {}),
        ...(expandAcIds?.length ? { expandAcIds } : {}),
        ...(frId ? { frId } : {}),
      })
      continue
    }
    if (block.type === 'RoundDiffPanel') {
      const compareIndex = block.compareIndex !== undefined && block.compareIndex < projection.facts.comparisons.length
        ? block.compareIndex : undefined
      if (block.compareIndex !== undefined && compareIndex === undefined) redacted = true
      blocks.push({
        type: 'RoundDiffPanel',
        ...(compareIndex !== undefined ? { compareIndex } : {}),
        ...(block.onlyDiff !== undefined ? { onlyDiff: block.onlyDiff } : {}),
      })
      continue
    }
    if (block.type === 'EngineeringHandoff') {
      const project = block.project && projectIds.has(block.project) ? block.project : undefined
      if (block.project && !project) redacted = true
      const projects = block.projects?.filter(id => projectIds.has(id))
      if (block.projects && projects && projects.length !== block.projects.length) redacted = true
      const focusLinkId = block.focusLinkId && linkIds.has(block.focusLinkId) ? block.focusLinkId : undefined
      if (block.focusLinkId && !focusLinkId) redacted = true
      blocks.push({
        type: 'EngineeringHandoff',
        ...(project ? { project } : {}),
        ...(projects?.length ? { projects } : {}),
        ...(focusLinkId ? { focusLinkId } : {}),
      })
    }
  }
  // If any block was redacted due to permission revocation, uniformly strip FollowUpSuggestions.
  const finalBlocks = redacted ? blocks.filter(block => block.type !== 'FollowUpSuggestions') : blocks
  if (!finalBlocks.length) return { plan: undefined, redacted: true }
  return {
    plan: {
      ...plan,
      ...(plan.project && !projectIds.has(plan.project) ? { project: undefined } : {}),
      blocks: finalBlocks,
      openui: serializePilotOpenUi(finalBlocks),
    },
    redacted,
  }
}

function findings({ facts, observations }: Projection, plan: PilotPlan): StoredFinding[] {
  if (plan.boundary) return [generalFinding('问题超出本轮可核对的 Spec、工程或验收范围。请从有权访问的原规格继续。')]
  const items = facts.items.filter(item => !plan.project || item.projects.includes(plan.project))
  const results: StoredFinding[] = items.length ? items.map(item => ({
    text: item.id + ' · ' + stateLabels[item.state],
    items: [item.id],
    evidence: item.evidence.filter(proof => proof.state === 'available'),
    projects: item.projects,
  })) : [{ ...generalFinding(plan.project ? '该工程没有可唯一归属的本轮验收项。请从原轮核对适用范围。'
    : '本轮没有可核对的验收项。'), ...(plan.project && { projects: [plan.project] }) }]
  if (plan.sections.includes('comparison')) {
    const compareBlock = plan.blocks?.find(block => block.type === 'RoundDiffPanel')
    const prior = facts.comparisons[compareBlock?.compareIndex ?? 0] ?? facts.comparisons[0]
    if (!prior) results.unshift(generalFinding('尚无可核对的上一轮或候选。'))
    else if ([...facts.items, ...prior.items].some(item => item.state === 'restricted')) {
      results.unshift(generalFinding('对照有访问受限的验收项，差异待核对。'))
    } else {
      const old = new Set(prior.items.map(item => item.id))
      const current = new Set(facts.items.map(item => item.id))
      const added = [...current].filter(item => !old.has(item))
      const removed = [...old].filter(item => !current.has(item))
      results.unshift({ text: '对照原轮 ' + prior.basis.round + ' · 新增 ' + (added.join('、') || '无') +
        ' · 移出 ' + (removed.join('、') || '无'), items: [...current], evidence: [],
        comparison: { basis: prior.basis, items: [...old], evidence: prior.items.flatMap(item =>
          item.evidence.filter(proof => proof.state === 'available').map(proof => proof.id)) } })
    }
  }
  if (plan.sections.includes('engineering')) {
    const actionable = facts.delivery.flatMap(item => {
      if (!item.state || (plan.project && item.project !== plan.project)) return []
      const task = item.link && observations.get(item.link.id)
      const teamItem = !task && facts.basis?.source === 'team' && facts.items.find(ac => ac.id === item.label)
      if (!task && !teamItem) return []
      return [{ text: item.label + ' · ' + item.state + (item.assignee ? ' · ' + item.assignee : ''),
        items: teamItem ? [teamItem.id] : [], evidence: teamItem ? teamItem.evidence.filter(proof => proof.state === 'available') : [],
        projects: item.project ? [item.project] : [], ...(task && { task }) }]
    })
    results.unshift(...(actionable.length ? actionable : [generalFinding('当前范围暂无已核对的办理任务。')]))
  }
  const summaryBlock = plan.blocks?.find(block => block.type === 'SummaryCallout')
  if (summaryBlock) {
    const focusLabel = summaryBlock.acIds?.length ? ' · ' + summaryBlock.acIds.join('、') : ''
    results.unshift({
      text: PILOT_REASON_LABELS[summaryBlock.reason] + focusLabel,
      items: summaryBlock.acIds ?? [],
      evidence: [],
      ...(summaryBlock.project ? { projects: [summaryBlock.project] } : {}),
      ...(!summaryBlock.acIds?.length ? { general: true as const } : {}),
    })
  }
  return results
}

function readableItemIds(projection: Projection) {
  return new Set(projection.facts.items.filter(item => item.state !== 'restricted').map(item => item.id))
}

async function visibleResult(
  result: StoredResult,
  read: ReadOriginal,
  signal: AbortSignal,
  options?: { historyReplay?: boolean },
): Promise<PilotResult> {
  const original = await read(result.basis)
  const projects = new Set(original.facts.projects.map(item => item.id))
  const now = readableItemIds(original)
  const candidate = result.basis.candidate.filter(id => original.facts.basis?.candidate.includes(id))
  const candidateHidden = candidate.length !== result.basis.candidate.length
  const visible: PilotFinding[] = []
  for (const { projects: requiredProjects, general, task, comparison, evidence, ...finding } of result.findings) {
    if (!general && !task && !comparison && !finding.items.length) continue
    if (requiredProjects?.some(project => !projects.has(project)) || finding.items.some(item => !now.has(item)) ||
        evidence.some(proof => !original.evidence.has(proof.id))) continue
    if ((task || comparison) && candidateHidden) continue
    if (task && !original.readableTasks.has(task)) continue
    if (comparison) {
      try {
        const prior = await read(comparison.basis)
        const old = readableItemIds(prior)
        if (comparison.items.some(item => !old.has(item)) || comparison.evidence.some(proof => !prior.evidence.has(proof)) ||
            comparison.basis.candidate.some(id => !prior.facts.basis?.candidate.includes(id))) continue
      } catch (cause) {
        signal.throwIfAborted()
        if (!(cause instanceof WorkbenchError) || ![403, 404, 503].includes(cause.status)) throw cause
        continue
      }
    }
    visible.push({ ...finding, evidence: evidence.flatMap(proof => original.evidence.get(proof.id) ?? []) })
  }
  const findingsRedacted = candidateHidden || visible.length !== result.findings.length
  const sanitized = options?.historyReplay
    ? { plan: undefined, redacted: false }
    : sanitizePlan(result.plan, original, findingsRedacted)
  const hidden = findingsRedacted || sanitized.redacted
  return {
    ...result,
    basis: { ...result.basis, candidate },
    hidden,
    ...(hidden ? { question: undefined, plan: undefined } : { plan: sanitized.plan }),
    findings: visible,
  }
}

export class ProgressPilot {
  private readonly team: TeamDevice
  private readonly generate: PilotGenerator
  private readonly controller = new AbortController()
  private readonly pending = new Map<string, Inflight>()
  private readonly failed = new Map<string, FailedRecord>()
  private readonly streamHub = new OpenUiStreamHub()
  private readonly reads = new Map<string, { revision: number; readAt: number; value: Awaited<ReturnType<typeof readLocalPilot>> }>()
  private readonly reading = new Map<string, { revision: number; value: ReturnType<typeof readLocalPilot> }>()
  private readonly localActor: string

  constructor(private readonly ctx: PilotServerContext, readonly enabled: boolean, generate?: PilotGenerator) {
    this.team = new TeamDevice(ctx.dataDir)
    this.generate = generate ?? pilotGenerator(ctx.dataDir, ctx.openUiModelPort)
    this.localActor = fingerprint([ctx.databaseId, process.getuid?.() ?? process.env.USERNAME ?? 'local'])
  }

  async capability(view: PilotSessionView, signal: AbortSignal): Promise<PilotCapability> {
    const channel: 'local' | 'dsh' = view.kind === 'dsh' ? 'dsh' : 'local'
    if (!this.enabled) {
      return { enabled: false, channel, defaultMode: 'vue', modelAvailable: false }
    }
    const inspected = await this.ctx.openUiModelPort.inspectEffectiveModel({ signal }).catch(() => ({
      envOverride: null,
      settingsModel: null,
      resolved: null,
    }))
    const modelAvailable = Boolean(inspected.resolved)
    const defaultMode: 'vue' | 'openui' = channel === 'local' && modelAvailable ? 'openui' : 'vue'
    return {
      enabled: true,
      channel,
      defaultMode,
      modelAvailable,
      ...(inspected.resolved
        ? {
            activeModel: {
              host: inspected.resolved.host,
              provider: inspected.resolved.provider,
              id: inspected.resolved.id,
              source: inspected.resolved.source,
            },
          }
        : {}),
      ...(channel === 'dsh' ? { channelPolicyReason: 'dsh_native_verification_pending' } : {}),
    }
  }

  scope(source: unknown, id: unknown): Scope {
    if (!this.enabled) throw new WorkbenchError('NOT_FOUND', '当前工作台未开放研判能力。', 404)
    const kind = pilotSource.parse(source)
    return { source: kind, id: (kind === 'team' ? sharedId : opaqueId).parse(id) }
  }

  async close() {
    this.streamHub.closeAll()
    this.controller.abort()
    await Promise.allSettled([...this.pending.values()].map(item => item.promise))
  }

  private async localRead(id: string, signal: AbortSignal, fresh = false) {
    const revision = this.ctx.specGovernance.revision()
    const cached = this.reads.get(id)
    if (!fresh && cached && cached.revision === revision && performance.now() - cached.readAt < 750) return cached.value
    let shared = this.reading.get(id)
    if (!shared || revision !== shared.revision) {
      const value = readLocalPilot(this.ctx.workbench, id, this.controller.signal).catch(() => undefined)
      shared = { revision, value }
      this.reading.set(id, shared)
      const own = shared
      void value.then(result => {
        if (this.reading.get(id) !== own) return
        this.reading.delete(id)
        this.reads.delete(id)
        this.reads.set(id, { revision, value: result, readAt: performance.now() })
        if (this.reads.size > 24) this.reads.delete(this.reads.keys().next().value!)
      })
    }
    const result = await shared.value
    signal.throwIfAborted()
    return result
  }

  private async teamMapping(localId: string, signal: AbortSignal) {
    if (!this.team.configured()) return
    const access = await this.team.projects()
    if (access.freshness !== 'online') throw sourceError()
    const local = await localIdentity(this.ctx.workbench, localId, signal)
    const applicable = access.value.items.filter(item => item.repositories.includes(local.source.repository))
    if (applicable.length > 1) return { ambiguous: true as const }
    if (!applicable.length) return
    const located = await this.team.locate({ projectId: applicable[0]!.id, source: local.source,
      title: local.title, specDigest: local.specDigest, sourceDigest: local.sourceDigest })
    if (located.freshness !== 'online') throw sourceError()
    if (located.value.state === 'ambiguous') return { ambiguous: true as const }
    if (located.value.state === 'found' && located.value.spec?.projectId === applicable[0]!.id)
      return { id: located.value.spec.id }
  }

  private async project(scope: Scope, view: PilotSessionView, signal: AbortSignal, selected?: PilotBasis, fresh = false): Promise<Projection> {
    let title = ''
    let actor = this.localActor
    const localId = scope.source === 'local' ? scope.id : undefined
    const spec = localId ? allowedSpec(this.ctx.workbench, localId) : undefined
    const emptyLinks = new Map<string, PilotRoute>()
    let result: ReturnType<typeof teamFacts> = { facts: {}, links: emptyLinks, evidence: new Map(), canContinue: false }
    let teamId = selected?.source === 'team' ? selected.original : scope.source === 'team' ? scope.id : undefined
    const at = new Date().toISOString()
    if (spec) title = str(spec.title)
    if (localId && this.team.configured() && !selected) {
      // When the original authorities cannot be distinguished, keep the original lifecycle route available.
      try {
        const mapping = await this.teamMapping(localId, signal)
        if (mapping?.ambiguous) result.facts = { state: 'conflict', problem: '团队与本机范围无法唯一核对，请从原生命周期确认来源。' }
        else if (mapping?.id) teamId = mapping.id
      } catch (cause) {
        signal.throwIfAborted()
        if (!spec) throw cause
        result.facts = { state: 'unknown', problem: '团队来源与当前访问范围暂时无法核对。' }
      }
    }
    if (teamId) {
      const read = await onlineTeam(this.team, teamId, selected?.round)
      signal.throwIfAborted()
      actor = fingerprint(['team', read.accountId])
      title ||= read.value.spec.title
      let previous
      let comparisonProblem
      if (!selected && read.value.round) {
        const other = read.value.history.find(entry => entry.id !== read.value.round?.id)
        if (other) {
          try {
            const prior = await onlineTeam(this.team, teamId, other.id)
            if (prior.accountId !== read.accountId) throw permissionError()
            previous = prior.value
          } catch (cause) {
            if (cause instanceof WorkbenchError && cause.code === 'TEAM_AUTH_REQUIRED') throw cause
            if (cause instanceof WorkbenchError && cause.status === 404) {
              const verified = await onlineTeam(this.team, teamId)
              if (verified.accountId !== read.accountId) throw permissionError()
            }
            comparisonProblem = '上一轮的凭证或访问范围暂无法核对。'
          }
        }
      }
      result = teamFacts(read.value, read.readAt, previous, selected)
      if (comparisonProblem) result.facts.comparisonProblem = comparisonProblem
      if (result.team) result.team.account = read.accountId
    } else if (localId && view.readOnly) {
      result.facts = { state: 'unknown', problem: '当前 DSH 会话无法读取本机原生命周期。' }
    } else if (localId && spec && !result.facts.state) {
      result = localFacts(this.ctx.workbench, this.ctx.specGovernance, localId, spec, await this.localRead(localId, signal, fresh), selected)
    }
    if (localId) allowedSpec(this.ctx.workbench, localId)
    if (!result.facts.original && localId) {
      result.links.set('origin', { path: pilotPath('local', localId), ...(!view.readOnly && { query: { tab: 'lifecycle' } }) })
      result.facts.original = { id: 'origin', label: view.readOnly ? '打开原 Spec' : '打开原生命周期' }
    }
    const delivery = result.facts.basis ? pilotDelivery(this.ctx, view, localId, result.facts.basis,
      result.facts, result.canContinue, result.evidence, result.links, selected, result.team)
      : { facts: result.facts, observations: new Map<string, string>(), readableTasks: new Set<string>(), localActions: new Map<string, PilotLocalActionTarget>() }
    const enrichedFacts = await this.attachClauseProjection(localId, teamId, view, delivery.facts, signal)
    return this.finish(title, actor, { ...result, ...delivery, facts: enrichedFacts }, at)
  }

  private async attachClauseProjection(
    localId: string | undefined,
    teamId: string | undefined,
    view: PilotSessionView,
    facts: Partial<PilotFacts>,
    signal: AbortSignal,
  ): Promise<Partial<PilotFacts>> {
    // Pure team specs without disk source must never fabricate FR clauses or uncovered-FR warnings (P0-2).
    if (!localId || (view.readOnly && !teamId)) {
      return {
        ...facts,
        clauses: {
          hasSourceDocument: false,
          standardFrCount: 0,
          uncoveredFrCount: 0,
          driftedFrCount: 0,
          oqBlockedFrCount: 0,
          frs: [],
          ...(teamId ? { notice: '纯团队 Spec 无本机磁盘正文与 FR 定义，已按团队验收口径呈现。' } : {}),
        },
      }
    }
    try {
      const clauses = await this.ctx.specClauses.readSpecClauses(localId, { signal })
      if (!clauses || clauses.pureTeamNoDisk || clauses.sourceHealth !== 'available') {
        return {
          ...facts,
          clauses: {
            hasSourceDocument: false,
            standardFrCount: 0,
            uncoveredFrCount: 0,
            driftedFrCount: 0,
            oqBlockedFrCount: 0,
            frs: [],
          },
        }
      }
      const acById = new Map(clauses.acs.map(ac => [ac.id.toUpperCase(), ac]))
      const frs: PilotFrClause[] = clauses.frs.map(fr => {
        const linkedAcs = fr.acRefs.map(id => acById.get(id.toUpperCase())).filter(Boolean)
        let drift: PilotFrDrift = 'none'
        if (fr.unadoptedAddedCount > 0 || linkedAcs.some(ac => ac?.driftState === 'unadoptedAdded')) drift = 'added'
        else if (linkedAcs.some(ac => ac?.driftState === 'textChanged' || ac?.driftState === 'wholeSpecDrifted')) drift = 'changed'
        else if (linkedAcs.some(ac => ac?.driftState === 'adoptedOnlyRemoved')) drift = 'removed'
        return {
          id: fr.id,
          title: fr.title,
          acIds: [...fr.acRefs],
          uncovered: !fr.covered,
          oqIds: fr.pendingOqs.map(oq => oq.questionId),
          drift,
          passedAcCount: fr.passedCount,
          totalAcCount: fr.applicableCount,
          sectionHeading: fr.sectionHeading,
        }
      })
      const clausesSnapshot: PilotClausesSnapshot = {
        hasSourceDocument: true,
        standardFrCount: frs.length,
        uncoveredFrCount: frs.filter(fr => fr.uncovered).length,
        driftedFrCount: frs.filter(fr => fr.drift !== 'none').length,
        oqBlockedFrCount: frs.filter(fr => fr.oqIds.length > 0).length,
        frs,
        ...(!frs.length ? { notice: '本篇主规格未提取到标准 FR 编号，已保留既有 AC 与生命周期研判。' } : {}),
      }
      const enrichedItems = (facts.items ?? []).map(item => {
        const matched = acById.get(item.id.toUpperCase())
        if (!matched) return item
        return {
          ...item,
          ...(matched.frRefs.length ? { frIds: [...matched.frRefs] } : {}),
          ...(matched.sectionHeading ? { sectionHeading: matched.sectionHeading } : {}),
        }
      })
      return {
        ...facts,
        items: enrichedItems,
        clauses: clausesSnapshot,
      }
    } catch {
      return facts
    }
  }

  private finish(title: string, actor: string, value: Omit<Projection, 'actor' | 'facts'> & { facts: Partial<PilotFacts> }, at: string): Projection {
    const { links, evidence, observations, readableTasks, localActions } = value
    const facts: PilotFacts = {
      title, state: 'unknown', readAt: at, basisKey: '', projects: [], stages: [], items: [], coverage: null,
      recommendations: [], delivery: [], comparisons: [], generation: value.facts.state === 'ready' && !!value.facts.basis,
      ...value.facts,
    }
    const basis = facts.basis && { ...facts.basis, readAt: undefined, revision: undefined }
    const comparisons = facts.comparisons.map(side => ({
      ...side, basis: { ...side.basis, readAt: undefined, revision: undefined },
    }))
    facts.basisKey = fingerprint([actor, { ...facts, readAt: undefined, basisKey: undefined, basis, comparisons }])
    return { actor, facts, links, evidence, observations, readableTasks, localActions }
  }

  async facts(scope: Scope, view: PilotSessionView, signal: AbortSignal) {
    return (await this.project(scope, view, signal)).facts
  }

  private key(actor: string, scope: Scope, id: string) {
    return fingerprint([actor, scope.source, scope.id, id])
  }

  private stored(key: string) {
    return this.ctx.specGovernance.readOwnedRecord(recordKind, key) as Stored | null
  }

  private async original(scope: Scope, view: PilotSessionView, signal: AbortSignal, basis: PilotBasis, actor: string) {
    if (scope.source === 'team' && (basis.source !== 'team' || basis.original !== scope.id)) throw permissionError()
    const original = await this.project(scope, view, signal, basis, true)
    const authority = original.facts.basis
    if (original.actor !== actor || !authority || authority.source !== basis.source || authority.original !== basis.original ||
        authority.round !== basis.round || authority.target !== basis.target || authority.adopted !== basis.adopted) throw permissionError()
    return original
  }

  private originalReader(scope: Scope, view: PilotSessionView, signal: AbortSignal, actor: string): ReadOriginal {
    const reads = new Map<string, Promise<Projection>>()
    return basis => {
      const key = fingerprint([basis.source, basis.original, basis.round, basis.target, basis.adopted, basis.candidate])
      let read = reads.get(key)
      if (!read) {
        read = this.original(scope, view, signal, basis, actor)
        reads.set(key, read)
      }
      return read
    }
  }

  async submit(scope: Scope, view: PilotSessionView, raw: unknown, signal: AbortSignal) {
    const input = pilotSubmit.parse(raw)
    const projection = await this.project(scope, view, signal, undefined, true)
    const { facts, actor } = projection
    const hash = fingerprint(input)
    const key = this.key(actor, scope, input.id)
    const prior = this.stored(key) ?? this.pending.get(key) ?? this.failed.get(key)
    if (prior) {
      if (prior.hash !== hash) throw new WorkbenchError('CONFLICT', '请求标识已用于另一项研判。', 409)
      return { accepted: true }
    }
    if (!facts.basis || !facts.generation || facts.basisKey !== input.basisKey) throw staleError()
    if (this.pending.size >= 4) throw new WorkbenchError('TOO_BUSY', '正在处理多项研判，请稍后重试。', 429)
    const previous = input.previous ? this.stored(this.key(actor, scope, input.previous))?.result : undefined
    const sameBasis = previous?.mode === input.mode && previous.basisKey === facts.basisKey ? previous.plan : undefined
    const run: Inflight = { hash, actor, scope, original: facts.basis, basisKey: facts.basisKey, promise: Promise.resolve() }
    this.pending.set(key, run)
    run.promise = this.execute(key, run, view, input, projection, sameBasis)
    return { accepted: true }
  }

  private async execute(key: string, run: Inflight, view: PilotSessionView, input: Input, projection: Projection, previous?: PilotPlan) {
    const signal = this.controller.signal
    try {
      // Recheck access before the model sees the bounded UI prompt.
      const latest = await this.project(run.scope, view, signal, undefined, true)
      if (latest.actor !== run.actor || latest.facts.basisKey !== run.basisKey) throw staleError()
      const generated = await this.generate({
        question: input.question,
        facts: latest.facts,
        mode: input.mode,
        previous,
        signal,
        preview: layout => {
          if (!previous && !signal.aborted) {
            run.preview = layout
            if (layout) {
              this.streamHub.publishPreview(key, {
                type: 'preview',
                requestId: input.id,
                basisKey: run.basisKey,
                plan: layout,
              })
            }
          }
        },
        onCorrecting: attempt => {
          if (!signal.aborted) {
            run.preview = undefined
            this.streamHub.publishEvent(key, {
              type: 'correcting',
              requestId: input.id,
              basisKey: run.basisKey,
              attempt,
            })
          }
        },
        canContinueCorrection: async () => {
          try {
            const recheck = await this.project(run.scope, view, signal, undefined, true)
            return recheck.actor === run.actor && recheck.facts.basisKey === run.basisKey
          } catch {
            return false
          }
        },
      })
      // Re-verify permissions at response arrival time; full revocation silently discards without error or history.
      const verifiedOriginal = await this.original(run.scope, view, signal, run.original, run.actor)
      const sanitized = sanitizePlan(generated.plan, verifiedOriginal, false)
      const effectivePlan = sanitized.plan ?? { sections: generated.plan.sections, ...(generated.plan.boundary ? { boundary: true } : {}) }
      const result: StoredResult = {
        id: input.id, mode: input.mode, question: input.question, basis: run.original, basisKey: run.basisKey,
        createdAt: new Date().toISOString(), findings: findings(projection, effectivePlan), plan: effectivePlan, model: generated.model,
      }
      const stored: Stored = { specId: run.scope.id, source: run.scope.source, actor: run.actor, hash: run.hash, result }
      // The late result keeps its original basis. History and every subsequent read apply current permissions.
      signal.throwIfAborted()
      this.ctx.assertActive()
      if (!this.stored(key)) this.ctx.specGovernance.writeOwnedRecord(recordKind, key, stored)
      const read = this.originalReader(run.scope, view, signal, run.actor)
      const visible = await visibleResult(result, read, signal)
      this.streamHub.finish(key, {
        type: 'complete',
        requestId: input.id,
        basisKey: run.basisKey,
        result: visible,
      })
    } catch (cause) {
      // Full permission revocation discards silently without surfacing a stale failure banner.
      if (cause instanceof WorkbenchError && [403, 404].includes(cause.status)) {
        this.failed.delete(key)
        this.streamHub.finish(key, {
          type: 'failed',
          requestId: input.id,
          basisKey: run.basisKey,
          message: '',
        })
        return
      }
      if (!signal.aborted) {
        const metrics: PilotModelMetrics | undefined = cause instanceof PilotGenerationError && cause.metrics
          ? { ...cause.metrics, outputTokens: cause.metrics.outputTokens ?? null }
          : undefined
        const message = cause instanceof WorkbenchError && ['UNVERIFIED_LAYOUT', 'CONFLICT', 'UNAVAILABLE'].includes(cause.code)
          ? cause.message : '本次研判未完成。请核对模型连接或权限，当前事实仍可查看。'
        this.failed.set(key, {
          hash: run.hash,
          until: Date.now() + 30 * 60_000,
          message,
          ...(metrics ? { model: metrics } : {}),
        })
        this.streamHub.finish(key, {
          type: 'failed',
          requestId: input.id,
          basisKey: run.basisKey,
          message,
          ...(metrics ? { model: metrics } : {}),
        })
      }
      for (const [id, record] of this.failed) {
        if (record.until <= Date.now() || this.failed.size > 64) this.failed.delete(id)
      }
    } finally {
      this.pending.delete(key)
    }
  }

  async attachStream(
    scope: Scope,
    view: PilotSessionView,
    id: string,
    response: Response,
    checkActive: () => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const current = await this.project(scope, view, signal)
    const key = this.key(current.actor, scope, id)
    const stored = this.stored(key)
    if (stored) {
      const read = this.originalReader(scope, view, signal, current.actor)
      const result = await visibleResult(stored.result, read, signal)
      this.streamHub.attach(key, response, {
        checkActive,
        terminalFrame: { type: 'complete', requestId: id, basisKey: result.basisKey, result },
      })
      return
    }
    const failure = this.failed.get(key)
    if (failure) {
      this.streamHub.attach(key, response, {
        checkActive,
        terminalFrame: { type: 'failed', requestId: id, message: failure.message, ...(failure.model ? { model: failure.model } : {}) },
      })
      return
    }
    const pending = this.pending.get(key)
    if (!pending) throw permissionError()
    if (current.facts.basisKey !== pending.basisKey) {
      await this.original(scope, view, signal, pending.original, current.actor)
    }
    this.streamHub.attach(key, response, {
      checkActive,
      ...(current.facts.basisKey === pending.basisKey && pending.preview
        ? { initialFrame: { type: 'preview', requestId: id, basisKey: pending.basisKey, plan: pending.preview } }
        : {}),
    })
  }

  async executeLocalAction(scope: Scope, view: PilotSessionView, raw: unknown, signal: AbortSignal) {
    if (view.readOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前只读会话禁止执行写入或恢复动作。', 403)
    }
    const input = pilotLocalActionRequestSchema.parse(raw ?? {})
    const current = await this.project(scope, view, signal, undefined, true)
    if (current.facts.basisKey !== input.basisKey) throw staleError()
    const target = current.localActions.get(input.linkId)
    if (!target || target.actionType !== input.actionType) {
      throw new WorkbenchError('NOT_FOUND', '目标任务状态已变化或不可直接执行，请刷新后核对。', 404)
    }
    if (target.actionType === 'resume_delivery') {
      if (!target.queueItemId || typeof target.queueVersion !== 'number') {
        throw new WorkbenchError('CONFLICT', '队列任务状态已变化，请从原队列核对。', 409)
      }
      const updated = await this.ctx.queue.command(target.queueItemId, {
        action: 'resume',
        version: target.queueVersion,
      })
      return {
        executed: true,
        actionType: target.actionType,
        message: '已恢复本机交付队列任务，正在刷新当前轮状态。',
        queueItemId: updated.id,
        route: target.route,
      }
    }
    return {
      executed: true,
      actionType: target.actionType,
      message: '已核对目标任务入口。',
      route: target.route,
    }
  }

  async run(scope: Scope, view: PilotSessionView, id: string, signal: AbortSignal): Promise<PilotRun> {
    const current = await this.project(scope, view, signal)
    const key = this.key(current.actor, scope, id)
    const stored = this.stored(key)
    if (stored) {
      const read = this.originalReader(scope, view, signal, current.actor)
      return { state: 'complete', result: await visibleResult(stored.result, read, signal) }
    }
    const pending = this.pending.get(key)
    if (pending) {
      if (current.facts.basisKey !== pending.basisKey) await this.original(scope, view, signal, pending.original, current.actor)
      return { state: 'pending', basisKey: pending.basisKey,
        ...(current.facts.basisKey === pending.basisKey && { preview: pending.preview }) }
    }
    const failure = this.failed.get(key)
    if (failure) return { state: 'failed', message: failure.message, ...(failure.model ? { model: failure.model } : {}) }
    throw permissionError()
  }

  async history(scope: Scope, view: PilotSessionView, signal: AbortSignal) {
    const current = await this.project(scope, view, signal)
    const records = (this.ctx.specGovernance.listOwnedRecordsBySpecId(recordKind, scope.id) as Stored[])
      .filter(entry => entry.actor === current.actor && entry.source === scope.source)
      .sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt)).slice(0, 50)
    const read = this.originalReader(scope, view, signal, current.actor)
    const items: PilotResult[] = []
    for (const record of records) {
      try { items.push(await visibleResult(record.result, read, signal, { historyReplay: true })) }
      catch (cause) {
        if (!(cause instanceof WorkbenchError && cause.status === 404)) throw cause
      }
    }
    return { items }
  }

  async open(scope: Scope, view: PilotSessionView, raw: unknown, signal: AbortSignal): Promise<PilotRoute> {
    const input = pilotOpenQuery.parse(raw)
    const current = await this.project(scope, view, signal, undefined, true)
    const record = input.result ? this.stored(this.key(current.actor, scope, input.result)) : null
    if (input.result && !record) throw permissionError()
    if (record) {
      const read = this.originalReader(scope, view, signal, current.actor)
      const original = await read(record.result.basis)
      const visible = await visibleResult(record.result, read, signal, { historyReplay: true })
      if (record.result.basisKey !== input.basisKey ||
          !visible.findings.some(finding => finding.evidence.some(proof => proof.link?.id === input.link))) throw permissionError()
      const route = original.links.get(input.link)
      if (route) return route
    } else if (current.facts.basisKey === input.basisKey) {
      const route = current.links.get(input.link)
      if (route) return route
    } else throw staleError()
    throw new WorkbenchError('NOT_FOUND', '原记录无法定位或访问范围已变化，请核对本轮事实。', 404)
  }
}
