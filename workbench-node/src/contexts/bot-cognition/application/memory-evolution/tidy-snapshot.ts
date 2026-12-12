import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { isActiveFact, isActiveMemory } from '../../domain/memory-policy.js'
import { parseBotAssistantOptions, validateBotMemoryText } from '../admin/local-bots-admin.js'
import { computeMemoryBudget } from '../../infrastructure/bot-memory-facts.js'
import { cleanMaterial } from './evolution-guard.js'
import {
  tidyModelOutputSchema, type MemoryEvolutionActor, type TidyModelRunner, type TidyOperation, type TidyScope,
  type TidyServiceDeps,
} from './types.js'

type Entry = Parameters<TidyModelRunner>[0]['entries'][number]
export interface TidyChunk {
  projectId: string | null
  entries: Entry[]
  limit: number
}

export function reductionLimit(count: number) {
  return count === 0 ? 0 : Math.max(1, Math.floor(count / 4))
}

export function tidySnapshot(deps: TidyServiceDeps, scope: TidyScope, ownerId: string, actor?: MemoryEvolutionActor) {
  let revision: number
  let rows: ModelRow[]
  if (scope === 'personal') {
    const catalog = deps.directoryRepo.find('botCatalog', 'main')
    const assistants = Array.isArray(catalog?.assistants) ? catalog.assistants as ModelRow[] : []
    if (!assistants.some(a => a.id === ownerId && !a.archived))
      throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档，无法体检。', 409)
    const opts = parseBotAssistantOptions(deps.directoryRepo.find('botAssistantOptions', ownerId))
    if (!opts.memoryEnabled) throw new WorkbenchError('CONFLICT', '个人记忆已暂停，无法体检。', 409)
    revision = opts.revision
    rows = opts.memories
  } else {
    if (deps.store.find('projects', ownerId)?.active !== true)
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，无法体检。', 409)
    const doc = deps.memoryFacts.getProjectFacts(ownerId).doc
    revision = doc.revision
    rows = doc.facts.map(f => ({ ...f }))
  }

  const groups = new Map<string | null, Entry[]>()
  const active: (Entry & { projectId: string | null })[] = []
  const seen = new Set<string>()
  let blockedSecretCount = 0
  for (const row of rows) {
    if (typeof row.id !== 'string' || typeof row.text !== 'string' || row.archived || row.state !== 'saved') continue
    const projectId = scope === 'project_fact' ? ownerId : typeof row.projectId === 'string' ? row.projectId : null
    if (scope === 'project_fact' && row.projectId !== ownerId) throw new WorkbenchError('CONFLICT', '项目事实归属无法核实。', 409)
    if (projectId && ((actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) ||
      deps.store.find('projects', projectId)?.active !== true)) continue
    if (!cleanMaterial(row)) { blockedSecretCount++; continue }
    if (scope === 'personal' ? !isActiveMemory(row) : !isActiveFact(row)) continue
    if (seen.has(row.id)) throw new WorkbenchError('CONFLICT', '体检条目标识重复，请核实数据。', 409)
    seen.add(row.id)
    const entry = { id: row.id, text: row.text, topic: String(row.topic ?? '默认'), pinned: row.pinned !== false,
      locked: row.locked === true }
    active.push({ ...entry, projectId })
    if (entry.locked) continue
    if (!groups.has(projectId)) groups.set(projectId, [])
    groups.get(projectId)!.push(entry)
  }

  const chunks: TidyChunk[] = []
  for (const [projectId, entries] of groups) {
    const limit = reductionLimit(entries.length)
    let chunk: Entry[] = []
    for (const entry of entries) {
      if (Buffer.byteLength(JSON.stringify([...chunk, entry])) > 32_000) {
        if (chunk.length) chunks.push({ projectId, entries: chunk, limit })
        chunk = []
        if (Buffer.byteLength(JSON.stringify([entry])) > 32_000)
          throw new WorkbenchError('CONFLICT', '单条记忆过长，无法完整体检。请先核对该条目。', 409)
      }
      chunk.push(entry)
    }
    if (chunk.length) chunks.push({ projectId, entries: chunk, limit })
  }
  const unlocked = active.filter(e => !e.locked).length
  const projectIds = scope === 'project_fact' ? [ownerId] : [...groups.keys()].filter((p): p is string => !!p)
  return { revision, chunks, projectIds, blockedSecretCount, active, scopeCount: groups.size, unlocked,
    locked: active.length - unlocked, limit: reductionLimit(unlocked),
    digest: sha256(JSON.stringify([scope, ownerId, revision, active, chunks, projectIds])) }
}

