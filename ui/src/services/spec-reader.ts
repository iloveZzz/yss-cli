import { apiRequest } from './workbench'
export const stages = {
  research: ['调研', '这个说法从哪里来？', '对照原始反馈、样本和现场条件。'],
  analysis: ['分析', '为什么选择这种行为？', '把场景、反例和明确的业务取舍放在一起看。'],
  spec: ['规格', '这一版约定了什么？', '查阅需求与验收原文，注意决定适用的版本和范围。'],
  prototype: ['原型', '哪些交互已经演示过？', '核对样本版本、可重放的路径和模拟范围。'],
  handoff: ['交接', '对方实际取得了哪一版？', '区分发出、收到与明确认可。'],
  implementation: ['实施', '哪项改动对应这条要求？', '核对工程、提交、制品及关键输入。'],
  verification: ['验证', '指定条件下实际发生了什么？', '对照原操作、受测组合、观察和体验人的意见。'],
  delivery: ['交付', '成果到达了哪里？', '分别查找本地交付、合入与指定环境的依据。'],
} as const
export type Stage = keyof typeof stages
export interface Clause { id: string; title: string; summary: string; line?: number; headers?: string[]; frRefs?: string[] }
export interface Evidence {
  id: string; stages: Stage[]; observation: string; source: string; clauses: string[]
  version?: string; actor?: string; at?: string; limits?: string; environment?: string
  action?: string; kind?: string; original?: string
}
export interface Reader {
  specId: string; title: string; projectId?: string; projectName?: string; sourcePath?: string
  inline?: { path: string; label: string }[]
  text?: string; version?: string; frs: Clause[]; acs: Clause[]; evidence: Evidence[]; notices: string[]
}
export const readSpec = (id: string, team: boolean, signal: AbortSignal) =>
  apiRequest<Reader>('/api/' + (team ? 'team/' : '') + 'specs/' + encodeURIComponent(id) + '/reader', { signal })
export const readOriginal = (id: string, fact: string, signal: AbortSignal) =>
  apiRequest<{ text: string; version: string }>('/api/specs/' + encodeURIComponent(id) +
    '/reader/original/' + encodeURIComponent(fact), { signal })
export const recoverPrivateDrafts = (signal: AbortSignal) =>
  apiRequest<{items: { specId: string; title?: string; sourcePath?: string; text: string; base: string | null; revision: number }[]}>(
    '/api/private/spec-notes', { signal },
  )
