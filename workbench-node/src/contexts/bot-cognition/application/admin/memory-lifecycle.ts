import type { z } from 'zod'
import { WorkbenchError } from '../../../../protocol.js'
import { isActiveMemory, safeFields } from '../../domain/memory-policy.js'
import { computeMemoryBudget } from '../../infrastructure/bot-memory-facts.js'
import { countActiveSavedMemories, MAX_MEMORY_ENTRIES, type optionsChangeSchema, type StoredOptions, validateBotMemoryText } from './admin-types-and-options.js'

type Review = Extract<z.infer<typeof optionsChangeSchema>, { action: 'batchReviewMemory' | 'saveMemory' | 'confirmMemory' }>
type Memory = StoredOptions['memories'][number]
function conflict(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }

export function retire(row: Memory, status: 'forgotten' | 'archived' | 'superseded', now = new Date().toISOString()) {
  Object.assign(row, { archived: true, lifecycleStatus: status, validUntil: now, updatedAt: now, revision: Number(row.revision ?? 0) + 1 })
}

export function reviewMemories(options: StoredOptions, change: Review, assertProject: (pid: string) => void) {
  const now = new Date().toISOString()
  const batch = change.action === 'batchReviewMemory'
  const ids = batch ? change.ids : [change.id]
  const suppressed: string[] = []
  const lifted: string[] = []
  let invalidate = !batch && !!change.sensitiveRetraction
  let action: 'confirm' | 'create' | 'edit' | 'archive' | 'delete' = 'confirm'
  if (new Set(ids).size !== ids.length) conflict('重复的记忆标识。')
  for (const id of ids) {
    const prev = options.memories.find(m => m.id === id)
    if (prev?.archived || prev?.state === 'ignored' || prev?.supersededBy ||
      (batch && !(prev?.legacy || prev?.state === 'saved')) ||
      (change.action === 'confirmMemory' && prev?.state !== 'candidate') ||
      (change.action === 'saveMemory' && prev && prev.state !== 'saved')) conflict('记忆状态已变更，请刷新并重新核对。')
    if (!prev && !/^[A-Za-z0-9-]{1,64}$/.test(id)) conflict('新增记忆标识无效。')
    if (typeof prev?.projectId === 'string' && prev.projectId) assertProject(prev.projectId)
    if (batch && change.scope === 'archive') {
      retire(prev!, 'archived', now)
      suppressed.push(String(prev!.text))
      if (prev!.state === 'saved') invalidate = true
      action = 'archive'
      continue
    }
    const binding = options.projectBinding.enabled ? options.projectBinding.projectId : null
    const scope = change.scope ?? prev?.scope ?? (!prev && binding ? 'project' : undefined)
    if (scope !== 'project' && scope !== 'assistant') conflict('请明确选择助手通用或工程私用。')
    const projectId = scope === 'project' ? change.projectId ?? (batch ? null : prev?.projectId ?? binding) : null
    if (scope === 'project') {
      if (typeof projectId !== 'string' || !projectId) conflict('请指定记忆归属工程。')
      assertProject(projectId)
    } else if (change.projectId) conflict('通用偏好不能同时指定工程。')
    const moved = prev && (prev.scope !== scope || (prev.projectId ?? null) !== projectId)
    if (prev?.state === 'saved' && moved) invalidate = true
    const targetId = batch ? null : change.supersedes ?? (prev?.state === 'candidate' ? prev.supersedes : null)
    if (prev?.intent && !targetId) conflict('请核对并选择要替代或遗忘的规则。')
    if (targetId) {
      const old = options.memories.find(m => m.id === targetId)
      if (!old || old === prev || old.state !== 'saved' || old.archived || old.locked ||
        !isActiveMemory(old.pendingReplacement ? { ...old, reviewStatus: 'confirmed' } : old) ||
        old.scope !== scope || old.projectId !== projectId || old.supersededBy) conflict('目标规则已失效、已锁定或作用域不一致。')
      invalidate = true
      suppressed.push(String(old.text))
      if (prev?.intent === 'forget') {
        retire(old, 'forgotten', now)
        retire(prev, 'forgotten', now)
        prev.state = 'ignored'
        action = 'delete'
        continue
      }
      old.supersededBy = id
      retire(old, 'superseded', now)
    }
    const text = validateBotMemoryText(batch ? String(prev!.text ?? '') : change.text)
    if (options.memories.some(m => m.id !== id && !m.archived && m.state === 'saved' && m.text === text &&
      m.scope === scope && m.projectId === projectId)) conflict('此范围已有相同的有效记忆。')
    const ref = { kind: 'manual', id: id + '/' + (options.revision + 1) }
    const row: Memory = {
      ...prev, id, text, scope, projectId, archived: false, legacy: false, state: 'saved',
      category: (!batch && change.category) || prev?.category || 'preference',
      title: (!batch && change.title) || prev?.title,
      topic: (!batch && change.topic) || prev?.topic || '默认',
      aliases: batch ? prev?.aliases : change.aliases ?? prev?.aliases,
      pathPrefixes: batch ? prev?.pathPrefixes : change.pathPrefixes ?? prev?.pathPrefixes,
      pinned: (!batch ? change.pinned : undefined) ?? (prev?.pinned !== false),
      locked: (!batch ? change.locked : undefined) ?? !!prev?.locked,
      revision: Number(prev?.revision ?? 0) + 1, updatedAt: now, lastVerifiedAt: now, validFrom: now,
      lifecycleStatus: 'active', reviewStatus: 'confirmed',
      sourceRefs: [...Array.isArray(prev?.sourceRefs) ? prev.sourceRefs : [], ref],
      ...(targetId ? { supersedes: targetId } : {}),
    }
    // Reclassifying a project fact in a separate save must not make it portable.
    if (prev?.projectOnly || [prev?.category, row.category].some(c => c === 'decision' || c === 'fact')) {
      if (scope === 'assistant') conflict('工程决定和事实不能设为助手通用。')
      row.projectOnly = true
    }
    if (moved || (!batch && change.sensitiveRetraction)) {
      row.aliases = []
      row.pathPrefixes = []
      row.sourceRefs = [ref]
      delete row.conversationId
      delete row.roundId
      delete row.sourceExcerpt
      delete row.keywords
      delete row.supersedes
    }
    delete row.intent
    delete row.proposalKey
    delete row.pendingReplacement
    if (!safeFields(row)) conflict('记忆包含敏感内容，请移除后再保存。')
    if (prev) options.memories[options.memories.indexOf(prev)] = row
    else options.memories.push(row)
    lifted.push(text)
    if (change.action === 'saveMemory') action = prev ? 'edit' : 'create'
  }
  if (countActiveSavedMemories(options.memories) > MAX_MEMORY_ENTRIES) conflict('活跃记忆超过 64 条，请先归档。')
  if (largestResidentBudget(options.memories).exceeded) conflict('常驻记忆超过 200 行或 24 KiB，请取消部分常驻后重试。')
  return { invalidate, action, lifted, suppressed }
}

/** A turn pays for common preferences plus at most one project's private preferences. */
export function largestResidentBudget(rows: Memory[]) {
  const saved = rows.filter(m => !m.archived && m.state === 'saved' && m.pinned !== false)
  const budgets = [...new Set([null, ...saved.map(m => m.projectId)])].map(pid =>
    computeMemoryBudget(saved.filter(m => !m.projectId || m.projectId === pid).map(m => String(m.text))))
  const lines = budgets.reduce((a,b) => a.residentLines > b.residentLines ? a : b)
  const bytes = budgets.reduce((a,b) => a.residentBytes > b.residentBytes ? a : b)
  return { ...bytes, residentLines: lines.residentLines, lineRatio: lines.lineRatio,
    exceeded: lines.exceeded || bytes.exceeded, warning: lines.warning || bytes.warning }
}
