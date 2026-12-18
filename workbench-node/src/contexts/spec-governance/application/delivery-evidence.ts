import type { AcStatusBucket, AuthorityAcRecord } from '../domain/spec-clauses-model.js'
import type { deliveryVersions } from './delivery-versions.js'

export interface BotLocalDeliveryEvidenceInput {
  itemId: string
  frozenId: string
  outcome: 'passed' | 'failed' | 'notRun' | 'unverified'
  method: string
  observation: string
}

export interface BotLocalDeliveryReceiptInput {
  frozenId: string
  items: string[]
  passed: boolean
  operator: string
  reason: string
}

export interface BotLocalDeliveryInput {
  goal: string
  revision: number
  trashed: boolean
  id: string
  status: string
  sourceVersion: string
  scopedItemIds: string[]
  latestFreezeId: string | null
  evidences: BotLocalDeliveryEvidenceInput[]
  receipts: BotLocalDeliveryReceiptInput[]
}

// Canceled tasks can still describe a risk. Never carry a positive finding into another version.
export function extractBotLocalAuthorityRecords(
  tasks: BotLocalDeliveryInput[],
  versions: ReturnType<typeof deliveryVersions>,
  diskDigest: string | null,
  normalizedDigest: string | null,
) {
  const matchesCurrent = (t: BotLocalDeliveryInput) => versions.adopted
    ? versions.adopted === t.sourceVersion
    : [diskDigest, normalizedDigest].includes(t.sourceVersion)
  const selectedTasks = tasks.filter(task => !task.trashed || ['passed', 'canceled'].includes(task.status))
  const currentRefs = new Set(selectedTasks.filter(t => matchesCurrent(t) && t.status !== 'canceled').flatMap(t => t.scopedItemIds))
  const distinct = new Set(selectedTasks.filter(t => t.status !== 'canceled').map(t => t.sourceVersion))
  const drifted = Boolean(versions.disk) || (distinct.size === 1 && !currentRefs.size)
  const rankOf = (bucket: AcStatusBucket): number => {
    switch (bucket) {
      case 'failedOrReturned': return 4
      case 'missingEvidence': return 3
      case 'awaitingOrReview': return 2
      case 'passed': return 1
      default: return 0
    }
  }

  const byAc = new Map<string, AuthorityAcRecord>()

  for (const task of selectedTasks) {
    const latestFreezeId = task.latestFreezeId
    const latestReceipt = latestFreezeId ? task.receipts.findLast(r => r.frozenId === latestFreezeId) : undefined

    for (const itemId of task.scopedItemIds) {
      const relevantEvs = task.evidences.filter(ev =>
        ev.itemId === itemId && ev.frozenId === latestFreezeId)
      const lastEv = relevantEvs.findLast(ev => ev.outcome === 'failed') ?? relevantEvs.at(-1)
      const receiptCovers = Boolean(latestReceipt?.items.includes(itemId))

      let bucket: AcStatusBucket
      let rawState: string
      if (lastEv?.outcome === 'failed' || (receiptCovers && latestReceipt?.passed === false)) {
        bucket = 'failedOrReturned'
        rawState = latestReceipt?.passed === false ? 'returned' : 'failed'
      } else if (!lastEv || lastEv.outcome === 'notRun') {
        bucket = 'missingEvidence'
        rawState = lastEv?.outcome ?? 'notRun'
      } else if (lastEv.outcome === 'unverified') {
        bucket = 'awaitingOrReview'
        rawState = 'unverified'
      } else if (lastEv.outcome === 'passed') {
        if (receiptCovers && latestReceipt?.passed === true) {
          bucket = 'passed'
          rawState = drifted ? 'passedOldVersion' : 'passed'
        } else {
          bucket = 'awaitingOrReview'
          rawState = 'passedPendingReceipt'
        }
      } else {
        bucket = 'missingEvidence'
        rawState = 'notRun'
      }

      const negative = bucket === 'failedOrReturned'
      if (!negative && (task.status === 'canceled' || (!matchesCurrent(task) && currentRefs.has(itemId)))) continue
      if (bucket === 'passed' && !matchesCurrent(task)) {
        bucket = 'awaitingOrReview'
        rawState = 'passedOldVersion'
      }
      const candidate: AuthorityAcRecord = {
        id: itemId,
        rawState,
        bucket,
        required: true,
        excluded: false,
        evidenceCount: relevantEvs.length,
        evidenceSummary: (task.trashed ? '任务已移入回收站 · ' : '') + (lastEv
          ? `${lastEv.outcome} · ${lastEv.method}${lastEv.observation ? `：${lastEv.observation.slice(0, 120)}` : ''}`
          : '已纳入 Bot 交付任务范围，尚未记录实测证据'),
        decisionSummary: receiptCovers && latestReceipt
          ? `${latestReceipt.passed ? '已人工确认通过' : '已人工退回'}（${latestReceipt.operator}）${latestReceipt.reason ? `：${latestReceipt.reason}` : ''}`
          : undefined,
        targetLink: {
          kind: 'bot',
          deliveryId: task.id,
          frozenId: latestFreezeId ?? undefined,
          itemId,
        },
      }

      const prev = byAc.get(itemId)
      if (!prev || rankOf(candidate.bucket) > rankOf(prev.bucket)) {
        byAc.set(itemId, candidate)
      } else if (prev && candidate.evidenceCount > 0) {
        prev.evidenceCount += candidate.evidenceCount
      }
    }
  }

  if (byAc.size === 0) return null
  const [single] = distinct
  const adoptedSpecDigest = distinct.size === 1 && !versions.disk ? single : versions.adopted || null
  return {
    authorityAcs: byAc,
    adoptedSpecDigest,
    specDigestDrifted: drifted,
  }
}
