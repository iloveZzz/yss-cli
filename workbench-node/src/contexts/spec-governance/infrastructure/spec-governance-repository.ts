import { receiptHistory } from '../../../kernel/storage/history.js'
import { listHomes, importHome } from './home-maps.js'
import {
  confirmationDiff,
  findConfirmation,
  historicalArtifactFile,
  historicalPrototype,
  manifest,
  saveSnapshot,
} from './local-artifacts.js'
import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { digest } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { readRepoLedger, type RepoLedgerSnapshot } from './spec-ledger.js'
import { getRoot, type Workbench } from './workbench.js'

/**
 * Single-writer repository & application facade for `spec-governance`
 * (8 business core tables + 26 extension record kinds).
 */
export class SpecGovernanceRepository {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly workbench: Workbench,
  ) {}

  revision(): number {
    return this.store.revision()
  }

  listConfirmations(specId?: string): ModelRow[] {
    if (specId) {
      const spec = this.workbench.spec(specId)
      let root: string | undefined
      try { root = getRoot(this.workbench.project(String(spec.projectId))) } catch { root = undefined }
      return this.workbench.specLedgerContext(spec, root).confirmations
    }
    return this.store.rows('confirmations')
  }

  specView(spec: ModelRow) {
    return this.workbench.specView(spec, this.listConfirmations())
  }

  listStageRecords(specId: string) {
    return this.workbench.stageRecords(specId)
  }

  listHomes() {
    return listHomes(this.store)
  }

  importHome(body: unknown) {
    return importHome(this.store, body)
  }

  receiptHistory(specId: string, requestId?: string, sessionId?: string) {
    return receiptHistory(this.store, specId, requestId, sessionId)
  }

  private allLedgerConfirmations() {
    // Major #7: Scan each unique project root at most ONCE instead of O(N) per spec!
    const ledgerCache = new Map<string, RepoLedgerSnapshot>()
    const all = []
    const seenIds = new Set<string>()
    for (const project of this.store.rows('projects')) {
      try {
        const root = getRoot(project)
        if (ledgerCache.has(root)) continue
        const snap = readRepoLedger(root)
        ledgerCache.set(root, snap)
        for (const c of snap.confirmations) {
          if (!seenIds.has(c.id)) {
            seenIds.add(c.id)
            all.push(c)
          }
        }
      } catch { /* Ignore unavailable project roots */ }
    }
    return all
  }

  listConfirmationsWithManifest(specId: string) {
    const spec = this.workbench.spec(specId)
    let root: string | undefined
    try { root = getRoot(this.workbench.project(String(spec.projectId))) } catch { root = undefined }
    const ledgerCtx = this.workbench.specLedgerContext(spec, root)
    return ledgerCtx.confirmations.map(item => {
      const historical = manifest(this.store, String(item.id), ledgerCtx.ledgerConfirmations)
      return {
        ...item,
        baselineAvailable: historical.baselineAvailable,
        verifiedByLedger: historical.verifiedByLedger,
        capturedAt: historical.snapshot?.capturedAt ?? null,
      }
    })
  }

  confirmationManifest(confirmationId: string) {
    return manifest(this.store, confirmationId, this.allLedgerConfirmations())
  }

  historicalArtifactFile(confirmationId: string, query: unknown) {
    return historicalArtifactFile(this.store, confirmationId, query, this.allLedgerConfirmations())
  }

  historicalPrototype(confirmationId: string, target: string) {
    return historicalPrototype(this.store, confirmationId, target, this.allLedgerConfirmations())
  }

  captureConfirmationSnapshot(confirmationId: string) {
    const ledgerAll = this.allLedgerConfirmations()
    const prior = manifest(this.store, confirmationId, ledgerAll)
    if (prior.snapshot) return prior
    let localRecord = this.store.find('confirmations', confirmationId)
    let spec: ModelRow
    let recordObj: { id: string, specId: string, scope: string, artifactDigest: string, createdAt: string }
    if (localRecord) {
      recordObj = findConfirmation(this.store, confirmationId)
      spec = this.workbench.spec(recordObj.specId)
    } else {
      const ledgerMatch = ledgerAll.find(item => item.id === confirmationId)
      if (!ledgerMatch) throw findConfirmation(this.store, confirmationId)
      const ledgerCache = new Map<string, RepoLedgerSnapshot>()
      const matchedSpec = this.store.rows('specs').find(s => {
        if (String(s.sourcePath) === ledgerMatch.specPath) return true
        try {
          const root = getRoot(this.workbench.project(String(s.projectId)))
          return this.workbench.specLedgerContext(s, root, undefined, ledgerCache).ledgerConfirmations.some(c => c.id === confirmationId)
        } catch {
          return false
        }
      })
      if (!matchedSpec) throw findConfirmation(this.store, confirmationId)
      spec = matchedSpec
      recordObj = {
        id: ledgerMatch.id,
        specId: String(matchedSpec.id),
        scope: ledgerMatch.scope,
        artifactDigest: ledgerMatch.artifactDigest,
        createdAt: ledgerMatch.createdAt,
      }
    }
    const captured = this.workbench.captureVersion(spec, getRoot(this.workbench.project(String(spec.projectId))))
    return this.store.mutate('confirmation-snapshot-' + confirmationId, digest.parse(recordObj.artifactDigest), undefined, () => {
      if (!localRecord) this.store.saveConfirmation(recordObj)
      return {
        changed: true,
        result: { baselineAvailable: true, snapshot: saveSnapshot(this.store, recordObj, captured) },
      }
    })
  }

  confirmationDiff(specId: string, body: unknown) {
    const spec = this.workbench.spec(specId)
    const root = getRoot(this.workbench.project(String(spec.projectId)))
    const ledgerCtx = this.workbench.specLedgerContext(spec, root)
    return confirmationDiff(
      this.store,
      specId,
      body,
      () => this.workbench.captureVersion(spec, root),
      { root, currentSpecPath: String(spec.sourcePath), ledgerConfirmations: ledgerCtx.ledgerConfirmations },
    )
  }

  writeOwnedRecord(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.saveExtension(kind, id, payload)
  }

  readOwnedRecord(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionById(kind, id)
  }

  listOwnedRecords(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionRows(kind)
  }

  listOwnedRecordsBySpecId(kind: string, specId: string): ModelRow[] {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionRows(kind, '$.specId', specId)
  }
}
