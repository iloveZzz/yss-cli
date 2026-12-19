import { defaultAppearance, storedAppearance, type AppearanceChange, type AppearanceEntry } from '../../../protocol/appearance.js'
import { readChange, specChange } from './spec-change.js'
import { discussion } from './spec-discussion.js'
import { specIncrement } from './spec-increment.js'
import type { z } from 'zod'
import { receiptHistory } from '../../../kernel/storage/history.js'
import {
  bindHome,
  assertHomeWriteAllowed, channelMapPreview, adoptChannelMap, type ChannelHomeTarget,
  discoverBotHomeMaps,
  importHome,
  listHomes,
  recordedHomes, currentRecordedBindings,
  verifyBotHomeMember,
  type BotHomeMap,
  type BotHomeMember,
} from './home-maps.js'
import { localAdoptedSource, localIssueMatch, localIssueRound } from './local-issue-lifecycle.js'
import { readLocalLifecycleSync } from './local-lifecycle-sync.js'
import { archiveProjectVisible, readArchiveRecords } from './progress-archive-records.js'
import { readLocalArchive } from './progress-archive.js'
import { dshDraftLinks, dshProposal, specCheckout, specEdit, specReview } from './spec-edit.js'
import {
  confirmationDiff,
  findConfirmation,
  historicalArtifactFile,
  historicalPrototype,
  manifest,
  saveSnapshot,
} from './local-artifacts.js'
import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { digest, identifier, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { wikiReaderLayout } from '../application/wiki.js'
import { listPendingLedgerEvents, readRepoLedger, type RepoLedgerSnapshot } from './spec-ledger.js'
import { getRoot, registrationKey, type Workbench } from './workbench.js'

export type WikiReaderLayout = z.infer<typeof wikiReaderLayout>
const UI_PREFERENCE_KIND = 'uiPreference'
const WIKI_READER_LAYOUT_ID = 'wikiReaderLayout'

/**
 * Single-writer repository & application facade for `spec-governance`
 * (8 business core tables + 28 extension record kinds).
 */
export class SpecGovernanceRepository {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly workbench: Workbench,
  ) {}

  changeRegistrations(
    request: { requestId: string, operation: 'release' | 'delete', targets: { specId: string; projectId: string; token: string }[] },
    fingerprint: string, revision: number, verify: (target: typeof request.targets[number]) => void,
  ) {
    const { store, workbench } = this
    const { requestId, operation, targets } = request
    return store.mutate(requestId, fingerprint, revision, () => {
      const projects = new Set<string>()
      for (const target of targets) {
        verify(target)
        const { specId, projectId } = target
        if (!projects.has(projectId)) {
          workbench.assertProjectIdle(String(workbench.project(projectId).rootPath))
          projects.add(projectId)
        }
        this.assertRegistrationSettled(specId)
      }
      const at = new Date().toISOString()
      for (const { specId, projectId } of targets) {
        const spec = workbench.spec(specId)
        if (operation === 'release') {
          store.saveSpec({ ...spec, id: specId, projectId, active: false, updatedAt: at })
          store.appendHistory({ id: newId(), specId, projectId, taskId: null, lifecycleStage: null, at,
            changes: { active: { before: true, after: false } } })
        } else {
          store.writeExtension('specAutoExclusion', registrationKey(projectId, String(spec.sourcePath)), { projectId, at })
          for (const row of store.extensionRowsRaw('confirmationSnapshot', '$.specId', specId))
            store.deleteExtensionInTx('confirmationSnapshot', row.id)
          store.deleteExtensionInTx('specMaterialReview', specId)
          store.deleteSpecRegistration(specId)
        }
      }
      return { changed: true, result: { operation, count: targets.length } }
    })
  }

  private assertRegistrationSettled(specId: string) {
    const { store } = this
    const editing = ['nodeSpecEdit', 'specFileEdit'].some(kind =>
      store.extensionRows(kind, '$.specId', specId).some(row => row.status === 'recoveryRequired'))
    const proposal = store.extensionRows('specDshProposal', '$.basis.specId', specId)
      .some(row => ['generating', 'proposed', 'applying'].includes(String(row.status)))
    if (editing || proposal || listPendingLedgerEvents(store, specId).length)
      throw new WorkbenchError('LOCKED', '所选 Spec 有待处理的文件写入、修改建议或账本记录，请先完成核对。', 409)
  }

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

  listHomes(homeId?: string) {
    return listHomes(this.store, homeId)
  }

  recordedChannelHomes(projects: ModelRow[]) {
    // Only saved, unambiguous Home registrations establish product identity.
    if (!projects.length) return
    const homes = this.recordedHomes().filter(home => !home.requiresReview)
      .map(home => ({ home, bindings: currentRecordedBindings(this.store, home) }))
    const products = new Map<string, string>()
    let mainId: string | undefined
    for (const project of projects) {
      const matches = homes.filter(({ home, bindings }) => home.root === project.rootPath ||
        bindings.some(entry => entry.projectId === project.id && entry.rootPath === project.rootPath &&
          home.rows.some(row => row.id === entry.entryId)))
      if (matches.length !== 1) return
      const { id, name, root, rows } = matches[0]!.home
      products.set(id, name ?? '')
      if (root === project.rootPath && matches[0]!.bindings.some(entry => entry.projectId === project.id &&
          entry.rootPath === root && rows.some(row => row.id === entry.entryId))) mainId = String(project.id)
    }
    return { names: [...products.values()], mainId: products.size === 1 ? mainId : undefined }
  }

  recordedHomes() {
    return recordedHomes(this.store)
  }

  bindHome(body: unknown) {
    return bindHome(this.workbench, body)
  }

  assertProjectPreparation(root: string) {
    assertHomeWriteAllowed(this.store, '', root)
  }

  channelMapPreview(targets: ChannelHomeTarget[], name: string, resolveIds = false) {
    return channelMapPreview(this.store, targets, name, resolveIds)
  }

  adoptChannelMap(targets: ChannelHomeTarget[], name: string, digest: string) {
    return adoptChannelMap(this.workbench, targets, name, digest)
  }

  discoverBotHomeMaps(anchor: string, retained: string | undefined, priorRoot?: string) {
    return discoverBotHomeMaps(this.store, anchor, retained, priorRoot)
  }

  verifyBotHomeMember(map: BotHomeMap, member: BotHomeMember, root: string) {
    return verifyBotHomeMember(this.store, map, member, root)
  }

  localIssueRound(specId: string, query: unknown) {
    return localIssueRound(this.workbench, specId, query)
  }

  localAdoptedSource(specId: string, query: unknown) {
    return localAdoptedSource(this.workbench, specId, query)
  }

  readLocalLifecycleSync(specId: string, query: unknown) {
    return readLocalLifecycleSync(this.workbench, specId, query)
  }

  localIssueMatch(
    forgeReads: Parameters<typeof localIssueMatch>[1],
    body: unknown,
    signal: AbortSignal,
    sources: Parameters<typeof localIssueMatch>[4],
  ) {
    return localIssueMatch(this.store, forgeReads, body, signal, sources)
  }

  archiveProjectVisible(project: string) {
    return archiveProjectVisible(this.workbench, project)
  }

  readArchiveRecords(specId: string) {
    return readArchiveRecords(this.store, specId)
  }

  readLocalArchive(specId: string, signal: AbortSignal) {
    return readLocalArchive(this.workbench, specId, signal)
  }

  dshDraftLinks(body: unknown) {
    return dshDraftLinks(this.workbench, body)
  }

  dshProposal(body: unknown) {
    return dshProposal(this.workbench, body)
  }

  specCheckout(specId: string) {
    return specCheckout(this.workbench, specId)
  }

  discussion(specId: string, identity: string, input?: unknown) {
    return discussion(this.workbench, specId, identity, input)
  }

  changeStatus(id:string, identity:string, operation?:string) {
    return readChange(this.workbench,id,identity,operation)
  }

  specChange(id:string, identity:string, body:unknown, preview:boolean,verify?:()=>Promise<void>) {
    return specChange(this.workbench,id,identity,body,preview,verify)
  }

  specIncrement(specId: string, identity: string, input: unknown) {
    return specIncrement(this.workbench, specId, identity, input)
  }

  specEdit(body: unknown) {
    return specEdit(this.workbench, body)
  }

  specReview(body: unknown) {
    return specReview(this.workbench, body)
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

  listActiveProjectRoots(): string[] {
    return this.store.rows('projects')
      .filter(project => project.active === true && typeof project.rootPath === 'string')
      .map(project => String(project.rootPath))
  }

  listOwnedRecordsBySpecId(kind: string, specId: string): ModelRow[] {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionRows(kind, '$.specId', specId)
  }

  listExternalLinks(): ModelRow[] {
    return this.store.extensionRows('externalLink')
  }

  findExternalLink(linkId: string): ModelRow | null {
    return this.store.extensionById('externalLink', linkId)
  }

  saveExternalLink(linkId: string, payload: ModelRow): ModelRow {
    return this.store.saveExtension('externalLink', linkId, payload)
  }

  writeExternalLinkInTx(linkId: string, payload: ModelRow): void {
    this.store.writeExtension('externalLink', linkId, payload)
  }

  deleteExternalLink(linkId: string): boolean {
    return this.store.deleteExtension('externalLink', identifier.parse(linkId))
  }

  resolveGoalContext(specId: string): { goal: ModelRow | null, activeGoalVersion: string | null } {
    const current = this.store.extensionById('currentLifecycleGoal', specId)
    const goals = this.store.extensionRows('lifecycleGoal').filter(row => (row.goal as ModelRow)?.specId === specId)
    const sorted = [...goals].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    const goal = current
      ? (goals.find(row => row.goalVersion === current.goalVersion) ?? null)
      : (sorted[0] ?? null)
    if (!goal || typeof goal.goalVersion !== 'string') return { goal, activeGoalVersion: null }
    const cancelled = this.store.extensionRows('lifecycleGoalCancellation', '$.specId', specId)
      .some(row => row.goalVersion === goal.goalVersion)
    return { goal, activeGoalVersion: cancelled ? null : goal.goalVersion }
  }

  readLegacyLifecycleSnapshot(specId: string): {
    goalVersion: unknown
    syncBinding: ModelRow | null
    localRoundId: unknown
    cancelled: boolean
  } {
    const current = this.store.extensionById('currentLifecycleGoal', specId)
    const unsorted = this.store.extensionRows('lifecycleGoal', '$.goal.specId', specId)
    const goalVersion = current?.goalVersion ?? unsorted.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]?.goalVersion
    const syncBinding = this.store.extensionById('lifecycleSyncBinding', specId) ??
      this.store.extensionRows('lifecycleSyncBinding', '$.specId', specId)[0] ?? null
    const cancelled = goalVersion
      ? this.store.extensionRows('lifecycleGoalCancellation', '$.specId', specId).some(row => row.goalVersion === goalVersion)
      : false
    const round = goalVersion
      ? this.store.extensionRows('lifecycleGoalRound', '$.specId', specId).find(row => row.goalVersion === goalVersion)
      : undefined
    return {
      goalVersion,
      syncBinding,
      localRoundId: round?.roundId ?? goalVersion,
      cancelled,
    }
  }

  listLifecycleGoalSpecIds(): Set<unknown> {
    return new Set(
      this.store.extensionRows('lifecycleGoal')
        .map(record => (record.goal as ModelRow | undefined)?.specId),
    )
  }

  hasSpecMaterialReview(specId: string): boolean {
    return this.store.extensionById('specMaterialReview', specId) !== null
  }

  getAppearance() {
    return storedAppearance.parse(this.store.extensionById(UI_PREFERENCE_KIND, 'appearance') ?? {})
  }

  saveAppearance(entry: AppearanceEntry, change: AppearanceChange) {
    // Read and merge within the same single-writer transaction. Reset is one record.
    const saved = this.store.saveExtension(UI_PREFERENCE_KIND, 'appearance', () => {
      const state = this.getAppearance()
      if ('zoom' in change) state[entry] = change.zoom
      else if ('reset' in change) {
        state.shared = defaultAppearance
        state[entry] = 100
      } else {
        state.shared = { ...state.shared, ...change.set }
      }
      return { ...state, revision: state.revision + 1 }
    })
    return storedAppearance.parse(saved)
  }

  getWikiReaderLayout(): WikiReaderLayout | null {
    const saved = wikiReaderLayout.safeParse(
      this.store.extensionById(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID),
    )
    return saved.success ? saved.data : null
  }

  saveWikiReaderLayout(input: unknown): { layout: WikiReaderLayout, changed: boolean } {
    const layout = wikiReaderLayout.parse(input)
    const saved = this.store.extensionById(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID)
    if (saved?.directory === layout.directory && saved?.references === layout.references) {
      return { layout, changed: false }
    }
    this.store.saveExtension(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID, layout)
    return { layout, changed: true }
  }
}
