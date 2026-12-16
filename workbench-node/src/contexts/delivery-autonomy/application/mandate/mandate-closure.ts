import { WorkbenchError } from '../../../../protocol.js'
import { isTerminalMandateState } from '../../domain/mandate-state-machine.js'
import { isTerminalQueueStatus, type UnifiedQueueService } from '../../infrastructure/unified-queue.js'
import type { BotMandateService } from './bot-mandate-service.js'

/** Re-read the authoritative queue and process leases. A stop request alone is not a receipt. */
export class MandateClosure {
  constructor(private readonly mandates: BotMandateService, private readonly queue: UnifiedQueueService) {}

  private read(id: string, deliveryId: string) {
    const seen = new Set<string>()
    let record = this.mandates.getMandate(id)
    while (record.mandate.supersededById) {
      if (seen.has(record.mandate.id)) throw new WorkbenchError('CONFLICT', '委托版本链异常。', 409)
      seen.add(record.mandate.id)
      record = this.mandates.getMandate(record.mandate.supersededById)
    }
    if (record.mandate.deliveryId !== deliveryId || !record.queueItem || record.queueItem.ref.mandateId !== record.mandate.id) {
      throw new WorkbenchError('CONFLICT', '无法核对原委托和队列归属。', 409)
    }
    return { mandate: record.mandate, item: record.queueItem }
  }

  closed(id: string, deliveryId: string): boolean {
    const { mandate, item } = this.read(id, deliveryId)
    return isTerminalMandateState(mandate.status) && isTerminalQueueStatus(item.status) && !this.queue.leasesForItem(item).length
  }

  async request(id: string, deliveryId: string): Promise<boolean> {
    const { mandate, item } = this.read(id, deliveryId)
    const version = mandate.version
    if (['queued', 'running', 'auto_review'].includes(mandate.status)) {
      await this.mandates.revoke(mandate.id, { version })
    } else if (mandate.status === 'suspended') {
      await this.mandates.resolveSuspension(mandate.id, { version, action: 'cancel' })
    } else if (item.status === 'paused' || item.status === 'revoking_paused') {
      const verified = item.closureVerified ? item : await this.queue.verifyClosure(item.id, { version: item.version })
      await this.queue.command(item.id, { action: 'terminate', version: verified.version })
    }
    return this.closed(id, deliveryId)
  }
}
