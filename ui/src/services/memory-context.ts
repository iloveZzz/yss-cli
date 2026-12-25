import { apiRequest } from './workbench'
import type { BotComposerReference, BotMemory, BotMemoryBudget, BotOptions, ContextMode } from './workbench-bots'

export type MemoryEntry = BotMemory & { restricted?: boolean; experience?: boolean; eligible?: boolean }
export interface MemoryScope {
  shared: MemoryEntry[]
  factRevision: number
  options?: Pick<BotOptions, 'revision' | 'memoryEnabled' | 'memoryCandidatesEnabled' | 'recentWorkEnabled'> & { memories: MemoryEntry[] }
  saved?: number
  effective?: number
  occupied?: number
  budget?: BotMemoryBudget
}
export type MemoryHit = { id: string; revision: number; reason: string; source: 'personal' | 'project_fact' }
export interface Selection {
  mode: ContextMode
  resident: MemoryHit[]
  matches: MemoryHit[]
  missed: MemoryHit[]
  bytes: number
}
export type ScopeKey = { ownerId: string; projectId: string | null }
export const readMemoryScope = (scope: ScopeKey, signal: AbortSignal) =>
  apiRequest<MemoryScope>('/api/bots', { body: { action: 'memoryContext', ...scope }, signal })
export const inspectDraft = (scope: ScopeKey, check: {
  id: string; version: number; revision: number; factRevision: number; prompt: string; compare: boolean
  references: BotComposerReference[]
}, signal: AbortSignal) => apiRequest<{ current: Selection; other: Selection | null }>('/api/bots', {
  body: { action: 'memoryContext', ...scope, check }, signal,
})
export const changeContext = (id: string, version: number, draftVersion: number, mode: ContextMode | 'exit' | 'fresh', discard: boolean) =>
  apiRequest<{selectedId: string}>('/api/bots', {body: { action: 'changeContext', id, version, draftVersion, mode, discard }})
