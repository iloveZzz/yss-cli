import { createLibrary, createParser, defineComponent, mergeStatements, type ElementNode } from '@openuidev/lang-core'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { getDefaultAgentRuntimeRegistry } from '../../contexts/agent-runtime/index.js'
import { WorkbenchError } from '../../protocol.js'
import {
  PILOT_REASON_CODES,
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

const sectionsSchema = z.enum(['matrix', 'comparison', 'engineering'])
const vuePlanSchema = z.strictObject({
  sections: z.array(sectionsSchema).min(1).max(3),
  project: z.string().regex(/^p[1-9][0-9]*$/).nullish().transform(value => value ?? undefined),
  boundary: z.boolean().nullish().transform(value => (value ? true : undefined)),
})

const reasonSchema = z.enum(PILOT_REASON_CODES)
const projectRefRegex = /^p([1-9][0-9]*)$/
const deliveryRefRegex = /^d([1-9][0-9]*)$/
const crossSpecRegex = /(?:跨\s*Spec|其他\s*Spec|另[一份个]\s*Spec)/i
const acRefRegex = /\bAC-[A-Z0-9]+(?:[.-][A-Z0-9]+)*/gi
const unsafeSuggestionRegex = /(?:https?:\/\/|ftp:\/\/|javascript:|<|>)/i

const layoutId = 'spec_progress'
const catalog = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const jsonMessage = z.strictObject({
  version: z.literal('1.0'),
  createSurface: z.strictObject({ surfaceId: z.literal(layoutId), catalogId: z.literal(catalog) }).optional(),
  updateComponents: z.strictObject({
    surfaceId: z.literal(layoutId),
    components: z.array(z.union([
      z.strictObject({ id: z.literal('root'), component: z.literal('Column'), children: z.array(sectionsSchema).min(1).max(3) }),
      z.strictObject({ id: sectionsSchema, component: z.literal('Text'), text: sectionsSchema }),
    ])).min(1).max(4),
  }).optional(),
  updateDataModel: z.strictObject({
    surfaceId: z.literal(layoutId), path: z.literal('/'),
    value: z.strictObject({ project: vuePlanSchema.shape.project, boundary: vuePlanSchema.shape.boundary }),
  }).optional(),
})

const openUiLibrary = createLibrary({
  root: 'Board',
  components: [
    defineComponent({
      name: 'Board',
      description: 'Ordered container of progress analysis blocks.',
      props: z.object({ children: z.array(z.unknown()) }),
      component: () => null,
    }),
    defineComponent({
      name: 'SummaryCallout',
      description: 'Deterministic top summary using controlled reason code and verified refs.',
      props: z.object({
        reason: reasonSchema,
        project: z.string().nullable().optional(),
        acIds: z.array(z.string()).nullable().optional(),
        compareIndex: z.number().int().nullable().optional(),
      }),
      component: () => null,
    }),
    defineComponent({
      name: 'AcEvidenceMatrix',
      description: 'Parameterized acceptance evidence matrix with optional filters and pre-expanded AC IDs.',
      props: z.object({
        project: z.string().nullable().optional(),
        onlyBlocked: z.boolean().nullable().optional(),
        highlightAcIds: z.array(z.string()).nullable().optional(),
        expandAcIds: z.array(z.string()).nullable().optional(),
      }),
      component: () => null,
    }),
    defineComponent({
      name: 'RoundDiffPanel',
      description: 'Side-by-side comparison against a prior candidate or round.',
      props: z.object({
        compareIndex: z.number().int().nullable().optional(),
        onlyDiff: z.boolean().nullable().optional(),
      }),
      component: () => null,
    }),
    defineComponent({
      name: 'EngineeringHandoff',
      description: 'Project blocker gaps and verified Bot or delivery handoff entries.',
      props: z.object({
        project: z.string().nullable().optional(),
        projects: z.array(z.string()).nullable().optional(),
        focusLinkId: z.string().nullable().optional(),
      }),
      component: () => null,
    }),
    defineComponent({
      name: 'FollowUpSuggestions',
      description: 'Up to 3 short Chinese follow-up question suggestions that fill the input on click.',
      props: z.object({
        items: z.array(z.string()),
      }),
      component: () => null,
    }),
  ],
})

const openUiParser = createParser(openUiLibrary.toJSONSchema(), openUiLibrary.root)

export class PilotGenerationError extends WorkbenchError {
  constructor(message: string, readonly metrics?: PilotModelMetrics, status = 422, code = 'UNVERIFIED_LAYOUT') {
    super(code, message, status)
  }
}

const invalid = (metrics?: PilotModelMetrics) =>
  new PilotGenerationError('生成内容无法核对，请重试或使用固定 Vue。', metrics, 422, 'UNVERIFIED_LAYOUT')

function stripOuterFence(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: '输出为空。' }
  const firstFence = trimmed.indexOf('```')
  if (firstFence === -1) return { ok: true, text: trimmed }
  const match = /^```(?:openui(?:-lang)?|text|txt)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)
  if (!match) {
    return { ok: false, error: '输出包含代码围栏之外的自由文本或未闭合围栏，请仅输出 OpenUI Lang 赋值语句。' }
  }
  return { ok: true, text: match[1]!.trim() }
}

function checkOnlyOpenUiStatements(text: string, partial: boolean): string | null {
  const lines = text.split(/\r?\n/)
  const effective = partial && !text.endsWith('\n') ? lines.slice(0, -1) : lines
  let depth = 0
  let inString: '"' | "'" | null = null
  let escaped = false
  let statementLines = 0
  for (const rawLine of effective) {
    const line = rawLine.trim()
    if (!line) continue
    if (depth === 0) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) {
        return `发现非 OpenUI 赋值语句（自由文本）：“${line.slice(0, 48)}”。请仅输出受控组件赋值语句。`
      }
      statementLines += 1
    }
    for (const ch of line) {
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === inString) inString = null
        continue
      }
      if (ch === '"' || ch === "'") inString = ch
      else if (ch === '(' || ch === '[' || ch === '{') depth += 1
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    }
  }
  if (!partial && statementLines === 0) return '缺少有效的 OpenUI Lang 赋值语句。'
  return null
}

function isOutOfScopeQuestion(question: string, facts: PilotFacts): boolean {
  const unknownAc = (question.match(acRefRegex) ?? [])
    .some(ac => !facts.items.some(item => ac.toUpperCase() === item.id.toUpperCase()))
  return unknownAc || crossSpecRegex.test(question)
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

function filterSuggestions(items: unknown, facts: PilotFacts): string[] {
  if (!Array.isArray(items) || facts.state !== 'ready') return []
  const visibleAc = new Set(facts.items.filter(item => item.state !== 'restricted').map(item => item.id.toUpperCase()))
  const clean: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    if (typeof raw !== 'string') continue
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text || text.length > 60 || unsafeSuggestionRegex.test(text)) continue
    const refs = text.match(acRefRegex) ?? []
    if (refs.some(ac => !visibleAc.has(ac.toUpperCase()))) continue
    if (seen.has(text)) continue
    seen.add(text)
    clean.push(text)
    if (clean.length >= 3) break
  }
  return clean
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
    return { id: item.id, s: item.state, ...(ps.length ? { p: ps } : {}) }
  })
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
    ...(hasRestricted ? { hasRestricted: true } : {}),
    ...(comparisons.length ? { comparisons } : {}),
    ...(delivery.length ? { delivery } : {}),
  }
}

export type OpenUiValidationResult =
  | { ok: true; plan: PilotPlan }
  | { ok: false; errors: string[] }

export function validateOpenUiResponse(
  rawText: string,
  facts: PilotFacts,
  question: string,
  previous: PilotPlan | undefined,
  partial: boolean,
): OpenUiValidationResult {
  const stripped = stripOuterFence(rawText)
  if (!stripped.ok) return { ok: false, errors: [stripped.error] }
  const proseError = checkOnlyOpenUiStatements(stripped.text, partial)
  if (proseError) return { ok: false, errors: [proseError] }

  const programText = !partial && previous?.openui
    ? mergeStatements(previous.openui, stripped.text)
    : stripped.text

  const parsed = openUiParser.parse(programText)
  const errors: string[] = []
  if (!partial) {
    if (parsed.meta.errors.length) {
      for (const err of parsed.meta.errors) {
        errors.push(`${err.component || err.code}: ${err.message}`)
      }
    }
    if (parsed.meta.incomplete) errors.push('OpenUI Lang 语句未闭合或不完整。')
    if (parsed.meta.unresolved.length) errors.push(`存在未定义引用：${parsed.meta.unresolved.join(', ')}`)
    if (parsed.meta.orphaned.length) errors.push(`存在未被 root 引用的孤立语句：${parsed.meta.orphaned.join(', ')}`)
  }
  if (!parsed.root || parsed.root.typeName !== 'Board') {
    errors.push('根节点必须是 Board([...])。')
    return { ok: false, errors }
  }
  const rawChildren = parsed.root.props.children
  if (!Array.isArray(rawChildren)) {
    return { ok: false, errors: [...errors, 'Board 的参数必须是组件引用数组。'] }
  }
  if (errors.length && !partial) return { ok: false, errors }

  const deliveryRefs = new Map(buildDeliveryLinkRefs(facts).map(entry => [entry.ref, entry.linkId]))
  const visibleAcMap = new Map(
    facts.items.filter(item => item.state !== 'restricted').map(item => [item.id.toUpperCase(), item.id]),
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
        const parsedReason = reasonSchema.safeParse(props.reason)
        if (!parsedReason.success) {
          errors.push(`SummaryCallout.reason "${String(props.reason)}" 不在受控原因枚举中。`)
          break
        }
        const reason: PilotReasonCode = parsedReason.data
        if (reason === 'out_of_scope') explicitBoundary = true
        const project = resolveProject(props.project, 'SummaryCallout.project')
        const acIds = resolveAcList(props.acIds, 'SummaryCallout.acIds', 6)
        const compareIndex = resolveCompareIndex(props.compareIndex, 'SummaryCallout.compareIndex')
        blocks.push({
          type: 'SummaryCallout',
          reason,
          ...(project ? { project } : {}),
          ...(acIds ? { acIds } : {}),
          ...(compareIndex !== undefined ? { compareIndex } : {}),
        })
        break
      }
      case 'AcEvidenceMatrix': {
        const project = resolveProject(props.project, 'AcEvidenceMatrix.project')
        const onlyBlocked = typeof props.onlyBlocked === 'boolean' ? props.onlyBlocked : undefined
        const highlightAcIds = resolveAcList(props.highlightAcIds, 'AcEvidenceMatrix.highlightAcIds', 10)
        const expandAcIds = resolveAcList(props.expandAcIds, 'AcEvidenceMatrix.expandAcIds', 5)
        blocks.push({
          type: 'AcEvidenceMatrix',
          ...(project ? { project } : {}),
          ...(onlyBlocked !== undefined ? { onlyBlocked } : {}),
          ...(highlightAcIds ? { highlightAcIds } : {}),
          ...(expandAcIds ? { expandAcIds } : {}),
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
        const items = filterSuggestions(props.items, facts)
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
    if (block.type === 'AcEvidenceMatrix') sections.push('matrix')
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
}

function parseA2ui(text: string, partial: boolean): PilotPlan | undefined {
  const lines = text.split('\n').slice(0, partial && !text.endsWith('\n') ? -1 : undefined).filter(line => line.trim())
  const defined = new Set<PilotSection>()
  let root: PilotSection[] | undefined
  let data: { project?: string; boundary?: true } | undefined
  let created = false
  for (const line of lines) {
    const message = jsonMessage.parse(JSON.parse(line))
    if (Number(!!message.createSurface) + Number(!!message.updateComponents) + Number(!!message.updateDataModel) !== 1)
      throw invalid()
    if (message.createSurface) {
      if (created) throw invalid()
      created = true
      continue
    }
    if (!created) throw invalid()
    if (message.updateDataModel) data = message.updateDataModel.value
    for (const node of message.updateComponents?.components ?? []) {
      if ('children' in node) root = node.children
      else {
        if (node.text !== node.id) throw invalid()
        defined.add(node.id)
      }
    }
  }
  if (!root || (!partial && !data)) return
  const valid = root.filter(id => defined.has(id))
  if (!valid.length || (!partial && valid.length !== root.length)) return
  return { sections: valid, ...data }
}

function hostSimplePlan(raw: PilotPlan, question: string, facts: PilotFacts): PilotPlan {
  const project = raw.project ? facts.projects[Number(raw.project.slice(1)) - 1]?.id : undefined
  if (new Set(raw.sections).size !== raw.sections.length || (raw.project && !project)) throw invalid()
  if (raw.boundary || isOutOfScopeQuestion(question, facts)) {
    return { sections: ['matrix'], boundary: true }
  }
  return { sections: raw.sections, ...(project ? { project } : {}) }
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

function promptFor(question: string, facts: PilotFacts, mode: PilotMode, previous?: PilotPlan) {
  const context = buildModelContext(facts)
  const common = [
    '只选界面结构与参数，不写正文解释，不执行操作。仅引用给定范围，越界则标越界。',
    '区块语义：matrix/AcEvidenceMatrix=阻塞原因与AC凭证；comparison/RoundDiffPanel=轮次或候选差异；engineering/EngineeringHandoff=单工程缺口、谁可继续、办理人与Bot/交付入口（问“谁可以继续”或单工程推进时即使无任务也须包含）。',
    '范围：' + JSON.stringify(context),
    '问题：' + JSON.stringify(question),
  ]
  if (mode === 'vue') {
    return [
      ...common,
      ...(previous ? ['原序：' + JSON.stringify(previous.sections)] : []),
      '只输出一行 JSON：{"sections":["matrix"|"comparison"|"engineering"],"project"?: "pN","boundary"?:true}。',
    ].join('\n')
  }
  if (mode === 'openui') {
    const previousOpenUi = anonymizePreviousForPrompt(previous, facts)
    return [
      ...common,
      ...(previousOpenUi ? ['原视图（可省略未变语句）：\n' + previousOpenUi] : []),
      '仅输出紧凑 OpenUI Lang 赋值，无解释文字；用短变量名(s/m/c/e/f)，省略尾部 null；只放最相关的 1-2 个主区块（可加 s 与按需 f），严禁重复组件：',
      'root = Board([s, ...])',
      'SummaryCallout(reason, project?, acIds?, compareIndex?) reason∈' + JSON.stringify(PILOT_REASON_CODES),
      'AcEvidenceMatrix(project?, onlyBlocked?, highlightAcIds?, expandAcIds?)（阻塞/具体 AC 设 onlyBlocked=true 并高亮展开）',
      'RoundDiffPanel(compareIndex?, onlyDiff?)（差异问题设 onlyDiff=true 与对应 i）',
      'EngineeringHandoff(project?, projects?, focusLinkId?)（问“谁可以继续”/工程缺口/Bot 接续时必选；单工程填 project="pN"，全局填 projects，有交付填 "dN"）',
      'FollowUpSuggestions(items)（按需输出 1-2 条极简中文追问，每条≤14字、纯文本无URL/未知AC；越界或追问无必要时省略）',
      '例1(阻塞): root = Board([s, m, f])',
      's = SummaryCallout("missing_evidence", null, ["AC-08"])',
      'm = AcEvidenceMatrix(null, true, ["AC-08"], ["AC-08"])',
      'f = FollowUpSuggestions(["只看前端谁继续？", "对比上一轮变化？"])',
      '例2(接续): root = Board([s, e, f]) / s = SummaryCallout("missing_evidence", "p1", ["AC-08"]) / e = EngineeringHandoff("p1", null, "d1")',
    ].join('\n')
  }
  return [
    ...common,
    ...(previous ? ['同一依据上的原排序：' + JSON.stringify(previous.sections)] : []),
    '只写 A2UI 1.0 NDJSON，每行一个完整消息，无围栏。先 createSurface，再组件，最后数据。',
    '根为 Column，子组件为 Text，每个子组件的 id 与 text 都是区块名。可拆成数条 updateComponents。',
    JSON.stringify({ version: '1.0', createSurface: { surfaceId: layoutId, catalogId: catalog } }),
    JSON.stringify({ version: '1.0', updateComponents: { surfaceId: layoutId, components: [
      { id: 'root', component: 'Column', children: ['matrix'] }, { id: 'matrix', component: 'Text', text: 'matrix' },
    ] } }),
    JSON.stringify({ version: '1.0', updateDataModel: { surfaceId: layoutId, path: '/', value: { project: 'p1' } } }),
    '全部项目的数据 value 为 {}。超出范围用 {"boundary":true}。',
  ].join('\n')
}

function correctionPromptFor(basePrompt: string, errors: string[]): string {
  return [
    basePrompt,
    '上一次输出未通过工作台结构或引用校验，错误如下：',
    ...errors.slice(0, 6).map(err => '- ' + err),
    '请仅输出修正后的完整 OpenUI Lang 赋值语句，不要输出解释文字。',
  ].join('\n')
}

export type PilotGeneratorInput = {
  question: string
  facts: PilotFacts
  mode: PilotMode
  previous?: PilotPlan
  signal: AbortSignal
  preview: (layout: PilotPlan | undefined) => void
  canContinueCorrection?: () => Promise<boolean>
}

export type PilotGenerator = (input: PilotGeneratorInput) => Promise<{ plan: PilotPlan; model: PilotModelMetrics }>

function configuredPilotModel(): { provider: string; id: string } | undefined {
  const raw = process.env.YSS_WORKBENCH_PROGRESS_PILOT_MODEL?.trim()
  if (!raw) return undefined
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) return undefined
  return { provider: raw.slice(0, slash), id: raw.slice(slash + 1) }
}

function selectFastThinkingLevel(levels: string[] | undefined, attempt: number): string | undefined {
  if (!levels?.length) return undefined
  const preferences = attempt === 1 ? ['off', 'minimal', 'low'] : ['low', 'minimal', 'medium']
  return preferences.find(level => levels.includes(level))
}

export function pilotGenerator(dataDir: string, options?: { model?: { provider: string; id: string } }): PilotGenerator {
  return async ({ question, facts, mode, previous, signal, preview, canContinueCorrection }) => {
    const start = performance.now()
    const runId = newId()
    const privateCwd = join(dataDir, 'tmp', 'spec-progress', runId)
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    const sizeLimit = 8192
    const runSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
    const selectedModel = options?.model ?? configuredPilotModel()
    try {
      const registry = getDefaultAgentRuntimeRegistry()
      const resolved = await registry.resolveAvailableHost(dataDir, {
        preferredOrder: ['dsh', 'pi'],
        requireIsolated: true,
        signal: runSignal,
      })
      if (!resolved) {
        throw new WorkbenchError('UNAVAILABLE', '没有通过核对的只读研判模型。', 503)
      }
      const availableThinkingLevels = [...resolved.probe.status.thinkingLevels]
      const invokePrompt = (opts: Omit<Parameters<typeof registry.runTurn>[1], 'dataDir'> & { dataDir: string }) =>
        registry.runTurn(resolved.host, opts)
      const basePrompt = promptFor(question, facts, mode, previous)
      const maxAttempts = mode === 'openui' ? 2 : 1

      let totalTokens = 0
      let hasTokens = false
      let totalOutputTokens = 0
      let hasOutputTokens = false
      let outputTokensReason: string | undefined
      let totalCharacters = 0
      let provider = ''
      let modelId = ''
      let attempts = 0
      let firstReadableMs: number | null = null
      let lastErrors: string[] = []

      const buildMetrics = (fallback: boolean): PilotModelMetrics => ({
        provider,
        id: modelId,
        tokens: hasTokens ? totalTokens : null,
        outputTokens: hasOutputTokens ? totalOutputTokens : null,
        ...(!hasOutputTokens && outputTokensReason ? { outputTokensReason } : {}),
        characters: totalCharacters,
        durationMs: Math.round(performance.now() - start),
        firstReadableMs: fallback ? null : (firstReadableMs ?? Math.round(performance.now() - start)),
        attempts,
        selfCorrected: attempts > 1,
        fallback,
      })

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (attempt > 1) {
          // Discard any partial preview from attempt 1 before bounded self-correction.
          firstReadableMs = null
          preview(undefined)
          if (runSignal.aborted) throw invalid(buildMetrics(true))
          if (canContinueCorrection && !(await canContinueCorrection())) {
            throw new WorkbenchError('CONFLICT', '依据或访问范围已变化，已中止自纠错。', 409)
          }
        }
        attempts = attempt
        let text = ''
        let overLimit = false
        const attemptController = new AbortController()
        const attemptSignal = AbortSignal.any([runSignal, attemptController.signal])
        const promptText = attempt === 1 ? basePrompt : correctionPromptFor(basePrompt, lastErrors)

        const thinkingLevel = selectFastThinkingLevel(availableThinkingLevels, attempt)
        const result = await invokePrompt({
          dataDir,
          runId: attempt === 1 ? runId : newId(),
          privateCwd,
          readOnly: true,
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(thinkingLevel ? { thinkingLevel } : {}),
          signal: attemptSignal,
          prompt: promptText,
          onText(chunk) {
            if (overLimit) return
            if (text.length + chunk.length > sizeLimit) {
              overLimit = true
              attemptController.abort()
              return
            }
            text += chunk
            if (previous || !chunk.includes('\n')) return
            try {
              if (mode === 'openui') {
                const partial = validateOpenUiResponse(text, facts, question, undefined, true)
                if (partial.ok) {
                  if (firstReadableMs === null) firstReadableMs = Math.round(performance.now() - start)
                  preview(partial.plan)
                }
              } else if (mode === 'a2ui') {
                const partial = parseA2ui(text, true)
                if (partial) {
                  if (firstReadableMs === null) firstReadableMs = Math.round(performance.now() - start)
                  preview(hostSimplePlan(partial, question, facts))
                }
              }
            } catch { /* Never publish unverified partial fragments. */ }
          },
        })

        provider = result.model.provider
        modelId = result.model.id
        if (typeof result.tokensUsed === 'number' && Number.isFinite(result.tokensUsed)) {
          hasTokens = true
          totalTokens += result.tokensUsed
        }
        if ('outputTokens' in result && typeof result.outputTokens === 'number' && Number.isFinite(result.outputTokens)) {
          hasOutputTokens = true
          totalOutputTokens += result.outputTokens
        } else if ('outputTokensReason' in result && typeof result.outputTokensReason === 'string' && !outputTokensReason) {
          outputTokensReason = result.outputTokensReason
        } else if (!hasOutputTokens && !outputTokensReason) {
          outputTokensReason = '当前模型通道未返回独立输出 token 计数'
        }

        const content = result.text.trim()
        totalCharacters += content.length

        if (overLimit || content.length > sizeLimit || !content || result.stopReason !== 'end_turn') {
          lastErrors = [overLimit || content.length > sizeLimit ? '输出超过长度上限，请精简组件参数。' : '输出为空或未正常结束。']
          continue
        }

        if (mode === 'openui') {
          const validated = validateOpenUiResponse(content, facts, question, previous, false)
          if (validated.ok) {
            return { plan: validated.plan, model: buildMetrics(false) }
          }
          lastErrors = validated.errors
          continue
        }

        if (mode === 'a2ui') {
          try {
            const parsed = parseA2ui(content, false)
            if (parsed) return { plan: hostSimplePlan(parsed, question, facts), model: buildMetrics(false) }
          } catch { /* Handled uniformly with metrics preserved. */ }
          throw invalid(buildMetrics(true))
        }

        try {
          const parsed = vuePlanSchema.parse(JSON.parse(content))
          return { plan: hostSimplePlan(parsed, question, facts), model: buildMetrics(false) }
        } catch {
          throw invalid(buildMetrics(true))
        }
      }

      preview(undefined)
      throw invalid(buildMetrics(true))
    } finally {
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }
}
