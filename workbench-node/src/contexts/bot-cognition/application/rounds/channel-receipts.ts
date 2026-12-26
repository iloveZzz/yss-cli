import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import type { WorkbenchStore } from '../../../../store.js'
import type { ChatMediaStore } from '../../../capability-tools/index.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'

type ReceiptContext = {
  store: Pick<WorkbenchStore, 'commitEffects' | 'jobByRequest'>
  directoryRepo: Pick<BotDirectoryRepository, 'find' | 'has'>
  chatMedia?: Pick<ChatMediaStore, 'restoreUnacceptedImages'>
  jobLedger: Pick<JobLedgerPort, 'findJob'>
}

// The request id alone is not authority to change another conversation.
export function channelReceiptAddress(conversationId: string, requestId: string) {
  return { kind: 'botChannelReceipt' as const, id: sha256(JSON.stringify([conversationId, requestId])) }
}

export function channelSubmission({ store, directoryRepo }: Pick<ReceiptContext, 'store' | 'directoryRepo'>, conversationId: string, requestId: string) {
  const key = channelReceiptAddress(conversationId, requestId)
  if (directoryRepo.has(key.kind, key.id))
    throw new WorkbenchError('CONFLICT', '原请求已撤回或已有受理记录，请核对原回执。', 409, { botRequestPending: 'true' })
  return {
    stage(jobId: string, images: string[]) {
      const payload = { id: key.id, conversationId, jobId }
      const absent = { ...key, mustNotExist: true }
      // The image index lives outside SQLite. Reserve the exact bindings before touching it.
      if (images.length) store.commitEffects({
        guards: [absent],
        records: [{ ...key, payload: { ...payload, version: 1, state: 'binding', images } }],
      })
      return {
        guard: images.length ? { ...key, expectedVersion: 1 } : absent,
        record: { ...key, payload: { ...payload, version: 2, state: 'accepted' } },
      }
    },
  }
}

// Called only after checking the job and in-process admission. A read miss never unlocks a draft.
// Closing and accepting compete for the same record in the job transaction.
export function checkChannelReceipt({ store, directoryRepo, jobLedger, chatMedia: media }: ReceiptContext,
  conversationId: string, requestId: string, withdraw: boolean) {
  const key = channelReceiptAddress(conversationId, requestId)
  const row = directoryRepo.find(key.kind, key.id)
  if (row?.state === 'closed') return { state: 'notAccepted' }
  if (store.jobByRequest(requestId) || row && row.state !== 'binding' && row.state !== 'restoring')
    return { state: 'pending' }
  // Only the same id can compete for this slot. A miss is not permission to
  // discard the draft, issue another id or bypass the transaction guard.
  if (!withdraw) return { state: 'pending', canWithdraw: true, unreserved: !row }

  const closed = { ...key, payload: { id: key.id, conversationId, version: 3, state: 'closed' } }
  if (!row) {
    store.commitEffects({ guards: [{ ...key, mustNotExist: true }], records: [closed] })
  } else {
    if (!media || row.conversationId !== conversationId || typeof row.jobId !== 'string' ||
        !Array.isArray(row.images) || !row.images.every(id => typeof id === 'string') ||
        jobLedger.findJob(row.jobId)) return { state: 'pending' }
    // Fence off the old job first. A crash during repair can safely resume this exact operation.
    if (row.state === 'binding') store.commitEffects({
      guards: [{ ...key, expectedVersion: 1 }],
      records: [{ ...key, payload: { ...row, version: 2, state: 'restoring' } }],
    })
    media.restoreUnacceptedImages(conversationId, row.jobId, row.images)
    store.commitEffects({ guards: [{ ...key, expectedVersion: 2 }], records: [closed] })
  }
  return { state: 'notAccepted' }
}
