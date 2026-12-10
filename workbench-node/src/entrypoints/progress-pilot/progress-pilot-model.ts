import type { ElementNode } from '@openuidev/lang-core'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { createOpenUiOrchestrator, OpenUiGenerationError } from '../../kernel/openui/orchestrator.js'
import type { OpenUiSceneDefinition } from '../../kernel/openui/scene-contract.js'
import { createSceneValidator, filterPlainSuggestions } from '../../kernel/openui/validator.js'
import type { OpenUiModelExecutionPort } from '../../kernel/ports/openui-ports.js'
import { WorkbenchError } from '../../protocol.js'
import {
  PILOT_REASON_CODES,
  pilotOpenUiComponentSchemas,
  pilotReasonSchema,
  serializePilotOpenUi,
  type PilotFacts,
  type PilotMode,
  type PilotModelMetrics,
  type PilotPlan,
  type PilotReasonCode,
  type PilotSection,
  type PilotViewBlock,
} from '../../protocol/progress-pilot.js'
import { newId } from '../../store.js'

const sectionsSchema = z.enum(['clauses', 'matrix', 'comparison', 'engineering'])
const vuePlanSchema = z.object({
  sections: z.array(sectionsSchema).min(1).max(4),
  project: z.string().regex(/^p[1-9][0-9]*$/).nullish().transform(value => value ?? undefined),
  boundary: z.boolean().nullish().transform(value => (value ? true : undefined)),
})

const projectRefRegex = /^p([1-9][0-9]*)$/
const deliveryRefRegex = /^d([1-9][0-9]*)$/
const crossSpecRegex = /(?:跨\s*Spec|其他\s*Spec|另[一份个]\s*Spec)/i
const acRefRegex = /\bAC-[A-Z0-9]+(?:[.-][A-Z0-9]+)*/gi
const frRefRegex = /\bFR-[A-Z0-9]+(?:[.-][A-Z0-9]+)*/gi

export class PilotGenerationError extends OpenUiGenerationError {
  constructor(message: string, metrics?: PilotModelMetrics, status = 422, code = 'UNVERIFIED_LAYOUT') {
    super(message, metrics, status, code)
  }
}

const invalid = (metrics?: PilotModelMetrics) =>
  new PilotGenerationError('生成内容无法核对，请重试或使用固定 Vue。', metrics, 422, 'UNVERIFIED_LAYOUT')

function isOutOfScopeQuestion(question: string, facts: PilotFacts): boolean {
  const unknownAc = (question.match(acRefRegex) ?? [])
    .some(ac => !facts.items.some(item => ac.toUpperCase() === item.id.toUpperCase()))
  const frList = facts.clauses?.hasSourceDocument ? facts.clauses.frs : []
  const unknownFr = frList.length > 0 && (question.match(frRefRegex) ?? [])
    .some(fr => !frList.some(item => fr.toUpperCase() === item.id.toUpperCase()))
  return unknownAc || unknownFr || crossSpecRegex.test(question)
}

function boundaryPlan(): PilotPlan {
  const blocks: PilotViewBlock[] = [
    { type: 'SummaryCallout', reason: 'out_of_scope' },
    { type: 'AcEvidenceMatrix' },
  ]
  return {
    sections: ['matrix'],
    boundary: true,
    blocks,
    openui: serializePilotOpenUi(blocks),
  }
}

function buildDeliveryLinkRefs(facts: PilotFacts): { ref: string; linkId: string; project?: string; state?: string }[] {
  const entries: { ref: string; linkId: string; project?: string; state?: string }[] = []
  for (const item of facts.delivery) {
    if (!item.link?.id) continue
    entries.push({
      ref: 'd' + (entries.length + 1),
      linkId: item.link.id,
      project: item.project,
      state: item.state,
    })
  }
  return entries
}

