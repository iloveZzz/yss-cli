import { experienceSchema, experienceText, type Experience } from '../domain/experience.js'
import { recallTopics } from '../domain/memory-recall.js'
import { isActiveFact, type MemorySource } from '../domain/memory-policy.js'
import { z } from 'zod'
import {
  assertNoStructuredSecrets,
  computeSuppressionFingerprint,
  scanStructuredSecrets,
} from '../domain/bot-memory-security.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { assertCurrentFacts, commitFactChange, factUndoState, restoreFacts } from './project-fact-transaction.js'
import type { UnitOfWork } from '../../../kernel/storage/unit-of-work.js'
import { JobLedgerRepository } from '../../../kernel/storage/job-ledger-repository.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { BotMemoryRepository } from './bot-cognition-repositories.js'

import type { MemoryJournalEntry, StoredSuppressionFingerprint, StoredProjectFact, StoredProjectFactDoc, ProjectFactChangeEvent } from '../domain/project-facts.js'
export type { MemoryJournalEntry, StoredSuppressionFingerprint, StoredProjectFact, StoredProjectFactDoc, ProjectFactChangeEvent } from '../domain/project-facts.js'

export const BOT_MEMORY_JOURNAL_KIND = 'botMemoryJournal'
export const BOT_PROJECT_FACT_KIND = 'botProjectFact'
export const BOT_PROJECT_FACT_JOURNAL_KIND = 'botProjectFactJournal'
export const BOT_MEMORY_SUPPRESSION_KIND = 'botMemorySuppression'

// Suggested default resident injection budgets (FR-06.1 & FR-06.2)
export const MAX_RESIDENT_MEMORY_LINES = 200
export const MAX_RESIDENT_MEMORY_BYTES = 24 * 1024
export const BUDGET_WARNING_RATIO = 0.8
export const SUPPRESSION_TTL_DAYS = 30

const INLINE_CREDENTIAL_ASSIGNMENT = /\b(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?token|auth[_-]?token|token)\s*[:=]\s*['"]?(?!<[^>]+>|\$\{|example|placeholder|changeme|dummy|redacted|masked|your[_-]|xxxx|\*{3,})([A-Za-z0-9._~+/=-]{6,})['"]?/i
const INLINE_BEARER_HEADER = /\bbearer\s+(?!<[^>]+>|\$\{|example|placeholder|token|your[_-]|xxxx)([A-Za-z0-9._~+/=-]{8,})/i

export interface MemoryBudgetSnapshot {
  residentLines: number
  residentBytes: number
  maxLines: number
  maxBytes: number
  lineRatio: number
  byteRatio: number
  warning: boolean
  exceeded: boolean
}

const createOrUpdateFactSchema = z.object({
  experience: experienceSchema.optional(),
  confirmExperience: z.boolean().optional(),
  supersedes: opaqueId.optional(),
  replacementReason: z.string().trim().min(1).max(240).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  id: z.string().min(1).max(128).optional(),
  topic: z.string().trim().min(1).max(64).optional().default('默认'),
  text: z.string().trim().min(1).max(2000),
  aliases: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
  pinned: z.boolean().optional().default(true),
  locked: z.boolean().optional(),
  confirmCandidateOnly: z.boolean().optional(),
  sensitiveRetraction: z.boolean().optional().default(false),
  state: z.enum(['candidate', 'saved', 'ignored']).optional().default('saved'),
  sourceConversationId: opaqueId.nullable().optional().default(null),
  sourceReviewId: opaqueId.nullable().optional().default(null),
})

/**
 * Deterministic Fail-Closed secret / credential scanner for personal memory & project shared facts.
 * Uses high-precision structured secret detection so real keys/tokens/assignments are blocked
 * while normal architecture terminology (e.g. "密码架构/凭据治理") is preserved.
 */
export function assertNoMemorySecrets(label: string, text: string): void {
  const scan = scanStructuredSecrets(label, text)
  if (!scan.clean) {
    const first = scan.findings[0]!
    throw new WorkbenchError(
      'FORBIDDEN',
      `检测到疑似敏感凭据或私钥（规则：${first.rule}，行 ${first.line}），按 Fail-Closed 红线禁止入库。`,
      403,
    )
  }
  if (INLINE_CREDENTIAL_ASSIGNMENT.test(text) || INLINE_BEARER_HEADER.test(text)) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '内容包含疑似真实密钥赋值或 Bearer 认证令牌，按 Fail-Closed 红线禁止存入记忆或项目共享事实。',
      403,
    )
  }
  if (text.includes('日志原文')) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '禁止将原始运行日志存入长期记忆或项目共享事实。',
      403,
    )
  }
}

export function computeMemoryBudget(texts: readonly string[]): MemoryBudgetSnapshot {
  let residentLines = 0
  let residentBytes = 0
  for (const text of texts) {
    const trimmed = text.trim()
    if (!trimmed) continue
    residentLines += trimmed.split(/\r?\n/).length
    residentBytes += Buffer.byteLength(trimmed, 'utf8')
  }
  const lineRatio = residentLines / MAX_RESIDENT_MEMORY_LINES
  const byteRatio = residentBytes / MAX_RESIDENT_MEMORY_BYTES
  const exceeded = residentLines > MAX_RESIDENT_MEMORY_LINES || residentBytes > MAX_RESIDENT_MEMORY_BYTES
  const warning = !exceeded && (lineRatio >= BUDGET_WARNING_RATIO || byteRatio >= BUDGET_WARNING_RATIO)
  return {
    residentLines,
    residentBytes,
    maxLines: MAX_RESIDENT_MEMORY_LINES,
    maxBytes: MAX_RESIDENT_MEMORY_BYTES,
    lineRatio: Number(lineRatio.toFixed(3)),
    byteRatio: Number(byteRatio.toFixed(3)),
    warning,
    exceeded,
  }
}

