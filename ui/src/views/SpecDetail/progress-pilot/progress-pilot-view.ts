import type { InjectionKey, Ref } from 'vue'
import type { PilotEvidence, PilotFacts, PilotSection } from '@/services/workbench-progress-pilot'

export const pilotSections: PilotSection[] = ['matrix', 'comparison', 'engineering']
export const sectionLabels: Record<PilotSection, string> = { matrix: '验收证据矩阵', comparison: '轮次与候选差异', engineering: '工程与 Bot 接续' }
export const itemLabels = { missing: '缺凭证', failed: '未通过', awaitingAcceptance: '待签收',
  review: '待核实', passed: '已通过', restricted: '访问受限' }
export const sourceLabels = { local: '本机生命周期', team: '团队生命周期', issue: '主工单' }
export const evidenceLabels: Record<PilotEvidence['state'], string> = {
  available: '已读', unavailable: '原件待核对', restricted: '访问受限'
}

export type PilotViewAction =
  | { kind: 'open'; id: string }
  | { kind: 'project'; id: string }
  | { kind: 'evidence'; id: string }
  | { kind: 'focus_ac'; id: string }
  | { kind: 'compare'; index: number }
  | { kind: 'toggle_diff'; value: boolean }
  | { kind: 'suggestion'; text: string }

export interface PilotView {
  facts: Readonly<Ref<PilotFacts | undefined>>;
  project: Readonly<Ref<string>>;
  blocked: Readonly<Ref<boolean>>;
  expanded: Readonly<Ref<Set<string>>>;
  compareIndex: Readonly<Ref<number>>;
  onlyDiff: Readonly<Ref<boolean>>;
  highlightAcIds: Readonly<Ref<Set<string>>>;
  focusLinkId: Readonly<Ref<string>>;
  prioritizedProjects: Readonly<Ref<string[]>>;
  allowSuggestions: Readonly<Ref<boolean>>;
  action: (action: PilotViewAction) => void;
}
export const pilotView: InjectionKey<PilotView> = Symbol('spec progress')
