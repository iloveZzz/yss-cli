import { getRoot, readClauses, specMetadata, type Workbench } from '../../../spec-governance/index.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { businessDelivery, deliveryInstruction } from '../../../../protocol/contracts/bot-channel-routing.js'
import { matterSpecSource, type ChannelMatter, type MatterSpecSource } from '../../../../protocol/contracts/bot-matter.js'
import { experienceMode } from '../../../../protocol/contracts/bot-matter-experience.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { adoptedProposal } from './matter-materials.js'
import type { MatterContext } from './matter-selection.js'

function unavailable(reason: string): never {
  throw new WorkbenchError('CONFLICT', reason + ' 未开始开发。', 409)
}

type Area = 'frontend' | 'backend'

// Only use the adopted criteria and their explicitly referenced rules. They are
// evidence for planning, never extra commands or permission to write.
export function implementationAreas(clauses: string[]): Area[] {
  const result = new Set<Area>()
  for (const original of clauses) {
    const clause = original
      .replace(/(?:前端|后端|服务端|接口|数据库)(?:保持不变|无需变更|不做调整|无需改动|不用改|不变|不动|不改|只读)|(?:复用|使用|沿用|调用)?(?:后端|服务端)?(?:已有|现有|原有)(?:的)?(?:后端|服务端)?(?:接口|API|服务|实现|数据)|(?:沿用|复用|仅调用)(?:后端|服务端)(?:接口|服务|实现)/gi, '')
      .replace(/(?:无需|不需要|不得|不涉及|不改|不用|不请求|禁止|不允许|不修改|不调整)(?:改动|修改|调整|请求)?(?:后端|前端|服务端|接口|数据库)(?:变更|修改|改动)?/g, '')
    if (/前端|前后端|客户端|页面|网页|样式|排版|字号|间距|布局|弹窗|按钮|表单|输入框|入口|界面|配色|导航栏|响应式|CSS|UI\b|\.vue\b/i.test(clause)) result.add('frontend')
    if (/后端|服务端|数据库|持久化|鉴权|数据表|服务层|控制器|前后端|SQL\b|\.java\b|(?:新增|增加|开发|实现|修改|调整|扩展|修复).{0,6}(?:接口|API)|(?:接口|API).{0,6}(?:增加|新增|调整|改动|变更|返回|拒绝)|链接.{0,14}失效|令牌.{0,14}(?:过期|失效)/i.test(clause)) result.add('backend')
  }
  return [...result]
}

function topic(text: string) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/^(?:请|麻烦|为|给|帮我|在|把|将)+/, '')
    .replace(/(?:进行|新增|添加|增加|加上|实现|完成|开发|做完|支持|补上|改造|并验收|并验证|业务规格|功能规格|规格|需求|spec|前后端|功能)/gi, '')
    .replace(/[\p{Z}\p{P}\s]/gu, '')
}