type DocumentLookup = (kind: 'delivery' | 'mandate', id: string) => ModelRow | null

// A deleted/invalid source must not be confirmable through an old overview card.
// Keep the stored document intact for revision checks and append-only Undo history.
export function hasCurrentFactSource(store: WorkbenchStore, fact: StoredProjectFact, resolveDocument?: DocumentLookup): boolean {
  const current = (row: ModelRow | null): row is ModelRow => !!row && !row.archived && !row.deleted &&
    !row.invalidated && !row.invalidatedNeedsFresh && !['revoked', 'archived', 'deleted', 'invalidated'].includes(String(row.status))
  const pid = fact.projectId
  if (!pid || store.find('projects', pid)?.active !== true) return false
  if (fact.sourceConversationId) {
    const id = fact.sourceConversationId
    const conv = store.extensionById('botConversation', id)
    const catalog = store.extensionById('botCatalog', 'main')
    if (!current(conv) || (conv.checkout as ModelRow | null)?.projectId !== pid ||
        store.extensionById('botConversationSession', id)?.invalidatedNeedsFresh === true) return false
    const owners = [catalog?.assistants, catalog?.channels].flatMap(list => Array.isArray(list) ? list : [])
    if (!owners.some(o => o?.id === conv.ownerId && !o.archived)) return false
  }
  if (fact.sourceReviewId) {
    const review = store.extensionById('botCognitiveReview', fact.sourceReviewId)
    if (!current(review) || review.projectId !== pid) return false
  }
  if (fact.sourceRefs != null && !Array.isArray(fact.sourceRefs)) return false
  for (const ref of fact.sourceRefs ?? []) {
    if (!ref || !ref.id || !ref.kind) return false
    if (ref.kind === 'round' || ref.kind === 'conversation') {
      if (!ref.conversationId || ref.conversationId !== fact.sourceConversationId || !ref.roundId) return false
      const job = new JobLedgerRepository(store).findJob(ref.roundId)
      const bot = job?.bot as ModelRow | undefined
      if (!current(job) || !['completed', 'succeeded'].includes(String(job.status)) ||
          bot?.conversationId !== ref.conversationId || (job.projectId ?? (bot.checkout as ModelRow)?.projectId) !== pid) return false
    } else if (ref.kind === 'cognitive_review' && ref.id !== fact.sourceReviewId) return false
    else if (ref.kind === 'delivery' || ref.kind === 'mandate') {
      const doc = resolveDocument?.(ref.kind, ref.id) ?? null
      if (!current(doc)) return false
      const latest = ref.kind === 'delivery' ? (Array.isArray(doc.scopes) ? doc.scopes.at(-1) : null) : doc
      if (latest?.implement?.projectId !== pid) return false
    }
  }
  return true
}

function asProjectFactDoc(row: ModelRow | null, projectId: string): StoredProjectFactDoc {
  if (row?.projectId != null && row.projectId !== projectId)
    throw new WorkbenchError('CONFLICT', '项目事实的工程归属不一致，请先核对来源。', 409)
  if (!row) {
    return { projectId, revision: 0, facts: [], updatedAt: new Date(0).toISOString() }
  }
  return {
    projectId,
    ...(typeof row.suppressionsClearedThrough === 'number' ? { suppressionsClearedThrough: row.suppressionsClearedThrough } : {}),
    revision: typeof row.revision === 'number' ? row.revision : 0,
    facts: Array.isArray(row.facts) ? (row.facts as StoredProjectFact[]) : [],
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date(0).toISOString(),
  }
}

function asJournal(row: ModelRow | null): MemoryJournalEntry | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as MemoryJournalEntry
}

function asSuppression(row: ModelRow | null): StoredSuppressionFingerprint | null {
  if (!row || typeof row.id !== 'string' || typeof row.fingerprint !== 'string') return null
  return row as unknown as StoredSuppressionFingerprint
}

/**
 * Dual-layer memory governance service (FR-01, FR-06, FR-07, FR-08):
 * - Layer 1: Personal solo-chat memory journal, topic/pinned budget, suppression fingerprints & LIFO append-only Undo
 * - Layer 2: Local `Project Shared Facts` strictly isolated by `projectId`, manual human review only,
 *   secret scanning, 200-line/24KiB budget, lock protection, LIFO append-only Undo,
 *   Markdown PR fragment export, and `delegatedBy`/view-only write denial.
 */
export class BotMemoryFactsService {
  private readonly memoryRepo: BotMemoryRepository
  private resolveDocument?: DocumentLookup

  setDocumentLookup(resolveDocument: DocumentLookup) {
    this.resolveDocument = resolveDocument
  }

  constructor(private readonly store: WorkbenchStore, _unitOfWork?: UnitOfWork, private readonly onChanged?: () => void, memoryRepo?: BotMemoryRepository,
    private readonly protect?: (projectId: string, reason: string) => void) {
    this.memoryRepo = memoryRepo ?? new BotMemoryRepository(store)
  }

  personalUpgradeSummary() {
    const latest = this.store.extensionById('botMemoryUpgrade', 'latest')
    if (!latest) return { status: 'notRequired' }
    let pendingCount = 0
    for (const row of this.store.extensionRows('botAssistantOptions')) {
      if (Array.isArray(row.memories)) pendingCount += row.memories.filter(m =>
        m?.legacy && m.state === 'candidate' && m.reviewStatus === 'pending' && !m.archived).length
    }
    return {
      status: 'completed', pendingCount, migratedAt: latest.migratedAt, migratedCount: latest.migratedCount,
      archivePath: latest.archivePath, archiveDigest: latest.archiveDigest, archiveSha256: latest.archiveSha256,
    }
  }