type Snapshot = ReturnType<typeof tidySnapshot>
const operationSchema = tidyModelOutputSchema.shape.operations.unwrap().element

// A single ledger for all chunks. Even a hostile response cannot reference a
// different chunk, overlap an accepted operation, or spend the reduction cap twice.
export function tidyValidator(scope: TidyScope, snapshot: Snapshot) {
  const used = new Set<string>()
  const reductions = new Map<string | null, number>()
  const budgets = [...new Set([null, ...snapshot.active.map(e => e.projectId)])].map(pid => ({
    pid, budget: computeMemoryBudget(snapshot.active.filter(e => e.pinned && (!e.projectId || e.projectId === pid)).map(e => e.text)),
  }))
  let remaining = snapshot.limit
  return (chunk: TidyChunk, value: unknown): Omit<TidyOperation, 'opId'> | null => {
    if (!cleanMaterial(value)) return null
    const parsed = operationSchema.safeParse(value)
    if (!parsed.success) return null
    const { kind, reason, sourceIds, mergedText, mergedTopic, mergedPinned } = parsed.data
    if (new Set(sourceIds).size !== sourceIds.length || sourceIds.some(id => used.has(id))) return null
    const sources = sourceIds.map(id => chunk.entries.find(e => e.id === id))
    if (!sources.every((e): e is Entry => !!e && !e.locked)) return null
    if (kind === 'merge' ? sources.length < 2 : sources.length !== 1) return null
    if (kind === 'demote' && !sources[0]!.pinned) return null
    const count = kind === 'merge' ? sources.length - 1 : kind === 'retire' ? 1 : 0
    const spent = reductions.get(chunk.projectId) ?? 0
    if (count > remaining || spent + count > chunk.limit) return null
    const op: Omit<TidyOperation, 'opId'> = {
      kind, reason, sourceIds, projectId: chunk.projectId, beforeTexts: sources.map(e => e.text),
    }
    if (kind === 'merge') {
      if (!mergedText) return null
      if (scope === 'personal') {
        try { validateBotMemoryText(mergedText) } catch { return null }
      }
      op.mergedText = mergedText
      op.mergedTopic = mergedTopic || sources[0]!.topic
      op.mergedPinned = mergedPinned ?? sources.some(e => e.pinned)
      if (op.mergedPinned) {
        // Do not borrow headroom from a demotion the reviewer might leave unchecked.
        const old = computeMemoryBudget(sources.filter(e => e.pinned).map(e => e.text))
        const next = computeMemoryBudget([mergedText])
        const bytes = Math.max(0, next.residentBytes - old.residentBytes)
        const lines = Math.max(0, next.residentLines - old.residentLines)
        const affected = budgets.filter(b => !chunk.projectId || b.pid === chunk.projectId)
        if (affected.some(({ budget: b }) => b.residentBytes + bytes > b.maxBytes || b.residentLines + lines > b.maxLines)) return null
        for (const { budget } of affected) {
          budget.residentBytes += bytes
          budget.residentLines += lines
        }
      }
    }
    sourceIds.forEach(id => used.add(id))
    remaining -= count
    reductions.set(chunk.projectId, spent + count)
    return op
  }
}