export function buildModelContext(facts: PilotFacts) {
  const projectCodeById = new Map<string, string>()
  const projects = facts.projects.map(({ id, label, role }, index) => {
    const code = 'p' + (index + 1)
    projectCodeById.set(id, code)
    return { id: code, label, ...(role ? { role } : {}) }
  })
  const visibleItems = facts.items.filter(item => item.state !== 'restricted')
  const ac = visibleItems.map(item => {
    const ps = item.projects.map(id => projectCodeById.get(id)).filter((code): code is string => !!code)
    return {
      id: item.id,
      s: item.state,
      ...(ps.length ? { p: ps } : {}),
      ...(item.frIds?.length ? { fr: item.frIds } : {}),
    }
  })
  const frs = facts.clauses?.hasSourceDocument && facts.clauses.frs.length
    ? facts.clauses.frs.slice(0, 80).map(fr => ({
        id: fr.id,
        acs: fr.acIds,
        ...(fr.uncovered ? { uncovered: true } : {}),
        ...(fr.drift !== 'none' ? { drift: fr.drift } : {}),
        ...(fr.oqIds.length ? { oq: fr.oqIds } : {}),
      }))
    : []
  const comparisons = facts.comparisons.map((side, index) => ({
    i: index,
    k: side.basis.round === facts.basis?.round ? 'cand' : 'round',
  }))
  const delivery = buildDeliveryLinkRefs(facts).map(entry => ({
    id: entry.ref,
    ...(entry.project && projectCodeById.has(entry.project) ? { p: projectCodeById.get(entry.project) } : {}),
    ...(entry.state ? { s: entry.state } : {}),
  }))
  const hasRestricted = facts.items.some(item => item.state === 'restricted')
  return {
    projects,
    ac,
    ...(frs.length ? { frs } : {}),
    ...(hasRestricted ? { hasRestricted: true } : {}),
    ...(comparisons.length ? { comparisons } : {}),
    ...(delivery.length ? { delivery } : {}),
  }
}

function anonymizePreviousForPrompt(previous: PilotPlan | undefined, facts: PilotFacts): string | undefined {
  if (!previous?.blocks?.length) return undefined
  const projectCode = new Map(facts.projects.map((item, idx) => [item.id, 'p' + (idx + 1)]))
  const deliveryCode = new Map(buildDeliveryLinkRefs(facts).map(entry => [entry.linkId, entry.ref]))
  const mapped: PilotViewBlock[] = previous.blocks
    .filter(block => block.type !== 'FollowUpSuggestions')
    .map(block => {
      switch (block.type) {
        case 'SummaryCallout':
          return { ...block, ...(block.project ? { project: projectCode.get(block.project) } : {}) }
        case 'AcEvidenceMatrix':
          return { ...block, ...(block.project ? { project: projectCode.get(block.project) } : {}) }
        case 'EngineeringHandoff':
          return {
            ...block,
            ...(block.project ? { project: projectCode.get(block.project) } : {}),
            ...(block.projects ? { projects: block.projects.map(id => projectCode.get(id)).filter((c): c is string => !!c) } : {}),
            ...(block.focusLinkId ? { focusLinkId: deliveryCode.get(block.focusLinkId) } : {}),
          }
        default:
          return block
      }
    })
  return mapped.length ? serializePilotOpenUi(mapped) : undefined
}

