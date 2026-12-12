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
  const gaps = [...(origin?.gaps ?? [])]
  if (row.blocked) gaps.push(String(row.blocked))
  if (asObject(row.teamBinding).mode === 'teamBound') {
    if (!origin?.team || !frozen?.digest || asArray(row.freezes).at(-1)?.id !== frozen.id) gaps.push('请核对当前团队交付的冻结版本。')
  } else {
    const items = asArray(scope.items)
    gaps.push(...items.filter(item => !signedIds.has(item.id)).map(item => String(item.id)))
    if (!signed || !items.length) gaps.push('当前范围及冻结版本尚无有效验收通过回执')
    if (row.status !== 'passed' && !gaps.length) gaps.push('原交付仍未通过验收')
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

export function matchingDeliveries(rows: ModelRow[], goal: string, readable: (id: string) => boolean) {
  const text = normalized(goal)
  if (!text) return []
  return rows.flatMap(row => {
    if (row.status === 'canceled') return []
    const delivery = projectDelivery(row, readable)
    if (!delivery) return []
    const source = asObject(row.source)
    const matches = [delivery.title, delivery.scope, delivery.id, source.specId, asObject(row.teamBinding).stepId, asObject(row.teamBinding).roundId].some(raw => {
      if (!raw) return false
      const key = normalized(String(raw))
      return key === text || (key.length >= 4 && text.includes(key))
    })
    return matches ? [delivery] : []
  })
}