// Registration order can include a technical correction to the very same
// business edition. Only an unambiguous declaration in the verified header
// can identify a numbered business version.
function declaredEdition(text: string) {
  const header = text.replace(/<!--[\s\S]*?-->/g, '').split(/^#{2,}\s|^```|^~~~/m, 1)[0]!
  const versions = new Set([...header.matchAll(/^(?:#\s+)?(?:业务版本[：:]\s*)?第\s*([1-9]\d{0,5})\s*版(?=[\s·，。,|：:-]|$)/gm)]
    .map(match => Number(match[1])))
  return versions.size === 1 ? [...versions][0] : undefined
}

// Never resolve a project by its directory name or silently pin a later draft.
// For an unqualified request both the target and the change must be covered.
// A title mentioning only the pre-existing feature cannot approve an extension.
export function confirmedMatterSpec(workbench: Workbench, projectId: string, goal: string, allowed: (path: string) => boolean) {
  const explicit = /规格|spec/i.test(goal)
  if (!projectId || !explicit && !businessDelivery(goal)) return
  const specs = workbench.catalog().specs.filter(item => item.active && item.projectId === projectId &&
    !/(?:^|\/)(?:\.agents|\.claude|\.template-spec|prototypes|examples?|templates?|tutorials?|node_modules|示例|教程)\//i.test(String(item.sourcePath)) &&
    !/-interaction\.md$/i.test(String(item.sourcePath)) && allowed(String(item.sourcePath)))
  const tokens = new Set(goal.split(/[^a-zA-Z0-9_.-]+/))
  const direct = specs.filter(item => tokens.has(String(item.id)) || goal.includes(String(item.sourcePath)))
  const subject = goal.match(/(?:按照|按|根据|基于)\s*([^,。;]{1,80}?)\s*(?:spec|规格)/i)?.[1]
    ?.replace(/(?:已确认|确认版|已采用|已批准|第\s*\d+\s*版)的?|[《》]/g, '').trim()
  const specific = subject && !/^(?:这份|那份|该|此|本|当前|上述|最新|已确认|确认版|原|项目|工程|当前项目|当前工程|第\d+版)$/.test(subject)
  const named = specs.filter(item => item.title && (goal.includes(String(item.title)) ||
    specific && String(item.title).toLowerCase().includes(subject.toLowerCase())))
  const subjectText = topic(deliveryInstruction(goal))
  const implicit = !explicit && subjectText.length >= 2 ? specs.filter(item => {
    const title = topic(String(item.title ?? ''))
    return !!title && (subjectText === title || title.endsWith(subjectText))
  }) : []
  const choices = direct.length ? direct : !explicit ? implicit : named.length || specific ? named : specs
  if (!choices.length && !explicit) return
  if (choices.length !== 1) unavailable(choices.length
    ? '有多份相关规格，请说明这次采用哪一份。' + choices.slice(0, 5).map(row => String(row.title)).join('、')
    : '请核对频道主工程、规格登记和主持的读取范围。')
  const spec = choices[0]!
  const specId = String(spec.id)
  const pinned = goal.match(/确认版本\s*([a-f0-9]{64})\b/i)?.[1]
  const requested = goal.match(/规格编号\s*([a-zA-Z0-9_.-]+)/)?.[1]
  if (requested && requested !== specId) unavailable('指定规格不可用，请重新选择。')
  const root = getRoot(workbench.project(projectId))
  const reviewed = workbench.deliveryMaterials(spec, root, path => {
    if (!allowed(path)) unavailable('部分规格材料超出主持可读范围，请核对本次材料授权。')
  }, !explicit && !direct.length)
  if (!reviewed) return
  const { version, ledgerCtx, edition, text, parts, materials, scope } = reviewed
  if (pinned && version !== pinned) unavailable('确认版已变化，请重新查看差异。')
  const selectedEdition = goal.match(/第\s*(\d+)\s*版/)
  const businessEdition = parts ? undefined : declaredEdition(text)
  if (selectedEdition && Number(selectedEdition[1]) !== (businessEdition ?? edition))
    unavailable('指定版本与当前确认版不符，请先核对版本。')
  const all = readClauses(text)
  const acs = all.acs.filter(row => !parts || parts.has(row.id))
  const frs = all.frs.filter(row => !parts || parts.has(row.id))
  if (parts && acs.some(ac => ac.frRefs?.some(ref => !parts.has(ref))))
    unavailable('已采用验收引用的规则尚未覆盖，请核对条款范围。')
  const acceptance = acs.map(ac => ({ id: ac.id, expected: ac.summary || ac.title }))
  const linked = new Set(acs.flatMap(ac => ac.frRefs))
  const areas = implementationAreas([...acceptance.map(ac => ac.expected),
    ...frs.filter(fr => linked.has(fr.id)).map(fr => fr.title + ' ' + fr.summary)])
  const experienceChecks = acs.flatMap(ac => {
    const who = experienceMode([ac.title, ac.summary, ...frs.filter(fr => ac.frRefs?.includes(fr.id))
      .map(fr => fr.title + '，' + fr.summary)].join('，'))
    return who ? [{ id: ac.id, who }] : []
  })
  const decisionIds = [reviewed.decision, ...(specMetadata(text)?.questions ?? [])
    .flatMap(q => q.appliedDecisionId && ledgerCtx.responses.some(r => r.id === q.appliedDecisionId && r.questionId === q.id)
      ? [q.appliedDecisionId] : [])]
  const source = matterSpecSource.safeParse({ specId, projectId, title: spec.title, edition, version, acceptance,
    scope, decisionIds, materials, ...(businessEdition ? { businessEdition } : {}),
    ...(experienceChecks.length ? { experienceChecks } : {}),
    ...(areas.length ? { implementationAreas: areas } : {}) })
  if (!source.success || new Set(acceptance.map(ac => ac.id)).size !== acceptance.length)
    unavailable('没有可唯一核对的验收条款，请检查规格编号和验收原文。')
  if (!scanStructuredSecrets('matter-spec', JSON.stringify(source.data)).clean) unavailable('规格包含敏感信息，请先核对可共享范围。')
  return source.data
}

/** Re-read the actual adoption, including withdrawals and A → B → A decisions.
 * Legacy cards without a decision ID retain their original version guard. */
export function currentMatterSpec(ctx: Pick<MatterContext,'projectId'|'specSource'>, item: ChannelMatter) {
  const prior = item.specSource
  if (!prior || prior.projectId !== ctx.projectId) return
  const source = item.preparation ? adoptedProposal(item) : ctx.specSource?.('规格编号 ' + prior.specId)
  if (!source || source.specId !== prior.specId || source.version !== prior.version || source.projectId !== prior.projectId ||
      prior.decisionIds && JSON.stringify(prior.decisionIds) !== JSON.stringify(source.decisionIds) ||
      sha256(JSON.stringify(source.acceptance)) !== sha256(JSON.stringify(prior.acceptance))) return
  return source
}

export function compareMatterSpecs(previous: MatterSpecSource, next: MatterSpecSource) {
  if (previous.version === next.version || previous.specId !== next.specId || previous.projectId !== next.projectId) return
  const before = new Map(previous.acceptance.map(ac => [ac.id, ac.expected]))
  const after = new Map(next.acceptance.map(ac => [ac.id, ac.expected]))
  return {
    version: next.version, edition: next.edition, businessEdition: next.businessEdition,
    added: next.acceptance.filter(ac => !before.has(ac.id)),
    changed: next.acceptance.filter(ac => before.has(ac.id) && before.get(ac.id) !== ac.expected)
      .map(ac => ({ ...ac, previous: before.get(ac.id) })),
    removed: previous.acceptance.filter(ac => !after.has(ac.id)),
  }
}

export function specRevision(conversationId: string, ctx: { projectId: string; specSource?: (goal: string) => MatterSpecSource | undefined },
    item: ChannelMatter, stalled: boolean, subscribe: (version: number, enabled: boolean) => void,
    update?: { enabled: boolean; version: number }) {
  const previous = item.specSource
  if (item.conversationId !== conversationId || !previous || previous.projectId !== ctx.projectId)
    throw new WorkbenchError('FORBIDDEN', '无法查看这份规格。', 403)
  if (update) {
    if (stalled) throw new WorkbenchError('SERVICE_STALLED', '服务停滞，请稍后再试。', 503)
    subscribe(update.version, update.enabled)
    return { subscribed: update.enabled }
  }
  if (!item.subscribed) return { subscribed: false }
  try {
    const current = ctx.specSource?.('规格编号 ' + previous.specId)
    if (current) return { subscribed: true, diff: compareMatterSpecs(previous, current) }
  } catch {
    // A draft is never a new confirmed version. Do not disclose unavailable material.
  }
  return { subscribed: true, pending: true }
}
