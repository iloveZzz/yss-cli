import type { MemoryEntry, MemoryScope } from '@/services/memory-context'
import { activeMemory } from './memory'

export const modes = { auto: '自动', lean: '精简', temporary: '临时' }
export const usage = (m: MemoryEntry) => m.experience ? '主动查询' : m.pinned !== false ? '始终使用' : '相关时使用'
export const title = (m: MemoryEntry) => m.title || (m.topic && m.topic !== '默认' ? m.topic : m.text.split('\n')[0]?.slice(0, 64))
export function entries(data?: MemoryScope) {
  function entry(row: MemoryEntry, personal: boolean) {
    const status = row.archived || row.supersededBy ? '已停用' : row.state === 'candidate' ? '待确认'
      : row.reviewStatus === 'recheck' ? '待复核' : (personal ? activeMemory(row) : row.eligible || row.experience) ? '有效' : '已停用'
    const kind = personal ? '个人记忆' : row.experience ? '工作经验' : '工程事实'
    const range = !personal ? '工程共享' : row.scope === 'assistant' ? '助手通用' : row.projectId ? '工程私用' : '范围待确认'
    return { row, status, personal, kind, range, label: title(row), key: (personal ? 'personal:' : 'project_fact:') + row.id }
  }
  return [...(data?.options?.memories ?? []).map(m => entry(m, true)), ...(data?.shared ?? []).map(m => entry(m, false))]
}
export type Entry = ReturnType<typeof entries>[number]
