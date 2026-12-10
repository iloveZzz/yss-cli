import { historicalJob, recordedJob, terminalJobStatus } from './history.js'
import { loadJobPreview, setJobVisibility } from './job-preview.js'
import { localActivities, localActivity, readJob } from './local-activities.js'
import {
  createBackupArchive,
  executeRestoreArchive,
  executeStorageMaintenance,
  previewRestoreArchive,
} from './local-backup-maintenance.js'
import { localHistory } from './local-records.js'
import { listRecoveryRequiredJobs, resolveRecoveryJob } from './local-recovery-disposal.js'
import { localSystem } from '../runtime/local-settings.js'
import { opaqueId } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import { assertRecordKindOwner } from './record-ownership.js'

export interface JobLedgerPort {
  revision(): number
  dataDir(): string
  jobExists(id: string): boolean
  findJob(id: string): ModelRow | null
  listJobs(): ModelRow[]
  listJobsByConversationId(conversationId: string): ModelRow[]
  readJob(id: string, includeBot?: boolean): ModelRow
  listVisibleJobs(canDeliver: boolean, isVisible: (job: ModelRow) => boolean): ModelRow[]
  countActivePiJobs(isPiHost: (host: unknown) => boolean): number
  jobEvents(id: string, after: number): ReturnType<WorkbenchStore['jobEvents']>
  desktopNotificationCursor(): number
  desktopNotificationPage(after: number): ReturnType<WorkbenchStore['desktopNotificationPage']>
  requestReceipt(id: string): ReturnType<WorkbenchStore['requestReceipt']>
  acknowledgeRequest(id: string): void
  pendingRequests(): ReturnType<WorkbenchStore['pendingRequests']>
  loadJobPreview(query?: unknown): ReturnType<typeof loadJobPreview>
  setJobVisibility(id: string, body: unknown, query: unknown): ReturnType<typeof setJobVisibility>
  listRecoveryRequiredJobs(): ReturnType<typeof listRecoveryRequiredJobs>
  resolveRecoveryJob(id: string, body: unknown): ReturnType<typeof resolveRecoveryJob>
  activities(jobId: string, query: unknown, signal: AbortSignal): Promise<unknown>
  activity(jobId: string, first: string, signal: AbortSignal): Promise<unknown>
  history(query: unknown): ReturnType<typeof localHistory>
  systemInfo(buildVersion: string, signal: AbortSignal, force: boolean): Promise<unknown>
  storagePreview(before?: string): ReturnType<WorkbenchStore['storagePreview']>
  executeStorageMaintenance(body: unknown): ReturnType<typeof executeStorageMaintenance>
  createBackupArchive(buildVersion: string, body: unknown): Promise<unknown>
  previewRestoreArchive(body: unknown): ReturnType<typeof previewRestoreArchive>
  executeRestoreArchive(body: unknown): ReturnType<typeof executeRestoreArchive>
  writeOwnedRecord(kind: string, id: string, payload: ModelRow): ModelRow
  writeJobInTx(jobId: string, payload: ModelRow): void
  readOwnedRecord(kind: string, id: string): ModelRow | null
  listOwnedRecords(kind: string): ModelRow[]
}

/**
 * Single-writer repository & ledger port for the 9 `kernel` workbench_records kinds
 * (`job`, `jobRequest`, `deletedJobRequest`, `requestAck`, `mutationReceipt`,
 * `agentRun`, `agentRound`, `agentReviewAttempt`, `engineeringPreview`) plus system tables.
 */
export class JobLedgerRepository implements JobLedgerPort {
  constructor(private readonly store: WorkbenchStore) {}

  revision(): number {
    return this.store.revision()
  }

  dataDir(): string {
    return this.store.directory
  }

  jobExists(id: string): boolean {
    return this.store.extensionById('job', opaqueId.parse(id)) !== null
  }

  findJob(id: string): ModelRow | null {
    return this.store.extensionById('job', id)
  }

  listJobs(): ModelRow[] {
    return this.store.extensionRows('job')
  }

  listJobsByConversationId(conversationId: string): ModelRow[] {
    return this.store.extensionRows('job', '$.bot.conversationId', conversationId)
  }

  readJob(id: string, includeBot = true): ModelRow {
    return readJob(this.store, opaqueId.parse(id), includeBot)
  }

  listVisibleJobs(canDeliver: boolean, isVisible: (job: ModelRow) => boolean): ModelRow[] {
    const raw = this.store.extensionRows('job')
    const base = canDeliver ? raw : raw.filter(historicalJob)
    return base.map(recordedJob).filter(isVisible)
  }

  countActivePiJobs(isPiHost: (host: unknown) => boolean): number {
    let count = 0
    for (const row of this.store.extensionRows('job')) {
      const job = recordedJob(row)
      const status = String(job.status ?? '')
      if (terminalJobStatus(status)) continue
      const sel = job.agentSelection && typeof job.agentSelection === 'object'
        ? (job.agentSelection as Record<string, unknown>)
        : null
      if (isPiHost(job.agentHost) || isPiHost(sel?.host)) count += 1
    }
    return count
  }

  jobEvents(id: string, after: number) {
    return this.store.jobEvents(opaqueId.parse(id), after)
  }

  desktopNotificationCursor(): number {
    return this.store.desktopNotificationCursor()
  }

  desktopNotificationPage(after: number) {
    return this.store.desktopNotificationPage(after)
  }

  requestReceipt(id: string) {
    return this.store.requestReceipt(id)
  }

  acknowledgeRequest(id: string): void {
    this.store.mutateExtension(() => {
      this.store.acknowledgeRequest(id)
      return { changed: false, result: { acknowledged: true } }
    })
  }

  pendingRequests() {
    return this.store.pendingRequests()
  }

  loadJobPreview(query?: unknown) {
    return loadJobPreview(this.store, query)
  }

  setJobVisibility(id: string, body: unknown, query: unknown) {
    return setJobVisibility(this.store, id, body, query)
  }

  listRecoveryRequiredJobs() {
    return listRecoveryRequiredJobs(this.store)
  }

  resolveRecoveryJob(id: string, body: unknown) {
    return resolveRecoveryJob(this.store, id, body)
  }

  activities(jobId: string, query: unknown, signal: AbortSignal) {
    return localActivities(this.store, jobId, query, signal, undefined, true)
  }

  activity(jobId: string, first: string, signal: AbortSignal) {
    return localActivity(this.store, jobId, first, signal, true)
  }

  history(query: unknown) {
    return localHistory(this.store, query)
  }

  systemInfo(buildVersion: string, signal: AbortSignal, force: boolean) {
    return localSystem(this.store, buildVersion, signal, force)
  }

  storagePreview(before?: string) {
    return this.store.storagePreview(before)
  }

  executeStorageMaintenance(body: unknown) {
    return executeStorageMaintenance(this.store, body)
  }

  createBackupArchive(buildVersion: string, body: unknown) {
    return createBackupArchive(this.store, buildVersion, body)
  }

  previewRestoreArchive(body: unknown) {
    return previewRestoreArchive(this.store, body)
  }

  executeRestoreArchive(body: unknown) {
    return executeRestoreArchive(this.store, body)
  }

  writeOwnedRecord(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'kernel')
    return this.store.saveExtension(kind, id, payload)
  }

  writeJobInTx(jobId: string, payload: ModelRow): void {
    this.store.writeExtension('job', jobId, payload)
  }

  readOwnedRecord(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'kernel')
    return this.store.extensionById(kind, id)
  }

  listOwnedRecords(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'kernel')
    return this.store.extensionRows(kind)
  }
}