export const specProgressOpenUiScene: OpenUiSceneDefinition<PilotFacts, PilotPlan> = {
  sceneId: 'spec_progress',
  rootComponent: 'Board',
  prosePolicy: 'strict_zero_prose',
  sizeLimit: 8192,
  timeoutMs: 45_000,
  components: [
    { name: 'Board', description: 'Ordered container of progress analysis blocks.', props: pilotOpenUiComponentSchemas.Board },
    { name: 'SummaryCallout', description: 'Deterministic top summary using controlled reason code and verified refs.', props: pilotOpenUiComponentSchemas.SummaryCallout },
    { name: 'ClauseCoveragePanel', description: 'FR coverage, pending OQ impact, and adopted-vs-disk clause drift panel (local specs with FRs only).', props: pilotOpenUiComponentSchemas.ClauseCoveragePanel },
    { name: 'AcEvidenceMatrix', description: 'Parameterized acceptance evidence matrix with optional filters and pre-expanded AC IDs.', props: pilotOpenUiComponentSchemas.AcEvidenceMatrix },
    { name: 'RoundDiffPanel', description: 'Side-by-side comparison against a prior candidate or round.', props: pilotOpenUiComponentSchemas.RoundDiffPanel },
    { name: 'EngineeringHandoff', description: 'Project blocker gaps and verified Bot or delivery handoff entries.', props: pilotOpenUiComponentSchemas.EngineeringHandoff },
    { name: 'FollowUpSuggestions', description: 'Up to 3 short Chinese follow-up question suggestions that fill the input on click.', props: pilotOpenUiComponentSchemas.FollowUpSuggestions },
  ],

  buildPrompt(question: string, facts: PilotFacts, previous?: PilotPlan): string {
    const context = buildModelContext(facts)
    const hasFrs = Boolean(facts.clauses?.hasSourceDocument && facts.clauses.frs.length)
    const previousOpenUi = anonymizePreviousForPrompt(previous, facts)
    return [
      '只选界面结构与参数，不写正文解释，不执行操作。仅引用给定范围，越界则标越界。',
      '区块语义：' + (hasFrs ? 'ClauseCoveragePanel=FR覆盖缺口、未决OQ影响与磁盘正文相对采用版漂移；' : '') +
        'AcEvidenceMatrix=阻塞原因与AC凭证；RoundDiffPanel=轮次或候选差异；EngineeringHandoff=单工程缺口、谁可继续、办理人与Bot/交付入口（问“谁可以继续”或单工程推进时即使无任务也须包含）。',
      '范围：' + JSON.stringify(context),
      '问题：' + JSON.stringify(question),
      ...(previousOpenUi ? ['原视图（可省略未变语句）：\n' + previousOpenUi] : []),
      '仅输出紧凑 OpenUI Lang 赋值，无解释文字；用短变量名(s/cl/m/c/e/f)，省略尾部 null；只放最相关的 1-2 个主区块（可加 s 与按需 f），严禁重复组件：',
      'root = Board([s, ...])',
      'SummaryCallout(reason, project?, acIds?, compareIndex?, frIds?) reason∈' + JSON.stringify(PILOT_REASON_CODES),
      ...(hasFrs ? ['ClauseCoveragePanel(frIds?, onlyUncovered?, onlyDrifted?, onlyOqBlocked?)（问孤立FR/改稿漂移/OQ阻塞时必选）'] : ['（当前记录无磁盘FR条款定义，禁止输出 ClauseCoveragePanel）']),
      'AcEvidenceMatrix(project?, onlyBlocked?, highlightAcIds?, expandAcIds?, frId?)（阻塞/具体 AC 设 onlyBlocked=true 并高亮展开）',
      'RoundDiffPanel(compareIndex?, onlyDiff?)（差异问题设 onlyDiff=true 与对应 i）',
      'EngineeringHandoff(project?, projects?, focusLinkId?)（问“谁可以继续”/工程缺口/Bot 接续时必选；单工程填 project="pN"，全局填 projects，有交付填 "dN"）',
      'FollowUpSuggestions(items)（按需输出 1-2 条极简中文追问，每条≤14字、纯文本无URL/未知AC；越界或无必要时省略）',
      '例1(阻塞): root = Board([s, m, f])',
      's = SummaryCallout("missing_evidence", null, ["AC-08"])',
      'm = AcEvidenceMatrix(null, true, ["AC-08"], ["AC-08"])',
      'f = FollowUpSuggestions(["只看前端谁继续？", "对比上一轮变化？"])',
      '例2(接续): root = Board([s, e, f]) / s = SummaryCallout("missing_evidence", "p1", ["AC-08"]) / e = EngineeringHandoff("p1", null, "d1")',
    ].join('\n')
  },

  validateRoot(root: ElementNode, facts: PilotFacts, question: string, previous: PilotPlan | undefined, partial: boolean) {
    const errors: string[] = []
    const rawChildren = root.props.children
    if (!Array.isArray(rawChildren)) {
      return { ok: false, errors: ['Board 的参数必须是组件引用数组。'] }
    }

    const deliveryRefs = new Map(buildDeliveryLinkRefs(facts).map(entry => [entry.ref, entry.linkId]))
    const visibleAcMap = new Map(
      facts.items.filter(item => item.state !== 'restricted').map(item => [item.id.toUpperCase(), item.id]),
    )
    const hasFrClauses = Boolean(facts.clauses?.hasSourceDocument && facts.clauses.frs.length)
    const visibleFrMap = new Map(
      (hasFrClauses ? facts.clauses!.frs : []).map(item => [item.id.toUpperCase(), item.id]),
    )

    const resolveProject = (value: unknown, field: string): string | undefined => {
      if (value === undefined || value === null || value === '' || value === 'all') return undefined
      if (typeof value !== 'string') {
        errors.push(`${field} 必须是工程引用 pN 或 null。`)
        return undefined
      }
      const match = projectRefRegex.exec(value)
      if (!match) {
        const existing = facts.projects.find(item => item.id === value)
        if (existing && previous?.openui) return existing.id
        errors.push(`${field} 引用 "${value}" 无效，必须使用 p1..p${facts.projects.length}。`)
        return undefined
      }
      const target = facts.projects[Number(match[1]) - 1]?.id
      if (!target) {
        errors.push(`${field} 引用 "${value}" 超出当前可见工程范围。`)
        return undefined
      }
      return target
    }

    const resolveAcList = (value: unknown, field: string, max: number): string[] | undefined => {
      if (value === undefined || value === null) return undefined
      if (!Array.isArray(value)) {
        errors.push(`${field} 必须是 AC 标识数组。`)
        return undefined
      }
      const resolved: string[] = []
      for (const entry of value) {
        if (typeof entry !== 'string') {
          errors.push(`${field} 包含非字符串 AC 标识。`)
          continue
        }
        const canonical = visibleAcMap.get(entry.trim().toUpperCase())
        if (!canonical) {
          errors.push(`${field} 引用了不在当前可见范围的 AC 标识 "${entry}"。`)
          continue
        }
        if (!resolved.includes(canonical)) resolved.push(canonical)
      }
      return resolved.length ? resolved.slice(0, max) : undefined
    }

    const resolveFrSingle = (value: unknown, field: string): string | undefined => {
      if (value === undefined || value === null || value === '') return undefined
      if (typeof value !== 'string') {
        errors.push(`${field} 必须是 FR 标识或 null。`)
        return undefined
      }
      const canonical = visibleFrMap.get(value.trim().toUpperCase())
      if (!canonical) {
        errors.push(`${field} 引用了不在当前可见范围的 FR 标识 "${value}"。`)
        return undefined
      }
      return canonical
    }

    const resolveFrList = (value: unknown, field: string, max: number): string[] | undefined => {
      if (value === undefined || value === null) return undefined
      if (!Array.isArray(value)) {
        errors.push(`${field} 必须是 FR 标识数组。`)
        return undefined
      }
      const resolved: string[] = []
      for (const entry of value) {
        if (typeof entry !== 'string') {
          errors.push(`${field} 包含非字符串 FR 标识。`)
          continue
        }
        const canonical = visibleFrMap.get(entry.trim().toUpperCase())
        if (!canonical) {
          errors.push(`${field} 引用了不在当前可见范围的 FR 标识 "${entry}"。`)
          continue
        }
        if (!resolved.includes(canonical)) resolved.push(canonical)
      }
      return resolved.length ? resolved.slice(0, max) : undefined
    }

    const resolveCompareIndex = (value: unknown, field: string): number | undefined => {
      if (value === undefined || value === null) return undefined
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= facts.comparisons.length) {
        errors.push(`${field} 索引 ${String(value)} 超出可核对对照范围（当前共 ${facts.comparisons.length} 条）。`)
        return undefined
      }
      return value
    }

    const resolveDeliveryLink = (value: unknown, field: string): string | undefined => {
      if (value === undefined || value === null || value === '') return undefined
      if (typeof value !== 'string') {
        errors.push(`${field} 必须是可接续目标引用 dN 或 null。`)
        return undefined
      }
      const match = deliveryRefRegex.exec(value)
      if (match) {
        const linkId = deliveryRefs.get(value)
        if (!linkId) {
          errors.push(`${field} 引用 "${value}" 不存在于当前可核对交付入口。`)
          return undefined
        }
        return linkId
      }
      if (previous?.openui && facts.delivery.some(entry => entry.link?.id === value)) return value
      errors.push(`${field} 引用 "${value}" 无效，必须使用 d1..d${deliveryRefs.size}。`)
      return undefined
    }

    const blocks: PilotViewBlock[] = []
    const seenTypes = new Set<string>()
    let explicitBoundary = false

    for (const child of rawChildren) {
      if (!child || typeof child !== 'object' || (child as ElementNode).type !== 'element') {
        if (!partial) errors.push('Board 子项必须是已定义的业务组件。')
        continue
      }
      const node = child as ElementNode
      if (partial && node.partial) continue
      if (seenTypes.has(node.typeName)) {
        errors.push(`组件 ${node.typeName} 在 Board 中重复出现。`)
        continue
      }
      seenTypes.add(node.typeName)
      const props = node.props ?? {}

      switch (node.typeName) {
        case 'SummaryCallout': {
          const parsedReason = pilotReasonSchema.safeParse(props.reason)
          if (!parsedReason.success) {
            errors.push(`SummaryCallout.reason "${String(props.reason)}" 不在受控原因枚举中。`)
            break
          }
          const reason: PilotReasonCode = parsedReason.data
          if (reason === 'out_of_scope') explicitBoundary = true
          const project = resolveProject(props.project, 'SummaryCallout.project')
          const acIds = resolveAcList(props.acIds, 'SummaryCallout.acIds', 6)
          const compareIndex = resolveCompareIndex(props.compareIndex, 'SummaryCallout.compareIndex')
          const frIds = hasFrClauses ? resolveFrList(props.frIds, 'SummaryCallout.frIds', 6) : undefined
          blocks.push({
            type: 'SummaryCallout',
            reason,
            ...(project ? { project } : {}),
            ...(acIds ? { acIds } : {}),
            ...(compareIndex !== undefined ? { compareIndex } : {}),
            ...(frIds ? { frIds } : {}),
          })
          break
        }
        case 'ClauseCoveragePanel': {
          if (!hasFrClauses) {
            errors.push('当前记录无本机标准 FR 条款定义，禁止使用 ClauseCoveragePanel。')
            break
          }
          const frIds = resolveFrList(props.frIds, 'ClauseCoveragePanel.frIds', 12)
          const onlyUncovered = typeof props.onlyUncovered === 'boolean' ? props.onlyUncovered : undefined
          const onlyDrifted = typeof props.onlyDrifted === 'boolean' ? props.onlyDrifted : undefined
          const onlyOqBlocked = typeof props.onlyOqBlocked === 'boolean' ? props.onlyOqBlocked : undefined
          blocks.push({
            type: 'ClauseCoveragePanel',
            ...(frIds ? { frIds } : {}),
            ...(onlyUncovered !== undefined ? { onlyUncovered } : {}),
            ...(onlyDrifted !== undefined ? { onlyDrifted } : {}),
            ...(onlyOqBlocked !== undefined ? { onlyOqBlocked } : {}),
          })
          break
        }
        case 'AcEvidenceMatrix': {
          const project = resolveProject(props.project, 'AcEvidenceMatrix.project')
          const onlyBlocked = typeof props.onlyBlocked === 'boolean' ? props.onlyBlocked : undefined
          const highlightAcIds = resolveAcList(props.highlightAcIds, 'AcEvidenceMatrix.highlightAcIds', 10)
          const expandAcIds = resolveAcList(props.expandAcIds, 'AcEvidenceMatrix.expandAcIds', 5)
          const frId = hasFrClauses ? resolveFrSingle(props.frId, 'AcEvidenceMatrix.frId') : undefined
          blocks.push({
            type: 'AcEvidenceMatrix',
            ...(project ? { project } : {}),
            ...(onlyBlocked !== undefined ? { onlyBlocked } : {}),
            ...(highlightAcIds ? { highlightAcIds } : {}),
            ...(expandAcIds ? { expandAcIds } : {}),
            ...(frId ? { frId } : {}),
          })
          break
        }
        case 'RoundDiffPanel': {
          const compareIndex = resolveCompareIndex(props.compareIndex, 'RoundDiffPanel.compareIndex')
          const onlyDiff = typeof props.onlyDiff === 'boolean' ? props.onlyDiff : undefined
          blocks.push({
            type: 'RoundDiffPanel',
            ...(compareIndex !== undefined ? { compareIndex } : {}),
            ...(onlyDiff !== undefined ? { onlyDiff } : {}),
          })
          break
        }
        case 'EngineeringHandoff': {
          const project = resolveProject(props.project, 'EngineeringHandoff.project')
          let projects: string[] | undefined
          if (Array.isArray(props.projects)) {
            const list = props.projects
              .map(entry => resolveProject(entry, 'EngineeringHandoff.projects'))
              .filter((id): id is string => !!id)
            const unique = [...new Set(list)]
            if (unique.length) projects = unique
          }
          const focusLinkId = resolveDeliveryLink(props.focusLinkId, 'EngineeringHandoff.focusLinkId')
          blocks.push({
            type: 'EngineeringHandoff',
            ...(project ? { project } : {}),
            ...(projects ? { projects } : {}),
            ...(focusLinkId ? { focusLinkId } : {}),
          })
          break
        }
        case 'FollowUpSuggestions': {
          const items = facts.state === 'ready'
            ? filterPlainSuggestions(props.items, {
                maxItems: 3,
                maxLength: 60,
                allow: text => {
                  const acRefs = text.match(acRefRegex) ?? []
                  if (acRefs.some(ac => !visibleAcMap.has(ac.toUpperCase()))) return false
                  const frRefs = text.match(frRefRegex) ?? []
                  if (frRefs.length && (!hasFrClauses || frRefs.some(fr => !visibleFrMap.has(fr.toUpperCase())))) return false
                  return true
                },
              })
            : []
          if (items.length) blocks.push({ type: 'FollowUpSuggestions', items })
          break
        }
        default:
          errors.push(`未知或不允许的组件 "${node.typeName}"。`)
      }
    }

    if (errors.length) return { ok: false, errors }
    if (!blocks.length) return { ok: false, errors: ['Board 至少需要包含 1 个有效业务组件。'] }

    if (explicitBoundary || isOutOfScopeQuestion(question, facts)) {
      return { ok: true, plan: boundaryPlan() }
    }

    const sections: PilotSection[] = []
    for (const block of blocks) {
      if (block.type === 'ClauseCoveragePanel') sections.push('clauses')
      else if (block.type === 'AcEvidenceMatrix') sections.push('matrix')
      else if (block.type === 'RoundDiffPanel') sections.push('comparison')
      else if (block.type === 'EngineeringHandoff') sections.push('engineering')
    }
    const effectiveSections: PilotSection[] = sections.length ? sections : ['matrix']
    const engineeringBlock = blocks.find(block => block.type === 'EngineeringHandoff')
    const matrixBlock = blocks.find(block => block.type === 'AcEvidenceMatrix')
    const summaryBlock = blocks.find(block => block.type === 'SummaryCallout')
    const project = engineeringBlock?.project ?? matrixBlock?.project ?? summaryBlock?.project

    return {
      ok: true,
      plan: {
        sections: effectiveSections,
        ...(project ? { project } : {}),
        blocks,
        openui: serializePilotOpenUi(blocks),
      },
    }
  },
}

