import { WorkbenchError } from '../../protocol.js'
import { fingerprint, pilotPath } from './progress-pilot-local.js'
import type { PilotBasis, PilotCompare, PilotEvidence, PilotFacts, PilotItem, PilotLink, PilotRoute } from '../../protocol/progress-pilot.js'
import { bindingWindow, type TeamDevice, type TeamTarget } from '../../contexts/team-forge/index.js'

type SharedRound = NonNullable<TeamTarget['round']>
type ReportEvidence = SharedRound['progress']['items'][number]['evidence'][number]

export async function onlineTeam(team: TeamDevice, id: string, round?: string) {
  try {
    const result = await team.detail(id, round)
    if (result.freshness !== 'online' || !result.accountId) {
      throw new WorkbenchError('UNAVAILABLE', '共享端未能在线核对当前访问范围。', 503)
    }
    if (result.value.spec.id !== id || (round && result.value.round?.id !== round)) {
      throw new WorkbenchError('NOT_FOUND', '当前无法查阅该团队轮次。', 404)
    }
    return result
  } catch (cause) {
    if (cause instanceof WorkbenchError && cause.status === 401)
      throw new WorkbenchError('TEAM_AUTH_REQUIRED', '当前团队账号无法查阅该规格。', 403)
    throw cause
  }
}

const teamState: Record<string, PilotItem['state']> = {
  passed: 'passed', missing: 'missing', awaitingAcceptance: 'awaitingAcceptance',
  failed: 'failed', returned: 'failed', review: 'review', ownershipPending: 'review', impactPending: 'review', proofPending: 'review',
}

function webUrl(input: string) {
  try {
    const parsed = new URL(input)
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed.href
  } catch { /* Unavailable original location. */ }
}

export type SharedPilot = {
  facts: Partial<PilotFacts>; links: Map<string, PilotRoute>; evidence: Map<string, PilotEvidence>;
  canContinue: boolean;
  team?: {
    project: string; account?: string; bindings: Set<string>;
    continuations: Map<string, SharedRound['bindings'][number]>;
  };
}

