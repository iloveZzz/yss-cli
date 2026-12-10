import type { InjectionKey, Ref } from 'vue'
import type { PilotEvidence, PilotFacts, PilotSection } from '@/services/workbench-progress-pilot'

export const pilotSections: PilotSection[] = ['clauses', 'matrix', 'comparison', 'engineering']
export const sectionLabels: Record<PilotSection, string> = {
  clauses: '规则与条款覆盖',
  matrix: '验收证据矩阵',
  comparison: '轮次与候选差异',
  engineering: '工程与 Bot 接续',
}
export const itemLabels = {
  missing: '缺凭证',
  failed: '未通过',
  awaitingAcceptance: '待签收',
  review: '待核实',
  passed: '已通过',
  restricted: '访问受限',
}
export const driftLabels = {
  none: '无漂移',
  added: '本轮未纳入（正文新增）',
  changed: '条文已变更（旧证据待复核）',
  removed: '仅采用版存在（正文已移除）',
} as const
export const sourceLabels = { local: '本机生命周期', team: '团队生命周期', issue: '主工单' }
export const evidenceLabels: Record<PilotEvidence['state'], string> = {
  available: '已读',
  unavailable: '原件待核对',
  restricted: '访问受限',
}

export type PilotViewAction =
  | { kind: 'open'; id: string }
  | { kind: 'project'; id: string }
  | { kind: 'evidence'; id: string }
  | { kind: 'focus_ac'; id: string }
  | { kind: 'compare'; index: number }
  | { kind: 'toggle_diff'; value: boolean }
  | { kind: 'suggestion'; text: string }
  | { kind: 'locate_clause'; id: string; sectionHeading?: string }
  | { kind: 'open_question'; id: string }
  | { kind: 'execute_local_handoff'; id: string; actionType: 'resume_delivery' | 'open_delivery' }

export interface PilotSectionPreset {
  project?: string
  onlyBlocked?: boolean
  highlightAcIds?: string[]
  expandAcIds?: string[]
  frId?: string
  compareIndex?: number
  onlyDiff?: boolean
  projects?: string[]
  focusLinkId?: string
  frIds?: string[]
  onlyUncovered?: boolean
  onlyDrifted?: boolean
  onlyOqBlocked?: boolean
}

export interface PilotView {
  facts: Readonly<Ref<PilotFacts | undefined>>
  project: Readonly<Ref<string>>
  blocked: Readonly<Ref<boolean>>
  frFilter: Readonly<Ref<string>>
  expanded: Readonly<Ref<Set<string>>>
  compareIndex: Readonly<Ref<number>>
  onlyDiff: Readonly<Ref<boolean>>
  userOverrides: Readonly<Ref<Record<string, boolean>>>
  highlightAcIds: Readonly<Ref<Set<string>>>
  focusLinkId: Readonly<Ref<string>>
  prioritizedProjects: Readonly<Ref<string[]>>
  allowSuggestions: Readonly<Ref<boolean>>
  executingActionId: Readonly<Ref<string>>
  action: (action: PilotViewAction) => void
}
export const pilotView: InjectionKey<PilotView> = Symbol('spec progress')