export const validateOpenUiResponse = createSceneValidator(specProgressOpenUiScene)

function hostSimplePlan(raw: PilotPlan, question: string, facts: PilotFacts): PilotPlan {
  const project = raw.project ? facts.projects[Number(raw.project.slice(1)) - 1]?.id : undefined
  if (new Set(raw.sections).size !== raw.sections.length || (raw.project && !project)) throw invalid()
  if (raw.boundary || isOutOfScopeQuestion(question, facts)) {
    return { sections: ['matrix'], boundary: true }
  }
  return { sections: raw.sections, ...(project ? { project } : {}) }
}

function vuePromptFor(question: string, facts: PilotFacts, previous?: PilotPlan): string {
  const context = buildModelContext(facts)
  const hasFrs = Boolean(facts.clauses?.hasSourceDocument && facts.clauses.frs.length)
  return [
    '只选界面结构与参数，不写正文解释，不执行操作。仅引用给定范围，越界则标越界。',
    '区块语义：' + (hasFrs ? 'clauses=FR覆盖与条款漂移；' : '') + 'matrix=阻塞原因与AC凭证；comparison=轮次或候选差异；engineering=单工程缺口、谁可继续、办理人与Bot/交付入口。',
    '范围：' + JSON.stringify(context),
    '问题：' + JSON.stringify(question),
    ...(previous ? ['原序：' + JSON.stringify(previous.sections)] : []),
    '只输出一行 JSON：{"sections":["clauses"|"matrix"|"comparison"|"engineering"],"project"?: "pN","boundary"?:true}。',
  ].join('\n')
}