export function teamFacts(target: TeamTarget, readAt: string, comparison?: TeamTarget, selected?: PilotBasis,
  identity?: { accountId?: string, delegatedBy?: string | null }): SharedPilot {
  const { spec, round } = target
  const links = new Map<string, PilotRoute>()
  const evidence = new Map<string, PilotEvidence>()
  const original = { id: 'origin', label: '打开原团队生命周期' }
  const add = (link: PilotLink, route: PilotRoute) => {
    links.set(link.id, route)
    return link
  }
  const teamRoute = (roundId?: string, item?: string) => ({
    path: pilotPath('team', spec.id), query: { ...(roundId && { round: roundId }), ...(item && { item }) },
  })
  add(original, teamRoute(round?.id))
  if (!round) return { facts: { state: 'unopened', original }, canContinue: false, links, evidence }
  const version = selected ? round.versions.find(entry => entry.version === selected.target) : round.goal
  if (!version || (selected && version.value.specDigest !== selected.adopted))
    return { facts: { state: 'unknown', original, problem: '原目标版本已无法核对。' }, canContinue: false, links, evidence }

  function citation(on: SharedRound, ac: string, proof: ReportEvidence): PilotEvidence {
    if (proof.originalRestricted) return { id: fingerprint(['restricted', ac]), label: '凭证原件访问受限', state: 'restricted' }
    const url = proof.originalUrl && webUrl(proof.originalUrl)
    const id = fingerprint([spec.id, on.id, ac, proof.reportId, proof.kind, proof.reference, proof.originalUrl])
    const link = { id, label: url ? '打开凭证原件' : '查看原报告' }
    const at = on.reports.find(report => report.id === proof.reportId)?.at
    add(link, url ? { url } : teamRoute(on.id, ac))
    const result: PilotEvidence = { id, at, label: proof.check,
      state: proof.originalUrl && !url ? 'unavailable' : 'available', link }
    if (result.state === 'available') evidence.set(id, result)
    return result
  }

  function comparisonSide(on: SharedRound, goal: SharedRound['versions'][number]): PilotCompare {
    const actual = goal.version === on.goal.version
    const basis: PilotBasis = {
      source: 'team', original: spec.id, round: on.id, target: goal.version, adopted: goal.value.specDigest,
      endpoint: [goal.value.target.kind, goal.value.target.reference].filter(Boolean).join(' · '),
      candidate: [...new Set([goal.value.candidate, ...(actual ? on.progress.deliveries?.map(row => row.version) ?? [] : [])])],
      status: actual ? on.progress.status : 'historical',
      revision: actual ? String(on.revision) : goal.version, readAt: actual ? readAt : goal.at,
    }
    const steps = new Map(goal.value.steps.map(step => [step.id, step]))
    const items: PilotItem[] = actual ? on.progress.items.map(item => {
      const proof = item.evidence.map(entry => citation(on, item.id, entry))
      const project = steps.get(item.step)?.repository
      const restricted = proof.find(entry => entry.state === 'restricted')
      const state = restricted ? 'restricted' : item.state === 'returned' && item.returnedHasNewEvidence
        ? 'awaitingAcceptance' : (teamState[item.state] ?? 'review')
      return { id: item.id, rule: item.rule, projects: project ? [project] : [], state,
        evidence: restricted ? [...proof.filter(entry => entry.state !== 'restricted'), restricted] : proof }
    }) : goal.value.items.filter(item => !goal.value.exclusions.some(ex => ex.id === item.id)).map(item => ({
      id: item.id, rule: item.rule, projects: [steps.get(item.step)?.repository ?? ''].filter(Boolean), state: 'review',
      evidence: on.reports.filter(report => report.input.goalVersion === goal.version && report.input.candidate === goal.value.candidate)
        .flatMap(report => report.input.evidence.filter(entry => entry.item === item.id)
          .map(entry => citation(on, item.id, { ...entry, reportId: report.id }))),
    }))
    // Historical authorization also covers still-readable prior reports superseded by later observations.
    for (const report of on.reports) {
      if (report.input.goalVersion !== goal.version || report.input.candidate !== goal.value.candidate) continue
      for (const proof of report.input.evidence) citation(on, proof.item, { ...proof, reportId: report.id })
    }
    return {
      basis, items, stages: actual ? on.progress.stages.map(stage => ({
        id: stage.stage, state: stage.completed + ' / ' + stage.total,
      })) : [...new Set(goal.value.steps.map(step => step.stage))].map(id => ({ id, state: 'historical' })),
      origin: add({ id: fingerprint([spec.id, on.id, goal.version]), label: '打开该团队轮次' }, teamRoute(on.id)),
      ...(!actual && { problem: '该目标已更新，旧凭证仅供原版本回看。' }),
    }
  }

  const side = comparisonSide(round, version)
  const previous = round.versions.slice(0, round.versions.findIndex(entry => entry.version === version.version)).at(-1)
  const prior = comparison?.round
  const comparisons = [
    ...(previous ? [comparisonSide(round, previous)] : []),
    ...(prior && prior.id !== round.id ? [comparisonSide(prior, prior.goal)] : []),
  ]
  const effective = version.version === round.goal.version
  const overlap = effective && round.conflicts.some(entry => entry.state !== 'resolved')
  const canContinue = effective && round.active && round.progress.steps.some(step =>
    !['ownershipPending', 'impactPending'].includes(step.state))
  const assigned = new Set(round.progress.acceptance.toSign ?? [])
  const gaps = effective && round.active ? round.progress.gaps ?? [] : []
  const holdReasons = effective && round.active ? [
    ...round.holds?.filter(row => !row.resolution).map(row => row.reason) ?? [], ...gaps,
  ] : []
  const restricted = side.items.some(item => item.state === 'restricted')
  const projects = [...new Map(version.value.steps.map(step => [step.repository, {
    id: step.repository, label: step.repository.split('/').at(-1) || step.repository,
  }])).values()]
  const recommendations = side.items.filter(item => item.state !== 'passed').map(item => ({
    label: canContinue && item.state === 'awaitingAcceptance'
      ? assigned.has(item.id) ? '在团队轮次核对并签收' : '等待获准验收人签收'
      : item.state === 'restricted' ? '凭证访问受限，覆盖待核对' : '核对当前候选凭证',
    items: [item.id], projects: item.projects,
  }))
  const stepByItem = new Map(version.value.items.map(item => [item.id, item.step]))
  const delivery = (canContinue ? side.items : []).flatMap(item => {
    if (item.state !== 'awaitingAcceptance' || !assigned.has(item.id)) return []
    const step = version.value.steps.find(step => step.id === stepByItem.get(item.id))
    if (!step) return []
    const link = add({ id: fingerprint(['team-review', side.basis.round, side.basis.target, version.value.candidate, item.id]), label: '打开原团队验收项' },
      teamRoute(round.id, item.id))
    return [{ project: step.repository, label: item.id, state: '待签收', link }]
  })
  const bindings = new Set<string>()
  const continuations = new Map<string, SharedRound['bindings'][number]>()
  for (const binding of round.bindings) {
    if (binding.candidate !== version.value.candidate) continue
    if (selected) {
      if (binding.goalVersion === version.version) bindings.add(binding.id)
      continue
    }
    if (!canContinue || !binding.specDigest || !target.permissions.includes('report') || !identity?.accountId) continue
    const result = bindingWindow(round, { ...binding, bindingId: binding.id }, identity.accountId, identity.delegatedBy, true)
    if ('reason' in result) continue
    if (binding.goalVersion === version.version && !result.window.paused.length) bindings.add(binding.id)
    else continuations.set(binding.id, { ...binding, items: [...result.window.items] })
  }
  return { links, evidence, canContinue,
    team: { project: spec.projectId, bindings, continuations }, facts: {
    basis: side.basis, state: overlap ? 'conflict' : 'ready', stages: side.stages, items: side.items, original,
    projects, comparisons, recommendations, delivery,
    coverage: effective && !restricted && !overlap && !gaps.length ?
      { passed: round.progress.acceptance.passed, total: round.progress.acceptance.total } : null,
    ...(holdReasons.length && { problem: holdReasons.join('。') }),
    ...(restricted && { problem: '部分凭证访问受限，相关验收及覆盖待核对。' }),
    ...(overlap && { problem: '团队轮次有未处置的范围重叠，请在原入口核对归属。' }),
  } }
}
