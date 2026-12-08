import { z } from 'zod'
import { identifier, opaqueId, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { scanManagedContent } from './team/sanitize.js'

export const BOT_MEMORY_JOURNAL_KIND = 'botMemoryJournal'
export const BOT_PROJECT_FACT_KIND = 'botProjectFact'
export const BOT_PROJECT_FACT_JOURNAL_KIND = 'botProjectFactJournal'

// Suggested default resident injection budgets (FR-06.1 & FR-06.2)
export const MAX_RESIDENT_MEMORY_LINES = 200
export const MAX_RESIDENT_MEMORY_BYTES = 24 * 1024
export const BUDGET_WARNING_RATIO = 0.8

const EXTRA_FORBIDDEN_SUBSTRINGS = [
  'bearer ',
  'password',
  'api_key',
  'api-key',
  'secret',
  'private key',
  'token=',
  '凭据',
  '密钥',
  '密码',
  '.env',
  '.git/',
  '授权码',
  '日志原文',
  'sk-',
]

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

export interface MemoryJournalEntry {
  id: string
  scope: 'personal' | 'project_fact'
  ownerId: string // assistantId or projectId
  revision: number
  action: 'create' | 'confirm' | 'edit' | 'archive' | 'delete' | 'undo'
  summary: string
  undoneEntryId?: string | null
  beforeSnapshot: unknown
  afterSnapshot: unknown
  createdAt: string
}

export interface StoredProjectFact {
  id: string
  projectId: string
  topic: string
  text: string
  state: 'candidate' | 'saved' | 'ignored'
  pinned: boolean // true = resident injection; false = topic-recall on demand
  archived: boolean
  sourceConversationId: string | null
  sourceReviewId: string | null
  createdAt: string
  updatedAt: string
}

export interface StoredProjectFactDoc {
  projectId: string
  revision: number
  facts: StoredProjectFact[]
  updatedAt: string
}

const createOrUpdateFactSchema = z.object({
  expectedRevision: z.number().int().nonnegative().optional(),
  id: z.string().min(1).max(128).optional(),
  topic: z.string().trim().min(1).max(64).optional().default('默认'),
  text: z.string().trim().min(1).max(2000),
  pinned: z.boolean().optional().default(true),
  state: z.enum(['candidate', 'saved', 'ignored']).optional().default('saved'),
  sourceConversationId: opaqueId.nullable().optional().default(null),
  sourceReviewId: opaqueId.nullable().optional().default(null),
})

/** Deterministic Fail-Closed secret / credential scanner for personal memory & project shared facts (FR-06). */
export function assertNoMemorySecrets(label: string, text: string): void {
  const scan = scanManagedContent(label, text)
  if (!scan.clean) {
    const first = scan.findings[0]!
    throw new WorkbenchError(
      'FORBIDDEN',
      `检测到疑似敏感凭据或私钥（规则：${first.rule}，行 ${first.line}），按 Fail-Closed 红线禁止入库。`,
      403,
    )
  }
  const lower = text.toLowerCase()
  for (const needle of EXTRA_FORBIDDEN_SUBSTRINGS) {
    if (lower.includes(needle)) {
      throw new WorkbenchError(
        'FORBIDDEN',
        `内容包含受限凭据/日志关键字（${needle}），禁止存入记忆或项目共享事实。`,
        403,
      )
    }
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

function asProjectFactDoc(row: ModelRow | null, projectId: string): StoredProjectFactDoc {
  if (!row) {
    return { projectId, revision: 0, facts: [], updatedAt: new Date(0).toISOString() }
  }
  return {
    projectId,
    revision: typeof row.revision === 'number' ? row.revision : 0,
    facts: Array.isArray(row.facts) ? (row.facts as StoredProjectFact[]) : [],
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date(0).toISOString(),
  }
}

function asJournal(row: ModelRow | null): MemoryJournalEntry | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as MemoryJournalEntry
}

/**
 * Dual-layer memory governance service (FR-06.1 & FR-06.2 / AC-06):
 * - Layer 1: Personal solo-chat memory journal, topic/pinned budget & LIFO append-only Undo
 * - Layer 2: Local `Project Shared Facts` strictly isolated by `projectId`, manual human review only,
 *   secret scanning, 200-line/24KiB budget, LIFO append-only Undo, and `delegatedBy`/view-only write denial.
 */
export class BotMemoryFactsService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
  ) {}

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
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）严禁代替人类审核、编辑、归档或回滚项目共享事实。', 403)
    }
    if (actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '当前成员对该团队项目仅具只读 view 权（缺少 report 权），不可修改项目共享事实。', 403)
    }
  }

  getProjectFacts(projectId: string): {
    doc: StoredProjectFactDoc
    budget: MemoryBudgetSnapshot
    journal: MemoryJournalEntry[]
  } {
    const pid = identifier.parse(projectId)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const residentTexts = doc.facts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text)
    return {
      doc,
      budget: computeMemoryBudget(residentTexts),
      journal: this.listJournal('project_fact', pid).slice(0, 30),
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
        if (fact.state === 'candidate' && !fact.archived) out.push(fact)
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /** FR-06.2: Return strictly project-isolated saved facts for prompt injection (never leaks across projects or archived projects). */
  getInjectableFactsForProject(projectId: string, promptHint?: string): {
    resident: StoredProjectFact[]
    topicRecalled: StoredProjectFact[]
  } {
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) return { resident: [], topicRecalled: [] }
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const saved = doc.facts.filter(f => f.state === 'saved' && !f.archived)
    const resident = saved.filter(f => f.pinned)
    const hintLower = (promptHint ?? '').toLowerCase()
    const topicRecalled = hintLower
      ? saved.filter(f => !f.pinned && (hintLower.includes(f.topic.toLowerCase()) || f.topic !== '默认'))
      : []
    return { resident, topicRecalled: topicRecalled.slice(0, 8) }
  }

  /** Propose a candidate fact (never active until human-reviewed and confirmed). */
  proposeCandidateFact(projectId: string, input: {
    topic?: string
    text: string
    sourceConversationId?: string | null
    sourceReviewId?: string | null
  }): StoredProjectFact {
    const pid = identifier.parse(projectId)
    assertNoMemorySecrets('project-fact-candidate', input.text)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    const now = new Date().toISOString()
    const candidate: StoredProjectFact = {
      id: newId(),
      projectId: pid,
      topic: input.topic?.trim() || '默认',
      text: input.text.trim(),
      state: 'candidate',
      pinned: true,
      archived: false,
      sourceConversationId: input.sourceConversationId ?? null,
      sourceReviewId: input.sourceReviewId ?? null,
      createdAt: now,
      updatedAt: now,
    }
    const nextDoc: StoredProjectFactDoc = {
      projectId: pid,
      revision: doc.revision + 1,
      facts: [...doc.facts, candidate],
      updatedAt: now,
    }
    this.store.saveExtension(BOT_PROJECT_FACT_KIND, pid, nextDoc as unknown as ModelRow)
    this.onChanged?.()
    return candidate
  }

  upsertFact(
    projectId: string,
    body: unknown,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, fact: StoredProjectFact, budget: MemoryBudgetSnapshot } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const proj = this.store.find('projects', pid)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，禁止维护项目共享事实。', 409)
    }
    const input = createOrUpdateFactSchema.parse(body)
    assertNoMemorySecrets(`project-fact:${pid}`, input.text)

    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (input.expectedRevision !== undefined && input.expectedRevision !== doc.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '项目共享事实已被更新，请刷新后重试。', 409)
    }

    const beforeFacts = structuredClone(doc.facts)
    const now = new Date().toISOString()
    const existingIdx = input.id ? doc.facts.findIndex(f => f.id === input.id) : -1
    let action: MemoryJournalEntry['action'] = 'create'
    let savedFact: StoredProjectFact
    const nextFacts = [...doc.facts]

    if (existingIdx >= 0) {
      const prev = doc.facts[existingIdx]!
      action = prev.state === 'candidate' && input.state === 'saved' ? 'confirm' : 'edit'
      savedFact = {
        ...prev,
        topic: input.topic,
        text: input.text,
        pinned: input.pinned,
        state: input.state,
        updatedAt: now,
      }
      nextFacts[existingIdx] = savedFact
    } else {
      savedFact = {
        id: input.id ?? newId(),
        projectId: pid,
        topic: input.topic,
        text: input.text,
        state: input.state,
        pinned: input.pinned,
        archived: false,
        sourceConversationId: input.sourceConversationId,
        sourceReviewId: input.sourceReviewId,
        createdAt: now,
        updatedAt: now,
      }
      nextFacts.push(savedFact)
    }

    const residentTexts = nextFacts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text)
    const budget = computeMemoryBudget(residentTexts)
    if (budget.exceeded && savedFact.state === 'saved' && savedFact.pinned && !savedFact.archived) {
      throw new WorkbenchError(
        'CONFLICT',
        `项目共享事实常驻注入已超出体积上限（${budget.residentLines}/${budget.maxLines} 行，${budget.residentBytes}/${budget.maxBytes} 字节），请先归档精简或取消常驻改为按专题召回。`,
        409,
      )
    }

    const nextDoc: StoredProjectFactDoc = {
      projectId: pid,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_PROJECT_FACT_KIND, pid, nextDoc as unknown as ModelRow)
    this.recordJournal({
      scope: 'project_fact',
      ownerId: pid,
      revision: nextDoc.revision,
      action,
      summary: `${action === 'confirm' ? '确认入库' : action === 'edit' ? '编辑' : '新增'}项目事实（${savedFact.topic}）`,
      beforeSnapshot: beforeFacts,
      afterSnapshot: nextFacts,
    })
    this.onChanged?.()
    return { doc: nextDoc, fact: savedFact, budget }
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

    const beforeFacts = structuredClone(doc.facts)
    const now = new Date().toISOString()
    const nextFacts = [...doc.facts]
    if (mode === 'delete') {
      nextFacts.splice(idx, 1)
    } else if (mode === 'reject') {
      nextFacts[idx] = { ...nextFacts[idx]!, state: 'ignored', updatedAt: now }
    } else {
      nextFacts[idx] = { ...nextFacts[idx]!, archived: true, pinned: false, updatedAt: now }
    }

    const nextDoc: StoredProjectFactDoc = {
      projectId: pid,
      revision: doc.revision + 1,
      facts: nextFacts,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_PROJECT_FACT_KIND, pid, nextDoc as unknown as ModelRow)
    this.recordJournal({
      scope: 'project_fact',
      ownerId: pid,
      revision: nextDoc.revision,
      action: mode === 'delete' ? 'delete' : 'archive',
      summary: mode === 'delete' ? '删除项目共享事实' : mode === 'reject' ? '拒绝候选项目事实' : '归档项目共享事实',
      beforeSnapshot: beforeFacts,
      afterSnapshot: nextFacts,
    })
    this.onChanged?.()
    const budget = computeMemoryBudget(nextFacts.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text))
    return { doc: nextDoc, budget }
  }

  /** FR-06.2: LIFO append-only Undo with over-budget restore downgrade to non-pinned topic recall. */
  undoProjectFact(
    projectId: string,
    expectedRevision?: number,
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean },
  ): { doc: StoredProjectFactDoc, budget: MemoryBudgetSnapshot, downgradedToTopicRecall: boolean } {
    this.assertFactWritePermission(actor)
    const pid = identifier.parse(projectId)
    const doc = asProjectFactDoc(this.store.extensionById(BOT_PROJECT_FACT_KIND, pid), pid)
    if (expectedRevision !== undefined && expectedRevision !== doc.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '项目共享事实修订号已变化，禁止过期 Undo。', 409)
    }
    const latestJournal = this.findLatestUndoableJournal('project_fact', pid)
    if (!latestJournal || !Array.isArray(latestJournal.beforeSnapshot)) {
      throw new WorkbenchError('CONFLICT', '当前项目没有可回滚的变更流水。', 409)
    }

    const beforeFacts = structuredClone(doc.facts)
    let restored = structuredClone(latestJournal.beforeSnapshot) as StoredProjectFact[]
    let downgraded = false
    let budget = computeMemoryBudget(restored.filter(f => f.state === 'saved' && f.pinned && !f.archived).map(f => f.text))
    if (budget.exceeded) {
      // Downgrade excess pinned facts to non-pinned topic-recall so Undo never silently truncates rules!
      downgraded = true
      restored = restored.map(f => (f.state === 'saved' && !f.archived ? { ...f, pinned: false } : f))
      budget = computeMemoryBudget([])
    }

    const now = new Date().toISOString()
    const nextDoc: StoredProjectFactDoc = {
      projectId: pid,
      revision: doc.revision + 1,
      facts: restored,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_PROJECT_FACT_KIND, pid, nextDoc as unknown as ModelRow)
    this.recordJournal({
      scope: 'project_fact',
      ownerId: pid,
      revision: nextDoc.revision,
      action: 'undo',
      summary: `LIFO 回滚至修订 ${latestJournal.revision} 之前快照${downgraded ? '（超预算条目已降级为专题按需召回）' : ''}`,
      undoneEntryId: latestJournal.id,
      beforeSnapshot: beforeFacts,
      afterSnapshot: restored,
    })
    this.onChanged?.()
    return { doc: nextDoc, budget, downgradedToTopicRecall: downgraded }
  }
}