  // --- Suppression Fingerprints (FR-07.4: 30-day irreversible normalized SHA-256, zero raw text) ---

  recordSuppressionFingerprints(
    scope: 'personal' | 'project_fact',
    ownerId: string,
    texts: readonly string[],
    journalId: string | null = null,
    ttlDays = SUPPRESSION_TTL_DAYS,
  ): string[] {
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + ttlDays * 24 * 60 * 60 * 1000).toISOString()
    const createdIds: string[] = []
    const existing = this.listSuppressions(scope, ownerId)
    for (const raw of texts) {
      if (!raw || !raw.trim()) continue
      const fingerprint = computeSuppressionFingerprint(raw)
      const prev = existing.find(e => e.fingerprint === fingerprint)
      if (prev) {
        const updated: StoredSuppressionFingerprint = {
          ...prev,
          journalId: journalId ?? prev.journalId,
          expiresAt,
        }
        this.store.saveExtension(BOT_MEMORY_SUPPRESSION_KIND, updated.id, updated as unknown as ModelRow)
        createdIds.push(updated.id)
        continue
      }
      const entry: StoredSuppressionFingerprint = {
        id: newId(),
        scope,
        ownerId,
        fingerprint,
        journalId,
        expiresAt,
        createdAt: now,
      }
      this.store.saveExtension(BOT_MEMORY_SUPPRESSION_KIND, entry.id, entry as unknown as ModelRow)
      createdIds.push(entry.id)
    }
    return createdIds
  }

  listSuppressions(scope: 'personal' | 'project_fact', ownerId: string): StoredSuppressionFingerprint[] {
    const nowMs = Date.now()
    return this.store.extensionRows(BOT_MEMORY_SUPPRESSION_KIND)
      .map(asSuppression)
      .filter((s): s is StoredSuppressionFingerprint =>
        s !== null && s.scope === scope && s.ownerId === ownerId && Date.parse(s.expiresAt) > nowMs,
      )
  }

  isSuppressed(scope: 'personal' | 'project_fact', ownerId: string, text: string): boolean {
    if (!text || !text.trim()) return false
    const fp = computeSuppressionFingerprint(text)
    return this.listSuppressions(scope, ownerId).some(s => s.fingerprint === fp)
  }

  /** FR-07.4: Manual explicit creation lifts matching suppression fingerprint immediately. */
  liftSuppressionForText(scope: 'personal' | 'project_fact', ownerId: string, text: string): number {
    if (!text || !text.trim()) return 0
    const fp = computeSuppressionFingerprint(text)
    let removed = 0
    for (const row of this.store.extensionRows(BOT_MEMORY_SUPPRESSION_KIND)) {
      const s = asSuppression(row)
      if (s && s.scope === scope && s.ownerId === ownerId && s.fingerprint === fp) {
        this.store.deleteExtension(BOT_MEMORY_SUPPRESSION_KIND, s.id)
        removed += 1
      }
    }
    return removed
  }

  /** FR-07.4: LIFO Undo synchronously removes suppression fingerprints created by the undone batch. */
  removeSuppressionsByIds(ids: readonly string[] | undefined, journalId?: string | null): number {
    let removed = 0
    const idSet = new Set(ids ?? [])
    for (const row of this.store.extensionRows(BOT_MEMORY_SUPPRESSION_KIND)) {
      const s = asSuppression(row)
      if (!s) continue
      if (idSet.has(s.id) || (journalId && s.journalId === journalId)) {
        this.store.deleteExtension(BOT_MEMORY_SUPPRESSION_KIND, s.id)
        removed += 1
      }
    }
    return removed
  }

  /** Clear all suppression fingerprints for an assistant or project (UI button or FR-31 permanent delete). */
  clearSuppressions(scope: 'personal' | 'project_fact', ownerId: string): number {
    const { removed } = this.store.mutateExtension(() => {
      let removed = 0
      for (const row of this.store.extensionRows(BOT_MEMORY_SUPPRESSION_KIND)) {
        const s = asSuppression(row)
        if (s && s.scope === scope && s.ownerId === ownerId && this.store.deleteExtensionInTx(BOT_MEMORY_SUPPRESSION_KIND, s.id)) removed++
      }
      const doc = scope === 'project_fact' && this.store.extensionById(BOT_PROJECT_FACT_KIND, ownerId)
      if (doc) this.store.writeExtension(BOT_PROJECT_FACT_KIND, ownerId, { ...doc, suppressionsClearedThrough: doc.revision })
      return { changed: removed > 0 || !!doc, result: { removed } }
    })
    if (removed > 0) this.onChanged?.()
    return removed
  }

  // --- Shared Journal helpers ---

  recordJournal(entry: Omit<MemoryJournalEntry, 'id' | 'createdAt'>): MemoryJournalEntry {
    const kind = entry.scope === 'personal' ? BOT_MEMORY_JOURNAL_KIND : BOT_PROJECT_FACT_JOURNAL_KIND
    const full: MemoryJournalEntry = {
      ...entry,
      id: newId(),
      createdAt: new Date().toISOString(),
    }
    this.store.saveExtension(kind, full.id, full as unknown as ModelRow)
    return full
  }

  listJournal(scope: 'personal' | 'project_fact', ownerId: string): MemoryJournalEntry[] {
    const kind = scope === 'personal' ? BOT_MEMORY_JOURNAL_KIND : BOT_PROJECT_FACT_JOURNAL_KIND
    return this.store.extensionRows(kind)
      .map(asJournal)
      .filter((e): e is MemoryJournalEntry => e !== null && e.ownerId === ownerId)
      .sort((a, b) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt))
  }

  /** GAP-06 / FR-31: Permanently clean up journal & suppression records when an archived assistant is deleted. */
  cleanupAssistantRecords(assistantId: string): void {
    for (const row of this.store.extensionRows(BOT_MEMORY_JOURNAL_KIND)) {
      const j = asJournal(row)
      if (j && j.ownerId === assistantId) {
        this.store.deleteExtension(BOT_MEMORY_JOURNAL_KIND, j.id)
      }
    }
    this.clearSuppressions('personal', assistantId)
  }

  /** Find latest non-undo journal entry not yet popped by a prior LIFO undo (append-only stack). */
  findLatestUndoableJournal(scope: 'personal' | 'project_fact', ownerId: string): MemoryJournalEntry | null {
    const entries = this.listJournal(scope, ownerId)
    const undoneIds = new Set(
      entries.map(e => e.undoneEntryId).filter((id): id is string => typeof id === 'string' && id.length > 0),
    )
    return entries.find(e => e.action !== 'undo' && !undoneIds.has(e.id) && Array.isArray(e.beforeSnapshot)) ?? null
  }

  // --- Layer 2: Project Shared Facts ---

  private assertFactWritePermission(actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean }): void {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）严禁代替人类审核、编辑、归档、锁定或回滚项目共享事实。', 403)
    }
    if (actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '当前成员对该团队项目仅具只读 view 权（缺少 report 权），不可修改项目共享事实。', 403)
    }
  }

  getProjectFacts(projectId: string, includeUnavailableCandidates = false): {
    doc: StoredProjectFactDoc
    budget: MemoryBudgetSnapshot
    undoTargetId: string | null
    undoBlockedReason?: string
    journal: MemoryJournalEntry[]
    suppressionCount: number
  } {
    const pid = identifier.parse(projectId)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const residentTexts = doc.facts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text)
    const history = this.listJournal('project_fact', pid)
    const facts = includeUnavailableCandidates ? doc.facts : doc.facts.filter(f =>
      f.state !== 'candidate' || (f.projectId === pid && hasCurrentFactSource(this.store, f, this.resolveDocument)))
    return {
      doc: { ...doc, facts },
      budget: computeMemoryBudget(residentTexts),
      ...factUndoState(doc, history),
      journal: history.slice(0, 30).map(item => ({...item,beforeSnapshot:null,afterSnapshot:null})),
      suppressionCount: this.listSuppressions('project_fact', pid).length,
    }
  }

  /** List all pending candidate Project Shared Facts across permitted active projects (for Overview proposal group). */
  listPendingFactCandidates(allowedProjectIds?: ReadonlySet<string> | null): StoredProjectFact[] {
    const out: StoredProjectFact[] = []
    for (const row of this.store.extensionRows(BOT_PROJECT_FACT_KIND)) {
      const pid = typeof row.projectId === 'string' ? row.projectId : ''
      if (!pid) continue
      if (allowedProjectIds && !allowedProjectIds.has(pid)) continue
      const proj = this.store.find('projects', pid)
      if (!proj || proj.active !== true) continue
      const doc = asProjectFactDoc(row, pid)
      for (const fact of doc.facts) {
        if (fact.state === 'candidate' && !fact.archived && fact.projectId === pid && hasCurrentFactSource(this.store, fact, this.resolveDocument)) out.push(fact)
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * FR-01.3 / FR-01.4 (GAP-05): Return strictly project-isolated saved facts for prompt injection.
   * Non-resident (`!pinned`) facts are recalled ONLY when promptHint explicitly hits topic name,
   * aliases/keywords, or pathPrefixes (with hitReason recorded for Trace).
   */
  getInjectableFactsForProject(projectId: string, promptHint?: string): {
    resident: StoredProjectFact[]
    memoryUsage?: import('../domain/bot-memory-security.js').MemoryUsage
    eligible: StoredProjectFact[]
    docRevision: number
    topicRecalled: StoredProjectFact[]
    topicHitReasons: Array<{ id: string, topic: string, hitReason: string }>
  } {
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) return { resident: [], eligible: [], docRevision: -1, topicRecalled: [], topicHitReasons: [] }
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const saved = doc.facts.filter(f => f.projectId === pid && !f.experience && isActiveFact(f))
    const resident = saved.filter(f => f.pinned)
    const nonResident = saved.filter(f => !f.pinned)
    const { selected: matches, usage } = recallTopics(nonResident, promptHint ?? '')
    return {
      resident, eligible: saved, docRevision: doc.revision,
      memoryUsage: { ...usage, items: matches.map(({ item, hitReason, bytes }) => ({
        id: item.id, topic: item.topic, revision: item.revision ?? 1, source: 'project_fact', reason: hitReason, bytes,
      })) },
      topicRecalled: matches.map(m => m.item),
      topicHitReasons: matches.map(m => ({ id: m.item.id, topic: m.item.topic, hitReason: m.hitReason })),
    }
  }

  /** Propose a candidate fact (never active until human-reviewed and confirmed). */
  proposeCandidateFact(projectId: string, input: {
    topic?: string
    text: string
    aliases?: string[]
    pathPrefixes?: string[]
    sourceConversationId?: string | null
    sourceReviewId?: string | null
    sourceRefs?: MemorySource[]
    experience?: Experience
  }, inTransaction = false): StoredProjectFact {
    const pid = identifier.parse(projectId)
    for (const field of [input.text, input.topic, ...input.aliases ?? [], ...input.pathPrefixes ?? [], ...input.sourceRefs?.map(ref => ref.excerpt) ?? []])
      if (field) assertNoMemorySecrets('project-fact-candidate', field)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const now = new Date().toISOString()
    const candidate: StoredProjectFact = {
      scope: 'project_shared', category: 'fact', revision: 1, reviewStatus: 'pending', lifecycleStatus: 'active',
      ...(input.experience ? {experience:input.experience} : {}),
      sourceRefs: input.sourceRefs ?? [{ kind: 'manual', id: input.sourceReviewId ?? input.sourceConversationId ?? now }],
      id: newId(),
      projectId: pid,
      topic: input.topic?.trim() || '默认',
      text: input.text.trim(),
      ...(input.aliases?.length ? { aliases: input.aliases } : {}),
      ...(input.pathPrefixes?.length ? { pathPrefixes: input.pathPrefixes } : {}),
      state: 'candidate',
      pinned: true,
      locked: false,
      archived: false,
      sourceConversationId: input.sourceConversationId ?? null,
      sourceReviewId: input.sourceReviewId ?? null,
      createdAt: now,
      updatedAt: now,
    }
    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: [...doc.facts, candidate],
      updatedAt: now,
    }
    const write = () => {
      assertCurrentFacts(this.store, doc)
      if (this.isSuppressed('project_fact', pid, input.text)) throw new WorkbenchError('CONFLICT', '候选已抑重。', 409)
      this.store.writeExtension(BOT_PROJECT_FACT_KIND, pid, nextDoc as unknown as ModelRow)
      return { changed: true, result: {} }
    }
    if (inTransaction) write()
    else {
      this.store.mutateExtension(write)
      this.onChanged?.()
    }
    return candidate
  }

  upsertFact(
    projectId: string,
    body: unknown,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, fact: StoredProjectFact, budget: MemoryBudgetSnapshot, syncCategory: 'A' | 'B' } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，禁止维护项目共享事实。', 409)
    }
    const input = createOrUpdateFactSchema.parse(body)
    for (const field of [input.text, input.topic, ...input.aliases ?? [], ...input.pathPrefixes ?? []])
      assertNoMemorySecrets('project-fact', field)

    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (input.expectedRevision !== undefined && input.expectedRevision !== doc.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '项目共享事实已被更新，请刷新后重试。', 409)
    }

    const now = new Date().toISOString()
    const existingIdx = input.id ? doc.facts.findIndex(f => f.id === input.id) : -1
    if (input.confirmCandidateOnly && (doc.facts[existingIdx]?.state !== 'candidate' || doc.facts[existingIdx].archived))
      throw new WorkbenchError('CONFLICT', '仅能确认当前待审的候选事实。', 409)
    if (input.id && existingIdx < 0) throw new WorkbenchError('CONFLICT', '原事实已不存在，请刷新后重新核对。', 409)
    let action: MemoryJournalEntry['action'] = 'create'
    let savedFact: StoredProjectFact
    const nextFacts = [...doc.facts]

    const existing = doc.facts[existingIdx]
    if (existing && (existing.archived || existing.state === 'ignored' || existing.supersededBy || existing.conflictCandidate))
      throw new WorkbenchError('CONFLICT','事实已退出使用或正在核对冲突。',409)
    if (input.supersedes && existing && existing.supersedes !== input.supersedes)
      throw new WorkbenchError('CONFLICT','请从现行结论创建新的替代提案。',409)
    if (existingIdx >= 0) {
      const prev = doc.facts[existingIdx]!
      action = prev.state === 'candidate' && input.state === 'saved' ? 'confirm' : 'edit'
      savedFact = {
        ...prev,
        topic: input.topic,
        text: input.text,
        ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
        ...(input.pathPrefixes !== undefined ? { pathPrefixes: input.pathPrefixes } : {}),
        pinned: input.pinned,
        locked: input.locked !== undefined ? input.locked : Boolean(prev.locked),
        state: input.state,
        updatedAt: now,
      }
      nextFacts[existingIdx] = savedFact
    } else {
      savedFact = {
        id: newId(),
        projectId: pid,
        topic: input.topic,
        text: input.text,
        ...(input.aliases?.length ? { aliases: input.aliases } : {}),
        ...(input.pathPrefixes?.length ? { pathPrefixes: input.pathPrefixes } : {}),
        state: input.state,
        pinned: input.pinned,
        locked: input.locked === true,
        archived: false,
        sourceConversationId: input.sourceConversationId,
        sourceReviewId: input.sourceReviewId,
        createdAt: now,
        updatedAt: now,
      }
      nextFacts.push(savedFact)
    }

    if ((action === 'confirm' || action === 'create' || savedFact.state === 'candidate') &&
        (savedFact.projectId !== pid || !hasCurrentFactSource(this.store, savedFact, this.resolveDocument)))
      throw new WorkbenchError('CONFLICT', '项目事实的原始来源已失效，请重新核对。', 409)
    Object.assign(savedFact, {
      scope: 'project_shared', category: savedFact.category ?? 'fact', revision: Number(savedFact.revision ?? 0) + 1,
      reviewStatus: input.state === 'saved' ? 'confirmed' : 'pending',
      lifecycleStatus: savedFact.archived ? 'archived' : 'active',
      sourceRefs: [...savedFact.sourceRefs ?? [], { kind: 'manual', id: savedFact.id + '/' + (doc.revision + 1) }],
      ...(input.state === 'saved' ? { lastVerifiedAt: now, validFrom: now } : {}),
    })
    const experience = input.experience ?? existing?.experience
    if (experience && input.state !== 'ignored') {
      if (existing?.locked) throw new WorkbenchError('CONFLICT','请先解锁该事实。',409)
      if (input.state === 'saved') {
        if (!input.confirmExperience || !input.experience || existing?.state !== 'candidate' && !existing?.experience)
          throw new WorkbenchError('CONFLICT','请在「治理与协同工具 → 项目事实与全文检索」选择「核对经验」，补充依据后确认。',409)
        if (experience.proof === 'acceptance') {
          const ref = existing?.sourceRefs?.find(r => r.kind === 'delivery')
          const task = ref && this.resolveDocument?.('delivery',ref.id)
          const last = Array.isArray(task?.scopes) ? task.scopes.at(-1) : null
          const receipt = Array.isArray(task?.receipts) && task.receipts.filter(r =>
            r.frozen?.revision === last?.revision).at(-1)
          if (!last || last.implement?.projectId !== pid || !receipt || receipt.passed !== true)
            throw new WorkbenchError('CONFLICT','当前工程没有可核验的通过记录，请补充人工验证依据。',409)
          experience.evidence = 'YSS 人工验收通过 · v'+last.revision
        } else {
          experience.proof = 'manual'
          if (!experience.evidence?.trim()) throw new WorkbenchError('INVALID_INPUT','请补充人工验证依据。',400)
        }
      }
      savedFact.text = experienceText(experience)
      savedFact.experience = experience
      savedFact.pinned = false
    }
    const targetId = existing?.state === 'candidate' ? existing.supersedes : !existing ? input.supersedes : undefined
    if (targetId) {
      if (!existing && input.state !== 'candidate')
        throw new WorkbenchError('CONFLICT','请先提交替代提案，核对后再确认。',409)
      if (input.state === 'ignored' || input.sensitiveRetraction)
        throw new WorkbenchError('CONFLICT','请通过驳回入口终止替代提案。',409)
      const at = doc.facts.findIndex(f => f.id === targetId)
      const old = doc.facts[at]
      const reason = existing?.replacementReason ?? input.replacementReason
      if (!reason || input.expectedRevision === undefined || !old || old.projectId !== pid ||
          old.id === savedFact.id || old.locked || old.supersededBy ||
          (old.conflictCandidate && old.conflictCandidate !== savedFact.id) ||
          !isActiveFact(old.conflictCandidate ? {...old, reviewStatus:'confirmed'} : old))
        throw new WorkbenchError('CONFLICT','请核对替代理由、目标版本、工程和锁定状态。',409)
      assertNoStructuredSecrets('replacement-reason',reason)
      const seen = new Set([savedFact.id])
      for (let node: StoredProjectFact | undefined = old; node; ) {
        if (seen.has(node.id)) throw new WorkbenchError('CONFLICT','替代关系不能形成循环。',409)
        seen.add(node.id)
        const previousId: string | undefined = node.supersedes
        node = previousId ? doc.facts.find(f => f.id === previousId) : undefined
      }
      savedFact.supersedes = targetId
      savedFact.replacementReason = reason
      nextFacts[at] = { ...old, updatedAt: now, revision:(old.revision ?? 0)+1,
        ...(input.state === 'candidate'
          ? {reviewStatus:'recheck' as const, conflictCandidate:savedFact.id}
          : {reviewStatus:'confirmed' as const, conflictCandidate:undefined, supersededBy:savedFact.id,
             lifecycleStatus:'superseded' as const, archived:true, pinned:false, validUntil:now}) }
    }
    if (input.sensitiveRetraction) {
      savedFact.aliases = []
      savedFact.pathPrefixes = []
      delete savedFact.supersedes
      delete savedFact.replacementReason
      savedFact.sourceRefs = [{kind:'manual',id:savedFact.id+'/'+(doc.revision+1)}]
      savedFact.sourceConversationId = savedFact.sourceReviewId = null
    }
    const residentTexts = nextFacts.filter(f => isActiveFact(f) && f.pinned).map(f => f.text)
    const budget = computeMemoryBudget(residentTexts)
    if (budget.exceeded && savedFact.state === 'saved' && savedFact.pinned && !savedFact.archived) {
      throw new WorkbenchError(
        'CONFLICT',
        `项目共享事实常驻注入已超出体积上限（${budget.residentLines}/${budget.maxLines} 行，${budget.residentBytes}/${budget.maxBytes} 字节），请先归档精简或取消常驻改为按专题召回。`,
        409,
      )
    }

    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    const summary = `${action === 'confirm' ? '确认入库' : action === 'edit' ? '编辑' : '新增'}项目事实（${savedFact.topic}）`
    // FR-02.3 / CM-Q11: explicit sensitiveRetraction checkbox triggers Category B; regular create/edit/toggle uses Category A.
    const previous = doc.facts[existingIdx]
    const syncCategory = targetId || (previous?.state === 'saved' && !previous.archived &&
      (input.sensitiveRetraction || savedFact.state !== 'saved')) ? 'B' : 'A'
    commitFactChange(this.store, doc, nextDoc, {
      action, summary, ttlDays: SUPPRESSION_TTL_DAYS, protect: this.protect,
      lift: savedFact.state === 'saved' && action !== 'edit' ? savedFact.text : undefined,
      suppress: savedFact.state === 'ignored' ? [previous?.text ?? savedFact.text] : [],
      event: { projectId: pid, category: syncCategory, summary,
        reason: input.sensitiveRetraction ? 'project_fact_sensitive_retraction' : targetId ? 'project_fact_replacement' : `project_fact_${action}` },
    })
    this.onChanged?.()
    return { doc: nextDoc, fact: savedFact, budget, syncCategory }
  }

  /** FR-07.1: Toggle strong-constraint lock on a saved project shared fact (always Category A). */
  setFactLocked(
    projectId: string,
    factId: string,
    locked: boolean,
    expectedRevision?: number,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, fact: StoredProjectFact, budget: MemoryBudgetSnapshot } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，禁止修改项目共享事实锁定状态。', 409)
    }
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (expectedRevision !== undefined && expectedRevision !== doc.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '项目共享事实修订号已变化，请刷新后重试。', 409)
    }
    const idx = doc.facts.findIndex(f => f.id === factId && f.state === 'saved' && !f.archived)
    if (idx < 0) throw new WorkbenchError('NOT_FOUND', '未找到可设置锁定的活跃项目共享事实。', 404)

    const now = new Date().toISOString()
    const nextFacts = [...doc.facts]
    const updatedFact: StoredProjectFact = { ...nextFacts[idx]!, locked, revision: (nextFacts[idx]!.revision ?? 0) + 1, updatedAt: now }
    nextFacts[idx] = updatedFact
    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    const summary = locked ? `锁定强约束项目事实（${updatedFact.topic}）` : `解除项目事实锁定（${updatedFact.topic}）`
    commitFactChange(this.store, doc, nextDoc, {
      action: 'lock', summary, ttlDays: SUPPRESSION_TTL_DAYS,
      event: { projectId: pid, category: 'A', reason: 'project_fact_lock_toggle', summary },
    })
    this.onChanged?.()
    const budget = computeMemoryBudget(nextFacts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text))
    return { doc: nextDoc, fact: updatedFact, budget }
  }

  archiveOrDeleteFact(
    projectId: string,
    factId: string,
    mode: 'archive' | 'delete' | 'reject',
    expectedRevision?: number,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, budget: MemoryBudgetSnapshot } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (expectedRevision !== undefined && expectedRevision !== doc.revision) {
      throw new WorkbenchError('CONFLICT', '项目共享事实修订号已变化，请刷新后重试。', 409)
    }
    const idx = doc.facts.findIndex(f => f.id === factId)
    if (idx < 0) throw new WorkbenchError('NOT_FOUND', '未找到指定的项目共享事实。', 404)

    const targetFact = doc.facts[idx]!
    if (targetFact.conflictCandidate) throw new WorkbenchError('CONFLICT','请先核对或驳回替代提案。',409)
    if (mode === 'reject' && targetFact.state !== 'candidate')
      throw new WorkbenchError('CONFLICT', '仅可拒绝待审候选。', 409)
    const wasActiveSaved = targetFact.state === 'saved' && !targetFact.archived
    const now = new Date().toISOString()
    const nextFacts = [...doc.facts]
    if (targetFact.state === 'candidate' && targetFact.supersedes) {
      const at = nextFacts.findIndex(row => row.id === targetFact.supersedes && row.conflictCandidate === targetFact.id)
      if (at >= 0) {
        const old = nextFacts[at]!
        nextFacts[at] = {...old,conflictCandidate:undefined,reviewStatus:'confirmed',revision:(old.revision ?? 0)+1,updatedAt:now}
      }
    }
    if (mode === 'delete') {
      nextFacts.splice(idx, 1)
    } else if (mode === 'reject') {
      nextFacts[idx] = { ...targetFact, state: 'ignored', revision: (targetFact.revision ?? 0) + 1, updatedAt: now }
    } else {
      nextFacts[idx] = { ...targetFact, archived: true, pinned: false, lifecycleStatus: 'archived', validUntil: now, revision: (targetFact.revision ?? 0) + 1, updatedAt: now }
    }

    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    const summary = mode === 'delete' ? '删除项目共享事实' : mode === 'reject' ? '拒绝候选项目事实' : '归档项目共享事实'
    const factEvent = wasActiveSaved && (mode === 'archive' || mode === 'delete')
      ? { projectId: pid, category: 'B' as const, reason: `project_fact_${mode}`, summary }
      : undefined
    commitFactChange(this.store, doc, nextDoc, {
      action: mode === 'delete' ? 'delete' : 'archive', summary, event: factEvent,
      suppress: [targetFact.text], ttlDays: SUPPRESSION_TTL_DAYS, protect: this.protect,
    })
    this.onChanged?.()
    const budget = computeMemoryBudget(nextFacts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text))
    return { doc: nextDoc, budget }
  }

  /** FR-07.3: Atomic tidy-up application for Project Shared Facts with composite LIFO Undo & Category B cascade. */
  applyTidyFacts(
    projectId: string,
    expectedRevision: number,
    nextFacts: StoredProjectFact[],
    retiredTexts: readonly string[],
    summary: string,
    hasRemovalOrMergeArchive: boolean,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, budget: MemoryBudgetSnapshot, journalId: string } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，无法应用体检整理。', 409)
    }
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (doc.revision !== expectedRevision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '项目共享事实已更新，请重新发起记忆体检。', 409)
    }
    const residentTexts = nextFacts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text)
    const budget = computeMemoryBudget(residentTexts)
    if (budget.exceeded) {
      throw new WorkbenchError('CONFLICT', '体检应用后常驻项目事实超出体积上限，已拒绝落账。', 409)
    }

    const now = new Date().toISOString()
    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    const invalidates = hasRemovalOrMergeArchive || doc.facts.some(f => f.state === 'saved' && !f.archived &&
      !nextFacts.some(n => n.id === f.id && n.state === 'saved' && !n.archived))
    const journal = commitFactChange(this.store, doc, nextDoc, {
      action: 'tidy', summary, suppress: retiredTexts, ttlDays: SUPPRESSION_TTL_DAYS, protect: this.protect,
      event: { projectId: pid, category: invalidates ? 'B' : 'A', summary,
        reason: invalidates ? 'project_fact_tidy_retire' : 'project_fact_tidy_demote' },
    })
    this.onChanged?.()
    return { doc: nextDoc, budget, journalId: journal.id }
  }

  /** FR-06.2 & FR-07.4: LIFO append-only Undo with over-budget downgrade, Category B cascade & synchronous suppression revocation. */
  undoProjectFact(
    projectId: string,
    expectedRevision?: number,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
    targetId?: string,
  ): { doc: StoredProjectFactDoc, budget: MemoryBudgetSnapshot, downgradedToTopicRecall: boolean, revokedSuppressions: number } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (this.store.find('projects', pid)?.active !== true) throw new WorkbenchError('CONFLICT', '项目已停用。', 409)
    const history = this.listJournal('project_fact', pid)
    if (expectedRevision !== doc.revision) {
      const done = history.find(h => h.action === 'undo' && h.revision - 1 === expectedRevision && h.undoneEntryId === targetId)
      if (done && targetId && Array.isArray(done.afterSnapshot)) {
        const facts = done.afterSnapshot as StoredProjectFact[]
        return { doc: { projectId: pid, revision: done.revision, facts, updatedAt: done.createdAt },
          budget: computeMemoryBudget(facts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text)),
          downgradedToTopicRecall: done.summary.includes('超预算'), revokedSuppressions: done.revokedSuppressions ?? 0 }
      }
      throw new WorkbenchError('CONCURRENT_CHANGE', '请按当前项目事实版本和目标流水核对撤销。', 409)
    }
    const rollback = restoreFacts(doc, history, targetId)
    const latestJournal = rollback.latest
    let restored = rollback.restored
    let downgraded = false
    let budget = computeMemoryBudget(restored.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text))
    if (budget.exceeded) {
      downgraded = true
      restored = restored.map(f => (f.state === 'saved' && !f.archived ? { ...f, pinned: false } : f))
      budget = computeMemoryBudget([])
    }

    const now = new Date().toISOString()
    const nextDoc: StoredProjectFactDoc = {
      ...doc,
      revision: doc.revision + 1,
      facts: restored,
      updatedAt: now,
    }
    const summary = `LIFO 回滚至修订 ${latestJournal.revision} 之前快照${downgraded ? '（超预算条目已降级为专题按需召回）' : ''}`
    const { revoked: revokedSuppressions } = commitFactChange(this.store, doc, nextDoc, {
      action: 'undo', summary, undo: latestJournal, ttlDays: SUPPRESSION_TTL_DAYS, protect: this.protect,
      event: { projectId: pid, category: 'B', reason: 'project_fact_undo', summary },
    })
    this.onChanged?.()
    return { doc: nextDoc, budget, downgradedToTopicRecall: downgraded, revokedSuppressions }
  }

  /**
   * FR-08.2: Export selected confirmed local project shared facts as a clean Markdown fragment for Git PR review.
   * Read-only (allowed for view permission / DSH read-only / delegatedBy view intersection / stalled).
   * Strips all local audit metadata and runs Fail-Closed high-precision secret scan before returning.
   */
  exportMarkdownFragment(
    projectId: string,
    factIds?: readonly string[],
    allowedProjectIds?: ReadonlySet<string> | null,
  ): { projectId: string, count: number, markdown: string } {
    const pid = identifier.parse(projectId)
    if (allowedProjectIds && !allowedProjectIds.has(pid)) {
      throw new WorkbenchError('FORBIDDEN', '当前账号无权导出该项目的共享事实片段。', 403)
    }
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('NOT_FOUND', '目标工程不存在或已归档。', 404)
    }
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const idSet = factIds && factIds.length > 0 ? new Set(factIds) : null
    const selected = doc.facts.filter(
      f => f.state === 'saved' && !f.archived && (!idSet || idSet.has(f.id)),
    )
    if (selected.length === 0) {
      throw new WorkbenchError('INVALID_INPUT', '请至少选择 1 条已确认的项目共享事实用于导出。', 400)
    }
    const byTopic = new Map<string, StoredProjectFact[]>()
    for (const fact of selected) {
      for (const value of [fact.text, fact.topic, ...fact.aliases ?? [], ...fact.pathPrefixes ?? []]) assertNoMemorySecrets('export-fact', value)
      if (!isActiveFact(fact) || fact.projectId !== pid) throw new WorkbenchError('CONFLICT', '所选事实已失效，请重新选择。', 409)
      assertNoStructuredSecrets(`export-fact:${fact.id}`, fact.text, '所选项目共享事实命中高置信度敏感凭据，已按 Fail-Closed 红线阻断导出。')
      const list = byTopic.get(fact.topic) ?? []
      list.push(fact)
      byTopic.set(fact.topic, list)
    }
    const lines: string[] = [
      `# ${String(proj.name ?? pid)} · 项目共享事实片段`,
      '',
      '> 本片段由工作台本机已确认项目共享事实导出，已剥离本机私有审计元信息与个人记忆；请按常规 Git PR 审阅后合入 `CONTEXT.md` 或 `docs/project-facts.md`。',
      '',
    ]
    for (const [topic, items] of byTopic) {
      lines.push(`## ${topic}`)
      for (const item of items) {
        lines.push(`- ${item.text.replace(/\r?\n/g, '\n  ')}`)
      }
      lines.push('')
    }
    const markdown = lines.join('\n').trimEnd() + '\n'
    assertNoStructuredSecrets(`export-markdown:${pid}`, markdown, '导出的 Markdown 片段命中高置信度敏感凭据，已阻断导出。')
    return { projectId: pid, count: selected.length, markdown }
  }
}
