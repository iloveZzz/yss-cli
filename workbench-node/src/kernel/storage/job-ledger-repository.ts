import { loadJobPreview, setJobVisibility } from '../../job-preview.js'
import { localActivities, localActivity, readJob } from '../../local-activities.js'
import {
  createBackupArchive,
  executeRestoreArchive,
  executeStorageMaintenance,
  previewRestoreArchive,
} from '../../local-backup-maintenance.js'
import { localHistory } from '../../local-records.js'
import { listRecoveryRequiredJobs, resolveRecoveryJob } from '../../local-recovery-disposal.js'
import { localSystem } from '../../local-settings.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import { assertRecordKindOwner } from './record-ownership.js'

export interface JobLedgerPort {
  revision(): number
  dataDir(): string
  readJob(id: string, includeBot?: boolean): ModelRow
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

  readJob(id: string, includeBot = true): ModelRow {
    return readJob(this.store, id, includeBot)
  }

  jobEvents(id: string, after: number) {
    return this.store.jobEvents(id, after)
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

  readOwnedRecord(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'kernel')
    return this.store.extensionById(kind, id)
  }

  listOwnedRecords(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'kernel')
    return this.store.extensionRows(kind)
  }
}
