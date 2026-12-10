import type { ElementNode } from '@openuidev/lang-core'
import type { Response } from 'express'
import { createOpenUiOrchestrator, OpenUiGenerationError } from '../../../kernel/openui/orchestrator.js'
import type { OpenUiSceneDefinition } from '../../../kernel/openui/scene-contract.js'
import { OpenUiStreamHub } from '../../../kernel/openui/stream-hub.js'
import { filterPlainSuggestions } from '../../../kernel/openui/validator.js'
import type { OpenUiModelExecutionPort } from '../../../kernel/ports/openui-ports.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { portfolioAnalysisSubmitSchema } from '../../../protocol/contracts/openui-analysis.js'
import type { OpenUiModelMetrics } from '../../../protocol/openui/core.js'
import {
  PORTFOLIO_REASON_CODES,
  PORTFOLIO_REASON_LABELS,
  portfolioFilterModeSchema,
  portfolioOpenUiComponentSchemas,
  portfolioReasonSchema,
  serializePortfolioOpenUi,
  type PortfolioFacts,
  type PortfolioFrGapItem,
  type PortfolioPlan,
  type PortfolioProjectSummary,
  type PortfolioReasonCode,
  type PortfolioResult,
  type PortfolioRun,
  type PortfolioSpecItem,
  type PortfolioViewBlock,
} from '../../../protocol/openui/spec-portfolio.js'
import type { ModelRow } from '../../../store.js'
import type { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { SpecClausesService } from './spec-clauses-service.js'

const RECORD_KIND = 'personalSpecPortfolioAnalysis'
const MAX_ANALYZED_SPECS = 40
const PROJECT_REF_RE = /^p([1-9][0-9]*)$/
const SPEC_REF_RE = /^s([1-9][0-9]*)$/
const fingerprint = (value: unknown) => sha256(JSON.stringify(value))

interface PortfolioScopeQuery {
  readonly projectId?: string
  readonly sourceFilter: 'all' | 'local' | 'team'
  readonly includeInactive: boolean
}

interface StoredPortfolioRecord extends ModelRow {
  actor: string
  hash: string
  result: PortfolioResult
}

interface InflightPortfolio {
  hash: string
  actor: string
  basisKey: string
  promise: Promise<void>
  preview?: PortfolioPlan
}

interface FailedPortfolio {
  hash: string
  until: number
  message: string
  model?: OpenUiModelMetrics
}

function buildPortfolioContext(facts: PortfolioFacts) {
  const projectCodeById = new Map<string, string>()
  const projects = facts.projects.map((p, idx) => {
    const code = 'p' + (idx + 1)
    projectCodeById.set(p.id, code)
    return {
      id: code,
      name: p.name,
      specs: p.specCount,
      blocked: p.blockedSpecCount,
      uncoveredFr: p.uncoveredFrCount,
      oq: p.oqBlockedCount,
      drift: p.driftedSpecCount,
      offline: p.offlineSpecCount,
    }
  })
  const specs = facts.specs.slice(0, MAX_ANALYZED_SPECS).map((s, idx) => ({
    id: 's' + (idx + 1),
    p: projectCodeById.get(s.projectId),
    src: s.source,
    title: s.title.slice(0, 60),
    fr: s.frTotal,
    uncoveredFr: s.uncoveredFrCount,
    acPassed: s.acPassed,
    acTotal: s.acTotal,
    acBlocked: s.acBlocked,
    oq: s.oqOpenCount,
    drift: s.driftedCount,
    offline: s.offlinePending ? true : undefined,
  }))
  return {
    totalVisibleSpecs: facts.totalVisibleSpecs,
    analyzedSpecsCount: facts.analyzedSpecsCount,
    truncated: facts.truncated,
    offlineTeamPendingCount: facts.offlineTeamPendingCount,
    projects,
    specs,
  }
}

function sanitizePortfolioPlan(plan: PortfolioPlan, facts: PortfolioFacts): { plan: PortfolioPlan; redacted: boolean } {
  const validProjectIds = new Set(facts.projects.map(p => p.id))
  const validSpecIds = new Set(facts.specs.map(s => s.id))
  let redacted = false
  const blocks: PortfolioViewBlock[] = []

  for (const block of plan.blocks) {
    if (block.type === 'FollowUpSuggestions') {
      if (redacted) continue
      blocks.push(block)
      continue
    }
    if (block.type === 'PortfolioSummaryCallout') {
      const projectIds = block.projectIds?.filter(id => validProjectIds.has(id))
      const specIds = block.specIds?.filter(id => validSpecIds.has(id))
      if ((block.projectIds && projectIds?.length !== block.projectIds.length) ||
          (block.specIds && specIds?.length !== block.specIds.length)) {
        redacted = true
      }
      blocks.push({
        type: 'PortfolioSummaryCallout',
        reason: block.reason,
        ...(projectIds?.length ? { projectIds } : {}),
        ...(specIds?.length ? { specIds } : {}),
      })
      continue
    }
    if (block.type === 'SpecRiskTable') {
      const projectId = block.projectId && validProjectIds.has(block.projectId) ? block.projectId : undefined
      if (block.projectId && !projectId) redacted = true
      const highlightSpecIds = block.highlightSpecIds?.filter(id => validSpecIds.has(id))
      if (block.highlightSpecIds && highlightSpecIds?.length !== block.highlightSpecIds.length) redacted = true
      blocks.push({
        type: 'SpecRiskTable',
        ...(projectId ? { projectId } : {}),
        ...(block.filterMode ? { filterMode: block.filterMode } : {}),
        ...(highlightSpecIds?.length ? { highlightSpecIds } : {}),
      })
      continue
    }
    if (block.type === 'GlobalFrGapList') {
      const projectId = block.projectId && validProjectIds.has(block.projectId) ? block.projectId : undefined
      if (block.projectId && !projectId) redacted = true
      blocks.push({
        type: 'GlobalFrGapList',
        ...(projectId ? { projectId } : {}),
        ...(block.onlyUncovered !== undefined ? { onlyUncovered: block.onlyUncovered } : {}),
        ...(block.onlyDrifted !== undefined ? { onlyDrifted: block.onlyDrifted } : {}),
        ...(block.onlyOqBlocked !== undefined ? { onlyOqBlocked: block.onlyOqBlocked } : {}),
      })
      continue
    }
    if (block.type === 'ProjectBottleneckCards') {
      const projectIds = block.projectIds?.filter(id => validProjectIds.has(id))
      if (block.projectIds && projectIds?.length !== block.projectIds.length) redacted = true
      blocks.push({
        type: 'ProjectBottleneckCards',
        ...(projectIds?.length ? { projectIds } : {}),
      })
    }
  }

  const finalBlocks = redacted ? blocks.filter(b => b.type !== 'FollowUpSuggestions') : blocks
  const safeBlocks: PortfolioViewBlock[] = finalBlocks.length
    ? finalBlocks
    : [{ type: 'PortfolioSummaryCallout', reason: 'out_of_scope' }]
  return {
    plan: {
      blocks: safeBlocks,
      openui: serializePortfolioOpenUi(safeBlocks),
      ...(plan.boundary ? { boundary: true } : {}),
    },
    redacted,
  }
}

export const specPortfolioOpenUiScene: OpenUiSceneDefinition<PortfolioFacts, PortfolioPlan> = {
  sceneId: 'spec_portfolio',
  rootComponent: 'PortfolioBoard',
  prosePolicy: 'strict_zero_prose',
  sizeLimit: 10_240,
  timeoutMs: 45_000,
  components: [
    { name: 'PortfolioBoard', description: 'Ordered container of cross-Spec situational Q&A blocks.', props: portfolioOpenUiComponentSchemas.PortfolioBoard },
    { name: 'PortfolioSummaryCallout', description: 'Deterministic cross-Spec summary using controlled reason code.', props: portfolioOpenUiComponentSchemas.PortfolioSummaryCallout },
    { name: 'SpecRiskTable', description: 'Filtered risk table of visible Specs with objective bucket counts.', props: portfolioOpenUiComponentSchemas.SpecRiskTable },
    { name: 'GlobalFrGapList', description: 'Cross-Spec uncovered FR, drifted clause, and OQ-blocked FR list.', props: portfolioOpenUiComponentSchemas.GlobalFrGapList },
    { name: 'ProjectBottleneckCards', description: 'Per-project bottleneck summary cards.', props: portfolioOpenUiComponentSchemas.ProjectBottleneckCards },
    { name: 'FollowUpSuggestions', description: 'Up to 3 short Chinese follow-up suggestions that fill the input on click.', props: portfolioOpenUiComponentSchemas.FollowUpSuggestions },
  ],

  buildPrompt(question: string, facts: PortfolioFacts, previous?: PortfolioPlan): string {
    const context = buildPortfolioContext(facts)
    return [
      '你是跨 Spec 研发态势视图编排器。只选受控组件与参数，严禁自由正文解释，严禁输出百分比。仅引用给定范围中的 pN/sN。',
      '范围：' + JSON.stringify(context),
      '问题：' + JSON.stringify(question),
      ...(previous?.openui ? ['原视图（可省略未变语句）：\n' + previous.openui] : []),
      '仅输出紧凑 OpenUI Lang 赋值语句，用短变量名(s/r/g/p/f)，省略尾部 null，严禁重复组件：',
      'root = PortfolioBoard([s, ...])',
      'PortfolioSummaryCallout(reason, projectIds?, specIds?) reason∈' + JSON.stringify(PORTFOLIO_REASON_CODES),
      'SpecRiskTable(projectId?, filterMode?, highlightSpecIds?) filterMode∈["all","blocked","drifted","oq_impacted"]',
      'GlobalFrGapList(projectId?, onlyUncovered?, onlyDrifted?, onlyOqBlocked?)',
      'ProjectBottleneckCards(projectIds?)',
      'FollowUpSuggestions(items)（按需 1-3 条极简中文追问，≤18字，纯文本无URL，禁止出现 s1/p1 等内部代号）',
      '例: root = PortfolioBoard([s, r, g, f])',
      's = PortfolioSummaryCallout("blocked_specs_present", ["p1"], ["s1"])',
      'r = SpecRiskTable("p1", "blocked", ["s1"])',
      'g = GlobalFrGapList("p1", true)',
      'f = FollowUpSuggestions(["哪些 Spec 存在条文漂移？", "按工程看阻塞分布？"])',
    ].join('\n')
  },

  validateRoot(root: ElementNode, facts: PortfolioFacts, _question: string, previous: PortfolioPlan | undefined, partial: boolean) {
    const errors: string[] = []
    const rawChildren = root.props.children
    if (!Array.isArray(rawChildren)) {
      return { ok: false, errors: ['PortfolioBoard 参数必须是组件引用数组。'] }
    }

    const resolveProject = (value: unknown, field: string): string | undefined => {
      if (value === undefined || value === null || value === '' || value === 'all') return undefined
      if (typeof value !== 'string') {
        errors.push(`${field} 必须是项目引用 pN 或 null。`)
        return undefined
      }
      const match = PROJECT_REF_RE.exec(value)
      if (!match) {
        const direct = facts.projects.find(p => p.id === value)
        if (direct && previous?.openui) return direct.id
        errors.push(`${field} 引用 "${value}" 无效，必须使用 p1..p${facts.projects.length}。`)
        return undefined
      }
      const target = facts.projects[Number(match[1]) - 1]?.id
      if (!target) {
        errors.push(`${field} 引用 "${value}" 超出当前可见项目范围。`)
        return undefined
      }
      return target
    }

    const resolveProjectList = (value: unknown, field: string): string[] | undefined => {
      if (value === undefined || value === null) return undefined
      if (!Array.isArray(value)) {
        errors.push(`${field} 必须是项目引用数组。`)
        return undefined
      }
      const out: string[] = []
      for (const entry of value) {
        const id = resolveProject(entry, field)
        if (id && !out.includes(id)) out.push(id)
      }
      return out.length ? out.slice(0, 12) : undefined
    }

    const resolveSpecList = (value: unknown, field: string): string[] | undefined => {
      if (value === undefined || value === null) return undefined
      if (!Array.isArray(value)) {
        errors.push(`${field} 必须是 Spec 引用数组。`)
        return undefined
      }
      const out: string[] = []
      for (const entry of value) {
        if (typeof entry !== 'string') {
          errors.push(`${field} 包含非字符串 Spec 引用。`)
          continue
        }
        const match = SPEC_REF_RE.exec(entry)
        if (!match) {
          const direct = facts.specs.find(s => s.id === entry)
          if (direct && previous?.openui) {
            if (!out.includes(direct.id)) out.push(direct.id)
            continue
          }
          errors.push(`${field} 引用 "${entry}" 无效，必须使用 s1..s${facts.specs.length}。`)
          continue
        }
        const target = facts.specs[Number(match[1]) - 1]?.id
        if (!target) {
          errors.push(`${field} 引用 "${entry}" 超出当前可见 Spec 范围。`)
          continue
        }
        if (!out.includes(target)) out.push(target)
      }
      return out.length ? out.slice(0, 12) : undefined
    }

    const blocks: PortfolioViewBlock[] = []
    const seen = new Set<string>()
    let boundary = false

    for (const child of rawChildren) {
      if (!child || typeof child !== 'object' || (child as ElementNode).type !== 'element') {
        if (!partial) errors.push('PortfolioBoard 子项必须是已定义组件。')
        continue
      }
      const node = child as ElementNode
      if (partial && node.partial) continue
      if (seen.has(node.typeName)) {
        errors.push(`组件 ${node.typeName} 重复出现。`)
        continue
      }
      seen.add(node.typeName)
      const props = node.props ?? {}

      switch (node.typeName) {
        case 'PortfolioSummaryCallout': {
          const parsedReason = portfolioReasonSchema.safeParse(props.reason)
          if (!parsedReason.success) {
            errors.push(`PortfolioSummaryCallout.reason "${String(props.reason)}" 不在受控原因枚举中。`)
            break
          }
          const reason: PortfolioReasonCode = parsedReason.data
          if (reason === 'out_of_scope') boundary = true
          const projectIds = resolveProjectList(props.projectIds, 'PortfolioSummaryCallout.projectIds')
          const specIds = resolveSpecList(props.specIds, 'PortfolioSummaryCallout.specIds')
          blocks.push({
            type: 'PortfolioSummaryCallout',
            reason,
            ...(projectIds ? { projectIds } : {}),
            ...(specIds ? { specIds } : {}),
          })
          break
        }
        case 'SpecRiskTable': {
          const projectId = resolveProject(props.projectId, 'SpecRiskTable.projectId')
          let filterMode: 'all' | 'blocked' | 'drifted' | 'oq_impacted' | undefined
          if (props.filterMode !== undefined && props.filterMode !== null) {
            const parsed = portfolioFilterModeSchema.safeParse(props.filterMode)
            if (!parsed.success) errors.push(`SpecRiskTable.filterMode "${String(props.filterMode)}" 无效。`)
            else filterMode = parsed.data
          }
          const highlightSpecIds = resolveSpecList(props.highlightSpecIds, 'SpecRiskTable.highlightSpecIds')
          blocks.push({
            type: 'SpecRiskTable',
            ...(projectId ? { projectId } : {}),
            ...(filterMode ? { filterMode } : {}),
            ...(highlightSpecIds ? { highlightSpecIds } : {}),
          })
          break
        }
        case 'GlobalFrGapList': {
          const projectId = resolveProject(props.projectId, 'GlobalFrGapList.projectId')
          const onlyUncovered = typeof props.onlyUncovered === 'boolean' ? props.onlyUncovered : undefined
          const onlyDrifted = typeof props.onlyDrifted === 'boolean' ? props.onlyDrifted : undefined
          const onlyOqBlocked = typeof props.onlyOqBlocked === 'boolean' ? props.onlyOqBlocked : undefined
          blocks.push({
            type: 'GlobalFrGapList',
            ...(projectId ? { projectId } : {}),
            ...(onlyUncovered !== undefined ? { onlyUncovered } : {}),
            ...(onlyDrifted !== undefined ? { onlyDrifted } : {}),
            ...(onlyOqBlocked !== undefined ? { onlyOqBlocked } : {}),
          })
          break
        }
        case 'ProjectBottleneckCards': {
          const projectIds = resolveProjectList(props.projectIds, 'ProjectBottleneckCards.projectIds')
          blocks.push({
            type: 'ProjectBottleneckCards',
            ...(projectIds ? { projectIds } : {}),
          })
          break
        }
        case 'FollowUpSuggestions': {
          const rawItems = filterPlainSuggestions(props.items, { maxItems: 3, maxLength: 60 })
          const items = rawItems
            .map(text => text
              .replace(/\bs([1-9][0-9]*)\b/gi, (_, idx) => {
                const spec = facts.specs[Number(idx) - 1]
                return spec ? spec.title.slice(0, 14) : ''
              })
              .replace(/\bp([1-9][0-9]*)\b/gi, (_, idx) => {
                const proj = facts.projects[Number(idx) - 1]
                return proj ? proj.name.slice(0, 14) : ''
              })
              .replace(/\s+/g, ' ')
              .trim())
            .filter(Boolean)
          if (items.length) blocks.push({ type: 'FollowUpSuggestions', items })
          break
        }
        default:
          errors.push(`未知或不允许的组件 "${node.typeName}"。`)
      }
    }

    if (errors.length) return { ok: false, errors }
    if (!blocks.length) return { ok: false, errors: ['PortfolioBoard 至少需要 1 个有效业务组件。'] }

    const effectiveBlocks: PortfolioViewBlock[] = boundary
      ? [{ type: 'PortfolioSummaryCallout', reason: 'out_of_scope' }]
      : blocks

    return {
      ok: true,
      plan: {
        blocks: effectiveBlocks,
        openui: serializePortfolioOpenUi(effectiveBlocks),
        ...(boundary ? { boundary: true } : {}),
      },
    }
  },
}

/**
 * Phase 3a application service: Cross-Spec / Project-Level Situational Q&A (FR-06 / AC-09~AC-10).
 */
export class SpecPortfolioAnalysisService {
  private readonly controller = new AbortController()
  private readonly streamHub = new OpenUiStreamHub()
  private readonly pending = new Map<string, InflightPortfolio>()
  private readonly failed = new Map<string, FailedPortfolio>()
  private readonly runOpenUi: ReturnType<typeof createOpenUiOrchestrator<PortfolioFacts, PortfolioPlan>>
  private readonly localActor: string

  constructor(
    private readonly dataDir: string,
    databaseId: string,
    private readonly specClauses: SpecClausesService,
    private readonly specGovernance: SpecGovernanceRepository,
    private readonly modelPort: OpenUiModelExecutionPort,
  ) {
    this.runOpenUi = createOpenUiOrchestrator(specPortfolioOpenUiScene, modelPort)
    this.localActor = fingerprint(['portfolio', databaseId, process.getuid?.() ?? process.env.USERNAME ?? 'local'])
  }

  async close(): Promise<void> {
    this.streamHub.closeAll()
    this.controller.abort()
    await Promise.allSettled([...this.pending.values()].map(item => item.promise))
  }

  private normalizeScope(raw?: { projectId?: string; sourceFilter?: string; includeInactive?: boolean }): PortfolioScopeQuery {
    const sourceFilter = raw?.sourceFilter === 'local' || raw?.sourceFilter === 'team' ? raw.sourceFilter : 'all'
    const projectId = typeof raw?.projectId === 'string' && raw.projectId.trim() ? raw.projectId.trim() : undefined
    return { projectId, sourceFilter, includeInactive: Boolean(raw?.includeInactive) }
  }

  private async queryGlobalClausesPaged(
    baseQuery: { projectIds?: string[]; includeClosed: boolean; activity: 'all' | 'active'; dimension: 'fr' | 'ac' },
    signal: AbortSignal,
  ) {
    const pageSize = 200
    const maxPages = 5
    const first = await this.specClauses.queryGlobalClauses({ ...baseQuery, limit: pageSize, offset: 0 }, signal)
    const items = [...first.items]
    let offset = first.items.length
    let page = 1
    while (offset < first.total && page < maxPages) {
      const next = await this.specClauses.queryGlobalClauses({ ...baseQuery, limit: pageSize, offset }, signal)
      if (!next.items.length) break
      items.push(...next.items)
      offset += next.items.length
      page += 1
    }
    return { ...first, items }
  }

  async facts(rawScope?: { projectId?: string; sourceFilter?: string; includeInactive?: boolean }, signal?: AbortSignal): Promise<PortfolioFacts> {
    const scope = this.normalizeScope(rawScope)
    const activeSignal = signal ?? this.controller.signal
    const baseQuery = {
      ...(scope.projectId ? { projectIds: [scope.projectId] } : {}),
      includeClosed: scope.includeInactive,
      activity: (scope.includeInactive ? 'all' : 'active') as 'all' | 'active',
    }
    const [frResp, acResp, modelInfo] = await Promise.all([
      this.queryGlobalClausesPaged({ ...baseQuery, dimension: 'fr' }, activeSignal),
      this.queryGlobalClausesPaged({ ...baseQuery, dimension: 'ac' }, activeSignal),
      this.modelPort.inspectEffectiveModel({ signal: activeSignal }).catch(() => ({ envOverride: null, settingsModel: null, resolved: null })),
    ])

    const specMap = new Map<string, PortfolioSpecItem>()
    for (const avail of frResp.availableSpecs) {
      const source: 'local' | 'team' = avail.pureTeamNoDisk ? 'team' : 'local'
      if (scope.sourceFilter !== 'all' && scope.sourceFilter !== source) continue
      const id = avail.pureTeamNoDisk ? (avail.teamSpecId ?? '') : (avail.specId ?? '')
      if (!id) continue
      specMap.set(`${source}:${id}`, {
        id,
        source,
        title: avail.title,
        projectId: avail.projectId ?? 'unassigned',
        projectName: avail.projectName || '未归属项目',
        active: true,
        frTotal: 0,
        uncoveredFrCount: 0,
        acTotal: 0,
        acPassed: 0,
        acBlocked: 0,
        oqOpenCount: 0,
        driftedCount: 0,
        offlinePending: false,
        riskScore: 0,
      })
    }

    const frGaps: PortfolioFrGapItem[] = []
    for (const row of frResp.items) {
      if (row.kind !== 'fr') continue
      const source: 'local' | 'team' = 'local'
      if (scope.sourceFilter !== 'all' && scope.sourceFilter !== source) continue
      const id = row.specId ?? ''
      const key = `${source}:${id}`
      const entry = specMap.get(key)
      if (!entry) continue
      entry.frTotal += 1
      if (!row.covered) entry.uncoveredFrCount += 1
      if (row.pendingOqs.length > 0) entry.oqOpenCount += row.pendingOqs.length
      if (row.hasDrift) entry.driftedCount += 1
      if (!row.covered || row.hasDrift || row.pendingOqs.length > 0) {
        frGaps.push({
          specId: entry.id,
          source: entry.source,
          specTitle: entry.title,
          projectId: entry.projectId,
          projectName: entry.projectName,
          frId: row.id,
          frTitle: row.title,
          uncovered: !row.covered,
          drifted: row.hasDrift,
          oqIds: row.pendingOqs.map(oq => oq.questionId),
        })
      }
    }

    for (const row of acResp.items) {
      if (row.kind !== 'ac') continue
      const source: 'local' | 'team' = row.pureTeamNoDisk ? 'team' : 'local'
      if (scope.sourceFilter !== 'all' && scope.sourceFilter !== source) continue
      const id = row.pureTeamNoDisk ? (row.teamSpecId ?? '') : (row.specId ?? '')
      const entry = specMap.get(`${source}:${id}`)
      if (!entry) continue
      entry.acTotal += 1
      if (row.bucket === 'passed') entry.acPassed += 1
      else if (['failedOrReturned', 'missingEvidence', 'awaitingOrReview', 'ownershipPending'].includes(row.bucket)) {
        entry.acBlocked += 1
      }
      if (row.bucket === 'offlineUnverified' || row.authoritySource === 'teamOfflineUnverified') {
        entry.offlinePending = true
      }
      if (row.driftState !== 'none') entry.driftedCount += 1
    }

    const allSpecs = [...specMap.values()].map(s => ({
      ...s,
      riskScore: s.acBlocked * 5 + s.oqOpenCount * 4 + s.driftedCount * 3 + s.uncoveredFrCount * 2 + (s.offlinePending ? 1 : 0),
    })).sort((a, b) => b.riskScore - a.riskScore || a.title.localeCompare(b.title))

    const projectMap = new Map<string, PortfolioProjectSummary>()
    for (const s of allSpecs) {
      let proj = projectMap.get(s.projectId)
      if (!proj) {
        proj = {
          id: s.projectId,
          name: s.projectName,
          specCount: 0,
          blockedSpecCount: 0,
          uncoveredFrCount: 0,
          oqBlockedCount: 0,
          driftedSpecCount: 0,
          offlineSpecCount: 0,
        }
        projectMap.set(s.projectId, proj)
      }
      proj.specCount += 1
      if (s.acBlocked > 0) proj.blockedSpecCount += 1
      proj.uncoveredFrCount += s.uncoveredFrCount
      if (s.oqOpenCount > 0) proj.oqBlockedCount += 1
      if (s.driftedCount > 0) proj.driftedSpecCount += 1
      if (s.offlinePending) proj.offlineSpecCount += 1
    }

    const totalVisibleSpecs = allSpecs.length
    const truncated = totalVisibleSpecs > MAX_ANALYZED_SPECS
    const analyzedSpecs = truncated ? allSpecs.slice(0, MAX_ANALYZED_SPECS) : allSpecs
    const analyzedIds = new Set(analyzedSpecs.map(s => `${s.source}:${s.id}`))
    const filteredFrGaps = frGaps.filter(g => analyzedIds.has(`${g.source}:${g.specId}`)).slice(0, 120)
    const projects = [...projectMap.values()].sort((a, b) => b.blockedSpecCount - a.blockedSpecCount || a.name.localeCompare(b.name))
    const offlineTeamPendingCount = frResp.summary.offlinePureTeamSpecCount + allSpecs.filter(s => s.offlinePending).length

    const readAt = new Date().toISOString()
    const basisKey = fingerprint([
      this.localActor,
      scope,
      totalVisibleSpecs,
      projects,
      analyzedSpecs,
      offlineTeamPendingCount,
    ])

    return {
      basisKey,
      readAt,
      scope,
      totalVisibleSpecs,
      analyzedSpecsCount: analyzedSpecs.length,
      truncated,
      offlineTeamPendingCount,
      projects,
      specs: analyzedSpecs,
      frGaps: filteredFrGaps,
      generation: Boolean(modelInfo.resolved) && totalVisibleSpecs > 0,
      ...(!modelInfo.resolved
        ? { problem: '当前暂无可用的 OpenUI 编排模型，已保留固定「FR / AC 索引与统计」视图。' }
        : totalVisibleSpecs === 0
          ? { problem: '当前作用域内暂无可见 Spec。' }
          : {}),
    }
  }

  private key(id: string): string {
    return fingerprint([this.localActor, id])
  }

  private stored(key: string): StoredPortfolioRecord | null {
    return this.specGovernance.readOwnedRecord(RECORD_KIND, key) as StoredPortfolioRecord | null
  }

  async submit(raw: unknown, signal: AbortSignal) {
    const input = portfolioAnalysisSubmitSchema.parse(raw ?? {})
    const facts = await this.facts(
      { projectId: input.projectId, sourceFilter: input.sourceFilter, includeInactive: input.includeInactive },
      signal,
    )
    const hash = fingerprint(input)
    const key = this.key(input.id)
    const prior = this.stored(key) ?? this.pending.get(key) ?? this.failed.get(key)
    if (prior) {
      if (prior.hash !== hash) throw new WorkbenchError('CONFLICT', '请求标识已用于另一项跨 Spec 态势问答。', 409)
      return { accepted: true }
    }
    if (!facts.generation || facts.basisKey !== input.basisKey) {
      throw new WorkbenchError('CONFLICT', '当前作用域或依据已更新，请刷新后重试。', 409)
    }
    if (this.pending.size >= 4) throw new WorkbenchError('TOO_BUSY', '正在处理多项研判，请稍后重试。', 429)

    const previousRecord = input.previous ? this.stored(this.key(input.previous))?.result : undefined
    const previousPlan = previousRecord?.basisKey === facts.basisKey ? previousRecord.plan : undefined
    const run: InflightPortfolio = { hash, actor: this.localActor, basisKey: facts.basisKey, promise: Promise.resolve() }
    this.pending.set(key, run)
    run.promise = this.execute(key, run, input, facts, previousPlan)
    return { accepted: true }
  }

  private async execute(
    key: string,
    run: InflightPortfolio,
    input: { id: string; question: string; projectId?: string; sourceFilter?: 'all' | 'local' | 'team'; includeInactive?: boolean },
    facts: PortfolioFacts,
    previous?: PortfolioPlan,
  ) {
    const signal = this.controller.signal
    try {
      const generated = await this.runOpenUi({
        dataDir: this.dataDir,
        question: input.question,
        facts,
        previous,
        signal,
        preview: plan => {
          if (!previous && !signal.aborted) {
            run.preview = plan
            if (plan) {
              this.streamHub.publishPreview(key, { type: 'preview', requestId: input.id, basisKey: run.basisKey, plan })
            }
          }
        },
        onCorrecting: attempt => {
          if (!signal.aborted) {
            run.preview = undefined
            this.streamHub.publishEvent(key, { type: 'correcting', requestId: input.id, basisKey: run.basisKey, attempt })
          }
        },
        canContinueCorrection: async () => {
          try {
            const latest = await this.facts(
              { projectId: input.projectId, sourceFilter: input.sourceFilter, includeInactive: input.includeInactive },
              signal,
            )
            return latest.basisKey === run.basisKey
          } catch {
            return false
          }
        },
      })

      const latestFacts = await this.facts(
        { projectId: input.projectId, sourceFilter: input.sourceFilter, includeInactive: input.includeInactive },
        signal,
      )
      const sanitized = sanitizePortfolioPlan(generated.plan, latestFacts)
      const summaryBlock = sanitized.plan.blocks.find(b => b.type === 'PortfolioSummaryCallout')
      const summaryText = summaryBlock
        ? PORTFOLIO_REASON_LABELS[summaryBlock.reason]
        : '已完成跨 Spec 态势视图编排'
      const referencedSpecIds = new Set<string>()
      for (const block of sanitized.plan.blocks) {
        if (block.type === 'PortfolioSummaryCallout') block.specIds?.forEach(id => referencedSpecIds.add(id))
        if (block.type === 'SpecRiskTable') block.highlightSpecIds?.forEach(id => referencedSpecIds.add(id))
      }
      const specRefs = latestFacts.specs
        .filter(s => referencedSpecIds.size === 0 || referencedSpecIds.has(s.id))
        .slice(0, 12)
        .map(s => ({ id: s.id, source: s.source, title: s.title, projectId: s.projectId }))

      const result: PortfolioResult = {
        id: input.id,
        basisKey: run.basisKey,
        createdAt: new Date().toISOString(),
        question: input.question,
        plan: sanitized.plan,
        summaryText,
        specRefs,
        ...(sanitized.redacted ? { hidden: true } : {}),
        model: generated.model,
      }
      signal.throwIfAborted()
      this.specGovernance.writeOwnedRecord(RECORD_KIND, key, {
        actor: this.localActor,
        hash: run.hash,
        result,
      })
      this.streamHub.finish(key, { type: 'complete', requestId: input.id, basisKey: run.basisKey, result })
    } catch (cause) {
      if (!signal.aborted) {
        const metrics = cause instanceof OpenUiGenerationError ? cause.metrics : undefined
        const message = cause instanceof WorkbenchError ? cause.message : '本次跨 Spec 态势问答未完成，已保留固定统计视图。'
        this.failed.set(key, { hash: run.hash, until: Date.now() + 30 * 60_000, message, ...(metrics ? { model: metrics } : {}) })
        this.streamHub.finish(key, { type: 'failed', requestId: input.id, basisKey: run.basisKey, message, ...(metrics ? { model: metrics } : {}) })
      }
    } finally {
      this.pending.delete(key)
    }
  }

  async run(id: string, signal: AbortSignal): Promise<PortfolioRun> {
    const key = this.key(id)
    const stored = this.stored(key)
    if (stored) {
      const latest = await this.facts(undefined, signal)
      const sanitized = sanitizePortfolioPlan(stored.result.plan, latest)
      const validProjects = new Set(latest.projects.map(p => p.id))
      const visibleRefs = stored.result.specRefs.filter(ref => validProjects.has(ref.projectId))
      const hidden = sanitized.redacted || visibleRefs.length !== stored.result.specRefs.length
      return {
        state: 'complete',
        result: { ...stored.result, plan: sanitized.plan, specRefs: visibleRefs, hidden },
      }
    }
    const pending = this.pending.get(key)
    if (pending) return { state: 'pending', basisKey: pending.basisKey, ...(pending.preview ? { preview: pending.preview } : {}) }
    const fail = this.failed.get(key)
    if (fail) return { state: 'failed', message: fail.message, ...(fail.model ? { model: fail.model } : {}) }
    throw new WorkbenchError('NOT_FOUND', '当前无法查阅该态势问答记录。', 404)
  }

  async attachStream(id: string, response: Response, checkActive: () => boolean, signal: AbortSignal): Promise<void> {
    const key = this.key(id)
    const stored = this.stored(key)
    if (stored) {
      const current = await this.run(id, signal)
      if (current.state === 'complete') {
        this.streamHub.attach(key, response, {
          checkActive,
          terminalFrame: { type: 'complete', requestId: id, basisKey: current.result.basisKey, result: current.result },
        })
        return
      }
    }
    const fail = this.failed.get(key)
    if (fail) {
      this.streamHub.attach(key, response, {
        checkActive,
        terminalFrame: { type: 'failed', requestId: id, message: fail.message, ...(fail.model ? { model: fail.model } : {}) },
      })
      return
    }
    const pending = this.pending.get(key)
    if (!pending) throw new WorkbenchError('NOT_FOUND', '当前无法查阅该态势问答记录。', 404)
    this.streamHub.attach(key, response, {
      checkActive,
      ...(pending.preview ? { initialFrame: { type: 'preview', requestId: id, basisKey: pending.basisKey, plan: pending.preview } } : {}),
    })
  }

  async history(signal: AbortSignal): Promise<{ items: PortfolioResult[] }> {
    const latest = await this.facts(undefined, signal)
    const validProjects = new Set(latest.projects.map(p => p.id))
    const records = (this.specGovernance.listOwnedRecords(RECORD_KIND) as StoredPortfolioRecord[])
      .filter(entry => entry.actor === this.localActor)
      .sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt))
      .slice(0, 30)
    const items = records.map(record => {
      const visibleRefs = record.result.specRefs.filter(ref => validProjects.has(ref.projectId))
      const hidden = visibleRefs.length !== record.result.specRefs.length
      return { ...record.result, specRefs: visibleRefs, hidden }
    })
    return { items }
  }
}
