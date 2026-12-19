import type { MatterDelivery } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import type { MatterDeliveryOrigins } from './matter-delivery-origin.js'

/** Read the signed delivery; channel control must never mutate the original task or its receipts. */
export function projectDelivery(row: ModelRow | null, readable: (id: string) => boolean, origins?: MatterDeliveryOrigins): MatterDelivery | null {
  if (!row) return null
  const scope = asArray(row.scopes).at(-1)
  const implement = asObject(scope?.implement)
  const projectIds = [...new Set([implement.projectId, asObject(scope?.review).projectId]
    .filter((id): id is string => typeof id === 'string' && !!id))]
  if (!scope || !projectIds.length || !projectIds.every(readable)) return null
  const source = asObject(row.source)
  const frozen = asArray(row.freezes).filter(f => f.revision === scope.revision).at(-1)
  const receipt = asArray(row.receipts).at(-1)
  const origin = origins?.read(row)
  const signed = !!frozen?.id && !!frozen.digest && !!source.specId && !!source.version && !!receipt && receipt.passed === true &&
    asObject(receipt.frozen).digest === frozen.digest &&
    asObject(receipt.frozen).id === frozen.id && asObject(receipt.frozen).revision === scope.revision &&
    asObject(receipt.source).version === source.version && asObject(receipt.source).specId === source.specId
  const signedIds = new Set(signed && Array.isArray(receipt?.items) ? receipt.items : [])
  const measured = new Set(Array.isArray(row.measuredItems) ? row.measuredItems : [])
  const items = asArray(scope.items)
  const verified = !!frozen?.digest && !!source.version && !!items.length && items.every(item => measured.has(item.id))
  const gaps = [...(origin?.gaps ?? [])]
  if (row.blocked) gaps.push(String(row.blocked))
  if (asObject(row.teamBinding).mode === 'teamBound') {
    if (!origin?.team || !frozen?.digest || asArray(row.freezes).at(-1)?.id !== frozen.id) gaps.push('请核对当前团队交付的冻结版本。')
  } else {
    if (!verified) gaps.push(...items.filter(item => !signedIds.has(item.id)).map(item => String(item.id)))
    if (!verified && (!signed || !items.length)) gaps.push('当前受测版本缺少完整的实测依据')
    if (!verified && row.status !== 'passed' && !gaps.length) gaps.push('原交付仍未通过验收')
  }
  const accepted = gaps.length === 0
  return {
    id: String(row.id), title: String(source.title || asObject(scope.draft).goal || row.id),
    status: String(row.status ?? 'unknown'), accepted, projectIds, gaps,
    version: [source.version, '范围 ' + scope.revision, frozen?.id, ...(origin?.versions ?? [])].filter(Boolean).join(' · '),
    scope: String(asObject(scope.draft).goal ?? ''), owner: String(implement.assistantName ?? implement.assistantId ?? ''),
  }
}

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, '')

function business(value: string) {
  return new Set(normalized(value).match(/crm|商城|订单|客户|联系人|患者|财务|库存|商品|合同|支付|报表|供应商|员工|物流|发票|账户|会员|采购|仓储|工单/g) ?? [])
}

function subject(value: string) {
  return normalized(value)
    .replace(/(?:翻页|分页|换页)(?:后)?(?:跳回|回到|返回|跳到|回了?)(?:首页|第[一1]页)/g, '分页回首页')
    .replace(/翻页|第[一二三四五六七八九\d]+页|换页|页码/g, '分页')
    .replace(/请|前后端|前端|后端|修复|修正|解决|失效|故障|跟进|异常|问题|一起|处理|列表|的/g, '')
}

export function matchingDeliveries(rows: ModelRow[], goal: string, readable: (id: string) => boolean, projectIds: string[] = []) {
  const excluded = /(?:不(?:要|用|必|再)?|别|禁止)(?:自动)?(?:关联|挂接|绑定)|仅(?:供)?参考|只(?:是)?参考|两件事|(?:仅|只)(?:查询|查看|查一下)/.test(goal)
  const text = normalized(goal)
  if (!text) return []
  const target = business(goal.replace(/[a-z0-9]+[-_.][a-z0-9._-]+/gi, ' '))
  const identifiers = new Set(goal.toLowerCase().match(/[a-z0-9][a-z0-9._-]*/g) ?? [])
  return rows.flatMap(row => {
    if (row.status === 'canceled') return []
    const delivery = projectDelivery(row, readable)
    if (!delivery) return []
    const source = asObject(row.source)
    const binding = asObject(row.teamBinding)
    const explicit = [delivery.id, source.specId, binding.stepId, binding.roundId].some(key =>
      typeof key === 'string' && identifiers.has(key.toLowerCase()))
    const domain = business([delivery.id, source.specId, delivery.title, delivery.scope, ...delivery.projectIds].join(' '))
    const overlap = [...target].some(term => domain.has(term))
    const differentObject = [...target].some(term => !domain.has(term)) && [...domain].some(term => !target.has(term) && term !== 'crm')
    const mismatch = domain.size > 0 && target.size > 0 && (!overlap || differentObject)
    const sameProject = delivery.projectIds.every(id => projectIds.includes(id))
    const related = [delivery.title, delivery.scope].some(value => {
      const key = subject(value)
      const query = subject(text)
      return key.length >= 2 && (query.includes(key) || (query.includes('分页') && key.includes('分页') && overlap))
    })
    if (!explicit && (mismatch || !related)) return []
    const scopeMatches = subject(delivery.scope)
    const consistent = scopeMatches.length >= 2 && subject(text).includes(scopeMatches)
    if (excluded && (!consistent || mismatch || /仅查询|只查询|只查看/.test(goal))) return []
    return [{ ...delivery, trusted: !excluded && explicit && sameProject && !mismatch && related &&
      (!domain.size || overlap) && consistent }]
  })
}
