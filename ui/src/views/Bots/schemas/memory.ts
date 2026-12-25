import type { BotMemory, BotMemoryCategory, BotMemoryScope, BotOptions, BotOptionsChange, BotProject } from '@/services/workbench-bots'

export type MemoryProject = Pick<BotProject, 'id' | 'name'>
export type MemoryChange = Extract<BotOptionsChange, { action: 'saveMemory' | 'confirmMemory' }>
export const categories: Record<BotMemoryCategory, string> = {
  preference: '偏好', rule: '规则', decision: '决定', correction: '纠正', fact: '事实',
}

export function activeMemory(row: BotMemory) {
  return row.state === 'saved' && row.reviewStatus === 'confirmed' &&
    (!row.validFrom || Date.parse(row.validFrom) <= Date.now()) && (!row.validUntil || Date.parse(row.validUntil) > Date.now()) && !row.archived && !row.supersededBy
    && (!row.lifecycleStatus || row.lifecycleStatus === 'active')
}

export function scopeLabel(row: BotMemory, projects: MemoryProject[]) {
  if (row.scope === 'assistant') return '本助手通用'
  if (row.scope === 'project' && row.projectId) {
    return (projects.find(project => project.id === row.projectId)?.name ?? '工程不可用') + ' · 私用'
  }
  return '范围待确认'
}

export function scopeOptions(projects: MemoryProject[]) {
  return [
    { value: 'assistant', label: '本助手通用 · 跨工程单聊' },
    ...projects.map(p => ({ value: 'project:' + p.id, label: p.name + ' · 工程私用' })),
  ]
}

export function resolveScope(choice: string, projects: MemoryProject[]): { scope: BotMemoryScope; projectId: string | null } | null {
  if (choice === 'assistant') return { scope: 'assistant', projectId: null }
  const project = projects.find(p => 'project:' + p.id === choice)
  return project ? { scope: 'project', projectId: project.id } : null
}

export function memoryDraft(options: Pick<BotOptions, 'revision' | 'projectBinding'>, row?: BotMemory, projectId?: string, exceeded = false) {
  const project = row ? row.projectId : projectId ?? (options.projectBinding?.enabled ? options.projectBinding.projectId : null)
  return {
    id: row?.id ?? crypto.randomUUID(),
    baseRevision: options.revision,
    scopeChoice: row?.scope === 'assistant' ? 'assistant' : project ? 'project:' + project : '',
    category: row?.category ?? 'preference',
    supersedes: row?.state === 'candidate' ? row.supersedes ?? '' : '',
    title: row?.title ?? row?.text.split('\n')[0]?.slice(0, 64) ?? '',
    text: row?.text ?? '',
    topic: row?.topic?.trim() || '',
    aliases: row?.aliases?.join(', ') ?? '',
    pathPrefixes: row?.pathPrefixes?.join(', ') ?? '',
    pinned: row ? row.pinned !== false : !exceeded,
    candidate: row?.state === 'candidate',
    isEdit: row?.state === 'saved',
    sensitiveRetraction: false,
  }
}

export type MemoryDraft = ReturnType<typeof memoryDraft>