export type PilotGeneratorInput = {
  question: string
  facts: PilotFacts
  mode: PilotMode
  previous?: PilotPlan
  signal: AbortSignal
  preview: (layout: PilotPlan | undefined) => void
  onCorrecting?: (attempt: number) => void
  canContinueCorrection?: () => Promise<boolean>
}

export type PilotGenerator = (input: PilotGeneratorInput) => Promise<{ plan: PilotPlan; model: PilotModelMetrics }>

export function pilotGenerator(
  dataDir: string,
  modelPort: OpenUiModelExecutionPort,
  options?: { model?: { host?: string; provider: string; id: string } },
): PilotGenerator {
  const runOpenUi = createOpenUiOrchestrator(specProgressOpenUiScene, modelPort)

  return async ({ question, facts, mode, previous, signal, preview, onCorrecting, canContinueCorrection }) => {
    if (mode === 'openui') {
      try {
        const res = await runOpenUi({
          dataDir,
          question,
          facts,
          previous,
          signal,
          preview,
          onCorrecting,
          canContinueCorrection,
          modelOverride: options?.model,
        })
        return {
          plan: res.plan,
          model: {
            ...res.model,
            outputTokens: res.model.outputTokens ?? null,
          },
        }
      } catch (cause) {
        if (cause instanceof OpenUiGenerationError) {
          throw new PilotGenerationError(cause.message, cause.metrics ? { ...cause.metrics, outputTokens: cause.metrics.outputTokens ?? null } : undefined, cause.status, cause.code)
        }
        throw cause
      }
    }

    // Fixed Vue planning mode using the same max-permission OpenUiModelExecutionPort (no read-only restriction).
    const start = performance.now()
    const runId = newId()
    const privateCwd = join(dataDir, 'tmp', 'spec-progress-vue', runId)
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    const runSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
    try {
      const resolved = await modelPort.resolveForRun({ modelOverride: options?.model, signal: runSignal })
      if (!resolved) {
        throw new WorkbenchError('UNAVAILABLE', '当前没有可用的 OpenUI 编排模型，请在工作台设置检查宿主与模型配置。', 503)
      }
      const thinkingLevel = ['off', 'minimal', 'low'].find(level => resolved.thinkingLevels.includes(level))
      const result = await modelPort.runTurn({
        host: resolved.host,
        dataDir,
        runId,
        privateCwd,
        readOnly: false,
        model: { provider: resolved.provider, id: resolved.id },
        ...(thinkingLevel ? { thinkingLevel } : {}),
        signal: runSignal,
        prompt: vuePromptFor(question, facts, previous),
        onText: () => {},
      })
      const durationMs = Math.round(performance.now() - start)
      const metrics = (fallback: boolean): PilotModelMetrics => ({
        host: resolved.host,
        provider: result.model.provider,
        id: result.model.id,
        tokens: typeof result.tokensUsed === 'number' ? result.tokensUsed : null,
        outputTokens: typeof result.outputTokens === 'number' ? result.outputTokens : null,
        ...(typeof result.outputTokens !== 'number' ? { outputTokensReason: result.outputTokensReason ?? '当前模型通道未返回独立输出 token 计数' } : {}),
        characters: result.text.trim().length,
        durationMs,
        firstReadableMs: fallback ? null : durationMs,
        attempts: 1,
        selfCorrected: false,
        fallback,
      })
      try {
        const parsed = vuePlanSchema.parse(JSON.parse(result.text.trim()))
        return { plan: hostSimplePlan(parsed, question, facts), model: metrics(false) }
      } catch {
        throw invalid(metrics(true))
      }
    } finally {
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }
}
