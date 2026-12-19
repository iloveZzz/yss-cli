import type { DeliveryWindow, StoredDeliveryTask, StoredFrozenSnapshot } from '../../../delivery-autonomy/index.js'
import type { DeliveryCandidate } from '../../../execution-sandbox/index.js'
import type { ModelRow } from '../../../../store.js'
import type { Role } from '../../domain/team-protocol.js'

export interface TeamConsistencyResult {
  window?: DeliveryWindow
  ok: boolean
  offline?: boolean
  canRebind: boolean
  specDigestChanged: boolean
  reason?: string
  latestGoalVersion?: string
  latestCandidate?: string
}

export interface TeamOverviewContext {
  configured: boolean
  accountId: string | null
  delegatedBy?: string
  freshness: 'online' | 'cached' | 'unavailable'
  readAt: string | null
  permissionsByProject: Map<string, Role[]>
}

/**
 * Anti-corruption persistence port backed by `delivery-autonomy`'s `DeliveryRepository` & `MandateRepository`
 * so `contexts/team-forge/application/bridge/**` never directly touches foreign SQLite record kinds (R7).
 */
export interface TeamBridgeDeliveryPort {
  saveDeliveryTask(task: StoredDeliveryTask): void
  findFrozenSnapshot(frozenId: string): StoredFrozenSnapshot | null
  findDeliveryCandidate(candidateKey: string): DeliveryCandidate | null
  listDeliveryTaskRows(): ModelRow[]
  listMandateRows(): ModelRow[]
  readEvidenceBasisText(
    evidenceId: string,
    frozen: { id: string, revision: number, digest: string },
  ): { basis: { reference: string | null }, text: string } | null
}

export interface TeamBridgeDeliveryServicePort {
  readBoundSpec(task: StoredDeliveryTask, items?: readonly string[]): string
  getTaskRecord(deliveryId: string): { task: StoredDeliveryTask }
}
