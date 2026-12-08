import { historicalJob, recordedJob } from '../../kernel/storage/history.js'
import { readJob } from '../../kernel/storage/local-activities.js'
import { identifier, opaqueId, WorkbenchError } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'

/**
 * Typed persistence boundary for workbench jobs, job events, and legacy agent queues.
 * Encapsulates extension-record keys (`job`, `agentQueue`) so transport and application
 * layers never query raw extension strings directly (FR-10 / Paseo Store Surface Rule).
 */
export class JobRepository {
  constructor(private readonly store: WorkbenchStore) {}

  exists(jobId: string): boolean {
    return this.store.extensionById('job', opaqueId.parse(jobId)) !== null
  }

  getRequired(jobId: string, includeDelivery = true): ModelRow {
    return readJob(this.store, opaqueId.parse(jobId), includeDelivery)
  }

  listVisible(canDeliver: boolean, isVisible: (job: ModelRow) => boolean): ModelRow[] {
    const raw = this.store.extensionRows('job')
    const base = canDeliver ? raw : raw.filter(historicalJob)
    return base.map(recordedJob).filter(isVisible)
  }

  events(jobId: string, after: number) {
    return this.store.jobEvents(opaqueId.parse(jobId), after)
  }

  getAgentQueue(runId: string): ModelRow {
    const id = identifier.parse(runId)
    const queue = this.store.extensionById('agentQueue', id)
    if (!queue) throw new WorkbenchError('NOT_FOUND', '未找到已保存的续办队列。', 404)
    return queue
  }
}
